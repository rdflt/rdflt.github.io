'use strict';
// ---------------------------------------------------------------------------
// OpusMC 1.7.1 · 本地服务器客户端（新增文件，不改动原脚本逻辑，只做挂载）
//   · 服务器地址配置（启动时选择是否连接服务器：单机 / 连接服务器 / 本机开服务器）
//   · 本机服务器（APK 内置 Java 服务器，经 NativeBridge.serverStart/Stop/Status 调用）
//   · 局域网自动搜索（NativeBridge.discoverLan → UDP 广播）
//   · 服务器账号：注册 / 密码登录 / 识别码登录 → 服务器
//   · 服务器面板：在线玩家、房间、AI 配置、服务器设置、反馈（管理密码保存在本机）
//   · 服务器 AI：型号由服务器下发，思考强度可选；Key 与上游地址只在服务器上，客户端拿不到
//   · 正版皮肤：连接服务器时走服务器代理；单机时用壳的 httpGet 直连 Mojang
// ---------------------------------------------------------------------------
(function () {
  if (typeof window === 'undefined' || typeof RoomService === 'undefined') return;
  const KEY = 'opusmc-server', OWN_AI = 'opusmc-ai-own', AI_KEY = 'opusmc-ai';
  const L = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch (e) { return d; } };
  const S = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } };
  function bridge() { try { return (window.NativeBridge && typeof window.NativeBridge.serverStart === 'function') ? window.NativeBridge : null; } catch (e) { return null; } }
  function normUrl(u) {
    u = String(u || '').trim(); if (!u) return '';
    u = u.replace(/^ws(s?):\/\//i, 'http$1://');
    if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
    return u.replace(/\/+$/, '');
  }
  async function jfetch(url, opts, ms) {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms || 6000);
    try { return await fetch(url, Object.assign({ signal: ac.signal }, opts || {})); } finally { clearTimeout(t); }
  }
  function b64bytes(u8) { let s = ''; const n = u8.length; for (let i = 0; i < n; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, Math.min(n, i + 0x8000))); return btoa(s); }
  function bytesB64(s) { const bin = atob(s || ''); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8; }
  // HMAC-SHA256（管理员登录用；SHA-256 复用 worldgen.js 的 WG.sha256，适用于非 HTTPS 的 APK WebView）
  function sha256Bytes(u8) {
    if (typeof WG !== 'undefined' && WG && WG.sha256) return WG.sha256(u8);
    throw new Error('缺少 SHA-256 实现');
  }
  function hmacSHA256Hex(keyStr, msgStr) {
    const te = new TextEncoder(); let k = te.encode(keyStr); const m = te.encode(msgStr); const B = 64;
    if (k.length > B) k = sha256Bytes(k);
    const ip = new Uint8Array(B + m.length), op = new Uint8Array(B + 32);
    for (let i = 0; i < B; i++) ip[i] = (k[i] || 0) ^ 0x36;
    ip.set(m, B);
    const inner = sha256Bytes(ip);
    for (let i = 0; i < B; i++) op[i] = (k[i] || 0) ^ 0x5c;
    op.set(inner, B);
    const out = sha256Bytes(op); let s = '';
    for (let i = 0; i < out.length; i++) s += ('0' + out[i].toString(16)).slice(-2);
    return s;
  }

  // 默认服务器（netconfig.js 里配 NET_CONFIG.defaultServer；静态版为 HTTPS 默认服务器，APK 为默认 HTTP 地址）
  const DEFAULT_SERVER = normUrl((window.NET_CONFIG && window.NET_CONFIG.defaultServer) || '');
  const HAS_DEFAULT = !!DEFAULT_SERVER;
  // 没配默认服务器（自建/自托管留空）：autoPrompt 默认关闭，启动不再询问（设置里可手动打开）
  // 配了默认服务器（APK）：首次启动问「是否连接默认服务器」，之后不再打扰
  const savedCfg = L(KEY, null);
  const cfg = Object.assign({ v: 2, autoPrompt: false, enabled: false, url: '', local: null, defaultAsked: false }, savedCfg || {});
  // 2.2.0：?server=<服务器地址> 临时指定本次打开的服务器（不写入本地配置；常驻生存服的房主页用它连自己的服务器）
  try {
    const _srv = new URLSearchParams(location.search).get('server');
    if (_srv) { const _u = normUrl(_srv); if (/^https?:\/\//i.test(_u)) { cfg.enabled = true; cfg.url = _u; cfg.autoPrompt = false; cfg.defaultAsked = true; } }
  } catch (e) { }
  // 2.0.1（B-009）：1.x 静态版旧配置里有 autoPrompt:true（且没有 v 标记），首次加载时一次性迁移为 false；
  // 2.0.3 静态版有默认 HTTPS 服务器后仍保留这次迁移（旧静态用户改由 DefaultServerScreen 询问一次是否连接）
  const migrateAutoPrompt = !!savedCfg && savedCfg.v !== 2 && savedCfg.autoPrompt === true;
  if (migrateAutoPrompt) cfg.autoPrompt = false;

  const OpusServer = window.OpusServer = {
    cfg,
    sessionOff: false,      // 本次启动选择「单机模式」
    _asked: false,
    save() { S(KEY, { v: 2, autoPrompt: !!cfg.autoPrompt, enabled: !!cfg.enabled, url: cfg.url || '', local: cfg.local || null, defaultAsked: !!cfg.defaultAsked }); },
    // 2.0.1（B-007）：等标题画面真正显示（含首次引导结束后）再弹默认服务器提示；只在实际打开时置 _asked
    askOnTitle(g) {
      try {
        if (!g || this._asked || this.sessionOff) return false;
        const sc = g.ui.screen;
        const atTitle = sc instanceof TitleScreen || (typeof WhatsNewScreen !== 'undefined' && sc instanceof WhatsNewScreen);
        if (g.state !== 'title' || !atTitle) return false;
        if (HAS_DEFAULT && !cfg.defaultAsked && !cfg.url && !(cfg.local && cfg.local.running)) {
          this._asked = true;
          g.ui.open(new DefaultServerScreen(g));
          return true;
        }
        if (!cfg.autoPrompt) return false;
        this._asked = true;
        g.ui.open(new ServerStartScreen(g));
        return true;
      } catch (e) { return false; }
    },
    defaultServer() { return DEFAULT_SERVER; },
    normUrl,
    activeBase() {
      if (this.sessionOff) return '';
      const loc = cfg.local;
      if (loc && loc.running && loc.port) return 'http://127.0.0.1:' + loc.port;
      if (cfg.enabled && cfg.url) return normUrl(cfg.url);
      return '';
    },
    hasBridge() { return !!bridge(); },
    async ping(base, ms) {
      base = normUrl(base); if (!base) throw new Error('没有填写服务器地址');
      let r; try { r = await jfetch(base + '/api/ping', {}, ms || 5000); } catch (e) { throw new Error('连不上服务器（' + (e && e.name === 'AbortError' ? '超时' : (e.message || e)) + '）'); }
      let j = null; try { j = await r.json(); } catch (e) { }
      if (!r.ok || !j || j.t !== 'opusmc-server') throw new Error('这个地址不是 OpusMC 服务器');
      return j;
    },
    async refreshLocal() {
      const NB = bridge(); if (!NB || typeof NB.serverStatus !== 'function') return;
      try { const j = JSON.parse(NB.serverStatus() || '{}'); if (j && j.running) cfg.local = Object.assign({}, cfg.local || {}, { running: true, port: j.port, discoverPort: j.discoverPort, admin: j.admin || (cfg.local && cfg.local.admin) || '' }); else if (cfg.local) { cfg.local.running = false; this.save(); } } catch (e) { }
    },
    async startLocal(port, discPort) {
      const NB = bridge(); if (!NB) throw new Error('当前环境不能在本机开服务器（只有 APK 版内置）');
      let r; try { r = JSON.parse(NB.serverStart(port | 0, discPort | 0) || '{}'); } catch (e) { throw new Error('启动失败：' + (e.message || e)); }
      if (!r.ok) throw new Error(r.error || '启动失败');
      cfg.local = { running: true, port: r.port, discoverPort: r.discoverPort, admin: r.admin || '' };
      cfg.url = r.url; cfg.enabled = true; this.sessionOff = false; this.save();
      return cfg.local;
    },
    async stopLocal() {
      const NB = bridge(); if (!NB) return;
      try { NB.serverStop(); } catch (e) { }
      if (cfg.local) cfg.local.running = false;
      this.save();
    },
    async discover(ms) {
      const NB = bridge();
      if (!NB || typeof NB.discoverLan !== 'function') return [];
      let arr = []; try { arr = JSON.parse(NB.discoverLan(0, ms || 1400) || '[]') || []; } catch (e) { arr = []; }
      const out = [];
      for (const it of arr) {
        let o = null; try { o = typeof it === 'string' ? JSON.parse(it) : it; } catch (e) { }
        if (!o || o.t !== 'opusmc-server' || !o.port) continue;
        const host = (o.host && o.host !== '127.0.0.1') ? o.host : (location.hostname && location.hostname !== 'localhost' ? location.hostname : '127.0.0.1');
        out.push({ name: o.name || 'OpusMC 服务器', url: 'http://' + host + ':' + o.port, port: o.port, players: o.players || 0, max: o.max || 0, game: o.game || '', exe: !!o.exe, ver: o.ver || '' });
      }
      const seen = {}; return out.filter((x) => (seen[x.url] ? false : (seen[x.url] = 1)));
    },
    /** POST /api/... to the active server (token in body like Account.api) */
    async api(path, body, opts) {
      const base = (opts && opts.base) || this.activeBase();
      if (!base) throw new Error('还没有连接服务器');
      const payload = Object.assign({}, body || {});
      if (typeof Account !== 'undefined' && Account.token) payload._t = Account.token;
      let r;
      try { r = await jfetch(base + path, { method: 'POST', body: JSON.stringify(payload) }, (opts && opts.timeout) || 12000); }
      catch (e) { throw new Error('连不上服务器（' + (e && e.name === 'AbortError' ? '超时' : (e.message || e)) + '）'); }
      let j = null; try { j = await r.json(); } catch (e) { }
      j = j || { error: 'HTTP ' + r.status };
      if (!r.ok || j.error) throw Object.assign(new Error(typeof j.error === 'string' ? j.error : (j.error && j.error.message) || ('HTTP ' + r.status)), { status: r.status });
      return j;
    },
    // 1.7.9 管理员登录改成 挑战值 + HMAC-SHA256（明文密码不上网络）；连到旧服务端（没有 /challenge）自动回退旧方式
    async _admProofLogin(pw) {
      const base = this.activeBase(); if (!base) throw new Error('还没有连接服务器');
      let r0;
      try { r0 = await jfetch(base + '/api/admin/challenge', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' }, 10000); }
      catch (e) { throw new Error('连不上服务器（超时或断网）'); }
      if (!r0.ok) { if (r0.status === 429) throw Object.assign(new Error('尝试太频繁，请稍后再试'), { status: 429 }); const le = new Error('legacy'); le.legacy = true; throw le; }
      let ch = null; try { ch = await r0.json(); } catch (e) { }
      if (!ch || !ch.nonce) { const le = new Error('legacy'); le.legacy = true; throw le; }
      const proof = hmacSHA256Hex(String(pw || ''), (ch.tag || 'opusmc-admin-v1:') + ch.nonce);
      let r;
      try { r = await jfetch(base + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ nonce: ch.nonce, proof: proof }) }, 10000); }
      catch (e) { throw new Error('连不上服务器（超时或断网）'); }
      let j = null; try { j = await r.json(); } catch (e) { }
      j = j || { error: 'HTTP ' + r.status };
      if (!r.ok) throw Object.assign(new Error(j.error || ('HTTP ' + r.status)), { status: r.status });
      this._admTok = j.token || ''; this._admCsrf = j.csrf || '';
      return j;
    },
    async adminApi(action, body, pw) {
      const base = this.activeBase(); if (!base) throw new Error('还没有连接服务器');
      if (pw) this._adminPw = pw;
      // 登录密码既可作第三参传入，也可放在 body.password（APK 面板旧调用方式）；挑战登录只发 proof，不回传明文
      const loginPw = (pw !== undefined ? pw : (action === 'login' && body && body.password !== undefined ? body.password : ''));
      const usePw = loginPw || this._adminPw || (cfg.local && cfg.local.running ? cfg.local.admin : '') || '';
      if (action === 'login') {
        try { const l = await this._admProofLogin(usePw); this._adminPw = usePw; return l; } catch (e) { if (!e.legacy) throw e; /* 旧服务端：走下面旧方式 */ }
      } else if (!this._admTok && usePw) {
        try { await this._admProofLogin(usePw); } catch (e) { if (!e.legacy) throw e; }
      }
      const mkReq = () => {
        const h = { 'Content-Type': 'text/plain' };
        if (this._admTok) h['X-Opus-Admin-Token'] = this._admTok; else h['X-Opus-Admin'] = usePw;
        if (this._admCsrf) h['X-Opus-CSRF'] = this._admCsrf;
        return jfetch(base + '/api/admin/' + action, { method: body === undefined ? 'GET' : 'POST', headers: h, body: body === undefined ? undefined : JSON.stringify(body) }, 10000);
      };
      let r;
      try { r = await mkReq(); } catch (e) { throw new Error('连不上服务器（超时或断网）'); }
      if (r.status === 401 && this._admTok && usePw) {
        this._admTok = '';
        try { await this._admProofLogin(usePw); } catch (e) { if (!e.legacy) throw e; }
        try { r = await mkReq(); } catch (e) { throw new Error('连不上服务器（超时或断网）'); }
      }
      let j = null; try { j = await r.json(); } catch (e) { }
      j = j || { error: 'HTTP ' + r.status };
      if (!r.ok) throw Object.assign(new Error(j.error || ('HTTP ' + r.status)), { status: r.status });
      return j;
    },
    /** official (Mojang) skin without a server: uses the shell's native GET (no CORS in WebView) */
    async fetchSkinDirect(name) {
      name = String(name || '').trim();
      if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) throw new Error('玩家名不对（只能是 1~16 位字母、数字、下划线）');
      const NB = bridge();
      const get = async (url) => {
        if (NB && typeof NB.httpGet === 'function') { const r = JSON.parse(NB.httpGet(url) || '{}'); return { status: r.status || 0, bytes: bytesB64(r.body || '') }; }
        const res = await jfetch(url, {}, 10000); return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
      };
      const tdec = new TextDecoder();
      const r1 = await get('https://api.mojang.com/users/profiles/minecraft/' + encodeURIComponent(name));
      if (r1.status === 404) throw new Error('没有找到这个正版玩家');
      if (r1.status !== 200) throw new Error('查询正版皮肤失败（连不上 Mojang，可以连接 OpusMC 服务器后由服务器代理查询）');
      let id = ''; try { id = JSON.parse(tdec.decode(r1.bytes)).id || ''; } catch (e) { }
      if (!/^[0-9a-fA-F]{32}$/.test(id)) throw new Error('Mojang 返回的数据不对');
      const r2 = await get('https://sessionserver.mojang.com/session/minecraft/profile/' + id);
      if (r2.status !== 200) throw new Error('查询正版皮肤失败（Mojang 皮肤服务器无响应）');
      let skinUrl = '', slim = false;
      try {
        const prof = JSON.parse(tdec.decode(r2.bytes));
        for (const p of prof.properties || []) {
          if (p.name !== 'textures') continue;
          const tex = JSON.parse(tdec.decode(bytesB64(p.value)));
          const sk = tex.textures && tex.textures.SKIN;
          if (sk && sk.url) { skinUrl = sk.url; slim = !!(sk.metadata && sk.metadata.model === 'slim'); }
        }
      } catch (e) { }
      if (!skinUrl) throw new Error('这个正版玩家没有设置皮肤');
      if (!/^https?:\/\/(textures\.minecraft\.net|s3\.amazonaws\.com)\//.test(skinUrl)) throw new Error('皮肤地址不对');
      const r3 = await get(skinUrl);
      if (r3.status !== 200 || r3.bytes.length < 64 || r3.bytes[0] !== 0x89 || r3.bytes[1] !== 0x50) throw new Error('下载皮肤图片失败');
      return { name, png: b64bytes(r3.bytes), slim };
    },
  };

  if (migrateAutoPrompt) { try { OpusServer.save(); } catch (e) { } }

  // ---- hook 1: RoomService.base() → 配置的服务器（联机 / 账号 / 皮肤 / 反馈 / 服务器 AI 都走它）----
  const origBase = RoomService.base.bind(RoomService);
  RoomService.base = function () { const u = OpusServer.activeBase(); return u || origBase(); };
  const origApi = RoomService.api.bind(RoomService);
  RoomService.api = async function (path, body) {
    if (!this.base() && String(path).indexOf('/api/skin') === 0) {
      const name = new URLSearchParams(String(path).split('?')[1] || '').get('name') || '';
      return await OpusServer.fetchSkinDirect(name);
    }
    return origApi(path, body);
  };

  // ---- hook 2: server-aware Account (unlock.js replaced update/refresh with local-only stubs) ----
  if (typeof Account !== 'undefined') {
    Account.refresh = async function () {
      if (!this.token || !RoomService.base()) return this.data;
      try { const j = await this.api('/api/account/me'); if (j && j.account) { this.data = j.account; this.save(); } } catch (e) { }
      return this.data;
    };
    Account.update = async function (fields) {
      if (this.token && this.data && this.data.id && RoomService.base()) {
        try { const j = await this.api('/api/account/update', fields || {}); if (j && j.account) { this.data = j.account; this.save(); } return this.data; } catch (e) { }
      }
      Object.assign(this.data || (this.data = {}), fields || {}); this.save(); return this.data;
    };
    Account.serverAccount = function () { return !!(this.token && this.data && this.data.id); };
    Account.serverRegister = async function (name, password) { const j = await this.api('/api/account/register', { name: name, password: password }); this.took(j); return j; };
    Account.serverLogin = async function (name, password) { const j = await this.api('/api/account/login', { name: name, password: password }); this.took(j); return j; };
    Account.serverCodeLogin = async function (code) { const j = await this.api('/api/account/code', { code: code }); this.took(j); return j; };
    Account.serverLogout = async function () {
      try { if (this.token && RoomService.base()) await this.api('/api/account/logout', {}); } catch (e) { }
      this.token = ''; this.data = null;
      // (unlock.js deleted: back to the local guest profile so capes / skins / cosmetics stay unlocked for single-player)
      if (!this.data) this.data = { name: '玩家', super: true, unlocks: { follow: true, triple: true }, owned: [], skin: null, roomKey: 'local' };
      this.save();
    };
  }

  // ---- hook 3: 启动时选择服务器（标题画面出现后弹一次）----
  try {
    const origStartTitle = Game.prototype.startTitle;
    Game.prototype.startTitle = function () {
      const r = origStartTitle.apply(this, arguments);
      const g = this;
      try {
        OpusServer.refreshLocal().then(() => {
          if (OpusServer._asked || OpusServer.sessionOff) return;
          if (g.state !== 'title') return;
          // 等标题画面真正显示再问；首次引导/协议/更新提示结束后由 Onboarding 再调 askOnTitle（B-007）
          setTimeout(() => { try { OpusServer.askOnTitle(g); } catch (e) { } }, 420);
        });
      } catch (e) { }
      return r;
    };
  } catch (e) { }

  // ======================= UI =======================
  const AI_TH = ['关', '低', '中', '高'];
  const AI_CFG_KEY = 'opusmc-server-ai';
  const dur = (s) => { s = Math.max(0, s | 0); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return (h ? h + ' 小时 ' : '') + m + ' 分钟'; };
  const mb = (n) => (Math.round((n || 0) / 1048576 * 10) / 10) + ' MB';
  function go(screen, next) { try { screen.game.ui.hideInput(); } catch (e) { } screen.game.ui.open(next); }
  function openScreen(g, next) { try { g.ui.hideInput(); } catch (e) { } g.ui.open(next); }

  // ---------- 首次启动：是否连接默认服务器（APK 默认连服主自己的服务器 47.242.67.107:8780） ----------
  class DefaultServerScreen extends MenuScreen {
    constructor(game) { super(game, '默认服务器'); this.busy = false; this.err = ''; this.layout(); }
    layout() {
      const u = this.game.ui, cx = u.w / 2, y0 = Math.max(104, Math.floor(u.h / 2) + 12);
      this.widgets = [
        { x: cx - 110, y: y0, w: 220, h: 22, label: this.busy ? '正在连接…' : '连接默认服务器（推荐）', gold: true, enabled: !this.busy, onClick: () => this.connect() },
        { x: cx - 110, y: y0 + 28, w: 220, h: 22, label: '先不连接（单机游玩）', enabled: !this.busy, onClick: () => this.skip() },
        { x: cx - 110, y: y0 + 56, w: 220, h: 22, label: '自建 / 局域网服务器…', enabled: !this.busy, onClick: () => { OpusServer.cfg.defaultAsked = true; OpusServer.save(); openScreen(this.game, new ServerConfigScreen(this.game, new TitleScreen(this.game), { custom: true })); } },
      ];
      this.note = this.busy ? '正在连接默认服务器…' : (this.err || '');
      this.noteColor = this.err ? '#FF8080' : '#FFFF55';
      this.noteY = u.h - 10;
    }
    drawExtra(ui) {
      const c = ui.ctx, cx = ui.w / 2, y = 30;
      const lines = [
        '已内置 OpusMC 官方服务器',
        '是否连接？',
        '登录、联机、云存档和免费 AI 需要连接服务器；',
        '选「不连接」也能单机玩，之后可在「选项…」→「服务器…」里连接。',
      ];
      lines.forEach((t, i) => Font.center(c, fitText(t, ui.w - 16), cx, y + i * 14, i === 0 ? '#FFE070' : '#C8C8C8'));
      if (this.note) Font.center(c, fitText(this.note, ui.w - 16), cx, this.noteY != null ? this.noteY : ui.h - 10, this.noteColor || '#FFFF55');
    }
    async connect() {
      if (this.busy) return;
      this.busy = true; this.err = ''; this.layout();
      let ok = false, msg = '';
      try { const j = await OpusServer.ping(DEFAULT_SERVER, 6000); ok = true; msg = '已连接默认服务器：' + (j.name || 'OpusMC 服务器'); }
      catch (e) { msg = '已设为默认服务器，但暂时连不上（' + ((e && e.message) || e) + '）'; }
      OpusServer.cfg.url = DEFAULT_SERVER; OpusServer.cfg.enabled = true; OpusServer.cfg.defaultAsked = true; OpusServer.sessionOff = false; OpusServer.save();
      try { this.game.ui.message(msg, ok ? '#55FF55' : '#FFFF55'); } catch (e) { }
      openScreen(this.game, new TitleScreen(this.game));
    }
    skip() {
      OpusServer.cfg.enabled = false; OpusServer.cfg.defaultAsked = true; OpusServer.sessionOff = true; OpusServer.save();
      openScreen(this.game, new TitleScreen(this.game));
    }
  }

  // ---------- 启动选择：单机 / 连接服务器 / 本机开服务器 ----------
  class ServerStartScreen extends MenuScreen {
    constructor(game) { super(game, '选择服务器'); this.busy = ''; this.layout(); }
    layout() {
      const u = this.game.ui, cx = u.w / 2, y0 = Math.max(70, ui_y0(u));
      const base = OpusServer.activeBase();
      this.widgets = [
        { x: cx - 110, y: y0, w: 220, h: 22, label: '不用服务器（单机游玩）', onClick: () => { OpusServer.sessionOff = true; this.singleDone = true; openScreen(this.game, new TitleScreen(this.game)); } },
        { x: cx - 110, y: y0 + 28, w: 220, h: 22, label: '连接服务器', gold: !!base, onClick: () => openScreen(this.game, new ServerConfigScreen(this.game, this, { connect: true })) },
        { x: cx - 110, y: y0 + 56, w: 220, h: 22, label: OpusServer.hasBridge() ? '本机开服务器（内置，推荐）' : '本机开服务器（仅 APK 版内置）', enabled: OpusServer.hasBridge(), onClick: () => openScreen(this.game, new LocalServerScreen(this.game, this)) },
        { x: cx - 110, y: y0 + 84, w: 220, h: 22, label: '自动搜索局域网服务器', onClick: () => openScreen(this.game, new ServerConfigScreen(this.game, this, { connect: true, discover: true })) },
        { x: cx - 110, y: y0 + 116, w: 220, h: 18, label: '返回', onClick: () => openScreen(this.game, new TitleScreen(this.game)) },
      ];
    }
    drawExtra(ui) {
      const c = ui.ctx, cx = ui.w / 2, y = Math.max(70, ui_y0(ui));
      Font.center(c, OpusServer.activeBase() ? '当前：已连接 OpusMC 服务器' : '当前：单机（没有连接服务器）', cx, y - 14, OpusServer.activeBase() ? '#A0E0A0' : '#A0A0A0');
    }
  }
  function ui_y0(u) { return Math.floor(u.h / 4 + 6); }
  // form fields + one-line note drawn by ourselves (FormScreen.drawFields puts the note at h-52, which collides on 400x240)
  function psFields(s, ui, noNote) {
    const c = ui.ctx;
    for (const k in s.fields) {
      const r = s.fields[k];
      Font.draw(c, r.label, r.x, r.y - 11, '#A0A0A0');
      ui.nine(s.field === k ? 'text_field_hl' : 'text_field', r.x, r.y, r.w, r.h, 1);
      if (s.field !== k) Font.draw(c, String(s[k] || ''), r.x + 4, r.y + 6, '#E0E0E0');
    }
    if (!noNote && s.note) Font.center(c, fitText(s.note, ui.w - 12), ui.w / 2, s.noteY != null ? s.noteY : ui.h - 10, s.noteColor);
  }

  // ---------- 服务器连接（玩家只看到「官方服务器 / 自建服务器」，不显示具体地址） ----------
  class ServerConfigScreen extends FormScreen {
    constructor(game, parent, opts) {
      super(game, '服务器', parent);
      this.custom = !!(opts && opts.custom) || !HAS_DEFAULT;
      this.url = '';
      this.server = null; this.found = []; this._pick = 0; this.busy = ''; this.landisc = false;
      this.field = null;
      this.layout();
      if (!this.custom && OpusServer.activeBase()) this.test(false);
    }
    layout() {
      const u = this.game.ui, cx = u.w / 2, w = Math.min(340, u.w - 30), bx = cx - w / 2;
      this.fields = {}; this.field = null;
      const W = [];
      if (this.custom) {
        this.addField('url', bx, 44, w, '服务器地址（自建 / 局域网，例如 192.168.1.5:8780）', 80, (v) => v.replace(/[^A-Za-z0-9_.:\/\[\]-]/g, ''));
        const y0 = 74, bw = Math.min(104, Math.floor((w - 8) / 3));
        const B = (i, j, label, onClick, extra) => Object.assign({ x: bx + i * (bw + 4), y: y0 + j * 24, w: bw, h: 20, label, onClick, enabled: !this.busy }, extra || {});
        W.push(
          B(0, 0, '测试并连接', () => this.test(true), { gold: true }),
          B(1, 0, '仅保存', () => { const v = normUrl(this.url); if (!v) { this.say('请填写服务器地址', true); return; } OpusServer.cfg.url = v; OpusServer.cfg.enabled = true; OpusServer.sessionOff = false; OpusServer.save(); this.say('已保存自建服务器地址'); }),
          B(2, 0, '返回', () => { if (HAS_DEFAULT) { this.custom = false; this.url = ''; this.server = null; this.found = []; this.layout(); } else this.back(); }),
          B(0, 1, '自动搜索', () => this.discover(), { enabled: !this.busy && OpusServer.hasBridge() })
        );
        if (OpusServer.hasBridge()) W.push(B(1, 1, '本机服务器', () => openScreen(this.game, new LocalServerScreen(this.game, this)), { enabled: !this.busy }));
      } else {
        W.push(
          { x: bx, y: 64, w: w, h: 22, label: this.busy || '连接官方服务器（推荐）', gold: true, enabled: !this.busy, onClick: () => this.connectDefault() },
          { x: bx, y: 92, w: w, h: 22, label: '账号登录', enabled: !this.busy, onClick: () => openScreen(this.game, new ServerAuthScreen(this.game, this)) },
          { x: bx, y: 120, w: w, h: 22, label: '自建 / 局域网服务器…', enabled: !this.busy, onClick: () => { this.custom = true; this.url = ''; this.server = null; this.found = []; this.layout(); } },
          { x: bx, y: u.h - 30, w: 98, h: 20, label: '返回', enabled: !this.busy, onClick: () => this.back() }
        );
        if (OpusServer.hasBridge()) {
          W.splice(3, 0, { x: bx, y: 148, w: w, h: 22, label: '本机开服务器…', enabled: !this.busy, onClick: () => openScreen(this.game, new LocalServerScreen(this.game, this)) });
        }
      }
      this.widgets = W;
    }
    submit() {
      try { this.game.ui.hideInput(); } catch (e) { }
      this.field = null;
      if (this.custom) this.test(true); else this.connectDefault();
    }
    connectDefault() {
      if (this.busy || !DEFAULT_SERVER) return;
      this.url = DEFAULT_SERVER;
      this.test(true);
    }
    async test(connect) {
      if (this.busy) return;
      const target = this.custom ? normUrl(this.url) : DEFAULT_SERVER;
      if (!target) { this.say('请填写服务器地址', true); return; }
      this.busy = '连接中…'; this.layout();
      try {
        const j = await OpusServer.ping(target);
        this.server = j;
        if (connect) {
          OpusServer.cfg.url = target; OpusServer.cfg.enabled = true; OpusServer.sessionOff = false; OpusServer.save();
          this.url = target;
          this.say('已连接：' + (j.name || 'OpusMC 服务器') + ' · 玩家 ' + (j.players || 0) + '/' + (j.maxOnline || 0));
        } else this.say('已连接：' + (j.name || 'OpusMC 服务器'));
      } catch (e) { this.server = null; this.say(e.message || String(e), true); }
      this.busy = '';
      if (this.game.ui.screen === this) this.layout();
    }
    async discover() {
      if (!OpusServer.hasBridge()) { this.say('自动搜索只在 APK 版可用（会发 UDP 广播）', true); return; }
      this.landisc = true; this.say('正在搜索局域网服务器…');
      try { this.found = await OpusServer.discover(1500); } catch (e) { this.found = []; }
      this.landisc = false;
      if (this.game.ui.screen === this) {
        if (this.found.length) {
          const f = this.found[this._pick % this.found.length]; this._pick = (this._pick || 0) + 1;
          this.url = f.url; this.layout();
          await this.test(true);
          this.say('找到 ' + this.found.length + ' 台：' + this.found.map((x) => x.name).join('、').slice(0, 40) + (this.found.length > 1 ? '（再点自动搜索换下一台）' : '，已直连'));
        } else this.say('局域网里没有找到服务器（对方要开着服务器且在同一 Wi-Fi）', true);
      }
    }
    drawExtra(ui) {
      if (this.custom) psFields(this, ui);
      const cx = ui.w / 2, s = this.server;
      if (!this.custom) {
        const lines = [];
        if (s) {
          lines.push('已连接：' + (s.name || 'OpusMC 服务器'));
          lines.push('在线玩家：' + (s.players || 0) + ' / ' + (s.maxOnline || 0) + (s.motd ? ' · ' + s.motd : ''));
          let who = '未登录'; try { if (typeof Account !== 'undefined' && Account.serverAccount && Account.serverAccount()) who = '已登录 ' + Account.name; } catch (e) { }
          lines.push('账号：' + who);
        } else if (!OpusServer.activeBase()) lines.push('当前状态：未连接服务器');
        else lines.push('正在读取服务器信息…');
        lines.forEach((t, i) => Font.center(ui.ctx, fitText(t, ui.w - 12), cx, 180 + i * 13, '#B8D8F0'));
        if (this.note) Font.center(ui.ctx, fitText(this.note, ui.w - 12), cx, ui.h - 10, this.noteColor || '#A0A0A0');
      } else {
        const lines = [];
        if (this.server) lines.push('已连接：' + (this.server.name || 'OpusMC 服务器') + ' · 玩家 ' + (this.server.players || 0) + '/' + (this.server.maxOnline || 0));
        else lines.push('自建 / 局域网服务器：填写地址后测试连接');
        if (this.landisc) lines.push('正在搜索局域网服务器…');
        lines.forEach((t, i) => Font.center(ui.ctx, fitText(t, ui.w - 12), cx, 130 + i * 13, '#B8D8F0'));
        if (this.note) Font.center(ui.ctx, fitText(this.note, ui.w - 12), cx, ui.h - 10, this.noteColor || '#A0A0A0');
      }
    }
  }

  // ---------- 本机服务器（APK 内置 Java 服务器） ----------
  class LocalServerScreen extends FormScreen {
    constructor(game, parent) {
      super(game, '本机服务器', parent);
      const loc = OpusServer.cfg.local || {};
      this.port = String(loc.port || 8780); this.disc = String(loc.discoverPort || 8780);
      this.st = null; this.busy = false; this.field = null;
      this.refresh(); this.layout();
    }
    refresh() {
      const NB = bridge(); if (!NB || typeof NB.serverStatus !== 'function') { this.st = { running: false }; return; }
      try { this.st = JSON.parse(NB.serverStatus() || '{}'); } catch (e) { this.st = { running: false }; }
    }
    layout() {
      const u = this.game.ui, cx = u.w / 2, w = Math.min(320, u.w - 30), bx = cx - w / 2;
      this.fields = {};
      this.addField('port', bx, 52, 100, '游戏端口', 5, (v) => v.replace(/[^0-9]/g, ''));
      this.addField('disc', bx + 112, 52, 100, '局域网发现端口', 5, (v) => v.replace(/[^0-9]/g, ''));
      const running = !!(this.st && this.st.running);
      this.widgets = [
        { x: bx, y: 82, w: 150, h: 22, label: running ? '重启服务器' : '启动本机服务器', gold: !running, enabled: !this.busy && OpusServer.hasBridge(), onClick: () => this.start() },
        { x: bx + 156, y: 82, w: 150, h: 22, label: '停止服务器', enabled: running && !this.busy, onClick: () => this.stop() },
      ];
      if (running) this.widgets.push({ x: bx, y: 108, w: 150, h: 22, label: '服务器面板（管理）', onClick: () => openScreen(this.game, new ServerPanelScreen(this.game, this)) });
      this.widgets.push({ x: bx + 156, y: 108, w: 150, h: 22, label: '返回', onClick: () => this.back() });
    }
    async start() {
      if (!OpusServer.hasBridge()) { this.say('只有 APK 版内置本机服务器；电脑上请运行 OpusMC-Server-1.0.exe 后在这里填它的地址', true); return; }
      this.busy = true; this.layout(); this.say('正在启动本机服务器…');
      try { await OpusServer.startLocal(parseInt(this.port, 10) || 8780, parseInt(this.disc, 10) || 8780); this.say('本机服务器已启动'); }
      catch (e) { this.say('启动失败：' + (e.message || e), true); }
      this.busy = false; this.refresh(); this.after();
    }
    async stop() {
      this.busy = true; await OpusServer.stopLocal(); this.busy = false; this.refresh(); this.after(); this.say('已停止');
    }
    after() { if (this.game.ui.screen === this) this.layout(); }
    drawExtra(ui) {
      psFields(this, ui);
      const cx = ui.w / 2, st = this.st || {}; const loc = OpusServer.cfg.local || {};
      let ip = '127.0.0.1';
      try { const NB = bridge(); if (NB && typeof NB.getLanIp === 'function') { const v = NB.getLanIp(); if (typeof v === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(v)) ip = v; } } catch (e) { }
      const lines = st.running ? [
        '状态：运行中 · 玩家 ' + (st.players || 0) + ' 人',
        '本机地址：http://127.0.0.1:' + (st.port || loc.port),
        '局域网地址：http://' + ip + ':' + (st.port || loc.port) + '（同一 Wi-Fi 的朋友填这个）',
        '管理密码：' + (st.admin || loc.admin || '-') + '   （服务器面板登录用，只在本机显示）',
        '账号/存档/AI 配置都存在手机里（应用私有目录 opusmc-server）',
      ] : ['状态：未启动。点「启动本机服务器」后会自动连接为当前服务器。', '启动后：玩家可在同一 Wi-Fi 下「自动搜索」或手动填上面的局域网地址联机。'];
      lines.forEach((t, i) => Font.center(ui.ctx, fitText(t, ui.w - 12), cx, 142 + i * 15, st.running ? '#C8E8C8' : '#A0A0A0'));
    }
  }

  // ---------- 云端小数据：只同步体积很小的玩家配置，不含游戏存档 ----------
  // 2.4.8 扩大小数据范围：设置/键位/触控布局、皮肤披风与手绘披风、本地皮肤、AI 配置与授权偏好、
  // 点按长按触控设置。AI 对话记录、本地模组/材质包、账号令牌、服务器地址与遥测编号仍然不上云。
  const SMALL_KEYS = ['mcjs-settings', 'mcjs-look', 'mcjs-localskins', 'mcjs-custom-cape',
    'opusmc-ai-own', 'opusmc-ai', 'opusmc-ai-scopes', 'opusmc-ai-maxtok', 'opusmc-touch-ring'];
  const SMALL_MAX = 32768; // UTF-8 字节数；服务端上限 32 KB（合计与单项均为 32 KB，Go 的 len 按字节计算）
  // 服务端按 UTF-8 字节数检查：中文/表情在本地按 JS 字符数会被低估，这里按服务端同一口径计算
  function utf8Len(s) {
    s = String(s);
    if (typeof TextEncoder !== 'undefined') { try { return new TextEncoder().encode(s).length; } catch (e) { } }
    let n = 0;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xD800 && c <= 0xDBFF && i + 1 < s.length && s.charCodeAt(i + 1) >= 0xDC00 && s.charCodeAt(i + 1) <= 0xDFFF) { n += 4; i++; }
      else n += 3;
    }
    return n;
  }
  function smallSizeText(n) { return n < 1024 ? (n + ' 字节') : ((n / 1024).toFixed(1).replace(/\.0$/, '') + ' KB'); }
  const smallData = {
    keys: SMALL_KEYS, max: SMALL_MAX,
    label(k) {
      return ({
        'mcjs-settings': '游戏设置 / 键位 / 触控布局', 'mcjs-look': '外观搭配', 'mcjs-localskins': '本地自定义皮肤',
        'mcjs-custom-cape': '手绘披风', 'opusmc-ai-own': '自有 AI 配置', 'opusmc-ai': 'AI 模型配置',
        'opusmc-ai-scopes': 'AI 授权偏好', 'opusmc-ai-maxtok': 'AI 输出上限', 'opusmc-touch-ring': '触控点按设置',
      })[k] || k;
    },
    collect() {
      const ls = {};
      for (let i = 0; i < SMALL_KEYS.length; i++) {
        const k = SMALL_KEYS[i]; let v = null, ok = true;
        try { v = localStorage.getItem(k); } catch (e) { ok = false; }
        if (ok) ls[k] = v === null ? null : String(v); // (读取异常时跳过，绝不把云端原来的值当 null 清掉)
      }
      return { v: 1, ls };
    },
    // 与服务端 profile-put 的算法一致：只统计每个 String 值的 UTF-8 字节数（不计 key 和 JSON 外壳）
    sizeOf(p) {
      const ls = (p && p.ls) || {}; let n = 0;
      for (const k of Object.keys(ls)) { const v = ls[k]; if (typeof v === 'string') n += utf8Len(v); }
      return n;
    },
    overKey(p) {
      const ls = (p && p.ls) || {};
      for (const k of Object.keys(ls)) { const v = ls[k]; if (typeof v === 'string' && utf8Len(v) > SMALL_MAX) return k; }
      return '';
    },
    apply(p) {
      const ls = (p && p.ls) || {}; const out = { n: 0, failed: [] };
      for (const k of Object.keys(ls)) {
        if (SMALL_KEYS.indexOf(k) < 0) continue;
        try { if (ls[k] === null) localStorage.removeItem(k); else { localStorage.setItem(k, String(ls[k])); out.n++; } } catch (e) { out.failed.push(k); }
      }
      return out;
    },
  };

  // 2.4.8：服务器账号里还有独立的一份 skin / settings（登录时 Account.applySettings 会直接采用账号的 settings）。
  // 上传 / 恢复小数据时把这两项一并同步到账号，避免另一端登录时被旧账号皮肤/旧设置覆盖，或下一次登录把恢复的设置改回去。
  async function syncAccountProfile(ls) {
    try {
      if (typeof Account === 'undefined' || !Account.update || !ls || typeof ls !== 'object') return;
      const patch = {};
      if (Object.prototype.hasOwnProperty.call(ls, 'mcjs-look')) {
        let look = null; try { look = ls['mcjs-look'] ? JSON.parse(ls['mcjs-look']) : null; } catch (e) { look = null; }
        patch.skin = (look && typeof look === 'object' && !Array.isArray(look)) ? look : null;
      }
      if (Object.prototype.hasOwnProperty.call(ls, 'mcjs-settings')) {
        let st = null; try { st = JSON.parse(ls['mcjs-settings'] || 'null'); } catch (e) { st = null; }
        if (st && typeof st === 'object') {
          const ss = {}, aks = (typeof ACCOUNT_SETTINGS !== 'undefined') ? ACCOUNT_SETTINGS : [];
          for (const k of aks) if (st[k] !== undefined) ss[k] = st[k];
          if (Object.keys(ss).length) patch.settings = ss;
        }
      }
      if (Object.keys(patch).length) await Account.update(patch);
    } catch (e) { }
  }

  // ---------- 服务器账号：默认不登录；登录方式二选一 = 名称+密码 / 识别码（都要填服务器地址；已配默认服务器时自动预填） ----------
  const AUTH_DEFAULT = DEFAULT_SERVER || '';
  function guestProfile() { return { name: '玩家', super: true, unlocks: { follow: true, triple: true }, owned: [], skin: null, roomKey: 'local' }; }

  class ServerAuthScreen extends FormScreen {
    // 也可以被 new LoginScreen(g, next[, offline]) 或 new AccountScreen(g, parent) 调用（见下方把这两个名字指过来）
    constructor(game, parentOrNext, offline) {
      var p = null, n = null, off = null;
      if (typeof parentOrNext === 'function') { n = parentOrNext; off = (typeof offline === 'function') ? offline : null; }
      else p = parentOrNext || null;
      super(game, '账号登录', p);
      this.next = n; this.offlineCb = off; this.pauses = false; this.titleY = 14;
      this.mode = (typeof Account !== 'undefined' && Account.serverAccount && Account.serverAccount()) ? 'in' : 'menu';
      this.url = OpusServer.activeBase() || AUTH_DEFAULT || '';
      this.customServer = !AUTH_DEFAULT || !!(this.url && normUrl(this.url) !== AUTH_DEFAULT);
      if (this.customServer && !AUTH_DEFAULT && this.url) this.url = '';
      this.name = ''; this.password = ''; this.code = ''; this.info = ''; this.shownCode = ''; this.busy = false; this.field = null;
      this.layout();
    }
    layout() {
      const keep = this.field;
      const u = this.game.ui, cx = u.w / 2, W = Math.min(340, u.w - 24), bx = cx - W / 2;
      const logged = typeof Account !== 'undefined' && Account.serverAccount && Account.serverAccount();
      if (logged && this.mode === 'menu') this.mode = 'in';
      if (!logged && this.mode === 'in') this.mode = 'menu';
      this.fields = {}; this.widgets = []; this.field = null;
      const en = !this.busy;
      const mk = (x, y, w, label, onClick, extra) => Object.assign({ x: x, y: y, w: w, h: 20, label: label, enabled: en, onClick: onClick }, extra || {});
      if (this.mode === 'menu') {
        this.title = '账号登录';
        const y0 = 78;
        this.widgets = [
          mk(bx, y0, W, '名称 + 密码登录', () => { this.mode = 'password'; this.note = ''; this.info = ''; this.layout(); }, { gold: true }),
          mk(bx, y0 + 26, W, '识别码登录', () => { this.mode = 'code'; this.note = ''; this.info = ''; this.layout(); }),
          mk(bx, y0 + 52, W, '先不登录（本地游玩）', () => this.skip()),
          OpusServer.hasBridge() ? mk(bx, y0 + 78, W, '本机服务器（本地注册游玩）', () => openScreen(this.game, new LocalServerScreen(this.game, this))) : null,
          mk(bx + (W - 98) / 2, u.h - 30, 98, '返回', () => this.back()),
        ].filter(Boolean);
      } else if (this.mode === 'password' || this.mode === 'code') {
        const isPw = this.mode === 'password';
        this.title = isPw ? '名称 + 密码登录' : '识别码登录';
        if (this.customServer) this.addField('url', bx, 46, W, '服务器地址（自建 / 局域网）', 80, (v) => v.replace(/[^A-Za-z0-9_.:\/\[\]-]/g, ''));
        const bw = Math.floor((W - 8) / 2);
        const srvSw = AUTH_DEFAULT ? mk(bx, u.h - 30, bw, this.customServer ? '使用官方服务器' : '自建服务器…', () => this.toggleServer()) : null;
        if (isPw) {
          const nw = Math.min(156, W - 4);
          this.addField('name', bx, 88, nw, '账号名（3~16 位）', 16, (v) => v.replace(/[^A-Za-z0-9_]/g, '').slice(0, 16));
          this.addField('password', bx + nw + 8, 88, W - nw - 8, '密码（6~64 位）', 64);
          this.widgets = [
            mk(bx, 114, bw, '登录', () => this.do('login'), { gold: true }),
            mk(bx + bw + 8, 114, W - bw - 8, '注册新账号', () => this.do('register')),
            srvSw || mk(bx, u.h - 30, W, '返回', () => this.toMenu()),
            AUTH_DEFAULT ? mk(bx + bw + 8, u.h - 30, W - bw - 8, '返回', () => this.toMenu()) : null,
          ].filter(Boolean);
        } else {
          this.addField('code', bx, 88, 156, '识别码（XXXX-XXXX-XXXX-XXXX）', 19, (v) => v.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 19));
          this.widgets = [
            mk(bx, 114, bw, '识别码登录', () => this.do('code'), { gold: true }),
            srvSw || mk(bx + bw + 8, 114, W - bw - 8, '返回', () => this.toMenu()),
            AUTH_DEFAULT ? mk(bx + bw + 8, u.h - 30, W - bw - 8, '返回', () => this.toMenu()) : null,
          ].filter(Boolean);
        }
      } else {
        this.title = '服务器账号';
        const bw = Math.floor((W - 8) / 3);
        const W3 = (i, j, label, onClick, extra) => mk(bx + i * (bw + 4), 78 + j * 24, bw, label, onClick, extra);
        this.widgets = [
          W3(0, 0, '查看识别码', () => this.do('codeinfo'), { enabled: en && logged }),
          W3(1, 0, '重置识别码', () => this.do('reset'), { enabled: en && logged }),
          W3(2, 0, '退出登录', () => this.do('logout'), { enabled: en && logged, gold: true }),
          W3(0, 1, '上传小数据', () => this.do('upload'), { enabled: en && logged }),
          W3(1, 1, '恢复小数据', () => this.do('download'), { enabled: en && logged }),
          W3(2, 1, '返回', () => this.back()),
          mk(bx, 126, W, '复制识别码', () => this.copyCode(), { enabled: en && logged }),
        ];
      }
      // A phone keyboard changes the viewport size → ui.resize() → layout(). Keep the field being edited
      // alive instead of dropping its focus and making the next keystrokes go nowhere.
      if (keep && this.mode !== 'menu' && this.mode !== 'in' && this.fields[keep]) this.focus(keep);
    }
    toggleServer() {
      if (this.busy) return;
      try { this.game.ui.hideInput(); } catch (e) { }
      if (this.customServer) { this.customServer = false; this.url = AUTH_DEFAULT || ''; }
      else { this.customServer = true; this.url = ''; }
      this.field = null; this.note = ''; this.info = '';
      this.layout();
    }
    toMenu() { this.mode = 'menu'; this.note = ''; this.info = ''; this.shownCode = ''; this.password = ''; this.code = ''; this.layout(); }
    skip() {
      // 与旧 LoginScreen 的「离线游玩」一致：有离线回调就回去；否则走 done()（有 next 就去下一屏，没有就返回上一屏）
      if (this.offlineCb) { try { this.offlineCb(); return; } catch (e) { } }
      this.done();
    }
    done() { if (this.next) { const n = this.next; this.next = null; try { n(); } catch (e) { } } else this.back(); }
    submit() {
      try { this.game.ui.hideInput(); } catch (e) { }
      this.field = null;
      if (this.mode === 'password') this.do('login'); else if (this.mode === 'code') this.do('code');
    }
    applyUrl() {
      let u = '';
      if (this.customServer) { u = normUrl(this.url); if (!u) throw new Error('请填写服务器地址'); }
      else { u = normUrl(AUTH_DEFAULT); if (!u) throw new Error('当前没有可用服务器'); }
      OpusServer.cfg.url = u; OpusServer.cfg.enabled = true; OpusServer.sessionOff = false; OpusServer.save();
      this.url = u;
      return u;
    }
    afterLoginMsg(msg) {
      if (this.next) { const n = this.next; this.next = null; try { n(); } catch (e) { } return; }
      this.say(msg, false); this.mode = 'in'; this.info = ''; this.shownCode = '';
      if (this.game.ui.screen === this) this.layout();
    }
    async do(what) {
      if (this.busy) return;
      try { this.game.ui.hideInput(); } catch (e) { }
      this.field = null;
      if (what === 'logout') {
        try { await Account.serverLogout(); } catch (e) { }
        this.mode = 'menu'; this.info = ''; this.shownCode = ''; this.password = ''; this.code = '';
        this.note = '已退出登录：可选「识别码登录」或「名称 + 密码登录」'; this.noteColor = '#A0A0A0';
        this.busy = false; this.layout(); return;
      }
      this.busy = true; this.layout();
      try {
        if (what === 'login' || what === 'register' || what === 'code') {
          this.applyUrl();
          if (what === 'code') {
            const c = String(this.code || '').trim();
            if (!c) throw new Error('请填写识别码');
            await Account.serverCodeLogin(c.replace(/-/g, ''));
            this.busy = false; this.afterLoginMsg('识别码登录成功：' + Account.name); return;
          }
          if (!this.name || !this.password) throw new Error('请填写账号名和密码');
          if (what === 'register') { await Account.serverRegister(this.name, this.password); this.busy = false; this.afterLoginMsg('注册并登录成功：' + Account.name + '（账号存在服务器上）'); }
          else { await Account.serverLogin(this.name, this.password); this.busy = false; this.afterLoginMsg('登录成功：' + Account.name); }
          return;
        }
        if (what === 'codeinfo') {
          if (!Account.serverAccount()) throw new Error('先登录账号');
          const j = await OpusServer.api('/api/account/my-code', {}); this.shownCode = j.code || ''; this.info = '识别码：' + (this.shownCode || '-'); this.say('识别码只在登录状态下显示，别给别人；可点「复制识别码」');
        } else if (what === 'reset') {
          if (!Account.serverAccount()) throw new Error('先登录账号');
          const j = await OpusServer.api('/api/account/reset-code', {}); this.shownCode = j.code || ''; this.info = '新识别码：' + (this.shownCode || '-'); this.say('识别码已重置，旧码失效');
        } else if (what === 'upload') {
          if (!Account.serverAccount()) throw new Error('先登录账号');
          const prof = smallData.collect(), sz = smallData.sizeOf(prof), over = smallData.overKey(prof);
          if (over) throw new Error('「' + smallData.label(over) + '」超过 32 KB 上限：请精简后再传');
          if (sz > SMALL_MAX) throw new Error('云端小数据共约 ' + smallSizeText(sz) + '，超过 32 KB 上限：请删掉几张本地皮肤，或精简手绘披风 / AI 配置后再传');
          const j = await OpusServer.api('/api/account/profile-put', { profile: prof });
          await syncAccountProfile(prof.ls);
          this.info = '已上传 · ' + smallSizeText(sz) + ' / 32 KB · ' + new Date(j.at || Date.now()).toLocaleString();
          this.say('云端小数据已保存：设置/键位/触控布局 · 外观与手绘披风 · 本地皮肤 · AI 配置与授权偏好');
        } else if (what === 'download') {
          if (!Account.serverAccount()) throw new Error('先登录账号');
          const j = await OpusServer.api('/api/account/profile-get', {});
          if (!j.profile || !j.profile.ls) throw new Error('云端还没有保存过小数据');
          const r = smallData.apply(j.profile), failedN = r.failed.length;
          this.info = '已恢复 ' + r.n + ' 项' + (failedN ? ('，' + failedN + ' 项写入失败') : '') + '（' + new Date(j.at || Date.now()).toLocaleString() + '）';
          if (failedN) {
            this.busy = false; if (this.game.ui.screen === this) this.layout();
            this.say('有 ' + failedN + ' 项没能写入本机（' + r.failed.map((k) => smallData.label(k)).join('、') + '）：本地存储空间不足？清理空间后再点「恢复小数据」', true);
            return;
          }
          // 2.4.8：把恢复后的外观与设置同步到服务器账号，避免重载后皮肤仍被账号旧值盖住、下次登录设置又被改回旧的
          await syncAccountProfile(j.profile.ls);
          // 2.4.8：在游戏里（暂停菜单 → 选项 → 账号…）恢复小数据时，重新载入前先保存当前世界，避免刚玩的进度丢失
          if (this.game && this.game.state === 'play' && this.game.worldMeta) {
            this.busy = true; this.note = '小数据已恢复，正在保存当前世界…'; this.noteColor = '#A0A0A0';
            if (this.game.ui.screen === this) this.layout();
            let saved = false;
            try { saved = await this.game.saveWorld(true); } catch (e) { saved = false; }
            if (!saved) {
              this.busy = false; if (this.game.ui.screen === this) this.layout();
              this.say('小数据已恢复，但当前世界保存失败，已取消自动重新载入；请先手动保存并退出，再重新打开游戏', true);
              return;
            }
          }
          // (不再让上一页排队的账号设置同步覆盖刚恢复的小数据)
          try { if (typeof Account !== 'undefined' && Account.setT) clearTimeout(Account.setT); } catch (e) { }
          this.busy = false; if (this.game.ui.screen === this) this.layout();
          this.say('已从云端恢复设置 / 外观 / 本地皮肤 / AI 配置，正在重新载入…');
          setTimeout(() => { try { location.reload(); } catch (e) { } }, 900);
          return;
        }
      } catch (e) {
        var msg = (e && e.message) || String(e);
        if (/游戏正在更新中/.test(msg)) msg = this.customServer ? '连不上服务器：请检查地址和端口是否正确' : '连不上服务器：请检查网络后重试';
        this.say(msg, true);
      }
      this.busy = false;
      if (this.game.ui.screen === this) this.layout();
    }
    async copyCode() {
      if (this.busy) return;
      if (!Account.serverAccount()) { this.say('先登录账号', true); return; }
      try {
        let code = this.shownCode;
        if (!code) {
          const j = await OpusServer.api('/api/account/my-code', {});
          code = this.shownCode = j.code || '';
          this.info = '识别码：' + (code || '-');
        }
        if (!code) throw new Error('暂时没有识别码');
        const ok = typeof copyText === 'function' ? await copyText(code) : false;
        this.note = ok ? '识别码已复制到剪贴板' : ('复制失败，请手抄：' + code);
        this.noteColor = ok ? '#80FF80' : '#FF6060';
      } catch (e) { this.say((e && e.message) || String(e), true); }
      if (this.game.ui.screen === this) this.layout();
    }
    drawExtra(ui) {
      const cx = ui.w / 2, logged = typeof Account !== 'undefined' && Account.serverAccount && Account.serverAccount();
      const lines = []; let y0 = 146, skipNote = false;
      if (this.mode === 'password' || this.mode === 'code') {
        psFields(this, ui, true);
        if (!this.customServer) Font.center(ui.ctx, fitText('使用官方服务器（自动连接，无需填写地址）', ui.w - 12), cx, 52, '#B8D8F0');
        skipNote = true;
        lines.push(this.customServer ? '请填写自建服务器地址（HTTPS 页面请用 HTTPS）' : '官方服务器已就绪，直接输入账号信息即可');
        lines.push(this.mode === 'code' ? '识别码在已登录设备的「账号 → 查看识别码」里找' : '账号名 3~16 位字母/数字/下划线，密码 6~64 位；没有账号点「注册新账号」');
        if (this.note) Font.center(ui.ctx, fitText(this.note, ui.w - 12), cx, ui.h - 52, this.noteColor);
      } else if (this.mode === 'menu') {
        y0 = 30;
        lines.push('当前未登录（默认不登录）：单机 / 本地存档 / 皮肤披风都能直接用');
        lines.push('登录后可联机、云存档（2 槽 × 25 MB）和免费 AI');
        lines.push(AUTH_DEFAULT ? '官方服务器已内置，无需填写地址' : '请填写自己的服务器地址后再登录');
      } else {
        y0 = 152;
        lines.push('当前账号：' + (Account.name || '?') + '  （服务器 #' + ((Account.data && Account.data.id) || '?') + '，外观/解锁默认全开）');
        lines.push('连接状态：已连接服务器 · 免费 AI 自动启用');
        lines.push('云端小数据 = 设置/键位/触控布局 · 外观与手绘披风 · 本地皮肤 · AI 配置与偏好（≤32KB）；世界存档用世界列表「云端」（2 槽 × 25 MB）');
      }
      if (this.info) lines.push(fitText(this.info, ui.w - 12));
      lines.forEach((t, i) => Font.center(ui.ctx, fitText(t, ui.w - 12), cx, y0 + i * 13, '#B8D8F0'));
      if (this.note && !skipNote) Font.center(ui.ctx, fitText(this.note, ui.w - 12), cx, ui.h - 10, this.noteColor);
    }
  }

  // ---- 1.7.6：账号 / 登录入口统一指到上面的界面（原版 B站 登录 & 账号页在离线版用不上） ----
  try {
    if (typeof LoginScreen === 'function') LoginScreen = ServerAuthScreen;
    if (typeof AccountScreen === 'function') AccountScreen = ServerAuthScreen;
  } catch (e) { }
  try {
    if (typeof Account !== 'undefined') {
      Account.logout = async function () {
        if (this.serverAccount && this.serverAccount()) return this.serverLogout();
        this.token = ''; this.data = guestProfile(); this.save();
      };
    }
  } catch (e) { }

  // ---------- 服务器 AI：型号由服务器下发，思考强度可选；Key/上游地址只在服务端 ----------
  class ServerAIScreen extends MenuScreen {
    constructor(game, parent) {
      super(game, '服务器 AI');
      this.parent = parent || null;   // (MenuScreen does not keep the parent; back() returns to it)
      this.st = null; this.err = ''; this.busy = false; this.note = ''; this.noteColor = '#A0A0A0';
      const saved = L(AI_CFG_KEY, {}); this.model = saved.model || ''; this.thinking = saved.thinking || '中';
      this.own = L(AI_KEY, {}); this.layout(); this.load();
    }
    say(t, bad) { this.note = t; this.noteColor = bad ? '#FF6060' : '#A0A0A0'; }
    async load() {
      if (!OpusServer.activeBase()) { this.err = '还没有连接服务器'; this.layout(); return; }
      try { this.st = await OpusServer.api('/api/ai/status', {}); this.err = ''; if (!this.model && this.st.models && this.st.models.length) this.model = this.st.defaultModel || this.st.models[0].id; }
      catch (e) { this.err = e.message || String(e); }
      if (this.game.ui.screen === this) this.layout();
    }
    usingServer() { return !!(this.own && this.own.serverAI); }
    layout() {
      const u = this.game.ui, cx = u.w / 2, w = Math.min(340, u.w - 24), bx = cx - w / 2;
      const st = this.st;
      const W = [];
      const models = (st && st.models) || [];
      W.push({ x: bx, y: 42, w: 108, h: 20, label: '启用服务器 AI', gold: true, enabled: !this.busy && !!st && !!st.on, onClick: () => this.enable() });
      W.push({ x: bx + 112, y: 42, w: 108, h: 20, label: '恢复我自己的 AI', enabled: !this.busy && this.usingServer(), onClick: () => this.restore() });
      W.push({ x: bx + 224, y: 42, w: w - 224, h: 20, label: '刷新', enabled: !this.busy, onClick: () => { this.busy = true; this.layout(); this.load().then(() => { this.busy = false; if (this.game.ui.screen === this) this.layout(); }); } });
      // models row (up to 4)
      models.slice(0, 4).forEach((m, i) => {
        const bw = Math.floor((w - 12) / 4);
        W.push({ x: bx + i * (bw + 4), y: 78, w: bw, h: 20, label: fitText(m.label || m.id, bw - 8), blue: this.model === m.id, tip: ['型号：' + m.id, '由服务器配置；上游地址与 Key 不会下发到客户端'], onClick: () => { this.model = m.id; this.saveSel(); this.layout(); } });
      });
      AI_TH.forEach((t, i) => {
        const bw = Math.floor((w - 12) / 4);
        W.push({ x: bx + i * (bw + 4), y: 104, w: bw, h: 20, label: '思考强度：' + t, blue: this.thinking === t, tip: ['思考强度：' + t, '关=最快最省，高=最慢最细致；具体可用的档位由服务器决定'], onClick: () => { this.thinking = t; this.saveSel(); this.layout(); } });
      });
      W.push({ x: bx, y: 134, w: 74, h: 20, label: '账号登录', onClick: () => openScreen(this.game, new ServerAuthScreen(this.game, this)) });
      W.push({ x: bx + 78, y: 134, w: 74, h: 20, label: '服务器面板', onClick: () => openScreen(this.game, new ServerPanelScreen(this.game, this)) });
      W.push({ x: bx + 156, y: 134, w: 74, h: 20, label: '重新读取', onClick: () => this.load() });
      W.push({ x: bx + 234, y: 134, w: w - 234, h: 20, label: '返回', onClick: () => this.back() });
      this.widgets = W;
    }
    back() { openScreen(this.game, this.parent || new TitleScreen(this.game)); }
    saveSel() { S(AI_CFG_KEY, { model: this.model, thinking: this.thinking }); }
    enable() {
      const st = this.st;
      if (!st || !st.on) { this.say('服务器还没有启用 AI（管理员在服务器面板里配置）', true); return; }
      if (typeof Account === 'undefined' || !Account.token || !Account.serverAccount()) { this.say('先点「账号登录」登录服务器账号，服务器 AI 按账号限额', true); return; }
      if (!this.model) { this.say('先选一个型号', true); return; }
      const cur = L(AI_KEY, {});
      if (!(cur && cur.serverAI)) S(OWN_AI, cur || {});     // backup my own AI config once
      const base = OpusServer.activeBase().replace(/^http/, 'http') + '/api/ai/v1';
      S(AI_KEY, { base: base, key: Account.token, model: this.model, thinking: this.thinking, protocol: 'openai', serverAI: true, label: (st.name || '服务器 AI') + ' · ' + this.model });
      this.own = L(AI_KEY, {});
      try { if (typeof Companion !== 'undefined' && Companion.reload) Companion.reload(); } catch (e) { }
      this.say('已启用：' + (st.name || '服务器 AI') + ' · 型号 ' + this.model + ' · 思考强度 ' + this.thinking);
      this.layout();
    }
    restore() {
      const own = L(OWN_AI, null);
      if (own && Object.keys(own).length) S(AI_KEY, own); else { try { localStorage.removeItem(AI_KEY); } catch (e) { } }
      this.own = L(AI_KEY, {});
      try { if (typeof Companion !== 'undefined' && Companion.reload) Companion.reload(); } catch (e) { }
      this.say('已恢复成我自己的 AI 配置'); this.layout();
    }
    drawExtra(ui) {
      const cx = ui.w / 2, st = this.st, y = 164;
      const lines = [];
      if (this.err) lines.push('⚠ ' + this.err);
      else if (!st) lines.push('正在读取服务器 AI 状态…');
      else if (!st.on) lines.push('服务器未启用 AI。管理员可在「服务器面板 → AI」里启用并配置，Key 只保存在服务器上。');
      else {
        lines.push('“' + (st.name || '服务器 AI') + '”：型号 ' + ((st.models || []).length) + ' 个 · 思考档位 ' + (st.thinking || []).join('/'));
        lines.push('限额：每天 ' + (st.limit || 0) + ' 次，今天已用 ' + (st.used || 0) + ' 次，剩余 ' + st.freeLeft + ' 次' + (st.maxTokens ? ' · 单次最多 ' + st.maxTokens + ' tokens' : ''));
        lines.push('玩家只知道型号；上游地址、API Key 永远不会下发到客户端');
      }
      lines.push('我的 AI：' + (this.usingServer() ? ('正在使用服务器 AI（' + this.model + ' · 思考 ' + this.thinking + '）') : '使用我自己配置的 AI（未启用服务器 AI）'));
      lines.forEach((t, i) => Font.center(ui.ctx, fitText(t, ui.w - 12), cx, y + i * 13, this.err ? '#FF8080' : '#B8E0C8'));
      if (this.note) Font.center(ui.ctx, fitText(this.note, ui.w - 12), cx, ui.h - 10, this.noteColor);
    }
  }

  // ---------- 服务器面板（管理密码登录：在线玩家 / 踢人 / AI 配置 / 服务器设置） ----------
  const ADMIN_KEY = 'opusmc-admin';
  class ServerPanelScreen extends FormScreen {
    constructor(game, parent) {
      super(game, '服务器面板', parent);
      this.pw = L(ADMIN_KEY, '') || (OpusServer.cfg.local && OpusServer.cfg.local.running ? (OpusServer.cfg.local.admin || '') : '');
      this.st = null; this.tab = 0; this.busy = false; this.field = null; // 1.7.6-fix: 同 ServerConfigScreen，不能只设 field 不调 focus()
      this.aiBase = ''; this.aiKey = ''; this.aiModels = ''; this.aiDaily = '50'; this.aiTokens = '1024'; this.def = '';
      this.sName = ''; this.sMotd = '';
      this.onPage = 0;
      this.layout();
      if (this.pw) this.refresh(true);
    }
    layout() {
      const u = this.game.ui, cx = u.w / 2, w = Math.min(340, u.w - 24), bx = cx - w / 2;
      this.fields = {}; const W = [];
      if (!this.st) {
        this.addField('pw', bx, 54, w - 78, '管理密码（本机服务器可在「本机服务器」页看到；exe 版首次启动时终端里打印）', 40);
        W.push({ x: bx + w - 72, y: 54, w: 72, h: 20, label: this.busy ? '登录中…' : '登录', gold: true, enabled: !this.busy, onClick: () => this.refresh(false) });
        W.push({ x: bx, y: 86, w: 72, h: 20, label: '返回', onClick: () => this.back() });
        this.widgets = W; return;
      }
      const bgw = Math.floor((w - 16) / 5);
      ['状态', 'AI', '设置', '刷新', '返回'].forEach((t, i) => {
        W.push({ x: bx + i * (bgw + 4), y: 44, w: bgw, h: 20, label: t, blue: i < 3 && this.tab === i, gold: i === 3 && false, enabled: !this.busy, onClick: () => { if (i === 4) return this.back(); if (i === 3) return this.refresh(false); this.tab = i; this.fillFromState(); this.layout(); } });
      });
      if (this.tab === 0) {
        const online = this.st.online || [];
        const pages = Math.max(1, Math.ceil(online.length / 3));
        this.onPage = Math.max(0, Math.min(pages - 1, this.onPage || 0));
        const start = this.onPage * 3;
        const on = online.slice(start, start + 3);
        on.forEach((p, i) => {
          const y = 124 + i * 24;
          W.push({ x: bx, y, w: 150, h: 20, label: fitText((p.name || '玩家') + ' · ' + ({ host: '房主', guest: '客人', idle: '大厅' }[p.kind] || p.kind), 140), tip: ['IP：' + (p.ip || '-') + (p.local ? '（本机）' : ''), '房间：' + (p.room || '无') + ' · 连上 ' + dur(Math.floor(Date.now() / 1000) - (p.since || 0) / 1000) + ' 前'], onClick: () => { } });
          W.push({ x: bx + 156, y, w: w - 156, h: 20, label: '踢出', onClick: () => this.kick(p) });
        });
        if ((this.st.rooms || []).length) W.push({ x: bx, y: 124 + on.length * 24, w: 150, h: 18, label: '房间 ' + this.st.rooms.length + ' 个', onClick: () => { } });
        if (pages > 1) {
          const aw = Math.max(56, Math.min(88, Math.floor((w - 160) / 2)));
          W.push({ x: bx + 156, y: 196, w: aw, h: 18, label: '上一页', enabled: this.onPage > 0, onClick: () => { if (this.onPage > 0) { this.onPage--; this.layout(); } } });
          W.push({ x: bx + 160 + aw, y: 196, w: aw, h: 18, label: '下一页', enabled: this.onPage < pages - 1, onClick: () => { if (this.onPage < pages - 1) { this.onPage++; this.layout(); } } });
        }
      } else if (this.tab === 1) {
        this.addField('aiBase', bx, 84, w, 'AI 上游地址（留空不改；例如 https://api.deepseek.com）', 200);
        const keyHint = (this.st.ai && this.st.ai.hasKey) ? '服务器已配置，留空不改' : '未配置，留空不改';
        this.addField('aiKey', bx, 112, w, 'API Key（' + keyHint + '；不会显示、不会下发）', 200);
        this.addField('aiModels', bx, 140, w, '型号列表（逗号分隔 id:显示名，留空不改）', 200);
        this.addField('aiDaily', bx, 168, 80, '每日次数', 7, (v) => v.replace(/[^0-9]/g, ''));
        this.addField('aiTokens', bx + 88, 168, 80, '单次 max_tokens', 7, (v) => v.replace(/[^0-9]/g, ''));
        W.push({ x: bx, y: 194, w: 80, h: 20, label: '保存 AI', gold: true, enabled: !this.busy, onClick: () => this.saveAI() });
        W.push({ x: bx + 84, y: 194, w: 80, h: 20, label: this.st.ai && this.st.ai.enabled ? '停用 AI' : '启用 AI', enabled: !this.busy, onClick: () => this.toggleAI() });
        W.push({ x: bx + 168, y: 194, w: 80, h: 20, label: '清除 Key', enabled: !this.busy, onClick: () => this.clearKey() });
        W.push({ x: bx + 252, y: 194, w: w - 252, h: 20, label: fitText('默认:' + (this.def || '-'), w - 252 - 6), tip: ['默认型号：' + (this.def || '-'), '点一下按「型号列表」顺序切换'], enabled: !this.busy, onClick: () => this.cycleDefault() });
      } else {
        this.addField('sName', bx, 84, w, '服务器名字', 40);
        this.addField('sMotd', bx, 112, w, '服务器公告（MOTD）', 80);
        W.push({ x: bx, y: 140, w: 90, h: 20, label: '保存设置', gold: true, enabled: !this.busy, onClick: () => this.saveCfg() });
        // 2.3.0：网页控制台入口不对玩家展示（管理仍可在浏览器直接访问 /admin）；这里不再放任何控制台按钮
      }
      this.widgets = W;
    }
    wheel(ui, dy) {
      if (!this.st || this.tab !== 0) return;
      const pages = Math.ceil((this.st.online || []).length / 3);
      if (pages <= 1) return;
      const p = Math.max(0, Math.min(pages - 1, (this.onPage || 0) + (dy > 0 ? 1 : -1)));
      if (p !== this.onPage) { this.onPage = p; this.layout(); }
    }
    fillFromState() {
      const s = this.st; if (!s) return;
      if (this.tab === 2) { if (!this.sName) this.sName = s.name || ''; if (!this.sMotd) this.sMotd = s.motd || ''; }
      if (this.tab === 1) { if (!this.def) this.def = (s.ai && s.ai.defaultModel) || ''; if (!this.aiDaily) this.aiDaily = String((s.ai && s.ai.dailyRequests) || 50); if (!this.aiTokens) this.aiTokens = String((s.ai && s.ai.maxTokens) || 1024); }
    }
    submit() {
      try { this.game.ui.hideInput(); } catch (e) { }
      this.field = null;
      if (!this.st) this.refresh(false);
    }
    async refresh(silent) {
      if (!OpusServer.activeBase()) { this.say('先连接服务器', true); return; }
      this.busy = true; this.layout();
      try {
        if (!this.st) { await OpusServer.adminApi('login', { password: this.pw || '' }); OpusServer._adminPw = this.pw || ''; }
        S(ADMIN_KEY, this.pw || '');
        const j = await OpusServer.adminApi('state');
        this.st = j;
        if (this.tab === 1 && !this.def) { this.def = (j.ai && j.ai.defaultModel) || ''; this.aiDaily = String((j.ai && j.ai.dailyRequests) || 50); this.aiTokens = String((j.ai && j.ai.maxTokens) || 1024); }
        if (silent) this.say('');
      } catch (e) { if (!silent || e.status === 401) { this.say(e.message || String(e), true); } if (e.status === 401) { this.st = null; OpusServer._adminPw = ''; } }
      this.busy = false;
      if (this.game.ui.screen === this) this.layout();
    }
    async act(fn, okMsg) {
      this.busy = true; this.layout();
      try { await fn(); await this.refresh(true); if (okMsg) this.say(okMsg); } catch (e) { this.say(e.message || String(e), true); }
      this.busy = false; if (this.game.ui.screen === this) this.layout();
    }
    kick(p) { this.act(() => OpusServer.adminApi('kick', { id: p.id }), '已踢出：' + (p.name || '玩家')); }
    toggleAI() { const en = !(this.st.ai && this.st.ai.enabled); this.act(() => OpusServer.adminApi('ai', { enabled: en }), en ? 'AI 已启用' : 'AI 已停用'); }
    clearKey() { this.act(() => OpusServer.adminApi('ai', { clearKey: true }), '已清除服务器上的 Key'); }
    parseModels(str) {
      return String(str || '').split(/[,，;；\n]+/).map((x) => x.trim()).filter(Boolean).slice(0, 20).map((x) => { const i = x.indexOf(':'); const id = (i >= 0 ? x.slice(0, i) : x).trim(); const label = (i >= 0 ? x.slice(i + 1) : x).trim(); return { id, label: label || id }; }).filter((m) => m.id);
    }
    cycleDefault() {
      const st = this.st.ai || {}; let ids = this.aiModels ? this.parseModels(this.aiModels).map((m) => m.id) : (st.models || []).map((m) => m.id);
      if (!ids.length) { this.say('先填写型号列表并保存', true); return; }
      const i = ids.indexOf(this.def || st.defaultModel || ''); this.def = ids[(i + 1) % ids.length]; this.layout();
    }
    saveAI() {
      const p = { enabled: true };
      if (this.aiBase.trim()) p.base = this.aiBase.trim();
      if (this.aiKey.trim()) p.key = this.aiKey.trim();
      const ms = this.parseModels(this.aiModels); if (ms.length) p.models = ms;
      if (this.def) p.defaultModel = this.def;
      const d = parseInt(this.aiDaily, 10), t = parseInt(this.aiTokens, 10);
      if (d > 0) p.dailyRequests = d; if (t > 0) p.maxTokens = t;
      this.act(async () => { await OpusServer.adminApi('ai', p); this.aiKey = ''; this.aiBase = ''; this.aiModels = ''; }, 'AI 配置已保存（Key 只留在服务器上）');
    }
    saveCfg() { this.act(() => OpusServer.adminApi('config', { name: String(this.sName || '').trim(), motd: String(this.sMotd || '').trim() }), '服务器设置已保存'); }
    drawExtra(ui) {
      psFields(this, ui);
      const cx = ui.w / 2, s = this.st;
      if (!s) { Font.center(ui.ctx, '输入管理员密码后点「登录」。密码只保存在本机，不会上传到别处。', cx, 120, '#A0A0A0'); return; }
      let y = 70, lines = [];
      if (this.tab === 0) {
        const online = s.online || [];
        lines.push('“' + (s.name || 'OpusMC 服务器') + '” 在线 ' + online.length + '/' + s.maxOnline + ' · 房间 ' + (s.rooms || []).length + '/' + s.maxRooms + ' · 账号 ' + s.accounts);
        lines.push('运行 ' + dur(s.uptime) + ' · 内存 ' + mb(s.memUsed) + '/' + mb(s.memMax) + ' · 今日 AI ' + s.currentDayUsed + ' 次');
        if (!online.length) lines.push('在线玩家：暂无');
        else if (online.length <= 3) lines.push('在线玩家（点右边踢出）：');
        else {
          const p0 = (this.onPage || 0) * 3;
          lines.push('在线玩家 ' + (p0 + 1) + '-' + Math.min(online.length, p0 + 3) + ' / 共 ' + online.length + ' 人（点右边踢出）：');
        }
      } else if (this.tab === 1) {
        // 2.0.1（B-005）：说明行改到按钮下方一行，避免覆盖输入框/标题；表单已展示完整配置
        const a = s.ai || {};
        y = 220;
        lines.push('服务器 AI：' + (a.enabled ? '已启用' : '未启用') + ' · Key ' + (a.hasKey ? '已配置（隐藏）' : '未配置') + ' · 型号 ' + (a.models || []).length + ' 个 · 每日 ' + (a.dailyRequests || 0) + ' 次 · 单次 ≤' + (a.maxTokens || 0));
      } else {
        // 2.0.1（B-005）：说明行放在按钮下方（控制台说明已由按钮文字表达，不再重复）
        y = 198;
        lines.push('账号数：' + s.accounts + ' · 反馈：' + s.feedback + ' 条 · 连接数：' + s.connections + ' · ' + (s.exe ? 'exe 服务器' : '内置服务器') + ' v' + s.ver);
        lines.push('数据都存在服务器本机（config.json / accounts.json / feedback.jsonl）');
      }
      lines.forEach((t, i) => Font.center(ui.ctx, fitText(t, ui.w - 12), cx, y + i * 14, '#B8D8F0'));
    }
  }

  // ---------- 「编辑世界」加：导出为原版存档（.zip） ----------
  try {
    const fmtSz = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B');
    const origEW = EditWorldScreen.prototype.layout;
    EditWorldScreen.prototype.layout = function () {
      const r = origEW.apply(this, arguments);
      try {
        const u = this.game.ui, cx = u.w / 2;
        // 底行原本是 保存 / 取消 两个 98 宽按钮（y = h-27）；改成三等分 64 宽：保存 | 导出原版存档 | 取消
        // （第 6 行 y=197 被模组按钮占用、下边到 217，小屏上没位置再放一行）
        const lab = (w2) => { try { return typeof w2.label === 'function' ? w2.label() : w2.label; } catch (e) { return ''; } };
        // 240 高的屏幕上：5 个功能行 77..193（步进 24）、模组按钮 197..217、底部 保存/取消 213..233 —— 模组按钮和底行重叠 4px。
        // 把 5 个功能行改成步进 21（77,98,119,140,161 → 底 181），模组按钮上移到 185..205，底行 213 起，全都不重叠。
        const baseY = this.widgets.some((w2) => lab(w2) === '重置图标' && w2.y === 77);
        if (baseY) {
          this.widgets.forEach((w2) => {
            const l = lab(w2);
            if (w2.w === 200 && w2.h === 20 && w2.y >= 77 && w2.y <= 173 && (w2.y - 77) % 24 === 0) w2.y = 77 + ((w2.y - 77) / 24) * 21;
            else if (/^模组：/.test(l) && w2.y === 197) w2.y = 185;
          });
        }
        const wSave = this.widgets.find((w2) => lab(w2) === '保存' && w2.y > u.h - 40);
        const wCancel = this.widgets.find((w2) => lab(w2) === '取消' && w2.y > u.h - 40);
        if (wSave) { wSave.x = cx - 100; wSave.w = 64; }
        if (wCancel) { wCancel.x = cx + 36; wCancel.w = 64; }
        this.widgets.push({ x: cx - 32, y: u.h - 27, w: 64, h: 20, label: this.vanBusy ? '导出中…' : '导出原版存档', gold: true, enabled: !this.vanBusy,
          tip: ['导出成 Java 原版（1.21.4 数据版本）能打开的存档 .zip', '解压到 .minecraft/saves/<名字>/ 即可在原版进游戏，也能导入服务器', '含主世界/下界/末地、玩家位置背包、生物、箱子等方块实体'],
          onClick: () => this.vanillaExport() });
        if (!this.vanillaExport) this.vanillaExport = async function () {
          if (this.vanBusy) return;
          if (typeof VanillaExport === 'undefined') { this.game.ui.message('导出组件没有加载', '#FF5555'); return; }
          const g = this.game; this.vanBusy = true; this.layout();
          this.world.name = this.name.trim() || this.world.name;
          g.ui.message('正在转换为原版存档…', '#AAAAAA');
          try {
            if (g.state === 'play' && g.worldMeta && g.worldMeta.id === this.world.id) { const ok = await g.saveWorld(true); if (ok === false) throw new Error('保存当前世界失败，已中止'); }
            await DB.putWorld(this.world);
            const res = await VanillaExport.exportWorld(this.world.id, (f, t) => g.ui.message((t || '正在转换…') + ' ' + Math.round(f * 100) + '%', '#AAAAAA'));
            g.ui.message('已导出 ' + res.name + '（' + fmtSz(res.size) + '，' + res.chunks + ' 个区块），在下载目录里', '#55FF55');
          } catch (e) { console.error(e); g.ui.message('导出原版存档失败: ' + String(e && e.message || e), '#FF5555'); }
          this.vanBusy = false; if (g.ui.screen === this) this.layout();
        };
      } catch (e) { }
      return r;
    };
  } catch (e) { }

  // 2.0.1（B-001）：server_lobby.js 里直接 new ServerConfigScreen(...)，把类暴露到全局
  try { window.ServerConfigScreen = ServerConfigScreen; window.ServerAuthScreen = ServerAuthScreen; } catch (e) { }

  // ---------- 设置（选项）里的「服务器…」入口 ----------
  try {
    const origOptionsLayout = OptionsScreen.prototype.layout;
    OptionsScreen.prototype.layout = function () {
      const r = origOptionsLayout.apply(this, arguments);
      try {
        if (this.pauses || !(this.parent instanceof TitleScreen)) return r;
        const w = this.widgets.find((x) => x && x.label === '聊天设置…');
        if (!w) return r;
        w.label = '服务器…';
        w.enabled = true;
        w.tip = ['连接官方服务器、账号登录、自建 / 本机服务器'];
        w.onClick = () => { const g = this.game; g.ui.hideInput(); g.ui.open(new ServerConfigScreen(g, this)); };
      } catch (e) { }
      return r;
    };
  } catch (e) { }
})();
