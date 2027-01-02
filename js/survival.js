'use strict';
// ---------------------------------------------------------------------------
// OpusMC 2.2.0 · 常驻生存服务器（客户端）
//   · 标题 → 多人游戏 → 服务器大厅 顶部常驻「官方生存服」卡片（server_lobby.js 渲染）
//   · 进入：登录服务器账号 → POST /api/survival/join（首次进入领一个 ±10 万格内的随机出生点，y=128）
//     → 用本地房间（P2P）连到常驻房主 → 首次进入传送到出生点 + 30 秒缓降
//   · 世界规则：默认世界、普通难度、生存模式、禁止指令（普通玩家不能输入指令，鲸鲸的指令也会被拦下）
//   · 管理员：输入管理员密码解锁（24 小时）→ 可以用指令 / 鲸鲸指令；大厅卡片「管理员」里可踢人、拉黑玩家 / IP / 设备
//   · 常驻房主模式（?survivalhost=1，由服务器上的无头浏览器打开）：自动建/载官方生存世界并开公开房，
//     每 2 秒向服务器上报在线玩家、领取踢人与拉黑名单
// ---------------------------------------------------------------------------
// 2.3.0：常驻房主不需要画面。提前记下 ?survivalhost=1，game.js 初始化时换成 HeadlessRenderer：
//   · 不创建 WebGL 上下文、不编译着色器、不加载贴图/图标/字体、不画任何帧、不做区块网格
//   · 只生成/运行常驻生存世界需要的逻辑（固定 20 TPS），全局只保留草地/树叶生物群系染色表
try { window.OPUSMC_SURVIVAL_HOST = new URLSearchParams(location.search).get('survivalhost') === '1'; } catch (e) { window.OPUSMC_SURVIVAL_HOST = false; }

class HeadlessRenderer {
  constructor(canvas) {
    this.canvas = canvas; this.gl = null; this.images = { font: null }; this.tileData = null;
    this.sections = new Map(); this.secVis = new Map(); this.cols = new Map(); this.entityTex = {};
    this.stats = { sections: 0, tris: 0 }; this.camPos = [0, 0, 0]; this.models = {};
    this.renderDist = 4; this.gamma = 0.5; this.showClouds = false; this.resScale = 1;
    this.fx = null; this.fxOn = false; this.meshVao = false; this.quadIdx = null;
  }
  async init() {
    const cm = async (k) => {
      const img = await loadImage(ASSETS.images[k]);
      const c = document.createElement('canvas'); c.width = 256; c.height = 256;
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
      return x.getImageData(0, 0, 256, 256).data;
    };
    this.grassMap = await cm('grass_color'); this.foliageMap = await cm('foliage_color');
  }
  buildIcons() { } resize() { } dropChunk() { } clearSections() { } freeSection() { }
  setSectionVis() { } setSection() { } setLayer() { } warmPlayerPreview() { } warmItemIcons() { }
  waitForGpu() { } flush() { }
}
window.HeadlessRenderer = HeadlessRenderer;

(function () {
  if (typeof LocalGuest === 'undefined' || typeof LocalHost === 'undefined') return;

  const devId = () => { try { return (window.OpusPresence && OpusPresence.id) || ''; } catch (e) { return ''; } };
  const base = () => { try { return (window.OpusServer && OpusServer.activeBase && OpusServer.activeBase()) || ''; } catch (e) { return ''; } };
  const loggedIn = () => { try { return typeof Account !== 'undefined' && Account.loggedIn; } catch (e) { return false; } };
  const accId = () => { try { return (Account.data && Account.data.id) || ''; } catch (e) { return ''; } };
  // 2.3.0：常驻生存服渲染距离固定 4（只影响官方生存服，离开后还原本机设置）
  function lockOfficialRd(g) {
    try { if (g._rdBeforeSurvival == null) g._rdBeforeSurvival = g.settings.renderDist; g.settings.renderDist = 4; g.applySettings(); } catch (e) { }
  }
  function unlockOfficialRd(g) {
    try { if (g && g._rdBeforeSurvival != null) { g.settings.renderDist = g._rdBeforeSurvival; g._rdBeforeSurvival = null; g.saveSettings(); g.applySettings(); } } catch (e) { }
  }
  window.OpusOfficialSurvivalLocked = (g) => !!(g && g.p2pGuest && g.p2pGuest.official);

  let adminToken = '';
  try { adminToken = sessionStorage.getItem('opusmc-sv-admin') || ''; } catch (e) { }

  const info = { enabled: false, name: 'OpusMC 常驻生存服', code: 'SURVIVE', hosted: false, online: 0, players: [], loadedAt: 0, error: '' };

  async function rawGet(path) {
    const b = base(); if (!b) throw new Error('还没有连接服务器');
    const r = await fetch(b + path, { cache: 'no-store' });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.error) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j;
  }

  async function svPost(path, body, opt) {
    const b = base(); if (!b) throw new Error('还没有连接服务器');
    const p = Object.assign({}, body || {});
    if (!(opt && opt.noAuth)) {
      if (!loggedIn()) throw new Error('请先登录服务器账号');
      p._t = Account.token;
    }
    if (!(opt && opt.noAuth) && adminToken && !p.token && path !== 'admin') p.token = adminToken;
    let r;
    try { r = await fetch(b + '/api/survival/' + path, { method: 'POST', body: JSON.stringify(p), cache: 'no-store' }); }
    catch (e) { throw new Error('连不上服务器'); }
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.ok === false) throw new Error((j && j.error) || ('HTTP ' + r.status));
    return j;
  }

  async function refresh() {
    const b = base();
    if (!b) { info.enabled = false; info.error = ''; return info; }
    try {
      const j = await rawGet('/api/survival/status');
      info.enabled = j.enabled !== false;
      if (info.enabled) {
        info.name = j.name || info.name; info.code = j.code || info.code; info.hosted = !!j.hosted;
        info.online = j.online | 0; info.players = Array.isArray(j.players) ? j.players : [];
        info.world = j.world || null; info.spawn = j.spawn || null;
      }
      info.error = '';
    } catch (e) { info.error = String(e && e.message || e); }
    info.loadedAt = Date.now();
    return info;
  }

  function isOfficialCode(code) { return !!code && String(code).toUpperCase() === String(info.code || 'SURVIVE').toUpperCase(); }

  // ------------------------------------------------------------ 首次进入：随机出生点 + 缓降
  function placeAtSpawn(g, sp) {
    const p = g.player; if (!p || !Array.isArray(sp)) return;
    const x = Math.round(+sp[0] || 0), z = Math.round(+sp[2] || 0), y0 = Math.round(+sp[1] || 128);
    const set = (y) => {
      p.pos = [x + 0.5, y, z + 0.5]; p.prev = [...p.pos]; p.vel = [0, 0, 0]; p.fallDist = 0; p.onGround = false;
      p.spawn = [...p.pos];
      try { if (typeof p.addEffect === 'function') p.addEffect('slow_falling', 0, 600); } catch (e) { }
    };
    set(y0);
    g.ui.message(`已传送到随机坐标 [${x}, ${y0}, ${z}]（距中心约 ${Math.round(Math.hypot(x, z))} 格），获得 30 秒缓降`, '#55FF55');
    // 区块加载后再检查：如果 y=128 正好在山体里，往上挪到空气里，避免窒息
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      let done = false;
      try {
        const w = g.world;
        if (w && typeof w.isLoaded === 'function' && w.isLoaded(x, z)) {
          done = true;
          let y = y0;
          for (let k = 0; k < 48 && (w.getBlock(x, y, z) !== 0 || w.getBlock(x, y + 1, z) !== 0); k++) y++;
          if (y !== y0 && p.pos && Math.round(p.pos[0]) === x && Math.round(p.pos[2]) === z) {
            p.pos = [x + 0.5, y, z + 0.5]; p.prev = [...p.pos]; p.vel = [0, 0, 0];
            try { if (typeof p.addEffect === 'function') p.addEffect('slow_falling', 0, 600); } catch (e) { }
            g.ui.message(`出生点上方有方块，已上移到 [${x}, ${y}, ${z}]`, '#FFAA00');
          }
        }
      } catch (e) { done = true; }
      if (done || tries >= 60) clearInterval(timer);
    }, 150);
  }

  // 2.2.1：房主重开 / 重启后内存里的客人存档没了 —— 服务器记着断开连接前最后的位置，回来后传送到那里
  function placeAtLast(g, sp) {
    const p = g.player; if (!p || !Array.isArray(sp)) return;
    const x = Math.floor(+sp[0] || 0), z = Math.floor(+sp[2] || 0);
    const y0 = Math.max(-60, Math.min(300, Math.round(+sp[1] || 128)));
    const set = (y) => { p.pos = [x + 0.5, y, z + 0.5]; p.prev = [...p.pos]; p.vel = [0, 0, 0]; p.fallDist = 0; p.onGround = false; p.spawn = [...p.pos]; };
    set(y0);
    g.ui.message(`已回到上次离开的位置 [${x}, ${y0}, ${z}]`, '#55FF55');
    // 和随机出生点一样：区块加载后如果落在方块里，往上挪到空气里
    let tries = 0;
    const timer = setInterval(() => {
      tries++;
      let done = false;
      try {
        const w = g.world;
        if (w && typeof w.isLoaded === 'function' && w.isLoaded(x, z)) {
          done = true;
          let y = y0;
          for (let k = 0; k < 48 && (w.getBlock(x, y, z) !== 0 || w.getBlock(x, y + 1, z) !== 0); k++) y++;
          if (y !== y0 && p.pos && Math.round(p.pos[0]) === x && Math.round(p.pos[2]) === z) {
            p.pos = [x + 0.5, y, z + 0.5]; p.prev = [...p.pos]; p.vel = [0, 0, 0];
            g.ui.message(`上次离开的位置被方块占住了，已上移到 [${x}, ${y}, ${z}]`, '#FFAA00');
          }
        }
      } catch (e) { done = true; }
      if (done || tries >= 60) clearInterval(timer);
    }, 150);
  }

  // 2.2.1：常驻生存服里每 5 秒把当前位置上报给服务器（还有离开房间 / 关闭页面时各报一次），
  // 下次进入就算房主重启过，也能回到断开连接前最后的位置
  function reportSvPos(g, G, keepalive) {
    try {
      if (!G || !G.official || G.state !== 'joined' || !g || g.p2pGuest !== G) return;
      const p = g.player; if (!p || !p.pos || (p.deathTime || 0) > 0) return;
      const pos = p.pos.slice(0, 3).map((v) => Math.round((+v || 0) * 1000) / 1000);
      if (!loggedIn()) return;
      const b = base(); if (!b) return;
      const body = JSON.stringify({ _t: Account.token, d: devId(), pos });
      if (keepalive && typeof fetch === 'function') {
        fetch(b + '/api/survival/pos', { method: 'POST', body, keepalive: true, cache: 'no-store' }).catch(() => { });
      } else {
        svPost('pos', { pos, d: devId() }).catch(() => { });
      }
    } catch (e) { }
  }

  function startSvPos(g, G) {
    if (!G || !G.official) return;
    if (G._svPosTimer) clearInterval(G._svPosTimer);
    G._svReport = () => reportSvPos(g, G, false);
    G._svPosTimer = setInterval(() => {
      if (G.state !== 'joined' || g.p2pGuest !== G) { clearInterval(G._svPosTimer); G._svPosTimer = 0; return; }
      G._svReport();
    }, 5000);
    G._svReport();
    setTimeout(() => { if (G.state === 'joined') G._svReport(); }, 1500);
  }

  // 离开常驻生存服的那一刻先报一次（G.leave 会把 state 改成 left）
  const svLeave = LocalGuest.prototype.leave;
  LocalGuest.prototype.leave = function () {
    try { if (this.official && typeof this._svReport === 'function') this._svReport(); } catch (e) { }
    try { if (this._svPosTimer) { clearInterval(this._svPosTimer); this._svPosTimer = 0; } } catch (e) { }
    const r = svLeave.apply(this, arguments);
    if (this.official) unlockOfficialRd(this.g || (window.game));
    return r;
  };
  // A dropped link bypasses leave(). Restore the view distance on both paths.
  const svLost = LocalGuest.prototype.lost;
  LocalGuest.prototype.lost = function (why) {
    if (this.official && this.g.p2pGuest === this) {
      clearInterval(this._svPosTimer);
      this._svPosTimer = 0;
      unlockOfficialRd(this.g);
    }
    return svLost.call(this, why);
  };
  // 退出页面 / 切到后台被系统杀掉：keepalive 请求把最后位置送出去
  try {
    window.addEventListener('pagehide', () => {
      const g = window.game; const G = g && g.p2pGuest;
      if (G && G.official) reportSvPos(g, G, true);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'hidden') return;
      const g = window.game; const G = g && g.p2pGuest;
      if (G && G.official) reportSvPos(g, G, true);
    });
  } catch (e) { }

  function sendAdminAuth(G) {
    if (!adminToken || !G || G.state === 'left') return;
    try { G.send({ t: 'admin', token: adminToken, d: devId(), acc: accId() }); } catch (e) { }
  }

  // 进入常驻生存服（大厅卡片「进入」）
  async function enter(g, parent) {
    const b = base();
    if (!b) { g.ui.message('还没有连接服务器', '#FF5555'); return; }
    if (!loggedIn()) {
      g.ui.open(new ConfirmScreen(g, '需要登录', '常驻生存服要用服务器账号登录（方便保存出生点，也能拦住刷号与违规玩家）。现在去登录？', '去登录', (yes) => {
        if (yes) g.ui.open(new LoginScreen(g, () => g.ui.open(new TitleScreen(g))));
      }));
      return;
    }
    g.ui.hideInput();
    g.ui.open(new LoadingScreen(g, '正在连接常驻生存服…'));
    let j;
    try { j = await svPost('join', { d: devId() }); }
    catch (e) { g.ui.open(new ConfirmScreen(g, '进不去常驻生存服', e.message, '返回', () => g.ui.open(parent || new TitleScreen(g)))); return; }
    lockOfficialRd(g);
    const G = new LocalGuest(g, j.code, Account.name);
    G.official = true; G.svJoin = j;
    try { await G.join(); }
    catch (e) { unlockOfficialRd(g); g.ui.open(new ConfirmScreen(g, '没能进入常驻生存服', e.message, '返回', () => g.ui.open(parent || new TitleScreen(g)))); return; }
    const sv = G.svJoin || j; G.svJoin = null;
    if (!G.meta || !G.meta.player) {
      if (sv.resume) placeAtLast(g, sv.spawn);
      else placeAtSpawn(g, sv.spawn);
    } else {
      g.ui.message(`欢迎回到 ${sv.name || '常驻生存服'}（已回到上次离开的位置）`, '#55FF55');
    }
    startSvPos(g, G);
    if (adminToken) sendAdminAuth(G);
  }

  // 解锁管理员（密码输入框）
  async function unlock(g, pw) {
    try {
      const j = await svPost('admin', { password: String(pw || ''), d: devId() });
      adminToken = j.token; try { sessionStorage.setItem('opusmc-sv-admin', adminToken); } catch (e) { }
      g.svAdminToken = adminToken;
      g.ui.message('管理员权限已解锁（24 小时内有效）：可以用指令和鲸鲸的指令了', '#55FF55');
      const G = g.p2pGuest;
      if (G && G.official) sendAdminAuth(G);
      return j;
    } catch (e) {
      g.ui.message('解锁失败：' + e.message, '#FF5555');
      throw e;
    }
  }

  // 把某个在线玩家踢出 / 拉黑；也提供解除拉黑
  async function adminAction(action, payload) {
    if (!adminToken) throw new Error('还没有解锁管理员权限：请先输入管理员密码');
    return svPost(action, Object.assign({ token: adminToken }, payload || {}), { noAuth: true });
  }

  // ------------------------------------------------------------ 常驻房主（?survivalhost=1）
  const hostState = { running: false, lastErr: '', startedAt: 0 };

  function hostParams() {
    try {
      const q = new URLSearchParams(location.search);
      if (q.get('survivalhost') !== '1') return null;
      return { token: q.get('svtoken') || '', name: q.get('svname') || '' };
    } catch (e) { return null; }
  }

  function ensureHostAccount(hp) {
    if (!hp || !hp.token || loggedIn()) return;
    try {
      Account.token = hp.token;
      Account.data = { id: '', name: hp.name || 'OpusMC 生存服', code: '' };
      Account.offline = false;
      Account.save();
    } catch (e) { }
  }

  function startSvPoll(H) {
    if (H._svTimer) clearInterval(H._svTimer);
    H._svTimer = setInterval(async () => {
      if (H.state === 'closed' || !H.g || H.g.p2pHost !== H) return;
      const players = [];
      for (const p of H.peers.values()) if (p.joined) players.push({ name: p.name, accId: p.accId || '', admin: !!p.admin });
      let r;
      try { r = await svPost('hostpoll', { since: H.svSeq || 0, players }, { noAuth: true }); } catch (e) { return; }
      H.svSeq = r.seq || H.svSeq;
      H.svBans = new Set(Array.isArray(r.bans) ? r.bans : []);
      info.online = players.length; info.hosted = true;
      for (const k of r.kicks || []) {
        for (const p of [...H.peers.values()]) {
          if (!p.joined) continue;
          const hit = (k.accId && p.accId === k.accId) || (k.name && String(p.name).toLowerCase() === String(k.name).toLowerCase());
          if (hit) { try { H.kick(p.id); } catch (e) { } H.toAll({ t: 'chat', sys: true, text: `${p.name} 被管理员请出了服务器` }); }
        }
      }
    }, 2000);
  }

  async function startSurvivalHost(g) {
    const b = base(); if (!b) return;
    const st = await refresh();
    if (!st.enabled) return;
    try {
      g.settings.renderDist = 4; g.settings.resScale = 1; g.settings.graphics = 'fast'; g.settings.shaders = 0;
      g.settings.clouds = false; g.settings.dynRes = false; g.settings.volume = 0; g.applySettings();
    } catch (e) { }
    try { const h = await rawGet('/api/p2p/has?code=' + encodeURIComponent(st.code)); if (h && h.has) return; } catch (e) { }
    if (g.state === 'title' || g.state === 'menu') {
      let metas = [];
      try { metas = await DB.listWorlds(); } catch (e) { metas = []; }
      const m = (metas || []).find((w) => w && w.survival === true);
      if (m) await g.loadWorld(m.id);
      else {
        await g.createWorld('常驻生存服世界', '', 'survival', false, { difficulty: 2, cheats: false, structures: true });
        try { g.worldMeta.survival = true; g.worldMeta.tutorial = -1; g.tutorial = -1; g.worldMeta.cheats = false; g.worldMeta.difficulty = 2; await DB.putWorld(g.worldMeta); } catch (e) { }
      }
    }
    if (g.state !== 'play' || !g.world) return;
    try {
      g.worldMeta.survival = true; g.difficulty = 2; g.mode = 'survival'; g.cheats = false; g.tutorial = -1;
      // 常驻生存服：允许 PVP（双向伤害），防矿透作用于整个生存世界
      g.gameRules = Object.assign({}, g.gameRules || {}); g.gameRules.pvp = true;
      if (g.worldMeta) g.worldMeta.gameRules = Object.assign({}, g.gameRules);
      if (g.world) g.world.antiXray = true;
    } catch (e) { }
    const H = new LocalHost(g, st.code);
    H.survivalHost = true; H.pub = true; H.public = true; H.title = st.name || 'OpusMC 常驻生存服'; H.mode = 'survival';
    H.svBans = new Set(); H.svSeq = 0;
    await H.open();
    g.p2pHost = H;
    hostState.startedAt = Date.now(); hostState.lastErr = '';
    startSvPoll(H);
  }

  async function survivalHostTick() {
    const hp = hostParams(); if (!hp) return;
    ensureHostAccount(hp);
    const g = window.game; if (!g || g.state === 'boot' || g.state === 'loading') return;
    if (hostState.running) return;
    if (g.p2pGuest || g.net) return;
    if (g.p2pHost && g.p2pHost.survivalHost) {
      if (g.p2pHost.state === 'closed') { try { g.p2pHost.close(); } catch (e) { } g.p2pHost = null; }
      else return;
    }
    hostState.running = true;
    try { await startSurvivalHost(g); }
    catch (e) { hostState.lastErr = String(e && e.message || e); console.warn('survival host', e); }
    hostState.running = false;
  }

  // ------------------------------------------------------------ 客户端钩子
  const gOnMsg = LocalGuest.prototype.onMsg;
  LocalGuest.prototype.onMsg = function (m) {
    if (this.state === 'left') return;
    if (this.official && m && !(m instanceof Uint8Array)) {
      if (m.t === 'welcome') { try { this.send({ t: 'auth', acc: accId(), d: devId() }); } catch (e) { } }
      else if (m.t === 'adminok') {
        this.admin = !!m.ok;
        const g = this.g;
        if (m.ok) g.ui.message('管理员权限已生效：可以用指令和鲸鲸的指令了', '#55FF55');
        else g.ui.message('管理员令牌无效或已过期：' + (m.error || '请重新输入管理员密码'), '#FF5555');
        return;
      } else if (m.t === 'cmdout') {
        const g = this.g;
        for (const l of m.lines || []) g.ui.message(String(l.text || ''), l.color || '#AAAAAA');
        return;
      }
    }
    return gOnMsg.call(this, m);
  };

  const hOnMsg = LocalHost.prototype.onMsg;
  LocalHost.prototype.onMsg = function (p, m) {
    if (this.survivalHost && m && !(m instanceof Uint8Array)) {
      const g = this.g;
      if (m.t === 'auth') {
        p.accId = String(m.acc || '').slice(0, 64); p.dev = String(m.d || '').slice(0, 80);
        const bans = this.svBans || new Set();
        if ((p.accId && bans.has('acc:' + p.accId)) || (p.dev && bans.has('dev:' + p.dev))) {
          try { p.link.send({ t: 'kicked', reason: '你已被这个服务器拉黑' }); } catch (e) { }
          setTimeout(() => this.dropPeer(p.id, '被拉黑'), 300);
        }
        return;
      }
      if (m.t === 'admin') {
        const tok = String(m.token || '');
        const finish = (ok) => {
          if (ok) { p.admin = true; try { p.link.send({ t: 'adminok', ok: true }); } catch (e) { } g.ui.message(`${p.name} 解锁了管理员权限`, '#FFAA00'); }
          else { try { p.link.send({ t: 'adminok', ok: false, error: '管理员令牌无效或已过期，请重新输入密码' }); } catch (e) { } }
        };
        if (!tok) { finish(false); return; }
        fetch(base() + '/api/survival/admin/verify', { method: 'POST', body: JSON.stringify({ token: tok }), cache: 'no-store' })
          .then((r) => r.json()).then((j) => finish(!!(j && j.ok))).catch(() => finish(false));
        return;
      }
      if (m.t === 'cmd') {
        if (!p.admin) { try { p.link.send({ t: 'cmdout', lines: [{ text: '生存服已禁止指令（需要管理员权限）', color: '#FF5555' }] }); } catch (e) { } return; }
        const wcmd = (String(m.text || '').trim().slice(1).split(/\s+/)[0] || '').replace(/^minecraft:/, '').toLowerCase();
        if (wcmd === 'gamemode' || wcmd === 'defaultgamemode') { try { p.link.send({ t: 'cmdout', lines: [{ text: '常驻生存服固定为生存模式，不能切换游戏模式', color: '#FF5555' }] }); } catch (e) { } return; }
        if (typeof cmdExec !== 'function' || !p.avatar) return;
        const a = p.avatar, lines = [];
        const src = {
          pos: [...a.pos].map(Math.floor), rot: [a.netYaw || 0, a.netPitch || 0], entity: a, name: p.name,
          say: (t, c) => lines.push({ text: String(t), color: typeof c === 'string' && c[0] === '#' ? c : '#AAAAAA' }),
          fail: (t) => lines.push({ text: String(t), color: '#FF5555' }),
        };
        try { cmdExec(g, String(m.text || ''), src); } catch (e) { lines.push({ text: '执行失败：' + (e && e.message || e), color: '#FF5555' }); }
        if (!lines.length) lines.push({ text: '指令已执行', color: '#AAAAAA' });
        try { p.link.send({ t: 'cmdout', lines, done: true }); } catch (e) { }
        return;
      }
    }
    return hOnMsg.call(this, p, m);
  };

  // 房主欢迎前：按名字拉黑的直接拒之门外
  const hWelcome = LocalHost.prototype.welcome;
  LocalHost.prototype.welcome = function (p) {
    if (this.survivalHost && this.svBans) {
      const nm = String(p.name || '').toLowerCase();
      if (this.svBans.has('name:' + nm)) {
        try { p.link.send({ t: 'kicked', reason: '你已被这个服务器拉黑' }); } catch (e) { }
        setTimeout(() => this.dropPeer(p.id, '被拉黑'), 300);
        return;
      }
    }
    return hWelcome.call(this, p);
  };

  // 管理员指令在本机的执行（src 与命令方块同款：不受世界 cheats=false 限制，@s / 默认目标都是这个管理员玩家）
  function adminLocal(g, G, text) {
    const p = g.player, lines = [];
    const src = { pos: [...p.pos].map(Math.floor), rot: [p.yaw || 0, p.pitch || 0], entity: p, name: G.name, say: (m) => lines.push(String(m)), fail: (m) => lines.push(String(m)) };
    let ok = false;
    try { ok = cmdExec(g, text, src); } catch (e) { lines.push('执行失败：' + (e && e.message || e)); }
    for (const l of lines) g.ui.message(l, ok ? '#AAAAAA' : '#FF5555');
    if (!lines.length) g.ui.message(ok ? '指令已执行' : '指令没有成功', ok ? '#AAAAAA' : '#FF5555');
  }

  // 指令：生存服普通玩家禁止指令；管理员发送给房主用命令方块同款权限执行（世界本身 cheats=false）
  const prevRun = runCommand;
  runCommand = function (g, text) {
    const G = g.p2pGuest;
    if (G && G.official) {
      text = typeof cmdTidy === 'function' ? cmdTidy(text) : String(text || '').trim();
      if (!text.startsWith('/')) { g.ui.message(`<${G.name}> ${text}`); G.send({ t: 'chat', text }); return; }
      const am = text.match(/^\/admin\s+(.+)$/i);
      if (am) { unlock(g, am[1].trim()).catch(() => { }); return; }
      const cmd = (text.slice(1).split(/\s+/)[0] || '').replace(/^minecraft:/, '').toLowerCase();
      if (cmd === 'gamemode' || cmd === 'defaultgamemode') { g.ui.message('常驻生存服固定为生存模式，不能切换游戏模式', '#FF5555'); return; }
      if (!G.admin) { g.ui.message('生存服已禁止指令（管理员输入 /admin 密码 或在服务器大厅点「管理员」解锁后才可以使用指令和鲸鲸指令）', '#FF5555'); return; }
      if (/^(time|weather|difficulty|gamerule|summon)$/.test(cmd)) { G.send({ t: 'cmd', text }); return; } // 世界级：交给房主执行
      adminLocal(g, G, text); // 其余指令在这个玩家自己的客户端里执行：以「自己」为目标（位置 / 背包 / 模式 / 区块修改照常经 P2P 同步给房主）
      return;
    }
    return prevRun(g, text);
  };

  // ------------------------------------------------------------ 管理员界面（大厅卡片「管理员」）
  class SurvivalAdminScreen extends FormScreen {
    constructor(game, parent) {
      super(game, '常驻生存服 · 管理员', parent);
      this.pw = ''; this.busy = false; this.data = null; this.bans = []; this.unlocked = !!adminToken; this.msg = ''; this.msgColor = '#A0A0A0'; this.loading = false;
      this.load();
    }
    async load() {
      if (this.loading) return; this.loading = true;
      try { this.data = await refresh(); } catch (e) { }
      if (adminToken) {
        try { const j = await svPost('bans', { token: adminToken }, { noAuth: true }); this.bans = Array.isArray(j.bans) ? j.bans : []; this.unlocked = true; }
        catch (e) { if (/令牌|过期/.test(e.message)) { adminToken = ''; try { sessionStorage.removeItem('opusmc-sv-admin'); } catch (e2) { } } this.unlocked = false; }
      }
      this.loading = false;
      if (this.game.ui.screen === this) this.layout();
    }
    say(t, bad) { this.msg = t; this.msgColor = bad ? '#FF5555' : '#55FF55'; }
    layout() {
      const u = this.game.ui, cx = u.w / 2, W = this.widgets = [];
      this.fields = {};
      if (!this.unlocked) {
        this.addField('pw', cx - 100, 70, 200, '管理员密码（回车确认）', 48, (v) => v);
        W.push({ x: cx - 100, y: 96, w: 200, h: 20, gold: true, label: () => (this.busy ? '正在验证…' : '解锁管理员权限'), enabled: !this.busy, onClick: () => this.submit() });
        this.focus('pw');
      } else {
        const ps = (this.data && this.data.players) || [];
        ps.slice(0, 5).forEach((p, i) => {
          const y = 62 + i * 22;
          W.push({ x: cx + 40, y, w: 40, h: 18, label: '踢出', tip: ['把 ' + p.name + ' 请出服务器'], onClick: () => this.act('kick', { name: p.name, accId: p.accId || '', reason: '管理员请离' }, `已踢出 ${p.name}`) });
          W.push({ x: cx + 84, y, w: 40, h: 18, label: '拉黑', tip: ['拉黑 ' + p.name + '（连同账号 / 设备 / IP）'], onClick: () => this.banPlayer(p) });
        });
        const bs = this.bans.slice(0, 4);
        bs.forEach((b, i) => {
          const y = 186 + i * 22;
          W.push({ x: cx + 40, y, w: 40, h: 18, label: '解除', onClick: () => this.act('ban', { action: 'remove', kind: this.banKind(b.key), value: this.banVal(b.key) }, '已解除 ' + this.banLabel(b.key)) });
        });
      }
      W.push({ x: cx - 100, y: u.h - 28, w: 200, h: 20, label: '返回', onClick: () => this.back() });
    }
    banKind(key) { return String(key || '').split(':')[0]; }
    banVal(key) { const k = String(key || ''); return k.slice(k.indexOf(':') + 1); }
    banLabel(key) { const k = String(key || ''); const i = k.indexOf(':'); const t = k.slice(0, i), v = k.slice(i + 1); return ({ acc: '账号 ', ip: 'IP ', dev: '设备 ', name: '名字 ' }[t] || t + ' ') + v; }
    banPlayer(p) {
      const payload = p.accId ? { action: 'add', kind: 'acc', value: p.accId, reason: '管理员拉黑' } : { action: 'add', kind: 'name', value: p.name, reason: '管理员拉黑' };
      this.act('ban', payload, `已拉黑 ${p.name}（账号、设备与 IP 一并处理）`);
    }
    async act(action, payload, okMsg) {
      try { await adminAction(action, payload); this.say(okMsg); await this.load(); }
      catch (e) { this.say(e.message, true); this.layout(); }
    }
    async submit() { await this.doUnlock(); }
    async doUnlock() {
      if (this.busy) return;
      if (!this.pw) { this.say('先输入管理员密码', true); this.layout(); return; }
      this.busy = true; this.say('正在验证…'); this.layout();
      try {
        const g = this.game;
        const j = await svPost('admin', { password: this.pw, d: devId() });
        adminToken = j.token; g.svAdminToken = adminToken; try { sessionStorage.setItem('opusmc-sv-admin', adminToken); } catch (e) { }
        const G = g.p2pGuest; if (G && G.official) sendAdminAuth(G);
        this.unlocked = true; this.pw = ''; this.busy = false;
        this.game.ui.hideInput();
        this.say('管理员权限已解锁（24 小时内有效）');
        this.load();
      } catch (e) { this.busy = false; this.say(e.message, true); this.layout(); }
    }
    drawExtra(ui) {
      const c = ui.ctx, cx = ui.w / 2;
      if (!this.unlocked) {
        this.drawFields(ui);
        Font.center(c, fitText('解锁后：发布指令、踢出玩家、拉黑玩家（账号 / 设备 / IP）', ui.w - 12), cx, 124, '#A0A0A0');
        Font.center(c, fitText('管理员权限 24 小时内有效，换设备或过期后需要重新输入密码', ui.w - 12), cx, 140, '#808080');
      } else {
        const ps = (this.data && this.data.players) || [];
        Font.draw(c, `在线玩家（${ps.length}）`, cx - 100, 46, '#FFFF55');
        ps.slice(0, 5).forEach((p, i) => { const y = 62 + i * 22; c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(cx - 100, y, 136, 18); Font.draw(c, fitText(String(p.name || '?') + (p.admin ? '（管理员）' : ''), 130), cx - 96, y + 5, '#FFFFFF'); });
        if (!ps.length) Font.draw(c, '现在没有玩家在线', cx - 100, 66, '#A0A0A0');
        Font.draw(c, `已拉黑（${this.bans.length}）`, cx - 100, 170, '#FFFF55');
        this.bans.slice(0, 4).forEach((b, i) => { const y = 186 + i * 22; c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(cx - 100, y, 136, 18); Font.draw(c, fitText(this.banLabel(b.key), 130), cx - 96, y + 5, '#FFAA88'); });
        if (!this.bans.length) Font.draw(c, '没有拉黑记录', cx - 100, 190, '#A0A0A0');
        if (this.bans.length > 4) Font.draw(c, `…还有 ${this.bans.length - 4} 条`, cx - 100, 186 + 4 * 22, '#808080');
      }
      if (this.msg) Font.center(c, fitText(this.msg, ui.w - 12), cx, ui.h - 46, this.msgColor);
    }
  }

  window.Survival = { info, refresh, enter, unlock, adminAction, isOfficialCode, adminScreen: SurvivalAdminScreen, _hostState: hostState };
  window.SurvivalAdminScreen = SurvivalAdminScreen;

  // ------------------------------------------------------------ 启动：房主模式轮询
  if (hostParams()) {
    const boot = () => {
      if (boot._t) return; boot._t = true;
      try { survivalHostTick(); } catch (e) { console.warn(e); }
      boot._iv = setInterval(() => { try { survivalHostTick(); } catch (e) { console.warn(e); } }, 4000);
    };
    window.OpusSurvivalHostBoot = boot;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  }
})();