'use strict';
// ---------------------------------------------------------------------------
// Local rooms (multiplayer/ROOMS_TODO.md 房间政策「本地房间」): the host plays its own single-player world and up to
// 3 friends join it over WebRTC (the room service only does the matchmaking: multiplayer/rooms/p2p.js; with a TURN
// relay configured every connection goes through it, so nobody sees another player's address).
// A guest runs the normal game on a world of the same seed - generation is deterministic - and only what is shared
// travels: the chunks the host's world changed (asked for when the guest needs them), every block change both ways,
// chests / furnaces / other block entities (both ways, the newest wins), the host's mobs, dropped items and orbs
// (snapshots, drawn as mirrors), the players (where they are, what they hold, skins and capes), time, weather, chat,
// markers. A guest keeps its own inventory, crafting, health and hunger; what it hits goes to the host's mob, what
// hits it (the host's mobs pick their target among all players) comes back as damage. Its items dropped land in the
// host's world for anyone to pick up. Guests stay in the overworld; the host doesn't leave it while guests are in.
// The host's world is saved as always; a guest's inventory and place are kept in it for the next visit.
// ---------------------------------------------------------------------------
const P2P_MAX = 4;
const p2pUrl = () => RoomService.base().replace(/^http/, 'ws') + '/p2p';
const p2pBlocks = { applying: 0 };
const presenceNow = () => { try { setTimeout(() => { try { if (window.OpusPresence && OpusPresence.send) OpusPresence.send(true); } catch (e) { } }, 350); } catch (e) { } };
// 2.3.0：PvP 规则（世界 gamerule pvp，默认开）；本地房间与常驻生存服都可双方互相造成伤害
const p2pPvpOn = (g) => !g || typeof g.rule !== 'function' ? true : g.rule('pvp') !== false;
// 防矿透/不穿墙名牌的适用范围：常驻生存服、P2P 本地房间（含房主与客人）；普通单机不启用
window.OpusAntiXrayActive = (g) => !!(g && (g.p2pHost || g.p2pGuest || g.headlessHost || (g.worldMeta && g.worldMeta.survival)));
const p2pSurvivalMode = (g) => !!g && g.mode === 'survival';
// the record of a chunk <-> bytes (the save format: RLE blocks and metas, waterlogged cells)
function p2pPackChunk(rec) {
  const b = new Uint8Array(rec.b.buffer, rec.b.byteOffset, rec.b.byteLength), m = new Uint8Array(rec.m.buffer, rec.m.byteOffset, rec.m.byteLength);
  const w = rec.w ? new Uint8Array(rec.w.buffer, rec.w.byteOffset, rec.w.byteLength) : new Uint8Array(0);
  const out = new Uint8Array(12 + b.length + m.length + w.length), dv = new DataView(out.buffer);
  dv.setUint32(0, rec.b.length); dv.setUint32(4, rec.m.length); dv.setUint32(8, rec.w ? rec.w.length : 0);
  out.set(b, 12); out.set(m, 12 + b.length); out.set(w, 12 + b.length + m.length);
  return out;
}
function p2pUnpackChunk(u8) {
  if (u8.byteLength < 12) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength), nb = dv.getUint32(0), nm = dv.getUint32(4), nw = dv.getUint32(8);
  if (!nb || !nm || 12 + nb * 2 + nm * 2 + nw * 4 !== u8.byteLength) return null;
  const copy = (o, n, T, sz) => { const a = new T(n); new Uint8Array(a.buffer).set(u8.subarray(o, o + n * sz)); return a; };
  const rec = { b: copy(12, nb, Uint16Array, 2), m: copy(12 + nb * 2, nm, Uint16Array, 2) };
  if (nw) rec.w = copy(12 + nb * 2 + nm * 2, nw, Uint32Array, 4);
  return rec;
}
// binary frames: [u8 kind][u32 request id][payload] (kind 1: a chunk record)
function p2pFrame(kind, id, payload) { const out = new Uint8Array(5 + payload.length); out[0] = kind; new DataView(out.buffer).setUint32(1, id); out.set(payload, 5); return out; }
// what a block entity is worth comparing (JSON without the parts that are only the client's)
const beJson = (be) => { try { return JSON.stringify(be, (k, v) => (k === 'open' || k === 'lid' || k === 'viewers' ? undefined : v)); } catch (e) { return ''; } };
const beKey = (k) => typeof k === 'string' && /^-?\d+,-?\d+,-?\d+$/.test(k);
// an item id from the other side, if this game has it: a phone still on an older (cached) or newer version sends ids
// missing here, and a held item or dropped item drawn with one threw every frame
const p2pItem = (id) => (id != null && ITEMS[id] ? id : null);
// what a held or worn stack looks like beyond its id (enchantment glint, armour trim), and the stack drawn from both
const p2pLooks = (s) => { const g = !!s && typeof stackGlint === 'function' && stackGlint(s); return s && (g || s.trim) ? { g: g ? 1 : 0, trim: s.trim || null } : null; };
const p2pArmx = (list) => { const x = list.map(p2pLooks); return x.some((v) => v) ? x : undefined; }; // (left out when plain)
const p2pStack = (id, x) => {
  if (p2pItem(id) == null) return null;
  const s = { id, count: 1, dmg: 0 }, t = x && x.trim, w = (v) => typeof v === 'string' && /^[a-z_]{1,32}$/.test(v);
  if (x && x.g) s.g = true;
  if (t && w(t.pattern) && w(t.material)) s.trim = { pattern: t.pattern, material: t.material };
  return s;
};
// a message's size on the wire: bytes as they are, a string as UTF-8 (at most 3 bytes a character: encoded only when
// that could matter)
const p2pBytes = (d) => (typeof d !== 'string' ? d.length : d.length * 3 <= 65536 ? d.length * 3 : new TextEncoder().encode(d).length);
// a look from the other side as skins.js takes a room's (NetClient 'look'): a skin id that isn't one, or a cape this
// version doesn't have, is left out - an older (cached) or newer game sends what this one can't draw, and a player whose
// drawing throws is skipped: not seen at all (hats, pets and prefixes are looked up safely, cosmetics.js hasKey)
const p2pWord = (v) => (typeof v === 'string' && /^[a-z]{3,16}$/.test(v) ? v : null);
const p2pLook = (l) => (l && typeof l === 'object' ? { skin: typeof l.skin === 'string' && /^(p:[a-z_]{3,20}|m:[A-Za-z0-9_]{3,16})$/.test(l.skin) ? l.skin : null, slim: !!l.slim,
  cape: p2pWord(l.cape) && typeof Capes !== 'undefined' && Capes.info(l.cape) ? l.cape : null, hat: p2pWord(l.hat), pet: p2pWord(l.pet), pre: p2pWord(l.pre) } : null);
// a list (block changes) in as many messages as the connection takes, each one standing alone: a /fill of some 13,000
// blocks is more than 256 KB, and the whole change was lost for the guests (measured with a 4 KB limit: 3,584 blocks,
// 60,946 bytes, 'message too large')
function p2pSendList(link, t, list) {
  const j = JSON.stringify({ t, list });
  if (list.length < 2 || p2pBytes(j) <= link.maxSize() - 256) return link.send(j);
  const h = list.length >> 1; p2pSendList(link, t, list.slice(0, h)); return p2pSendList(link, t, list.slice(h));
}
// a chunk reply larger than one message goes in pieces (frame kind 2: [2][u32 request id][u8 last][bytes]); an older
// guest ignores them and reads the chunk as it did when the send threw (its request times out)
function p2pFrames(id, payload, max) {
  if (payload.length + 5 <= max) return [p2pFrame(1, id, payload)];
  const out = [], n = max - 6;
  for (let o = 0; o < payload.length; o += n) { const part = payload.subarray(o, o + n), f = new Uint8Array(6 + part.length); f[0] = 2; new DataView(f.buffer).setUint32(1, id); f[5] = o + n >= payload.length ? 1 : 0; f.set(part, 6); out.push(f); }
  return out;
}

// ---- the matchmaking socket and one peer connection ----
// 2.3.0：清理 ICE 配置——TURN/TURNS 必须有 username + credential，否则 Chrome 构造
// RTCPeerConnection 会直接抛 InvalidAccessError（遥测 11-13 的 TURN 报错）。
// 同时兼容服务端旧字段 password，把它规整为标准的 credential。
function p2pSafeIce(ice) {
  const list = ice && Array.isArray(ice.iceServers) ? ice.iceServers : [];
  const out = [];
  for (const s of list) {
    if (!s) continue;
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter(Boolean).map(String);
    const cred = s.credential != null ? s.credential : (s.password != null ? s.password : '');
    const keep = [];
    for (const u of urls) {
      if (/^turns?:/i.test(u) && (!s.username || !cred)) continue;
      keep.push(u);
    }
    if (!keep.length) continue;
    const o = { urls: keep.length === 1 ? keep[0] : keep };
    if (s.username && cred) { o.username = s.username; o.credential = cred; }
    out.push(o);
  }
  const hasTurn = out.some(s => (Array.isArray(s.urls) ? s.urls : [s.urls]).some(u => /^turns?:/i.test(u)));
  return { iceServers: out, relayOnly: !!(ice && ice.relayOnly) && hasTurn };
}
class P2PLink {
  constructor(ice, onMsg, onState) { this.ice = ice; this.onMsg = onMsg; this.onState = onState; this.pending = []; }
  make(sendSignal) {
    const cfg = p2pSafeIce(this.ice);
    let pc;
    try {
      pc = new RTCPeerConnection({ iceServers: cfg.iceServers, iceTransportPolicy: cfg.relayOnly ? 'relay' : 'all' });
    } catch (e) {
      console.warn('p2p: ICE 配置不可用，改用直连候选', e);
      pc = new RTCPeerConnection({ iceServers: [], iceTransportPolicy: 'all' });
    }
    this.pc = pc;
    pc.onicecandidate = (e) => { if (e.candidate) sendSignal({ cand: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => this.onState(pc.connectionState);
    return pc;
  }
  wire(dc) {
    this.dc = dc; dc.binaryType = 'arraybuffer';
    dc.onopen = () => this.onState('open');
    dc.onclose = () => this.onState('closed');
    dc.onmessage = (e) => { try { this.onMsg(typeof e.data === 'string' ? JSON.parse(e.data) : new Uint8Array(e.data)); } catch (err) { console.warn('p2p message', err); } };
  }
  async signal(d, sendSignal) {
    const pc = this.pc;
    if (d.sdp) {
      await pc.setRemoteDescription(d.sdp);
      for (const c of this.pending) await pc.addIceCandidate(c).catch(() => { });
      this.pending = [];
      if (d.sdp.type === 'offer') { await pc.setLocalDescription(await pc.createAnswer()); sendSignal({ sdp: pc.localDescription.toJSON() }); }
    } else if (d.cand) { if (pc.remoteDescription) await pc.addIceCandidate(d.cand).catch(() => { }); else this.pending.push(d.cand); }
  }
  // the largest message the connection takes (256 KB between two Chromes; 64 KB assumed where the browser doesn't say).
  // A larger one threw out of dc.send ("larger than max-message-size", measured 11-03): out of welcome() the guest never
  // got in (a world whose chests and signs hold Chinese text: 150,000 characters are up to 450 KB), out of tick() no
  // guest after it got another snapshot
  maxSize() { const s = this.pc && this.pc.sctp; return Math.min(s && s.maxMessageSize > 0 ? s.maxMessageSize : 65536, 262144); }
  backlog() { return this.dc ? this.dc.bufferedAmount : 0; }
  // o: an object (sent as JSON), its JSON already made, or bytes
  send(o) {
    const dc = this.dc; if (!dc || dc.readyState !== 'open') return false; if (dc.bufferedAmount > 8 << 20) return false;
    const data = o instanceof Uint8Array || typeof o === 'string' ? o : JSON.stringify(o);
    if (p2pBytes(data) > this.maxSize()) { console.warn('p2p: message too large', o && o.t, p2pBytes(data)); return false; }
    try { dc.send(data); return true; } catch (e) { console.warn('p2p send', e); return false; }
  }
  close() { try { this.dc && this.dc.close(); } catch (e) { } try { this.pc && this.pc.close(); } catch (e) { } }
}

// ---- a guest's stand-in on the host: drawn like another player, hit by the host's mobs (the damage goes to the guest) ----
class GuestAvatar extends NetPlayer {
  constructor(game, peer, x, y, z) {
    super(game, x, y, z, peer.name);
    this.peer = peer; this.remote = true; this.alwaysTick = true; this.persistent = false; this.creative = false; this.spectator = false;
    this.netPos = [x, y, z]; this.lerpN = 0; this.tick = netEntityTick;
    // (netEntityTick turns toward netYaw: without one until the guest's first state - it is still loading - the yaw
    // became NaN for good, and the body with it once the guest walked: the host saw only its name tag)
    this.netYaw = this.netHead = this.yaw;
    // (what mob code reads of "the player")
    const self = this;
    this.inv = { get held() { return self.heldId != null ? { id: self.heldId, count: 1, dmg: 0 } : null; }, get slots() { return [...new Array(36).fill(null), ...(self.armorItems || [null, null, null, null])]; }, armorPoints: () => 0, armorToughness: () => 0 };
  }
  eye() { return this.sneaking ? 1.27 : 1.62; }
  hurt(a, src) {
    if (this.creative || this.spectator || this.deadGuest) return false;
    const s = src || {}, g = this.game, from = s.attacker || s.entity || s.source;
    // 2.3.0：玩家打玩家要过 PvP 规则；创造/旁观的攻击者或目标不参与 PvP（本地房间/常驻生存服双向伤害都走这里）
    if (s.type === 'player') {
      if (!p2pPvpOn(g)) return false;
      if (!p2pSurvivalMode(g) || !g.player || g.player.creative || g.player.spectator || g.player.deathTime > 0) return false;
    }
    const hn = from && from.name ? from.name : (from && from === (g && g.player) ? ((typeof Account !== 'undefined' && Account.loggedIn && Account.name) || 'Host') : '');
    this.peer.link.send({ t: 'hurt', dmg: a, kind: s.type || 'mob', from: from && from.pos ? from.pos.map((v) => +v.toFixed(2)) : null, name: hn, knock: s.knock });
    this.hurtTime = 10;
    return true;
  }
  isSavedEntity() { return false; }
}
(() => {
  // (avatars are never saved with the world, nor counted as mobs)
  const ise = Game.prototype.isSavedEntity;
  Game.prototype.isSavedEntity = function (e) { return e instanceof GuestAvatar || e.p2pMirror ? false : ise.call(this, e); };
})();

// ================================== the host ==================================
class LocalHost {
  constructor(g, code) {
    this.g = g; this.code = code; this.peers = new Map(); this.nextEnt = 1; this.blocks = []; this.beSent = new Map(); this.state = 'connecting'; this.chunkLists = new Map(); this.pub = true; this.mode = 'survival'; this.title = '';
    // 本地房间（含常驻生存服）：启用地底未暴露矿石不绘制，并重绘已有区块
    try { if (g.world) { g.world.antiXray = true; for (const ch of g.world.chunks.values()) ch.dirty = ALL_SECTIONS; } } catch (e) { }
  }
  open() {
    return new Promise((res, rej) => {
      const ws = this.ws = new WebSocket(p2pUrl());
      ws.onopen = () => {
        // 2.3.0：开房时把公开到大厅 / 房间标题 / 模式真正发给服务器（之前漏发，导致「公开到大厅：关」无效、
        // 房间标题永远是「房主名 的世界」、常驻生存服房间也显示错名字）
        const o = { t: 'host', code: this.code, token: Account.token || undefined, name: (Account.loggedIn && Account.name) || this.g.settings.netName || 'Host', public: this.pub !== false, mode: this.mode || 'survival' };
        if (this.title) o.title = String(this.title).slice(0, 40);
        ws.send(JSON.stringify(o));
      };
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === 'hosted') {
          this.ice = m.ice; this.sponsor = m.sponsorText ? { text: m.sponsorText, seconds: m.sponsorSeconds } : null;
          if (typeof m.public === 'boolean') this.public = m.public; else this.public = this.pub !== false;
          if (m.title) this.title = String(m.title);
          if (m.mode) this.mode = String(m.mode);
          if (m.max) this.max = m.max;
          this.state = 'open'; res();
        }
        else if (m.t === 'error') { this.state = 'closed'; rej(new Error(m.reason)); }
        else if (m.t === 'peer') this.addPeer(m.id, m.name);
        else if (m.t === 'signal') { const p = this.peers.get(m.from); if (p) p.link.signal(m.data, (d) => this.sig(p.id, d)).catch((err) => console.warn('p2p signal', err)); }
        else if (m.t === 'gone') this.dropPeer(m.id, '离开了');
      };
      ws.onclose = () => { if (this.state === 'connecting') rej(new Error('游戏正在更新中…请稍后')); if (this.state === 'open') { this.state = 'closed'; this.g.ui.message('游戏正在更新中…请稍后：已经在房间里的朋友不受影响，新的人暂时进不来', '#FFAA00'); } };
    });
  }
  sig(id, data) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify({ t: 'signal', to: id, data })); }
  async addPeer(id, name) {
    const p = { id, name, avatar: null, state: null, look: null, joined: false };
    p.link = new P2PLink(this.ice, (m) => this.onMsg(p, m), (st) => {
      if (st === 'open') this.welcome(p);
      if ((st === 'failed' || st === 'closed' || st === 'disconnected') && this.peers.get(id) === p) this.dropPeer(id, st === 'failed' ? '没连上（网络不通）' : '离开了');
    });
    const pc = p.link.make((d) => this.sig(id, d));
    p.link.wire(pc.createDataChannel('game', { ordered: true }));
    this.peers.set(id, p);
    await pc.setLocalDescription(await pc.createOffer());
    this.sig(id, { sdp: pc.localDescription.toJSON() });
    // (no answer within 30 s: let go)
    setTimeout(() => { if (this.peers.get(id) === p && !p.joined) this.dropPeer(id, '没连上（网络不通）'); }, 30000);
  }
  dropPeer(id, why) {
    const p = this.peers.get(id); if (!p) return;
    this.peers.delete(id);
    p.link.close();
    if (p.avatar) p.avatar.dead = true;
    if (p.joined) { this.g.ui.message(`${p.name} ${why}`, '#FFFF55'); this.toAll({ t: 'chat', sys: true, text: `${p.name} ${why}` }); }
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify({ t: 'leave', id }));
  }
  toAll(o, except) { for (const p of this.peers.values()) if (p.joined && p !== except) p.link.send(o); }
  // the first message: the world (seed, settings, the host's changed chunks and its block entities), the guest's own
  // last visit, where to appear
  welcome(p) {
    const g = this.g, w = g.world, m = g.worldMeta;
    // (the host went to the Nether or the End while nobody was in: a guest would have appeared at its place there in the
    // overworld, its stand-in among the other dimension's mobs - not let in until the host is back)
    if (g.dim !== 'overworld') { p.link.send({ t: 'kicked', reason: '房主现在不在主世界：等房主回到主世界再进来' }); setTimeout(() => this.dropPeer(p.id, '没能进入'), 300); return; }
    const keys = new Set(w.savedIndex || []);
    for (const ch of w.chunks.values()) if (ch.modified) keys.add(ckey(ch.cx, ch.cz));
    let saved = (m.guests || {})[p.name.toLowerCase()] || null;
    // (left while dead: back at the spawn point, alive)
    if (saved && !(saved.health > 0)) saved = { ...saved, health: 20, food: 20, sat: 5, pos: [...(g.player.spawn || m.spawn || g.player.pos)] };
    const sp = g.player.pos;
    const bes = [...g.blockEntities].filter(([k]) => beKey(k)).map(([k, be]) => [k, JSON.parse(beJson(be) || 'null')]), parts = [];
    // (in parts under the connection's message size, counted in bytes: see P2PLink.maxSize)
    const lim = Math.min(p.link.maxSize(), 65536) - 4096;
    for (let i = 0, cur = [], n = 0; i <= bes.length; i++) {
      const b = i < bes.length ? p2pBytes(JSON.stringify(bes[i])) + 1 : 0;
      if (i === bes.length || (cur.length && n + b > lim)) { if (cur.length) parts.push({ t: 'wbes', list: cur }); cur = []; n = 0; if (i === bes.length) break; }
      cur.push(bes[i]); n += b;
    }
    const kl = [...keys];
    for (let i = 0; i < kl.length; i += 4000) parts.push({ t: 'wkeys', list: kl.slice(i, i + 4000) });
    for (const q of parts) p.link.send(q);
    // (flat and structures: what the guest's world generates from the seed - without them a superflat host's guests
    // walked on normal terrain, feedback 11-01 20:36 / 20:38)
    p.link.send({
      t: 'welcome', name: m.name, seed: m.seed, gen: m.gen, flat: !!m.flat, flatClassic: !!m.flatClassic, structures: m.structures !== false, mode: this.survivalHost ? 'survival' : (g.mode === 'spectator' ? 'survival' : g.mode), difficulty: g.difficulty, hardcore: !!g.hardcore,
      rules: Object.assign({}, g.gameRules || {}, this.survivalHost ? { pvp: true } : {}),
      time: g.worldTime, weather: g.weather, rain: g.rainTarget, spawn: g.player.spawn || m.spawn, near: [sp[0], sp[1], sp[2]], host: (Account.loggedIn && Account.name) || 'Host',
      saved, sponsor: this.sponsor, players: [...this.peers.values()].filter((q) => q.joined).map((q) => q.name),
    });
    p.joined = true;
    p.avatar = new GuestAvatar(g, p, sp[0], sp[1], sp[2]);
    g.entities.push(p.avatar);
    g.ui.message(`${p.name} 加入了游戏`, '#FFFF55');
    this.toAll({ t: 'chat', sys: true, text: `${p.name} 加入了游戏` }, p);
    Telemetry.count && Telemetry.count('p2p_guest');
  }
  // a guest's stand-in, made again when it is no longer in the world: one taken out (its tick threw 5 times running -
  // tickEntity drops those -, /kill ...) was kept, so nobody saw that guest again, mobs no longer chased it, and its
  // snapshots stayed centred where it was taken out (only what was there was sent to it)
  avatarOf(p) {
    const g = this.g, a = p.avatar;
    if (a && !a.dead && g.entities.includes(a)) return a;
    const at = a ? a.netPos || a.pos : g.player.pos, n = p.avatar = new GuestAvatar(g, p, at[0], at[1], at[2]);
    if (a) n.look = a.look;
    g.entities.push(n);
    return n;
  }
  onMsg(p, m) {
    const g = this.g;
    if (m instanceof Uint8Array || this.peers.get(p.id) !== p) return; // (a message still on its way from a guest that was let go)
    switch (m.t) {
      case 'state': {
        p.state = m; if (!p.joined || !Array.isArray(m.pos) || !m.pos.slice(0, 3).every(Number.isFinite)) return;
        const a = this.avatarOf(p);
        a.netPos = m.pos.slice(0, 3); a.lerpN = 2; if (Number.isFinite(m.yaw)) a.netYaw = a.netHead = m.yaw; a.netPitch = Number.isFinite(m.pitch) ? m.pitch : 0; a.sneaking = !!m.sneak;
        if (m.swing) a.swingT = 6; a.heldId = p2pItem(m.held); a.hand = p2pStack(m.held, m.heldx); a.offhand = p2pStack(m.off, m.offx);
        a.armorItems = (Array.isArray(m.armor) ? m.armor : []).map((id, i) => p2pStack(id, Array.isArray(m.armx) ? m.armx[i] : null));
        if (this.survivalHost) {
          // 常驻生存服：不管客人本地怎么改（或改过的客户端上报什么），房主端一律按生存处理；异常模式记录并拒绝其方块修改
          p.modeBad = m.mode !== 'survival';
          a.creative = false; a.spectator = false;
        } else {
          a.creative = m.mode === 'creative'; a.spectator = m.mode === 'spectator';
        }
        a.deadGuest = !!m.dead; a.flying = !!m.flying; a.netSwim = !!m.swim;
        if (m.look) a.look = p2pLook(m.look);
        break;
      }
      case 'chunk': {
        // a chunk the host's world changed: from memory (loaded) or the save
        const w = g.world, k = ckey(m.cx, m.cz), ch = w.chunks.get(k);
        // (a piece that didn't go: not the rest either - the guest's request times out, as for a reply that didn't go)
        const reply = (rec) => { for (const f of p2pFrames(m.id, rec ? p2pPackChunk(rec) : new Uint8Array(0), p.link.maxSize())) if (!p.link.send(f)) break; };
        if (ch && ch.modified) reply(encodeChunk(ch));
        else if (w.savedChunks && w.savedChunks.has(k)) reply(w.savedChunks.get(k));
        else DB.getChunk(w.savedStore, m.cx, m.cz).then((r) => reply(r || (ch ? encodeChunk(ch) : null)), () => reply(null));
        break;
      }
      case 'b':
        // 常驻生存服：旁观/创造/异常模式的客人不能改房主的世界方块
        if (this.survivalHost && (p.modeBad || !p.avatar || p.avatar.creative || p.avatar.spectator)) break;
        for (const [x, y, z, id, meta, wl] of m.list || []) { if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z) || !BLOCKS[id]) continue; p2pBlocks.from = p; g.world.setBlock(x, y, z, id, meta | 0, 3); if (wl !== undefined) g.world.setWaterlogged(x, y, z, !!wl); p2pBlocks.from = null; } break;
      case 'be': if (beKey(m.k) && m.data && typeof m.data === 'object') { const be = g.blockEntities.get(m.k); if (be) Object.assign(be, m.data); else g.blockEntities.set(m.k, m.data); this.beSent.set(m.k, beJson(g.blockEntities.get(m.k))); this.toAll({ t: 'be', k: m.k, data: m.data }, p); } break;
      case 'drop': if (m.stack && ITEMS[m.stack.id] && Array.isArray(m.pos)) { const e = g.dropItem(m.pos[0], m.pos[1], m.pos[2], fixSavedStack({ ...m.stack }), m.vel); if (e) e.pickup = 40; } break;
      case 'pickup': {
        const e = g.entities.find((q) => q.p2pId === m.id && !q.dead), a = p.avatar;
        // (an item just dropped waits its pickup delay, as for the host)
        if (!e || !a || (e.pickup > 0) || Math.hypot(e.pos[0] - a.pos[0], e.pos[1] - a.pos[1], e.pos[2] - a.pos[2]) > 4) break;
        // (taken only once the give went: send no longer throws, and a stack too large for the connection, or behind
        // 8 MB still to go, was taken off the ground and lost - it stays there now)
        if (e instanceof ItemEntity && e.stack) { if (p.link.send({ t: 'give', stack: e.stack })) { e.dead = true; Sound.ev && Sound.ev('entity.item.pickup', e.pos, 0.2, 1.5); } }
        else if (e instanceof ExperienceOrb) { if (p.link.send({ t: 'xp', n: e.value || e.v || 1 })) e.dead = true; }
        break;
      }
      case 'hit': {
        const dmg = m.dmg; if (!(typeof dmg === 'number' && isFinite(dmg) && dmg > 0 && dmg < 100)) break;
        const a = p.avatar;
        if (!a || a.dead || a.deadGuest || a.creative || a.spectator || p.modeBad) break;
        const from = [...a.pos];
        // 2.3.0：客人打房主（快照里房主是 id -1）：按 PvP 规则扣房主血、带击退
        if (m.id === -1) {
          const hp = g.player;
          if (!hp || hp.dead || hp.deathTime > 0 || hp.creative || hp.spectator) break;
          if (!p2pPvpOn(g) || !p2pSurvivalMode(g)) break;
          hp.hurt(dmg, { type: 'player', attacker: a, player: true, knockFrom: from, knock: 0.4, kb: m.kb });
          break;
        }
        const e = g.entities.find((q) => q.p2pId === m.id && !q.dead);
        if (!e || !e.hurt) break;
        // 客人打客人：同样先过 PvP 规则，再让被攻击的客人镜像结算并通知对方客户端
        if (e instanceof GuestAvatar) {
          if (e.creative || e.spectator || e.deadGuest) break;
          if (!p2pPvpOn(g) || !p2pSurvivalMode(g)) break;
          e.hurt(dmg, { type: 'player', attacker: a, player: true, knockFrom: from, knock: 0.4, kb: m.kb });
        } else {
          e.hurt(dmg, { type: 'player', attacker: a, player: true, kb: m.kb, knockFrom: from, knock: 0.3 });
        }
        break;
      }
      case 'chat': { const t = String(m.text || '').slice(0, 256); if (!t) break; g.ui.message(`<${p.name}> ${t}`); this.toAll({ t: 'chat', name: p.name, text: t }, p); break; }
      case 'mark': if (Array.isArray(m.pos)) { Marks.add(p.name, m.pos.map((v) => v | 0)); g.ui.message(`${p.name} 标记了一个位置`, '#FFD24A'); this.toAll({ t: 'mark', name: p.name, pos: m.pos }, p); } break;
      case 'pstate': { const M = g.worldMeta; if (M && m.data) { (M.guests || (M.guests = {}))[p.name.toLowerCase()] = m.data; } break; }
    }
  }
  // every tick: block changes out; every other tick: what each guest sees; every half second: block entities that changed
  tick() {
    const g = this.g;
    if (!this.peers.size) { this.blocks.length = 0; return; }
    if (this.blocks.length) {
      const list = this.blocks.splice(0);
      for (const p of this.peers.values()) if (p.joined) p2pSendList(p.link, 'B', list);
    }
    // (a snapshot is the latest state: none while the guest's connection is still sending older data. They went into
    // the queue regardless, up to 8 MB - over a slow or relayed connection minutes of them, so every player and mob was
    // seen where it had been long ago, or not at all. One a second still goes: a browser whose count of what waits never
    // came down would otherwise have shown that guest nobody at all)
    if (g.tickCount % 2 === 0) for (const p of this.peers.values()) if (p.joined && p.avatar && (p.link.backlog() < 128 << 10 || g.tickCount % 20 === 0)) g.guard('p2p snapshot', () => this.sendSnapshot(p));
    if (g.tickCount % 10 === 0) {
      for (const [k, be] of g.blockEntities) {
        if (!beKey(k)) continue;
        const j = beJson(be);
        if (this.beSent.get(k) !== j) { this.beSent.set(k, j); let d = null; try { d = JSON.parse(j); } catch (e) { d = null; } if (d) this.toAll({ t: 'be', k, data: d }); }
      }
    }
    if (g.tickCount % 40 === 0) this.toAll({ t: 'env', time: g.worldTime, weather: g.weather, rain: g.rainTarget, difficulty: g.difficulty });
  }
  // a snapshot in as many messages as the connection's message size needs (all but the last say more: 1; the guest
  // puts them together). One too large for it threw, and that guest got none
  sendSnapshot(p) {
    const s = this.snapshot(p), j = JSON.stringify(s), lim = p.link.maxSize() - 256;
    if (p2pBytes(j) <= lim) { p.link.send(j); return; }
    const parts = [], cut = (l) => { if (l.length < 2 || p2pBytes(JSON.stringify(l)) <= lim) parts.push(l); else { const h = l.length >> 1; cut(l.slice(0, h)); cut(l.slice(h)); } };
    cut(s.list);
    parts.forEach((l, i) => p.link.send(i < parts.length - 1 ? { t: 'E', list: l, more: 1 } : { t: 'E', list: l }));
  }
  // the entities near a guest: mobs, items, orbs (within 64 blocks), and the other players wherever they are (vanilla
  // tracks players out to the view distance; at 64 blocks two guests apart lost sight of each other)
  snapshot(p) {
    const g = this.g, a = p.avatar, R2 = 64 * 64, ents = [];
    for (const e of g.entities) {
      if (e.dead || e === a) continue;
      const dx = e.pos[0] - a.pos[0], dz = e.pos[2] - a.pos[2];
      if (dx * dx + dz * dz > R2 && !(e instanceof GuestAvatar)) continue;
      if (!e.p2pId) e.p2pId = this.nextEnt++;
      const r = [e.p2pId, 0, +e.pos[0].toFixed(2), +e.pos[1].toFixed(2), +e.pos[2].toFixed(2), +(e.yaw || 0).toFixed(2)];
      if (e instanceof GuestAvatar) { r[1] = 'player'; r.push({ name: e.name, look: e.look || null, held: e.heldId ?? null, heldx: p2pLooks(e.hand), off: (e.offhand && e.offhand.id) ?? null, offx: p2pLooks(e.offhand), armor: (e.armorItems || []).map((s) => s && s.id), armx: p2pArmx(e.armorItems || []), sneak: !!e.sneaking, swing: e.swingT > 0, pitch: e.netPitch || 0, swim: !!e.netSwim }); }
      else if (e instanceof ItemEntity) { if (!e.stack) continue; r[1] = 'item'; r.push({ id: e.stack.id, n: e.stack.count }); }
      else if (e instanceof ExperienceOrb) { r[1] = 'xp'; r.push({ v: e.value || e.v || 1 }); }
      else if (e instanceof ArmorStand) {
        r[1]='armor_stand';
        r.push({small:!!e.small,arms:!!e.arms,gear:e.gear.map(s=>s?[s.id,p2pLooks(s)]:null)});
      }
      else if (e instanceof Mob && e.type) {
        r[1] = e.type;
        r.push({ b: +(e.bodyYaw ?? e.yaw ?? 0).toFixed(2), h: +(e.headYaw || 0).toFixed(2), p: +(e.pitch || 0).toFixed(2), ls: +(e.limbSwing || 0).toFixed(2), la: +(e.limbAmt || 0).toFixed(2),
          baby: e.baby ? 1 : 0, sh: e.sheared ? 1 : 0, wc: e.woolColor || 0, sz: typeof e.size === 'number' ? e.size : undefined, fuse: e.fuse, ht: e.hurtTime || 0, dt: e.deathTime || 0, sw: e.swingT || 0, held: e.heldId ?? (e.hand && e.hand.id), name: e.customName,
          // (a wither's boss bar: filling while it charges, then its health - the guest's mirror has neither)
          boss: typeof Wither !== 'undefined' && e instanceof Wither ? +(e.invulT > 0 ? 1 - e.invulT / 220 : e.health / e.maxHealth).toFixed(3) : undefined });
      } else continue;
      ents.push(r);
    }
    // the host itself, as a player
    const hp = g.player;
    ents.push([-1, 'player', +hp.pos[0].toFixed(2), +hp.pos[1].toFixed(2), +hp.pos[2].toFixed(2), +hp.yaw.toFixed(2), { name: (Account.loggedIn && Account.name) || 'Host', look: Skins.mine(g), held: hp.inv.held ? hp.inv.held.id : null, heldx: p2pLooks(hp.inv.held), off: hp.inv.slots[40] ? hp.inv.slots[40].id : null, offx: p2pLooks(hp.inv.slots[40]), armor: hp.inv.slots.slice(36, 40).map((s) => s && s.id), armx: p2pArmx(hp.inv.slots.slice(36, 40)), sneak: !!hp.sneaking, swing: hp.swingT > 0, pitch: hp.pitch, swim: !!hp.swimming }]);
    return { t: 'E', list: ents };
  }
  // a block changed in the host's world (game play, not generation): to the guests, and the chunk marked changed
  onBlock(x, y, z, id, meta, wl) { if (this.peers.size) this.blocks.push([x, y, z, id, meta, wl]); }
  kick(id) { const p = this.peers.get(id); if (!p) return; p.link.send({ t: 'kicked', reason: '房主请你离开了房间' }); setTimeout(() => this.dropPeer(id, '被房主请出了房间'), 300); }
  close() {
    this.state = 'closed';
    for (const p of this.peers.values()) { p.link.send({ t: 'closed' }); p.link.close(); if (p.avatar) p.avatar.dead = true; }
    this.peers.clear();
    try { this.ws && this.ws.close(); } catch (e) { }
    if (this.g.p2pHost === this) this.g.p2pHost = null;
    presenceNow();
  }
}

// ================================== the guest ==================================
class LocalGuest {
  constructor(g, code, name) { this.g = g; this.code = code; this.name = name; this.reqs = new Map(); this.nextReq = 1; this.mirrors = new Map(); this.picks = new Map(); this.beSnap = new Map(); this.outBlocks = []; this.state = 'connecting'; }
  // A signaling acknowledgement does not mean the WebRTC channel is ready.
  waitForHost() {
    clearTimeout(this.joinTimer);
    this.joinTimer = setTimeout(() => {
      if (this.state === 'connecting') this.lost('连接超时，未收到房主的世界数据，请检查网络后重试');
    }, 30000);
  }
  clearRequests() {
    clearTimeout(this.joinTimer);
    for (const finish of this.reqs.values()) finish(null);
    this.pieces?.clear();
  }
  join() {
    return new Promise((res, rej) => {
      this.res = res; this.rej = rej;
      const ws = this.ws = new WebSocket(p2pUrl());
      this.waitForHost();
      ws.onopen = () => ws.send(JSON.stringify({ t: 'join', code: this.code, token: Account.token || undefined, name: this.name, d: (window.OpusPresence && OpusPresence.id) || undefined }));
      ws.onmessage = (e) => {
        if (this.state === 'left') return;
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === 'joined') {
          this.hostName = m.host;
          this.link = new P2PLink(m.ice, (x) => this.onMsg(x), (st) => {
            if ((st === 'failed' || st === 'closed' || st === 'disconnected') && this.state !== 'left') this.lost(st === 'failed' ? '没连上房主（网络不通：可以换个网络再试，或者让房主开服务器上的公开房间）' : '和房主的连接断开了');
          });
          const pc = this.link.make((d) => ws.send(JSON.stringify({ t: 'signal', data: d })));
          pc.ondatachannel = (ev) => this.link.wire(ev.channel);
          this.waitForHost();
        } else if (m.t === 'signal') this.link && this.link.signal(m.data, (d) => ws.send(JSON.stringify({ t: 'signal', data: d }))).catch((err) => console.warn('p2p', err));
        else if (m.t === 'error') { this.lost(m.reason || '没能进入房间'); }
        else if (m.t === 'closed') this.lost('房主关闭了房间');
      };
      ws.onerror = ws.onclose = () => { if (this.state === 'connecting') this.lost('房间连接已断开，请重试'); };
    });
  }
  lost(why) {
    if (this.state === 'left') return;
    const was = this.state; this.state = 'left';
    this.clearRequests();
    try { this.link && this.link.close(); } catch (e) { } try { this.ws && this.ws.close(); } catch (e) { }
    const g = this.g;
    if (was === 'connecting' || this.entering) {
      if (g.p2pGuest === this) { g.p2pGuest = null; g.worldMeta = null; g.startTitle(); }
      this.rej && this.rej(new Error(why)); return;
    }
    if (g.p2pGuest === this) { g.p2pGuest = null; g.worldMeta = null; g.startTitle(); g.ui.open(new ConfirmScreen(g, '离开了本地房间', why, '返回标题画面', () => g.ui.open(new TitleScreen(g)))); presenceNow(); }
  }
  leave() {
    if (this.state === 'left') return;
    if (this.state === 'connecting' || this.entering) return this.lost('已取消连接');
    this.sendState(true);
    this.state = 'left';
    this.clearRequests();
    setTimeout(() => { try { this.link && this.link.close(); } catch (e) { } try { this.ws && this.ws.close(); } catch (e) { } }, 300);
    presenceNow();
  }
  send(o) { return this.link && this.link.send(o); }
  // the host's world, as a world of this game: its store id makes the chunk reads go to the host
  async onWelcome(m) {
    if (this.state !== 'connecting') return;
    clearTimeout(this.joinTimer);
    const g = this.g, id = 'p2p~' + this.code;
    this.meta = {
      id, name: m.name + '（本地房间）', seed: String(m.seed), gen: m.gen || 2, mode: m.mode, flat: !!m.flat, ...(m.flatClassic ? { flatClassic: true } : {}), structures: m.structures !== false, difficulty: m.difficulty, hardcore: m.hardcore, cheats: false,
      time: m.time, weather: m.weather, rainTarget: m.rain, spawn: m.spawn, tutorial: -1, dims: { overworld: { blockEntities: Object.fromEntries(this.wbes || []), mobs: [] } },
      player: m.saved || null, created: Date.now(), lastPlayed: Date.now(), gameRules: Object.assign({}, m.rules || {}),
    };
    this.keys = new Set(this.wkeys || []);
    for (const [k, be] of this.wbes || []) this.beSnap.set(k, beJson(be));
    g.p2pGuest = this; this.state = 'joined';
    this.entering = true;
    await g.loadWorld(id);
    if (this.state === 'left') return;
    if (g.p2pGuest !== this || g.worldMeta !== this.meta) return this.lost('房间世界加载失败');
    // a first visit: next to the host
    if (!m.saved && m.near) { const p = g.player; p.pos = [m.near[0] + 1, m.near[1] + 0.5, m.near[2] + 1]; p.prev = [...p.pos]; p.spawn = m.spawn; }
    if (m.sponsor && m.sponsor.text) g.pendingPin = { text: String(m.sponsor.text).slice(0, 80), ms: clamp(+m.sponsor.seconds || 30, 0, 300) * 1000 };
    g.ui.message(`已进入 ${m.host} 的本地房间` + (m.players && m.players.length ? `（还有 ${m.players.join('、')}）` : ''), '#55FF55');
    presenceNow();
    this.entering = false;
    this.res && this.res();
  }
  onMsg(m) {
    if (this.state === 'left') return;
    const g = this.g;
    if (m instanceof Uint8Array) {
      const id = m.length >= 5 ? new DataView(m.buffer, m.byteOffset).getUint32(1) : -1, r = this.reqs.get(id);
      if (m[0] === 1) { if (r) r(p2pUnpackChunk(m.subarray(5))); }
      // a chunk in pieces (p2pFrames): put together at the last one
      else if (m[0] === 2 && r && m.length > 6) {
        const ps = this.pieces || (this.pieces = new Map()), l = ps.get(id) || []; l.push(m.slice(6));
        if (!m[5]) { ps.set(id, l); return; }
        const all = new Uint8Array(l.reduce((s, b) => s + b.length, 0)); let o = 0; for (const b of l) { all.set(b, o); o += b.length; }
        // (its length as its header says, or nothing: a piece lost on the way gave a chunk of shifted blocks)
        r(p2pUnpackChunk(all));
      }
      return;
    }
    switch (m.t) {
      case 'wkeys': (this.wkeys || (this.wkeys = [])).push(...m.list); break;
      case 'wbes': (this.wbes || (this.wbes = [])).push(...m.list); break;
      case 'welcome': this.onWelcome(m).catch((e) => this.lost('进入失败：' + e.message)); break;
      case 'B': {
        const w = g.world; if (!w || g.worldMeta !== this.meta) break;
        p2pBlocks.applying++;
        try {
          for (const [x, y, z, id, meta, wl] of m.list) {
            const k = ckey(x >> 4, z >> 4);
            this.keys.add(k); if (w.savedIndex) w.savedIndex.add(k);
            if (w.chunks.has(k)) { w.setBlock(x, y, z, id, meta, 3); if (wl !== undefined) w.setWaterlogged(x, y, z, !!wl); }
            else if (w.savedChunks) w.savedChunks.delete(k); // (read again from the host when it loads)
          }
        } finally { p2pBlocks.applying--; }
        break;
      }
      case 'be': if (beKey(m.k) && m.data) { const be = g.blockEntities.get(m.k); if (be) { for (const k in m.data) be[k] = m.data[k]; } else g.blockEntities.set(m.k, m.data); this.beSnap.set(m.k, beJson(g.blockEntities.get(m.k))); } break;
      case 'E': {
        if (!Array.isArray(m.list)) break;
        if (m.more) { (this.eParts || (this.eParts = [])).push(...m.list); break; }
        const list = this.eParts ? this.eParts.concat(m.list) : m.list; this.eParts = null;
        this.onEntities(list); break;
      }
      case 'env': g.worldTime = m.time; g.weather = m.weather; g.rainTarget = m.rain; g.difficulty = m.difficulty; break;
      case 'hurt': {
        const p = g.player; if (!p || p.deathTime > 0) break;
        if (!(typeof m.dmg === 'number' && isFinite(m.dmg) && m.dmg > 0 && m.dmg < 1000)) break;
        if (m.kind === 'player' && (!p2pPvpOn(g) || !p2pSurvivalMode(g) || p.creative || p.spectator)) break;
        const from = m.from ? { pos: m.from, type: 'mob', name: m.name } : null;
        const src = { type: m.kind === 'player' ? 'player' : m.kind || 'mob', attacker: from, entity: from, knockFrom: Array.isArray(m.from) ? m.from.slice(0, 3) : null, knock: typeof m.knock === 'number' ? m.knock : 0.4 };
        try { p.hurt(m.dmg, src); } catch (e) { p.hurt(m.dmg, { type: 'generic' }); }
        break;
      }
      // what didn't fit goes back to the host's world (inv.add returns the count left: the old check, left.count, was
      // never true - the rest was lost); an item this game doesn't have goes back whole
      case 'give': {
        if (!m.stack || typeof m.stack !== 'object') break;
        const st = knownStack({ ...m.stack }, g, 'p2p give'), left = st ? g.player.inv.add(st) : m.stack.count | 0;
        if (st && left < st.count) Sound.ev && Sound.ev('entity.item.pickup', null, 0.2, 1.5);
        if (left > 0) this.send({ t: 'drop', stack: { ...(st || m.stack), count: left }, pos: g.player.pos.slice(0, 3) });
        break;
      }
      case 'xp': g.addXp(m.n | 0); Sound.ev && Sound.ev('entity.experience_orb.pickup', null, 0.1, 1); break;
      case 'chat': g.ui.message(m.sys ? m.text : `<${m.name}> ${m.text}`, m.sys ? '#FFFF55' : '#FFFFFF'); break;
      case 'mark': Marks.add(String(m.name).slice(0, 16), (m.pos || []).map((v) => v | 0)); g.ui.message(`${m.name} 标记了一个位置`, '#FFD24A'); break;
      case 'kicked': this.lost(m.reason || '房主请你离开了房间'); break;
      case 'closed': this.lost('房主关闭了房间'); break;
    }
  }
  // the host's entities, as mirrors: made, moved, removed
  onEntities(list) {
    const g = this.g, seen = new Set(), live = new Set(g.entities);
    for (const r of list) {
      if (!Array.isArray(r)) continue;
      const [id, type, x, y, z, yaw, d] = r;
      if (![x, y, z].every(Number.isFinite) || (type === 'player' && !(d && typeof d === 'object'))) continue;
      // (a dropped item as this game has it, or not at all: the mirror's stack was taken as sent, with no check -
      // an item of a newer version threw wherever it was drawn or read)
      const st = type === 'item' ? d && knownStack({ id: d.id, count: d.n || 1, dmg: 0 }, g, 'p2p item') : null;
      if (type === 'item' && !st) continue;
      seen.add(id);
      let e = this.mirrors.get(id);
      // a mirror no longer in the world (its tick threw 5 times running - tickEntity drops those -, or it finished
      // dying): made again. It was kept and moved, never drawn - a player seen once and then never again
      if (e && (e.dead || !live.has(e) || e.mirrorType !== type)) { if (e.mirrorType === type && e.deathTime > 0 && d && d.dt) continue; e.dead = true; e = null; }
      if (!e) {
        if (type === 'player') e = new NetPlayer(g, x, y, z, d.name);
        else if (type === 'item') { e = new ItemEntity(g, x, y, z, st, [0, 0, 0]); e.tick = netItemTick; e.pickup = 1e9; }
        else if (type === 'xp') { e = new ExperienceOrb(g, x, y, z, d.v || 1); e.tick = netItemTick; }
        else { try { e = createMob(g, type, x, y, z); } catch (err) { e = null; } if (!e) continue; }
        e.p2pMirror = true; e.p2pId = id; e.mirrorType = type; e.remote = true; e.alwaysTick = true; e.persistent = false;
        if (type==='armor_stand') {
          e.tick=function(){ netItemTick.call(this); this.yaw=this.netYaw; };
          e.interact=null;
        } else if (type !== 'item' && type !== 'xp') e.tick = netEntityTick;
        e.netPos = [x, y, z]; e.lerpN = 0; e.netYaw = e.yaw = e.bodyYaw = e.prevBodyYaw = yaw;
        // hitting a mirror hits the host's mob
        if (type !== 'item' && type !== 'xp') e.hurt = (dmg, src) => {
          const p = g.player;
          if (type === 'player') {
            // 2.3.0：客人打玩家（房主或其他客人）不再直接 return false，而是发给房主结算伤害
            if (!p || p.deathTime > 0 || p.creative || p.spectator) return false;
            if (!p2pPvpOn(g) || !p2pSurvivalMode(g)) return false;
          }
          const k = p ? [e.pos[0] - p.pos[0], e.pos[2] - p.pos[2]] : [0, 0];
          this.send({ t: 'hit', id, dmg, kb: k, from: p ? p.pos.slice(0, 3) : null });
          e.hurtTime = 10; return true;
        };
        g.entities.push(e); this.mirrors.set(id, e);
      }
      e.netPos = [x, y, z]; e.lerpN = 3; e.netYaw = yaw;
      if (type === 'player') { e.name = String(d.name || '?').slice(0, 32); e.look = p2pLook(d.look); e.heldId = p2pItem(d.held); e.hand = p2pStack(d.held, d.heldx); e.offhand = p2pStack(d.off, d.offx); e.armorItems = (Array.isArray(d.armor) ? d.armor : []).map((i, k) => p2pStack(i, Array.isArray(d.armx) ? d.armx[k] : null)); e.sneaking = d.sneak; if (d.swing && !(e.swingT > 0)) e.swingT = 6; e.netPitch = d.pitch; e.netHead = yaw; e.netSwim = d.swim; }
      else if (type==='armor_stand' && Array.isArray(d?.gear)) {
        e.small=!!d.small; e.arms=!!d.arms;
        e.gear=Array.from({length:6},(_,i)=>d.gear[i]?p2pStack(d.gear[i][0],d.gear[i][1]):null);
      }
      else if (d && type !== 'item' && type !== 'xp') {
        e.netHead = yaw + (d.h || 0); e.netPitch = d.p; e.limbSwing = d.ls; e.limbAmt = d.la; e.prevLimb = d.ls;
        if (d.baby) e.baby = true; e.sheared = !!d.sh; e.woolColor = d.wc; if (d.sz !== undefined) e.size = d.sz; if (d.fuse !== undefined) e.fuse = d.fuse;
        if (d.ht > (e.hurtTime || 0)) e.hurtTime = d.ht; if (d.dt && !e.deathTime) e.deathTime = 1; if (d.sw) e.swingT = d.sw; e.heldId = p2pItem(d.held); if (d.name) e.customName = d.name;
        if (Number.isFinite(d.boss)) e.bossProg = d.boss;
      } else if (type === 'item' && (!e.stack || e.stack.id !== st.id || e.stack.count !== st.count)) e.stack = st;
    }
    for (const [id, e] of this.mirrors) if (!seen.has(id)) { if (!(e.deathTime > 0)) e.dead = true; this.mirrors.delete(id); this.picks.delete(id); }
  }
  // this player, ten times a second
  sendState(final) {
    const g = this.g, p = g.player; if (!p) return;
    this.send({ t: 'state', pos: p.pos.map((v) => +v.toFixed(2)), yaw: +p.yaw.toFixed(3), pitch: +p.pitch.toFixed(3), sneak: !!p.sneaking, swing: p.swingT > 0, held: p.inv.held ? p.inv.held.id : null, heldx: p2pLooks(p.inv.held), off: p.inv.slots[40] ? p.inv.slots[40].id : null, offx: p2pLooks(p.inv.slots[40]),
      armor: p.inv.slots.slice(36, 40).map((s) => s && s.id), armx: p2pArmx(p.inv.slots.slice(36, 40)), mode: g.mode, dead: p.deathTime > 0, flying: !!p.flying, swim: !!p.swimming, look: Skins.mine(g) });
    if (final || g.tickCount % 200 === 0) this.send({ t: 'pstate', data: { pos: [...p.pos], yaw: p.yaw, pitch: p.pitch, health: p.health, food: p.food, sat: p.saturation, xp: p.xp, inv: p.inv.slots, sel: p.inv.sel, flying: p.flying, effects: [] } });
  }
  // the guest's own tick: the player and the mirrors; the host simulates the world
  tick() {
    const g = this.g, p = g.player;
    // (each part on its own: a throw in one skipped the rest of the tick - the dead mirrors stayed in the world, as
    // game.js's tick returns before its own clean-up for a guest)
    if (g.tickCount % 2 === 0) g.guard('p2p state', () => this.sendState());
    for (const e of g.entities) if (!e.dead) g.tickEntity(e);
    g.entities = g.entities.filter((e) => !e.dead);
    g.guard('particles', () => g.particles.tick());
    if (g.dim === 'overworld' && g.weather > 0.2 && g.tickCount % 2 === 0) g.guard('rain', () => g.rainParticles());
    // items and orbs within reach: asked for (the host gives them if they are still there); an item only with room for
    // it (vanilla: a full inventory leaves it on the ground - asked for anyway it came, went back, and came again)
    const fits = (st) => { const ms = maxStack(st.id); for (let i = 0; i < 36; i++) { const s = p.inv.slots[i]; if (!s || (sameKind(s, st) && s.count < ms && !ITEMS[s.id].durability)) return true; } return false; };
    for (const [id, e] of this.mirrors) {
      if (!(e instanceof ItemEntity || e instanceof ExperienceOrb) || e.dead || p.deathTime > 0 || g.mode === 'spectator') continue;
      if (Math.hypot(e.pos[0] - p.pos[0], e.pos[1] + 0.25 - (p.pos[1] + 0.9), e.pos[2] - p.pos[2]) > 1.6) continue;
      if (e instanceof ItemEntity && !(e.stack && ITEMS[e.stack.id] && fits(e.stack))) continue;
      const t = this.picks.get(id) || 0; if (performance.now() - t < 600) continue;
      this.picks.set(id, performance.now()); this.send({ t: 'pickup', id });
    }
    if (this.outBlocks.length && this.link) p2pSendList(this.link, 'b', this.outBlocks.splice(0));
    // block entities this player changed (a chest it put things in): to the host
    if (g.tickCount % 10 === 0) for (const [k, be] of g.blockEntities) {
      if (!beKey(k)) continue;
      const j = beJson(be);
      if (this.beSnap.get(k) !== j) { this.beSnap.set(k, j); let d = null; try { d = JSON.parse(j); } catch (e) { d = null; } if (d) this.send({ t: 'be', k, data: d }); }
    }
  }
  // a chunk the host's world changed: read from the host
  requestChunk(cx, cz) {
    return new Promise((res) => {
      const id = this.nextReq++;
      if (this.state === 'left') return res(null);
      const finish = rec => {
        clearTimeout(timer);
        this.reqs.delete(id);
        this.pieces?.delete(id);
        res(rec);
      };
      const timer = setTimeout(() => finish(null), 20000);
      this.reqs.set(id, finish);
      try { if (!this.send({ t: 'chunk', id, cx, cz })) finish(null); }
      catch (e) { finish(null); }
    });
  }
}

// ---- the game around them ----
(() => {
  // the guest's world lives in the host: its store reads go there, nothing of it is saved here
  const isP2P = (id) => typeof id === 'string' && id.startsWith('p2p~');
  const gw = DB.getWorld.bind(DB), pw = DB.putWorld.bind(DB), pc = DB.putChunks.bind(DB), gc = DB.getChunk.bind(DB), ck = DB.chunkKeys.bind(DB);
  // A read from a previous room may finish after joining a different one.
  const guestFor = id => game.p2pGuest?.meta?.id === id ? game.p2pGuest : null;
  DB.getWorld = id => isP2P(id) ? Promise.resolve(guestFor(id)?.meta) : gw(id);
  DB.putWorld = (w, ...args) => (isP2P(w && w.id) ? Promise.resolve() : pw(w, ...args));
  DB.putChunks = (id, list) => (isP2P(id) ? Promise.resolve() : pc(id, list));
  DB.chunkKeys = id => isP2P(id) ? Promise.resolve(new Set(guestFor(id)?.keys)) : ck(id);
  DB.getChunk = (id, cx, cz) => {
    if (!isP2P(id)) return gc(id, cx, cz);
    const guest = guestFor(id);
    return guest ? guest.requestChunk(cx, cz) : Promise.resolve(undefined);
  };
  // block changes: the host's go to the guests; the guest's to the host (unless they came from there)
  const sb = World.prototype.setBlock, sm = World.prototype.setMeta, swl = World.prototype.setWaterlogged;
  const relay = (w, x, y, z) => {
    const g = typeof game !== 'undefined' && game; if (!g || g.world !== w) return;
    const id = w.getBlock(x, y, z), meta = w.getMeta(x, y, z), wl = w.isWaterlogged(x, y, z) ? 1 : 0;
    if (g.p2pHost) g.p2pHost.onBlock(x, y, z, id, meta, wl);
    else if (g.p2pGuest && !p2pBlocks.applying && g.p2pGuest.state === 'joined') g.p2pGuest.outBlocks.push([x, y, z, id, meta, wl]);
  };
  World.prototype.setBlock = function (x, y, z, ...a) { const r = sb.call(this, x, y, z, ...a); if (r !== false) relay(this, x, y, z); return r; };
  World.prototype.setMeta = function (x, y, z, meta) { const before = this.getMeta(x, y, z); const r = sm.call(this, x, y, z, meta); if (before !== meta) relay(this, x, y, z); return r; };
  World.prototype.setWaterlogged = function (x, y, z, v) { const r = swl.call(this, x, y, z, v); relay(this, x, y, z); return r; };
  // a guest's dropped items land in the host's world (anyone may pick them up)
  const di = Game.prototype.dropItem;
  Game.prototype.dropItem = function (x, y, z, stack, vel) {
    if (this.p2pGuest && this.p2pGuest.state === 'joined' && stack && stack.count > 0) { this.p2pGuest.send({ t: 'drop', stack: { ...stack }, pos: [x, y, z], vel }); return null; }
    return di.call(this, x, y, z, stack, vel);
  };
  // the host's hostile mobs: each one's tick sees its nearest player as "the player" (who it chases, hits, and whose
  // distance keeps it from despawning)
  const te = Game.prototype.tickEntity;
  Game.prototype.tickEntity = function (e) {
    const H = this.p2pHost;
    if (!H || !H.peers.size || !(e instanceof Mob) || e instanceof GuestAvatar || !(e.T && e.T.hostile)) return te.call(this, e);
    let best = this.player, bd = e.distTo(this.player);
    for (const p of H.peers.values()) { const a = p.avatar; if (a && !a.dead && !a.deadGuest && !a.creative && !a.spectator) { const d = e.distTo(a); if (d < bd) { bd = d; best = a; } } }
    if (best === this.player) return te.call(this, e);
    const hp = this.player; this.player = best;
    try { return te.call(this, e); } finally { this.player = hp; }
  };
  // while a room is open nothing pauses the world (the others go on playing). For the tick the screen's pauses is an
  // own property false, put back as it was after: a screen whose pauses is a getter only (物品图鉴) can't be assigned -
  // the throw skipped the whole tick, so the host's world stood still for everyone while it was open (telemetry
  // 11-02/03: 94 devices, 21,464 times; iOS 'Attempted to assign to readonly property', 18)
  const tick = Game.prototype.tick;
  Game.prototype.tick = function () {
    const sc = this.ui && this.ui.screen, hold = sc && sc.pauses && (this.p2pHost || this.p2pGuest);
    const own = hold ? Object.getOwnPropertyDescriptor(sc, 'pauses') : null;
    if (hold) try { Object.defineProperty(sc, 'pauses', { value: false, writable: true, configurable: true }); } catch (e) { }
    try { tick.call(this); } finally { if (hold) try { if (own) Object.defineProperty(sc, 'pauses', own); else delete sc.pauses; } catch (e) { } }
    if (this.p2pHost && this.state === 'play') this.guard('p2p host', () => this.p2pHost.tick());
  };
  // chat: a guest's goes to the host; the host's (not commands) to the guests
  const rc = runCommand;
  runCommand = function (g, text) {
    if (g.p2pGuest) { if (text.startsWith('/')) { g.ui.message('本地房间里客人不能用命令', '#FF5555'); return; } g.ui.message(`<${g.p2pGuest.name}> ${text}`); g.p2pGuest.send({ t: 'chat', text }); return; }
    if (g.p2pHost && !text.startsWith('/')) { const n = (Account.loggedIn && Account.name) || '房主'; g.ui.message(`<${n}> ${text}`); g.p2pHost.toAll({ t: 'chat', name: n, text }); return; }
    return rc(g, text);
  };
  // markers in a local room go through the host
  const mp = Marks.place;
  Marks.place = function (g) {
    if (g.p2pGuest || g.p2pHost) {
      const t = g.target, pos = t ? [...t.pos] : g.player.pos.map(Math.floor), me = g.p2pGuest ? g.p2pGuest.name : (Account.loggedIn && Account.name) || '房主';
      if (g.p2pGuest) g.p2pGuest.send({ t: 'mark', pos }); else g.p2pHost.toAll({ t: 'mark', name: me, pos });
      Marks.add(me, pos, '#55FF55'); return;
    }
    return mp.call(this, g);
  };
  // other dimensions: guests stay in the overworld, and the host stays with them
  const cd = Game.prototype.changeDimension;
  Game.prototype.changeDimension = function (...a) {
    if (this.p2pGuest) { this.ui.pinMessage('本地房间里客人暂时不能去其他维度', 3000, '#FF8080'); return; }
    if (this.p2pHost && this.p2pHost.peers.size) { this.ui.pinMessage('房间里有朋友时不能去其他维度（先关掉本地房间）', 3000, '#FF8080'); return; }
    return cd.apply(this, a);
  };
  // leaving: the host closes the room, a guest leaves it (its inventory stays with the host's world)
  const q = Game.prototype.quitToTitle;
  Game.prototype.quitToTitle = async function () {
    if (this.p2pGuest) { const G = this.p2pGuest; G.leave(); this.p2pGuest = null; this.worldMeta = null; this.startTitle(); return; }
    if (this.p2pHost) this.p2pHost.close();
    return q.call(this);
  };
  // the other players' names over their heads, as on a server (vanilla's name tags: a fixed size, faint through walls,
  // dimmed while sneaking - net.js drawNames). A local room drew none: a friend behind a hill or a wall was nowhere to
  // be found ("玩家进入不会显示模型看不到名字", "房主看不到房间成员名字和实体", feedback 11-01 / 11-02)
  const den = Game.prototype.drawEntities;
  Game.prototype.drawEntities = function (a, env) {
    const r = den.call(this, a, env);
    if ((this.p2pHost || this.p2pGuest) && !this.net && !this.ui.hideHud && this.state === 'play') try { NetClient.prototype.drawNames.call({ g: this }, a); } catch (err) { this.reportError('name tags', err, true); }
    return r;
  };
  // a guest's own tick (the world is the host's): in game.js tick, where the server branch is
  // saving a guest's world does nothing here (the host keeps it)
  const sw = Game.prototype.saveWorld;
  Game.prototype.saveWorld = async function (quiet) { if (this.p2pGuest) { this.p2pGuest.sendState(true); return; } return sw.call(this, quiet); };
})();

// ================================== the screens ==================================
// 开本地房间: the warning, the device check, the invite code
class LocalRoomScreen extends FormScreen {
  constructor(game, parent) {
    super(game, '开本地房间', parent); this.pauses = false; this.titleY = 8; this.code = ''; this.busy = false; this.pub = true;
    const fps = game.fps || 0, mem = navigator.deviceMemory || 8;
    this.weak = (fps && fps < 30) || mem <= 2 || TouchDevice.kind === 'phone';
  }
  layout() {
    const u = this.game.ui, cx = u.w / 2;
    this.fields = {};
    this.addField('code', cx - 100, u.h - 82, 200, '邀请码（6–12 位英文字母或数字，朋友输入它来加入）', 12, (v) => v.replace(/[^A-Za-z0-9]/g, '').slice(0, 12));
    this.widgets = [
      // 1.7.8：服务器房间默认公开到大厅；关掉后只有知道邀请码的人能加入
      { x: cx - 20, y: 8, w: 98, h: 14, gold: this.pub !== false, label: () => (this.pub !== false ? '公开到大厅：开' : '公开到大厅：关'), tip: ['开：房间会出现在服务器的「多人游戏 → 服务器大厅」公开列表里，所有人都能看到并进入', '关：只有知道邀请码的人能加入（输入邀请码照样能进）'], onClick: () => { this.pub = this.pub === false ? true : false; this.layout(); } },
      { x: cx + 78, y: 8, w: 78, h: 14, label: '联机服务器', gold: !!(window.PeerServerConfig && PeerServerConfig.get()), tip: ['当前：' + (window.PeerServerConfig ? PeerServerConfig.label() : '官方') + '（点这里改）'], onClick: () => window.openPeerServerSettings && window.openPeerServerSettings(this.game, this) },
      { x: cx - 100, y: u.h - 54, w: 98, h: 20, gold: true, label: () => (this.busy ? '正在开房间…' : '我知道了，开房间'), enabled: !this.busy, onClick: () => this.submit() },
      { x: cx + 2, y: u.h - 54, w: 98, h: 20, label: '随机邀请码', onClick: () => { const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; let s = ''; for (let i = 0; i < 8; i++) s += A[(Math.random() * A.length) | 0]; this.code = s; this.layout(); } },
      { x: cx - 100, y: u.h - 28, w: 200, h: 20, label: '返回', onClick: () => this.back() },
    ];
    this.focus('code');
  }
  async submit() {
    const g = this.game;
    if (!/^[A-Za-z0-9]{6,12}$/.test(this.code)) { this.say('邀请码要 6–12 位英文字母或数字', true); return; }
    if (typeof Peer === 'undefined') { this.say('联机组件没有加载：请用最新下载的 OpusMC', true); return; }
    this.busy = true; this.say('正在开房间…'); this.layout();
    const h = new LocalHost(g, this.code);
    h.pub = this.pub !== false; h.mode = g.mode === 'creative' || g.mode === 'adventure' || g.mode === 'spectator' ? g.mode : 'survival';
    try {
      await h.open(); g.p2pHost = h;
      presenceNow();
      try { window.LanRooms && LanRooms.announce(g, h); } catch (e) { }
      g.ui.hideInput(); g.ui.close();
      g.ui.message(h._srvMode
        ? `房间已开好：邀请码 ${this.code}${h.public !== false ? '，已公开在服务器大厅（标题 → 多人游戏 → 服务器大厅可见）' : '（仅邀请码可加入）'}`
        : `本地房间已经开好：邀请码 ${this.code}（同一 Wi‑Fi 的朋友在「多人游戏」里会自动看到；暂停 → 本地房间 可以复制邀请）`, '#55FF55');
      Telemetry.count && Telemetry.count('p2p_host');
    }
    catch (e) { this.busy = false; this.say(e.message, true); this.layout(); }
  }
  drawExtra(ui) {
    const c = ui.ctx, cx = ui.w / 2, w = Math.min(340, ui.w - 16), x = Math.floor(cx - w / 2);
    drawCard(c, x, 22, w, 92, true);
    const lines = [['本地房间会用你的设备运行整个世界：', '#FFD24A'], ['手机 / 电脑会更耗电、发热，人多时可能卡顿；你的网络不好时，其他人也会卡；', '#FFFFFF'],
      ['你关掉游戏、切到后台或者断网，房间里所有人都会被断开。', '#FF8080'], ['建议：用电脑 + 有线或稳定的 Wi-Fi。本地房间最多 4 人（含你）。', '#A0A0A0'],
      ['朋友在时你不能去下界 / 末地；朋友的背包会保存在你的存档里。', '#A0A0A0']];
    let y = 28;
    for (const [t, col] of lines) { let s = t; while (s.length) { let n = s.length; while (n > 1 && Font.width(s.slice(0, n)) > w - 12) n--; Font.draw(c, s.slice(0, n), x + 6, y, col); s = s.slice(n); y += 10; } }
    if (this.weak) Font.center(c, fitText(TouchDevice.kind === 'phone' ? '在手机上开房间不太推荐：发热和后台断开都很常见' : '你的设备现在帧率偏低，不太推荐开本地房间', ui.w - 8), cx, 118, '#FF8080');
    this.drawFields(ui);
  }
}
function lanAddress() {
  try {
    if (!window.OPUSMC_ANDROID) return '';
    // 本 APK 的壳注入的是 NativeBridge（getLanIp / getPort），旧壳才是 AndroidBridge.lanInfo()
    const B = window.AndroidBridge || window.NativeBridge;
    if (!B) return '';
    const j = typeof B.lanInfo === 'function' ? JSON.parse(B.lanInfo() || '{}')
      : { running: true, ip: typeof B.getLanIp === 'function' ? String(B.getLanIp() || '') : '', port: typeof B.getPort === 'function' ? Number(B.getPort()) || 0 : 0 };
    if (!j || !j.running || !j.ip || j.ip === '127.0.0.1') return '';
    return 'ws://' + j.ip + ':' + j.port;
  } catch (e) { return ''; }
}
// 本地房间 (pause menu, hosting): the code, who is in, sending someone away, closing the room
class LocalRoomStatusScreen extends MenuScreen {
  constructor(game, parent) { super(game, '本地房间'); this.parent = parent; this.pauses = false; this.titleY = 10; this.note = ''; }
  get H() { return this.game.p2pHost; }
  layout() {
    const u = this.game.ui, cx = u.w / 2, H = this.H;
    this.widgets = [];
    if (H) {
      [...H.peers.values()].filter((p) => p.joined).forEach((p, i) => this.widgets.push({ x: cx + 80, y: 80 + i * 22, w: 60, h: 18, label: '请离开', onClick: () => { H.kick(p.id); setTimeout(() => this.layout(), 400); } }));
      const lan = lanAddress();
      this.widgets.push(
        { x: cx - 152, y: 30, w: 72, h: 20, gold: true, label: '复制邀请', onClick: async () => { this.note = (await copyText(`来我的 OpusMC 本地房间玩：标题的「多人游戏」里应该会自动看到；没有的话选「直接连接」输入邀请码 ${H.code}` + (lan ? `；局域网配对地址 ${lan}` : ''))) ? '已复制，发给朋友吧' : '复制失败：邀请码 ' + H.code; } },
        { x: cx - 78, y: 30, w: 72, h: 20, label: '邀请码', onClick: async () => { this.note = (await copyText(H.code)) ? '邀请码已复制' : '复制失败'; } },
        { x: cx - 4, y: 30, w: 82, h: 20, label: '局域网地址', enabled: !!lan, tip: lan ? ['房主和客人都在同一 Wi‑Fi：把 ' + lan + ' 填到「联机服务器」'] : ['APK 版内置局域网配对服务；网页版没有这个按钮'], onClick: async () => { this.note = lan ? ((await copyText(lan)) ? '局域网地址已复制：' + lan : lan) : ''; } },
        { x: cx + 80, y: 30, w: 72, h: 20, label: '关闭房间', onClick: () => { H.close(); this.game.ui.message('本地房间已关闭', '#AAAAAA'); this.game.ui.open(this.parent); } },
      );
    }
    this.widgets.push({ x: cx - 100, y: u.h - 28, w: 200, h: 20, label: '完成', onClick: () => this.game.ui.open(this.parent) });
  }
  drawExtra(ui) {
    const c = ui.ctx, cx = ui.w / 2, H = this.H;
    if (!H) { Font.center(c, '没有开本地房间', cx, 50, '#A0A0A0'); return; }
    const ps = [...H.peers.values()].filter((p) => p.joined);
    Font.draw(c, `邀请码 ${H.code}　·　${ps.length + 1} / ${P2P_MAX} 人`, cx - 152, 56, '#FFFF55');
    const lan = lanAddress();
    if (lan) Font.draw(c, fitText('局域网配对：' + lan + '（朋友填到「联机服务器」）', 290), cx - 152, 68, '#80FF80');
    const rows = [{ name: ((Account.loggedIn && Account.name) || '你') + '（房主）' }, ...ps];
    rows.forEach((p, i) => { const y = 80 + i * 22; c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(cx - 152, y, 290, 18); Font.draw(c, p.name, cx - 148, y + 5, '#FFFFFF'); });
    if (!ps.length) Font.draw(c, '还没有人进来：同一 Wi‑Fi 的朋友会在「多人游戏」里自动看到，也可以选「直接连接」输入邀请码', cx - 152, 80 + 26, '#A0A0A0');
    if (this.note) Font.center(c, this.note, cx, ui.h - 40, '#80FF80');
  }
  onEsc() { this.game.ui.open(this.parent); }
}
(() => {
  // the pause menu: open a local room (single player), or see it (hosting)
  const lay = PauseScreen.prototype.layout;
  PauseScreen.prototype.layout = function () {
    lay.call(this);
    const g = this.game;
    if (g.net || g.p2pGuest) return;
    const b = this.widgets.find((w) => typeof w.label === 'function' && String(w.label()).startsWith('模式：'));
    if (!b) return;
    // 联机入口关闭：不显示开房间
  };
  // joining by code: a local room when one is open under it, else a room on the service
  const sub = MultiplayerScreen.prototype.submit;
  MultiplayerScreen.prototype.submit = async function () {
    const code = String(this.code || '').replace(/[^A-Za-z0-9]/g, '');
    if (code.length >= 6 && RoomService.base()) {
      try { const r = await RoomService.api('/api/p2p/has?code=' + encodeURIComponent(code)); if (r.has) return joinLocalRoom(this.game, code, this); } catch (e) { }
    }
    return sub.call(this);
  };
  // (local room codes may be longer than the service's)
  const lay2 = MultiplayerScreen.prototype.layout;
  MultiplayerScreen.prototype.layout = function () { lay2.call(this); if (this.fields.code) this.fields.code.max = 12; if (this.fields.code) this.fields.code.filter = (v) => v.replace(/[^A-Za-z0-9]/g, '').slice(0, 12); };
})();
async function joinLocalRoom(g, code, parent) {
  const name = (Account.loggedIn && Account.name) || nameOnly(g.settings.netName || '') || ('Steve' + Math.floor(Math.random() * 900 + 100));
  g.ui.hideInput();
  g.ui.open(new LoadingScreen(g, '正在连接本地房间 ' + code + '…'));
  const G = new LocalGuest(g, code, name);
  try { await G.join(); }
  catch (e) { g.ui.open(new ConfirmScreen(g, '没能进入本地房间', e.message, '返回', () => g.ui.open(parent || new TitleScreen(g)))); }
}
