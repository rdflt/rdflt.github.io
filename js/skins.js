'use strict';
// ---------------------------------------------------------------------------
// Skins (game/ACCOUNT_PLAN.md「皮肤系统」): preset skins (skins_data.js, loaded when needed) and a premium player's
// skin looked up by name (the room service asks Mojang: skin and arm model, never their cape). Classic (4 px) or slim
// (3 px) arms, the second layer, old 64 x 32 skins turned into 64 x 64 like vanilla; the first-person arm uses the
// skin too. In a room the web players tell each other what they wear (a 'look' message the room service passes on).
// Presets are free; a premium player's skin needs 三连 (Account.has('skin')); keeping a choice needs an account.
// ---------------------------------------------------------------------------
const Skins = (() => {
  const canv = new Map();   // id -> 64 x 64 canvas
  const loading = new Map();
  let presetsP = null;
  function presets() {
    if (self.SKIN_PRESETS) return Promise.resolve(self.SKIN_PRESETS);
    if (!presetsP) presetsP = new Promise((res) => { const s = document.createElement('script'); s.src = 'js/skins_data.js'; s.onload = () => res(self.SKIN_PRESETS || []); s.onerror = () => res([]); document.head.appendChild(s); });
    return presetsP;
  }
  // ---- 自己添加的皮肤（离线版）：存在 localStorage 里，编号 'l:<id>' ----
  const LKEY = 'mcjs-localskins';
  function locals() { try { return JSON.parse(localStorage.getItem(LKEY) || '{}') || {}; } catch (e) { return {}; } }
  // 存失败要如实返回原因：localStorage 满了（QuotaExceededError）时如果静默吞掉，
  // 玩家会看到「已添加并穿上」但皮肤根本没存上，重进游戏就没了。
  function saveLocals(o) {
    try { localStorage.setItem(LKEY, JSON.stringify(o)); return { ok: true }; }
    catch (e) {
      const quota = !!(e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' || e.code === 22 || e.code === 1014));
      return { ok: false, quota: quota, error: String((e && e.message) || e) };
    }
  }
  function addLocal(name, png) {
    const o = locals(); let id = 'u' + Date.now().toString(36);
    o[id] = { name: String(name || '我的皮肤').slice(0, 20), png, at: Date.now() };
    const r = saveLocals(o);
    if (!r.ok) { delete o[id]; return { id: null, ok: false, quota: r.quota, error: r.error }; }
    canv.delete('l:' + id);
    return { id: id, ok: true };
  }
  function removeLocal(id) { const o = locals(); delete o[id]; saveLocals(o); canv.delete('l:' + id); canv.delete('p:' + id); }
  // 皮肤图是否合规：标准皮肤是 64×64 或 64×32；高清皮肤是正方形且边长是 64 的整数倍（128/256/512/1024）。
  // 其它比例（例如 100×50、64×48）画出来一定是错位的，必须在存之前就拒绝并给出能看懂的提示。
  function checkSkinSize(w, h) {
    if (!(w > 0 && h > 0)) return { ok: false, msg: '读不出这张图片的尺寸（要 PNG 或 JPG）' };
    if (w === 64 && h === 64) return { ok: true, kind: '64x64' };
    if (w === 64 && h === 32) return { ok: true, kind: '64x32' };
    // 高清皮肤：正方形，且边长是 64 的 2 的幂次倍（128 / 256 / 512 / 1024）。
    // 不能只判 w % 64 === 0：192×192 会通过，但它是 3 倍而非 2 的幂次倍，
    // 缩放时会出现半像素采样，画出来是糊的。
    if (w === h && w > 64 && (w & (w - 1)) === 0 && w % 64 === 0) return { ok: true, kind: 'hd' };
    if (w === 32 && h === 32) return { ok: true, kind: '32x32' };
    if (w < 64 && h === w) return { ok: false, msg: '这张图太小了：皮肤图要 64×64（或 64×32 的老格式）' };
    return { ok: false, msg: '这张图的尺寸是 ' + w + '×' + h + '，不是皮肤图。皮肤图要 64×64、64×32，或边长是 64 倍数的正方形（128 / 256 / 512 / 1024）' };
  }
  // 把任意合规的皮肤图重采样成 64×64 的 data URL。
  // 原来直接把原图的 data URL 存进 localStorage：一张 1024×1024 的 PNG 可达 1.4MB+，
  // localStorage 配额（通常 5MB）会被撑爆，之后所有写入（存档、设置、其它皮肤）全部失败。
  function toStoredPng(img) {
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64;
    const x = cv.getContext('2d'); x.imageSmoothingEnabled = false;
    x.drawImage(img, 0, 0, img.width, img.height, 0, 0, 64, 64);
    return cv.toDataURL('image/png');
  }
  // an image -> a 64 x 64 skin canvas (vanilla SkinTextureDownloader.processLegacySkin for 64 x 32 ones)
  function normalize(img) {
    const cv = document.createElement('canvas'); cv.width = 64; cv.height = 64;
    const x = cv.getContext('2d'); x.imageSmoothingEnabled = false;
    // (自己选的高清皮肤 128 x 128：缩到 64，否则只画出左上角一块)
    if (img.width > 64) x.drawImage(img, 0, 0, img.width, img.height, 0, 0, 64, Math.round(64 * img.height / img.width));
    else x.drawImage(img, 0, 0);
    if (img.height === 32) {
      const copy = (sx, sy, dx, dy, w, h) => { const d = x.getImageData(sx, sy, w, h), o = x.createImageData(w, h); for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) for (let k = 0; k < 4; k++) o.data[(j * w + i) * 4 + k] = d.data[(j * w + (w - 1 - i)) * 4 + k]; x.putImageData(o, sx + dx, sy + dy); };
      copy(4, 16, 16, 32, 4, 4); copy(8, 16, 16, 32, 4, 4); copy(0, 20, 24, 32, 4, 12); copy(4, 20, 16, 32, 4, 12); copy(8, 20, 8, 32, 4, 12); copy(12, 20, 16, 32, 4, 12);
      copy(44, 16, -8, 32, 4, 4); copy(48, 16, -8, 32, 4, 4); copy(40, 20, 0, 32, 4, 12); copy(44, 20, -8, 32, 4, 12); copy(48, 20, -16, 32, 4, 12); copy(52, 20, -8, 32, 4, 12);
    }
    // the base layer has no see-through pixels; a hat drawn fully opaque (old skins) is no hat at all
    const d = x.getImageData(0, 0, 64, 64), p = d.data, A = (i, j) => p[(j * 64 + i) * 4 + 3];
    const opaque = (x0, y0, x1, y1) => { for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) p[(j * 64 + i) * 4 + 3] = 255; };
    opaque(0, 0, 32, 16); opaque(0, 16, 64, 32); opaque(16, 48, 48, 64);
    let full = true; for (let j = 0; j < 16 && full; j++) for (let i = 32; i < 64; i++) if (A(i, j) < 128) { full = false; break; }
    if (full) for (let j = 0; j < 16; j++) for (let i = 32; i < 64; i++) p[(j * 64 + i) * 4 + 3] = 0;
    x.putImageData(d, 0, 0);
    return cv;
  }
  const loadImg = (src) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('皮肤图片读不出来')); im.src = src; });
  // a skin's canvas: 'p:<preset id>' or 'm:<premium name>' (loaded once, then from memory)
  function load(id) {
    if (canv.has(id)) return Promise.resolve(canv.get(id));
    if (loading.has(id)) return loading.get(id);
    const p = (async () => {
      let src, slim = false;
      if (id.startsWith('p:')) { const s = (await presets()).find((q) => q.id === id.slice(2)); if (!s) throw new Error('没有这个皮肤'); src = s.png; slim = s.slim; }
      else if (id.startsWith('l:')) { const o = locals()[id.slice(2)]; if (!o) throw new Error('没有这个自定义皮肤'); src = o.png; slim = !!o.slim; }
      else if (id.startsWith('m:')) {
        let v = null; try { v = JSON.parse(localStorage.getItem('mcjs-skin-' + id.slice(2).toLowerCase()) || 'null'); } catch (e) { }
        if (!v || Date.now() - v.at > 86400e3) { v = await RoomService.api('/api/skin?name=' + encodeURIComponent(id.slice(2))); v.at = Date.now(); try { localStorage.setItem('mcjs-skin-' + id.slice(2).toLowerCase(), JSON.stringify(v)); } catch (e) { } }
        src = 'data:image/png;base64,' + v.png; slim = v.slim;
      } else throw new Error('皮肤编号不对');
      const cv = normalize(await loadImg(src)); cv.slim = slim;
      canv.set(id, cv);
      return cv;
    })();
    loading.set(id, p);
    p.catch(() => loading.delete(id));
    return p;
  }
  // a look ({skin: id, slim, cape}) -> what to draw; skins still loading show Steve meanwhile
  const keyOf = (id) => 'skin_' + id.replace(/[^A-Za-z0-9_:]/g, '_');
  function tex(r, id) {
    if (!id) return 'steve';
    const k = keyOf(id);
    if (r.entityTex[k]) return k;
    const cv = canv.get(id);
    if (cv) { r.entityTex[k] = r.tex2D(cv, false); return k; }
    load(id).catch(() => { });
    return 'steve';
  }
  // this player's look: the preview being chosen, else the account's (a premium skin only once 三连 is done)
  // 没登录时用本机保存的外观：自己画的披风、离线选的皮肤都能在重启后还在
  let preview = null;
  const LOOKKEY = 'mcjs-look';
  function localLook() {
    try { const v = JSON.parse(localStorage.getItem(LOOKKEY) || 'null'); return v && typeof v === 'object' ? v : null; } catch (e) { return null; }
  }
  function saveLocalLook(l) {
    try { const v = { skin: l.skin || null, slim: !!l.slim, cape: l.cape || null, hat: l.hat || null, pet: l.pet || null, pre: l.pre || null }; localStorage.setItem(LOOKKEY, JSON.stringify(v)); return true; }
    catch (e) { return false; }
  }
  function currentLook() {
    if (preview) return preview;
    const a = (Account.data && Account.data.skin) || null, l = localLook();
    // 账号里披风还是空的，但本机画过并穿过：自定义披风优先，离线保存不被账号空字段覆盖
    if (a && l && l.cape === 'custom' && !a.cape) return { ...a, cape: 'custom' };
    return a || l || null;
  }
  function lookOf(g, e) {
    if (e === g.player) {
      const s = currentLook();
      if (!s) return null;
      if (s.skin && s.skin.startsWith('m:') && !Account.has('skin')) return { skin: null, slim: false, cape: s.cape };
      return s;
    }
    return e.look || null;
  }
  function initModels(r) {
    if (r.models.steve_slim) return;
    const P = (parts) => { for (const p of parts) p.mesh = r.makeModelPart(p.boxes, 64, 64); return { parts }; };
    // slim arms (vanilla PlayerModel slim: 3 px wide, the pivot in the same place)
    r.models.steve_slim = P(r.models.steve.parts.map((p) => {
      if (p.name === 'rarm') return { name: 'rarm', pivot: [5.5, 22, 0], boxes: [[40, 16, -1.5, -10, -2, 3, 12, 4], [40, 32, -1.5, -10, -2, 3, 12, 4, 0.25]] };
      if (p.name === 'larm') return { name: 'larm', pivot: [-5.5, 22, 0], boxes: [[32, 48, -1.5, -10, -2, 3, 12, 4], [48, 48, -1.5, -10, -2, 3, 12, 4, 0.25]] };
      return { name: p.name, pivot: p.pivot, boxes: p.boxes, rotX: p.rotX, rotY: p.rotY, parent: p.parent };
    }));
    r.models.arm_slim = P([{ name: 'arm', pivot: [0, 0, 0], boxes: [[40, 16, -1.5, -10, -2, 3, 12, 4], [40, 32, -1.5, -10, -2, 3, 12, 4, 0.25]] }]);
    r.models.arm_left_slim = P([{ name: 'arm', pivot: [0, 0, 0], boxes: [[32, 48, -1.5, -10, -2, 3, 12, 4], [48, 48, -1.5, -10, -2, 3, 12, 4, 0.25]] }]);
  }
  const api = {
    presets, load, normalize,
    locals, addLocal, removeLocal,
    checkSkinSize, toStoredPng,
    modelOf(g, e) { const l = lookOf(g, e); if (l && l.slim) { initModels(g.renderer); return 'steve_slim'; } return 'steve'; },
    texOf(g, e) { const l = lookOf(g, e); return tex(g.renderer, l && l.skin); },
    armOf(g, left) { const l = lookOf(g, g.player); if (l && l.slim) { initModels(g.renderer); return left ? 'arm_left_slim' : 'arm_slim'; } return left ? 'arm_left' : 'arm'; },
    setPreview(l) { preview = l; },
    preview() { return preview; },
    currentLook, localLook, saveLocalLook,
    // what this player wears, for the others in a room (and the decorations it owns: cosmetics.js)
    mine(g) { const l = lookOf(g, g.player) || {}; return { skin: l.skin || null, slim: !!l.slim, cape: Capes.of(g, g.player), ...(typeof Cosmetics !== 'undefined' ? Cosmetics.mine(g) : {}) }; },
  };
  return api;
})();

// ---- in a room: tell the others what this player wears, and take theirs ----
(() => {
  // (hat, pet, pre: the decorations' names, cosmetics.js - the room service checked they are owned)
  const word = (v) => !v || /^[a-z]{3,16}$/.test(String(v));
  const ok = (l) => l && typeof l === 'object' && (l.skin === null || /^(p:[a-z_]{3,20}|m:[A-Za-z0-9_]{3,16}|l:[a-z0-9]{3,20})$/.test(l.skin || '')) && (!l.cape || Capes.info(l.cape)) && word(l.hat) && word(l.pet) && word(l.pre);
  const om = NetClient.prototype.onMessage;
  NetClient.prototype.onMessage = function (m) {
    if (m && m.t === 'look') {
      if (!ok(m.look)) return;
      (this.looks || (this.looks = new Map())).set(String(m.name), { skin: m.look.skin || null, slim: !!m.look.slim, cape: m.look.cape || null, hat: m.look.hat || null, pet: m.look.pet || null, pre: m.look.pre || null });
      for (const e of this.g.entities) if (e.type === 'player' && e.name === m.name) e.look = this.looks.get(m.name);
      return;
    }
    const r = om.call(this, m);
    if (m && m.t === 'room') this.sendLook();
    return r;
  };
  NetClient.prototype.sendLook = function () { try { this.send({ t: 'look', look: Skins.mine(this.g) }); } catch (e) { } };
  // a player who appears gets the look already known for its name
  const dm = Game.prototype.drawMob;
  Game.prototype.drawMob = function (e, ip, a, env, l) {
    if (e.type === 'player' && e !== this.player && !e.look && this.net && this.net.looks) e.look = this.net.looks.get(e.name) || null;
    return dm.call(this, e, ip, a, env, l);
  };
})();

// ---- 皮肤和装饰: a turning 3D preview, the skins, the capes, the hats, pets and name prefixes (cosmetics.js);
// locked ones say how to get them ----
class WardrobeScreen extends FormScreen {
  constructor(game, parent) {
    super(game, '皮肤和装饰', parent); this.titleY = 8;
    const s = Skins.currentLook() || {};
    this.look = { skin: s.skin || null, slim: !!s.slim, cape: s.cape || null, hat: s.hat || null, pet: s.pet || null, pre: s.pre || null };
    this.tab = 'skin'; this.page = 0; this.mojang = s.skin && s.skin.startsWith('m:') ? s.skin.slice(2) : ''; this.list = [];
    this.yaw = 0.5; this.drag = null; this.busy = false;
    Skins.presets().then((l) => { this.list = l; for (const p of l) Skins.load('p:' + p.id).catch(() => { }); if (this.game.ui.screen === this) this.layout(); });
    Account.loadGate();
  }
  get dirty() {
    const s = Skins.currentLook() || {};
    return (s.skin || null) !== this.look.skin || !!s.slim !== this.look.slim || ['cape', 'hat', 'pet', 'pre'].some((k) => (s[k] || null) !== (this.look[k] || null));
  }
  // a sign-in reward not owned yet: to the sign-in card (checkin.js), else a line saying how
  toCheckin(id) {
    if (this.giftOf(id) && typeof NewsBoard !== 'undefined') { NewsBoard.open(this.game, this, false); return; }
    const inf = typeof Cosmetics !== 'undefined' && Cosmetics.info(id);
    if (inf && inf.go === 'mods' && typeof openModsScreen === 'function') { openModsScreen(this.game, this); return; }
    if (inf && inf.how) { this.say(inf.how[0]); return; }
    if (typeof CheckinScreen !== 'undefined' && typeof Checkin !== 'undefined' && Checkin.shown()) this.game.ui.open(new CheckinScreen(this.game, this));
    else this.say('签到活动奖励：活动期间每天登录签到，累计签到就能领');
  }
  // how a locked sign-in reward is got: its day in the event's rewards as last read (checkin.js keeps it, also
  // across reloads; the server may change the order, so never hardcoded), else just that it's a reward
  // an announcement's gift (news.js): the published announcement that gives it
  giftOf(id) { return !!id && typeof NewsBoard !== 'undefined' && (NewsBoard.list || []).some((x) => x.gift === id && !x.draft); }
  evHow(id) {
    if (this.giftOf(id)) return ['公告里的礼物', '点一下去领取'];
    // (one given some other way - cosmetics.js LIST: how)
    const inf = typeof Cosmetics !== 'undefined' && Cosmetics.info(id);
    if (inf && inf.how) return inf.how;
    const st = typeof Checkin !== 'undefined' && Checkin.st, R = st && st.event && Array.isArray(st.event.rewards) ? st.event.rewards : [];
    const i = R.indexOf(id);
    return [i >= 0 ? '签到第 ' + (i + 1) + ' 天' : '签到活动奖励', ...(typeof Checkin !== 'undefined' && Checkin.shown() ? ['点一下去签到'] : [])];
  }
  pv() { const u = this.game.ui; return { x: Math.max(8, Math.floor(u.w / 2 - 190)), y: 26, w: 110, h: 170 }; }
  layout() {
    const u = this.game.ui, g = this.game, P = this.pv(), x0 = P.x + P.w + 10, W = Math.min(270, u.w - x0 - 8);
    this.fields = {}; this.widgets = [];
    const TABS = [['skin', '皮肤'], ['cape', '披风'], ['hat', '帽子'], ['pet', '宠物'], ['pre', '前缀']], tw = W / TABS.length;
    TABS.forEach(([k, cn], i) => this.widgets.push({ x: Math.round(x0 + i * tw), y: 24, w: Math.round(x0 + (i + 1) * tw) - Math.round(x0 + i * tw) - 2, h: 18, label: cn,
      color: this.tab === k ? '#FFFF55' : undefined, onClick: () => { this.tab = k; this.page = 0; this.layout(); } }));
    const cell = 30, cols = Math.max(3, Math.floor(W / cell)), y0 = 48;
    if (this.tab === 'skin') {
      const loc = Skins.locals();
      const items = [{ id: null, sid: null, name: '默认（史蒂夫）' },
        ...this.list.filter((p) => p.own).map((p) => ({ id: p.id, sid: 'p:' + p.id, name: p.name, slim: !!p.slim })),
        ...Object.keys(loc).map((k) => ({ id: 'l:' + k, sid: 'l:' + k, name: loc[k].name || '我的皮肤', slim: !!loc[k].slim, local: true }))];
      items.forEach((p, i) => {
        const cx = x0 + (i % cols) * cell, cy = y0 + Math.floor(i / cols) * (cell + 2);
        this.widgets.push({ x: cx, y: cy, w: cell - 2, h: cell - 2, label: '', skinIcon: p.sid, sel: (p.sid || null) === this.look.skin, tip: [p.name + (p.sid ? (p.slim ? '（纤细）' : '（经典）') : '')],
          onClick: () => {
          const wasYsm = this.skinModOn();
          this.setSkinMod(false, true, false);
          this.look.skin = p.sid || null; this.look.slim = !!p.slim;
          if (wasYsm) this.say('已切回 OpusMC 皮肤，内置皮肤mod已停用');
          this.layout();
        } });
      });
      const yy = y0 + Math.ceil(items.length / cols) * (cell + 2) + 6;
      this.widgets.push({ x: x0, y: yy, w: W, h: 18, label: () => '手臂：' + (this.look.slim ? '纤细（3 像素，Alex）' : '经典（4 像素，Steve）'), onClick: () => { this.look.slim = !this.look.slim; this.layout(); } });
      // 离线版：从本机选一张皮肤图（64x64 或 64x32，高清 128x128 也行），存在本机浏览器里
      const curLocal = this.look.skin && this.look.skin.startsWith('l:') ? this.look.skin.slice(2) : null;
      this.widgets.push({ x: x0, y: yy + 22, w: curLocal ? W - 56 : W, h: 18, label: '＋ 添加自己的皮肤（选一张 PNG / JPG）', onClick: () => this.pickSkin() });
      if (curLocal) this.widgets.push({ x: x0 + W - 52, y: yy + 22, w: 52, h: 18, label: '删除', color: '#FF8080', onClick: () => { Skins.removeLocal(curLocal); this.look.skin = null; this.say('已删除这张皮肤'); this.layout(); } });
      if (Account.has('skin')) {
        this.addField('mojang', x0, yy + 56, W - 54, '正版玩家的皮肤（输入玩家名）', 16, nameOnly);
        this.widgets.push({ x: x0 + W - 50, y: yy + 56, w: 50, h: 20, label: () => (this.busy ? '…' : '使用'), enabled: !this.busy, onClick: () => this.useMojang() });
      } else this.widgets.push({ x: x0, y: yy + 48, w: W, h: 20, gold: true, label: '三连解锁：用正版玩家的皮肤', onClick: () => g.ui.open(new UnlockScreen(g, this)) });
    } else if (this.tab === 'cape') {
      const items = [{ id: null, name: '不穿披风' }, ...Capes.list.filter((c) => !c.admin || Capes.unlocked(c.id))];
      items.forEach((c, i) => {
        const cx = x0 + (i % cols) * cell, cy = y0 + Math.floor(i / cols) * (cell + 12);
        const locked = c.id && !Capes.unlocked(c.id);
        // (the sign-in event's capes: owned once signed for, not unlocked by 三连 / following)
        const how = c.ev ? this.evHow('cape:' + c.id) : [c.anim ? '关注 UP 主解锁' : '给视频三连解锁', '点一下去解锁'];
        this.widgets.push({ x: cx, y: cy, w: cell - 2, h: cell + 8, label: '', capeIcon: c.id, locked, sel: c.id === this.look.cape,
          tip: [c.name + (c.anim ? '（动态）' : '') + (c.custom ? '：在下面画' : ''), ...(locked ? how : [])],
          onClick: () => { if (locked && c.ev) this.toCheckin('cape:' + c.id); else if (locked) g.ui.open(new UnlockScreen(g, this, c.anim ? '关注 UP 主就能穿上动态披风' : '给视频三连就能穿上静态披风')); else { this.look.cape = c.id; this.layout(); } } });
      });
      const paintY = y0 + Math.ceil(items.length / cols) * (cell + 12) + 4;
      this.widgets.push({ x: x0, y: paintY, w: W, h: 20, label: '画自己的披风（10 × 16 像素）', gold: true,
        onClick: () => { if (typeof CapePaintScreen === 'function') g.ui.open(new CapePaintScreen(g, this, this.look)); else this.say('这个版本没有画笔界面', true); } });
    } else {
      // hats, pets, name prefixes (cosmetics.js): 'none' first, then each with its icon; all sign-in rewards for now
      const k = this.tab, C = typeof Cosmetics !== 'undefined' ? Cosmetics : null;
      const items = [{ id: null, name: { hat: '不戴帽子', pet: '不带宠物', pre: '不用前缀' }[k] }, ...(C ? C.LIST.filter((d) => d.kind === k) : [])];
      items.forEach((d, i) => {
        const cx = x0 + (i % cols) * cell, cy = y0 + Math.floor(i / cols) * (cell + 2);
        const v = d.id ? d.id.split(':')[1] : null, locked = !!d.id && !C.has(d.id);
        this.widgets.push({ x: cx, y: cy, w: cell - 2, h: cell - 2, label: '', cosIcon: d.id, locked, sel: v === (this.look[k] || null),
          tip: [d.name, ...(locked ? this.evHow(d.id) : [])],
          onClick: () => { if (locked) this.toCheckin(d.id); else { this.look[k] = v; this.layout(); } } });
      });
    }
    this.widgets.push(
      { x: P.x, y: u.h - 28, w: 110, h: 20, label: () => (this.busy ? '正在保存…' : this.dirty ? '保存' : '已保存'), gold: this.dirty, enabled: !this.busy && this.dirty, onClick: () => this.saveLook() },
      { x: P.x + 116, y: u.h - 28, w: 110, h: 20, label: '返回', onClick: () => this.back() },
      // 最后一格：内置 Yes Steve Model 的总开关。它只控制这套皮肤模组是否接管玩家模型，
      // 不碰 OpusMC 自己的皮肤/披风选择；关闭后立即回到原版 Steve/Alex。
      { x: P.x + 232, y: u.h - 28, w: 150, h: 20,
        label: () => this.skinModOn() ? '已启用该皮肤mod' : '启用该皮肤mod',
        color: this.skinModOn() ? '#80FF80' : undefined,
        onClick: () => this.toggleSkinMod() },
    );
  }
  // 内置 YSM 皮肤模组：OpusMC 的皮肤界面里直接启停，不用再进 YSM 的模型界面。
  ysmApi() { return (typeof window !== 'undefined' && window.__ysm_lite) || null; }
  skinModOn() { const y = this.ysmApi(); return !!(y && y.cfg && y.cfg.active); }
  setSkinMod(on, quiet, relayout) {
    const y = this.ysmApi();
    if (!y || !y.cfg) { if (!quiet) this.say('这个版本没有内置皮肤模组', true); return false; }
    on = !!on;
    if (y.cfg.active === on) return false;
    y.cfg.active = on;
    try {
      if (on) {
        if (!y.cfg.model && y.list) { const first = y.list()[0]; if (first) y.cfg.model = first; }
        if (y.cfg.model) y.use(y.cfg.model);
      }
    } catch (e) { }
    try { y.saveCfg(); } catch (e) { }
    if (!quiet) this.say(on ? '已启用该皮肤mod：当前模型已接管玩家外观' : '已停用该皮肤mod：恢复原版 Steve/Alex', !on);
    if (relayout !== false) this.layout();
    return true;
  }
  toggleSkinMod() { this.setSkinMod(!this.skinModOn()); }

  // 离线版：选一张本机图片当皮肤（FileReader -> data URL，存在 localStorage，不上传）
  //
  // 这里必须跟 ui.js 的 makeFileInput / openFilePicker 走同一套：
  //   · 在 mousedown 里同步 inp.click()，部分手机浏览器会在同一轮 pointerup / resize 里把
  //     刚弹出的文件选择器顶掉，玩家看到的就是「点了导入没反应」；
  //   · 不监听 cancel、也不清 __filePickerOpen 计数的话，取消选择后 input 元素会一直挂在
  //     body 上，而且计数不归零会让 showInput 永远不抢焦点（搜索框/聊天框失灵）。
  // ui.js 里这两个函数是文件内定义的（不是全局），所以这里实现一份等价的。
  _fileInput(accept) {
    const inp = document.createElement('input');
    inp.type = 'file';
    if (accept) inp.accept = accept;
    inp.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.appendChild(inp);
    window.__filePickerOpen = (window.__filePickerOpen || 0) + 1;
    let closed = false;
    const drop = () => {
      if (closed) return;
      closed = true;
      window.__filePickerOpen = Math.max(0, (window.__filePickerOpen || 1) - 1);
      setTimeout(() => { try { inp.remove(); } catch (e) { } }, 100);
    };
    inp.addEventListener('change', drop, { once: true });
    inp.addEventListener('cancel', drop, { once: true });
    setTimeout(drop, 8000); // 不支持 cancel 事件的浏览器兜底，别让计数卡住
    return inp;
  }
  _openPicker(inp) {
    const events = ['mouseup', 'touchend', 'click'];
    let done = false;
    const open = () => {
      if (done) return;
      done = true;
      for (const e of events) window.removeEventListener(e, open, true);
      try { inp.click(); } catch (e) { }
    };
    for (const e of events) window.addEventListener(e, open, { once: true, capture: true });
  }
  pickSkin() {
    this.game.ui.hideInput();
    // accept 放宽：Android WebView 的文件选择器对 accept 的实现差异很大，写死 image/png,image/jpeg
    // 时很多机型（尤其国产 ROM 的文件管理器）会把图片过滤掉，玩家看到「没有可用的文件」。
    // 真正把关的是下面读出来之后的尺寸校验。
    const inp = this._fileInput('image/*');
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (!f) { try { inp.remove(); } catch (e) { } return; }
      if (f.size > 24 * 1024 * 1024) { this.say('这张图太大了（超过 24 MB），换一张小一点的皮肤图', true); return; }
      const fr = new FileReader();
      fr.onload = () => {
        const im = new Image();
        im.onload = () => {
          const chk = Skins.checkSkinSize(im.width, im.height);
          if (!chk.ok) { this.say(chk.msg, true); return; }
          // 重采样成 64×64 再存：原图直接存会把 localStorage 撑爆，
          // 之后存档和设置都写不进去（玩家会以为「存档也导入不了」）。
          let stored;
          try { stored = Skins.toStoredPng(im); }
          catch (e) { this.say('这张图片处理失败（要 PNG 或 JPG）', true); return; }
          const r = Skins.addLocal(String(f.name || '我的皮肤').replace(/\.[a-z0-9]+$/i, ''), stored);
          if (!r.ok) {
            this.say(r.quota ? '本机存储已满，这张皮肤没存上：先删几张自定义皮肤再试' : '本机存储不可用，这张皮肤没存上', true);
            return;
          }
          const id = r.id;
          this.setSkinMod(false, true, false);
          this.look.skin = 'l:' + id; this.look.slim = false;
          Skins.load('l:' + id).catch(() => { });
          this.say('已添加并穿上：' + (f.name || '皮肤'));
          this.layout(); this.saveLook();
        };
        im.onerror = () => this.say('读不出这张图片（要 PNG 或 JPG）', true);
        im.src = fr.result;
      };
      fr.onerror = () => this.say('读文件失败', true);
      fr.readAsDataURL(f);
    };
    this._openPicker(inp);
  }
  async useMojang() {
    const n = nameOnly(this.mojang || '');
    if (n.length < 3) { this.say('输入正版玩家名（3–16 个英文字母、数字或下划线）', true); return; }
    this.busy = true; this.say('正在查找 ' + n + ' 的皮肤…'); this.layout();
    try { const cv = await Skins.load('m:' + n); this.setSkinMod(false, true, false); this.look.skin = 'm:' + n; this.look.slim = !!cv.slim; this.say('找到了：' + n + (cv.slim ? '（纤细手臂）' : '（经典手臂）')); }
    catch (e) { this.say(e.message, true); }
    this.busy = false; this.layout();
  }
  async saveLook() {
    // 离线版：外观存本机，不强制登录；登录后仍同步到账号
    if (!Account.loggedIn) {
      const ok = Skins.saveLocalLook(this.look);
      this.say(ok ? '已保存到本机' : '本机存储不可用，保存失败', !ok);
      Skins.setPreview(null);
      if (this.game.net) this.game.net.sendLook();
      this.layout();
      return;
    }
    this.busy = true; this.layout();
    try { await Account.update({ skin: { ...this.look } }); Skins.saveLocalLook(this.look); this.say('已保存'); if (this.game.net) this.game.net.sendLook(); }
    catch (e) { this.say(e.message, true); }
    this.busy = false; this.layout();
  }
  back() { Skins.setPreview(null); super.back(); }
  mouseDown(ui, mx, my, b) { const P = this.pv(); if (mx >= P.x && mx < P.x + P.w && my >= P.y && my < P.y + P.h) { this.drag = { x: mx, yaw: this.yaw }; return; } super.mouseDown(ui, mx, my, b); }
  mouseMove(ui, mx, my) { if (this.drag && ui.mouse.down) this.yaw = this.drag.yaw + (mx - this.drag.x) * 0.03; else super.mouseMove(ui, mx, my); }
  mouseUp(ui) { this.drag = null; super.mouseUp(ui); }
  draw(ui) {
    // the widgets with pictures (skins' faces, capes) are drawn here; the rest as usual
    // (the tooltips last, over the pictures: FormScreen.draw puts them right after the buttons)
    const pics = this.widgets.filter((w) => w.skinIcon !== undefined || w.capeIcon !== undefined || w.cosIcon !== undefined);
    const tips = this.widgets.filter((w) => w.tip);
    for (const w of tips) { w.tip0 = w.tip; w.tip = null; }
    try { super.draw(ui); } finally { for (const w of tips) { w.tip = w.tip0; delete w.tip0; } }
    const c = ui.ctx;
    for (const w of pics) {
      c.strokeStyle = w.sel ? '#FFFFFF' : '#555555'; c.lineWidth = 1; c.strokeRect(w.x + 0.5, w.y + 0.5, w.w - 1, w.h - 1);
      if (w.skinIcon !== undefined) {
        const sid = w.skinIcon ? (String(w.skinIcon).includes(':') ? w.skinIcon : 'p:' + w.skinIcon) : null;
        const img = sid ? this.faceOf(sid) : this.game.renderer.images.steve;
        if (img) { c.drawImage(img, 8, 8, 8, 8, w.x + 4, w.y + 4, w.w - 8, w.h - 8); c.drawImage(img, 40, 8, 8, 8, w.x + 3, w.y + 3, w.w - 6, w.h - 6); }
      } else if (w.capeIcon) { Capes.drawFlat(c, w.capeIcon, w.x + 4, w.y + 3, 2, w.locked); if (w.locked) drawIcon(c, 'lock', w.x + w.w - 11, w.y + w.h - 11, 1, '#FFD24A'); }
      else if (w.cosIcon) { Cosmetics.drawIcon(c, w.cosIcon, w.x + 2, w.y + 2, w.w - 4, w.locked); if (w.locked) drawIcon(c, 'lock', w.x + w.w - 11, w.y + w.h - 11, 1, '#FFD24A'); }
      else Font.center(c, '无', w.x + w.w / 2, w.y + w.h / 2 - 4, '#A0A0A0');
    }
    for (const w of tips) if (ui.hit(w)) ui.tooltip(w.tip.map((t) => ({ text: t })), ui.mouse.x, ui.mouse.y);
  }
  faceOf(id) { const s = this.faceCache || (this.faceCache = new Map()); if (s.has(id)) return s.get(id); Skins.load(id).then((cv) => s.set(id, cv)).catch(() => { }); return null; }
  drawExtra(ui) {
    const c = ui.ctx, P = this.pv(), g = this.game;
    drawCard(c, P.x - 2, P.y - 2, P.w + 4, P.h + 4, false);
    // the turning preview (it turns by itself unless dragged)
    if (!this.drag) this.yaw += 0.01;
    Skins.setPreview(this.look);
    const cv = g.renderer.playerPreview(g, ui, P.x, P.y, P.w, P.h, { yaw: this.yaw });
    Skins.setPreview(null);
    if (cv) { c.imageSmoothingEnabled = false; c.drawImage(cv, P.x, P.y, P.w, P.h); }
    // (on the prefix page: the name as others will see it)
    if (this.tab === 'pre' && typeof Cosmetics !== 'undefined') Font.center(c, fitText(Cosmetics.preChar(this.look.pre) + ((Account.loggedIn && Account.name) || '玩家'), P.w - 4), P.x + P.w / 2, P.y + 4, '#FFFFFF');
    Font.center(c, '拖动可以转动', P.x + P.w / 2, P.y + P.h + 4, '#808080');
    this.drawFields(ui);
    if (!Account.loggedIn) Font.center(c, fitText('未登录：点「保存」先存到本机；登录服务器账号后可跨设备同步', ui.w - 8), ui.w / 2, ui.h - 42, '#FFD24A');
  }
}
