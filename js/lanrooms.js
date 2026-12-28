'use strict';
// ---------------------------------------------------------------------------
// 局域网房间列表（像原版「多人游戏」）：APK 内用原生 UDP 广播发现同一 Wi-Fi
// 上的房间；网页版用 BroadcastChannel / localStorage 发现同一浏览器里的房间。
// 世界数据仍然走 WebRTC 直连，这里只交换房间名片。
// ---------------------------------------------------------------------------
(() => {
  const CHANNEL = 'opusmc-lan-rooms-v1';
  const LS_PREFIX = 'opusmc-lan-room:';
  const TTL = 8500;
  const now = () => Date.now();
  // 本 APK 的壳注入的是 NativeBridge（getLanIp / getPort），它没有 UDP 广播：startLanDiscovery / lanRooms /
  // announceLanRoom / stopLanRoom 都不存在，下面那些 `n && n.xxx` 照旧跳过。只有旧壳 AndroidBridge 的 lanInfo()
  // （房间名片里的本机配对地址）用 getLanIp() + getPort() 顶出来。
  const native = () => {
    try {
      if (!window.OPUSMC_ANDROID) return null;
      if (window.AndroidBridge) return window.AndroidBridge;
      const N = window.NativeBridge;
      if (!N || typeof N.getLanIp !== 'function' || typeof N.getPort !== 'function') return null;
      return { lanInfo: () => JSON.stringify({ running: true, ip: String(N.getLanIp() || ''), port: Number(N.getPort()) || 0 }) };
    } catch (e) { return null; }
  };
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const sanitizeServer = (v) => {
    const s = String(v || '').trim();
    return /^(ws|wss|http|https):\/\//i.test(s) ? s.slice(0, 220) : '';
  };
  let channel = null, started = false, seen = new Map();
  let hostObj = null, announcer = null, interval = 0, selfId = Math.random().toString(36).slice(2, 10);

  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const code = String(raw.code || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
    if (code.length < 6) return null;
    return {
      code,
      name: String(raw.name || raw.world || '未命名世界').replace(/[<>\n\r]/g, '').slice(0, 40) || '未命名世界',
      host: String(raw.host || raw.owner || '房主').replace(/[<>\n\r]/g, '').slice(0, 24) || '房主',
      players: Math.max(1, Math.min(16, num(raw.players, 1))),
      max: Math.max(1, Math.min(16, num(raw.max, 4))),
      mode: String(raw.mode || 'survival').slice(0, 12),
      server: sanitizeServer(raw.server),
      ver: String(raw.ver || '').slice(0, 24),
      at: num(raw.at, now()),
      source: String(raw.source || 'lan'),
      sid: String(raw.sid || ''),
    };
  }
  function ingest(raw, source) {
    const r = normalize(raw);
    if (!r) return;
    r.source = source || 'browser';
    stores(r);
  }
  function stores(r) {
    if (r.at && now() - r.at > TTL) return;
    seen.set(r.code, r);
  }
  function scanLocal() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || k.indexOf(LS_PREFIX) !== 0) continue;
        const s = localStorage.getItem(k);
        if (!s) continue;
        try { const r = normalize(JSON.parse(s)); if (r) { r.source = r.source || 'browser'; stores(r); } } catch (e) { }
      }
    } catch (e) { }
  }
  function prune() {
    for (const [code, r] of seen) if (now() - (r.at || 0) > TTL) seen.delete(code);
  }
  function start() {
    if (started) return;
    started = true;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(CHANNEL);
        channel.onmessage = (e) => {
          const m = e && e.data;
          if (!m) return;
          if (m.t === 'bye') { seen.delete(String(m.code || '').replace(/[^A-Za-z0-9]/g, '')); return; }
          if (m.t === 'room') ingest(m.r, 'browser');
        };
      }
    } catch (e) { channel = null; }
    try { window.addEventListener('storage', (e) => { if (e && e.key && e.key.indexOf(LS_PREFIX) === 0 && e.newValue) { try { const r = normalize(JSON.parse(e.newValue)); if (r) { r.source = 'browser'; stores(r); } } catch (err) { } } }); } catch (e) { }
    scanLocal();
    const n = native();
    if (n && n.startLanDiscovery) { try { n.startLanDiscovery(); } catch (e) { } }
  }
  function list() {
    start();
    prune();
    scanLocal();
    const n = native();
    if (n && n.lanRooms) {
      try {
        const arr = JSON.parse(n.lanRooms() || '[]');
        if (Array.isArray(arr)) for (const r of arr) ingest(r, 'lan');
      } catch (e) { }
    }
    prune();
    return [...seen.values()].sort((a, b) => (b.at || 0) - (a.at || 0));
  }
  function localServer() {
    let server = '';
    try { if (window.PeerServerConfig) server = PeerServerConfig.get() || ''; } catch (e) { }
    const n = native();
    if (server && /^ws:\/\/(127\.0\.0\.1|localhost)/i.test(server) && n && n.lanInfo) {
      try {
        const j = JSON.parse(n.lanInfo() || '{}');
        if (j && j.running && j.ip && j.ip !== '127.0.0.1') server = 'ws://' + j.ip + ':' + j.port;
      } catch (e) { }
    }
    return server;
  }
  function roomInfo(g, h) {
    const p = [...(h && h.peers ? h.peers.values() : [])].filter((q) => q.joined);
    return {
      t: 'room', code: h.code, name: (g.worldMeta && g.worldMeta.name) || '世界',
      host: (typeof Account !== 'undefined' && Account.loggedIn && Account.name) || g.settings.netName || '房主',
      players: p.length + 1, max: (typeof P2P_MAX === 'number' ? P2P_MAX : 4),
      mode: g.mode || 'survival', server: localServer(),
      ver: (window.OPUSMC_VERSION || '1.2'), at: now(), sid: selfId,
    };
  }
  function post(r) {
    if (channel) { try { channel.postMessage(r); } catch (e) { } }
    try {
      const k = LS_PREFIX + r.code;
      localStorage.setItem(k, JSON.stringify(r));
    } catch (e) { }
  }
  function announce(g, h) {
    start();
    hostObj = h; announcer = g;
    if (interval) clearInterval(interval);
    const beat = () => {
      if (!hostObj || hostObj.state === 'closed' || g.p2pHost !== hostObj) { stopAnnounce(); return; }
      const r = roomInfo(g, hostObj);
      post(r);
      const n = native();
      if (n && n.announceLanRoom) { try { n.announceLanRoom(JSON.stringify(r)); } catch (e) { } }
    };
    beat();
    interval = setInterval(beat, 2000);
  }
  function stopAnnounce() {
    if (interval) { clearInterval(interval); interval = 0; }
    if (hostObj) {
      const code = hostObj.code;
      try {
        if (channel) channel.postMessage({ t: 'bye', code });
        localStorage.removeItem(LS_PREFIX + code);
      } catch (e) { }
      const n = native();
      if (n && n.stopLanRoom) { try { n.stopLanRoom(); } catch (e) { } }
    }
    hostObj = null; announcer = null;
  }
  function join(g, room, parent) {
    if (!room || !room.code) return;
    const name = (typeof Account !== 'undefined' && Account.loggedIn && Account.name) || nameOnly(g.settings.netName || '') || ('Steve' + Math.floor(Math.random() * 900 + 100));
    g.settings.netName = name;
    try { g.saveSettings(); } catch (e) { }
    // (the host's pairing server: official leaves it empty; an APK LAN room carries ws://ip:8765)
    try { if (window.PeerServerConfig) PeerServerConfig.set(room.server || ''); } catch (e) { }
    if (typeof joinLocalRoomNamed === 'function') joinLocalRoomNamed(g, room.code, name, parent);
  }
  window.LanRooms = { start, list, announce, stopAnnounce, join, localServer, normalize };
})();

// ---------------------------------------------------------------------------
// 「多人游戏」：原版的列表 + 加入服务器 / 直接连接 / 刷新 / 返回
// ---------------------------------------------------------------------------
class LanRoomListScreen extends MenuScreen {
  constructor(game, parent) {
    super(game, '多人游戏');
    this.parent = parent;
    this.rooms = [];
    this.selected = -1;
    this.scroll = 0;
    this.scanAt = 0;
    this.rowH = 28;
    this.screenAt = performance.now();
    this.pauses = false;
    this.blurBg = false;
    this.bgDirt = true;
    this.bgDim = 0.5;
    this.titleY = 16;
    if (window.LanRooms) LanRooms.start();
    this.refresh();
  }
  visibleRows() {
    const u = this.game.ui;
    const h = Math.max(92, u.h - 108);
    return Math.max(3, Math.floor((h - 8) / 28));
  }
  refresh() {
    this.rooms = window.LanRooms ? LanRooms.list() : [];
    if (this.selected >= this.rooms.length) this.selected = this.rooms.length ? 0 : -1;
    this.scanAt = performance.now();
  }
  layout() {
    const u = this.game.ui, cx = u.w / 2;
    this.listW = Math.min(360, u.w - 16);
    this.listX = Math.floor(cx - this.listW / 2);
    this.listY = 38;
    this.listH = Math.max(92, u.h - 108);
    this.rowH = 28;
    this.widgets = [
      { x: cx - 153, y: u.h - 52, w: 98, h: 20, label: '加入服务器', gold: true, enabled: this.selected >= 0, onClick: () => this.joinSelected() },
      { x: cx - 51, y: u.h - 52, w: 98, h: 20, label: '邀请码', tip: ['加入本地房间：输入房主发给你的邀请码'], onClick: () => { this.game.ui.hideInput(); this.game.ui.open(new LocalRoomJoinScreen(this.game, this)); } },
      { x: cx + 51, y: u.h - 52, w: 102, h: 20, label: '刷新', onClick: () => { this.refresh(); } },
      { x: cx - 153, y: u.h - 28, w: 98, h: 20, label: 'WSS 服务器', tip: ['直接连接 wss:// 联机中转；https 页面也能用'], onClick: () => { this.game.ui.hideInput(); this.game.ui.open(new DirectConnectScreen(this.game, this)); } },
      { x: cx - 51, y: u.h - 28, w: 98, h: 20, label: '联机服务器', tip: ['本地联机（PeerJS）的配对服务器；自建 wss:// 也在这里填'], onClick: () => { this.game.ui.hideInput(); this.game.ui.open(new PeerServerScreen(this.game, this)); } },
      { x: cx + 51, y: u.h - 28, w: 102, h: 20, label: '返回', onClick: () => this.back() },
    ];
  }
  rowAt(x, y) {
    const top = this.listY + 18;
    if (x < this.listX + 2 || x > this.listX + this.listW - 2 || y < top || y > this.listY + this.listH - 2) return -1;
    const i = Math.floor((y - top) / this.rowH) + this.scroll;
    return i >= 0 && i < this.rooms.length ? i : -1;
  }
  mouseDown(ui, mx, my, button) {
    if (button === 0) {
      const i = this.rowAt(mx, my);
      if (i >= 0) {
        Sound.init(); Sound.click();
        if (i === this.selected) { this.joinSelected(); }
        else { this.selected = i; this.layout(); }
        return;
      }
    }
    super.mouseDown(ui, mx, my, button);
  }
  wheel(ui, dy) {
    const max = Math.max(0, this.rooms.length - this.visibleRows());
    this.scroll = Math.max(0, Math.min(max, this.scroll + Math.sign(dy || 1)));
  }
  joinSelected() {
    const r = this.rooms[this.selected];
    if (!r) return;
    this.game.ui.hideInput();
    LanRooms.join(this.game, r, this);
  }
  back() {
    this.game.ui.open(this.parent || new TitleScreen(this.game));
  }
  onEsc() { this.back(); }
  drawExtra(ui) {
    if (performance.now() - this.scanAt > 500) this.refresh();
    const c = ui.ctx, cx = ui.w / 2, X = this.listX, Y = this.listY, W = this.listW, H = this.listH;
    c.fillStyle = 'rgba(0,0,0,0.86)'; c.fillRect(X, Y, W, H);
    c.strokeStyle = '#000'; c.lineWidth = 2; c.strokeRect(X + 1, Y + 1, W - 2, H - 2);
    c.strokeStyle = '#808080'; c.lineWidth = 1; c.strokeRect(X + 2.5, Y + 2.5, W - 5, H - 5);
    Font.draw(c, '局域网世界' + (this.rooms.length ? '（' + this.rooms.length + '）' : ''), X + 6, Y + 5, '#E0E0E0');
    Font.draw(c, '自动搜索', X + W - 62, Y + 5, '#80FF80');
    const top = Y + 18, rows = this.visibleRows();
    this.scroll = Math.max(0, Math.min(this.scroll, Math.max(0, this.rooms.length - rows)));
    if (!this.rooms.length) {
      const searching = performance.now() - this.screenAt < 900;
      Font.center(c, searching ? '正在查找局域网中的游戏…' : '没有找到局域网游戏', cx, Y + H * 0.38, searching ? '#B0B0B0' : '#FFFFFF');
      // 本 APK 的壳没有 UDP 广播，做不到「同一 Wi-Fi 自动发现」：房主要在暂停 → 本地房间 里把
      // 「本机地址 IP:端口」和邀请码发给客人，客人在「邀请码」页填房主地址后加入。
      const native = !!(window.OPUSMC_ANDROID && window.AndroidBridge);
      Font.center(c, native ? '同一 Wi-Fi 下有人开房间后，会自动出现在这里' : '本版不能自动发现：请让房主把「本机地址 IP:端口」和邀请码发给你', cx, Y + H * 0.38 + 14, '#707070');
      Font.center(c, native ? '也可以点「邀请码」加入本地房间，或「WSS 服务器」直连' : '点「邀请码」→ 填房主地址（IP:端口）与邀请码 → 加入', cx, Y + H * 0.38 + 28, '#707070');
    } else {
      const end = Math.min(this.rooms.length, this.scroll + rows);
      for (let i = this.scroll; i < end; i++) {
        const r = this.rooms[i], y = top + (i - this.scroll) * this.rowH;
        const sel = i === this.selected;
        c.fillStyle = sel ? 'rgba(255,210,74,0.16)' : (i % 2 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0)');
        c.fillRect(X + 4, y, W - 8, this.rowH - 2);
        if (sel) { c.strokeStyle = '#FFD24A'; c.lineWidth = 1; c.strokeRect(X + 5.5, y + 1.5, W - 11, this.rowH - 5); }
        // (a world icon like vanilla's server list: the grass block item picture)
        try { ui.drawItem({ id: ITEM_KEY.grass_block, count: 1 }, X + 7, y + 5); } catch (e) { }
        Font.draw(c, fitText(r.name, W - 108), X + 28, y + 4, '#FFFFFF');
        Font.draw(c, fitText(`房主 ${r.host} · ${r.players}/${r.max} 人 · ${r.mode === 'creative' ? '创造' : r.mode === 'spectator' ? '旁观' : '生存'}`, W - 108), X + 28, y + 14, '#A0A0A0');
        // ping bars: LAN is five green bars
        const px = X + W - 34, py = y + 8;
        for (let k = 0; k < 5; k++) { c.fillStyle = k < 5 ? '#55FF55' : '#404040'; c.fillRect(px + k * 3, py + 4 - k, 2, k + 1); }
        Font.draw(c, 'LAN', X + W - 28, y + 14, '#80FF80');
      }
      if (this.rooms.length > rows) Font.draw(c, '滚轮查看更多', X + 6, Y + H - 9, '#808080');
    }
    // 本 APK 的壳没有 UDP 广播，做不到自动发现：别再写「APK 内置局域网发现」。
    const native = !!(window.OPUSMC_ANDROID && window.AndroidBridge);
    Font.draw(c, (native ? 'APK 内置局域网发现' : (window.OPUSMC_ANDROID ? '本版：手动填房主地址（IP:端口）加入' : '网页版：同设备标签页 / 直接连接')) + ' · 房间最多 4 人', X + 6, Y + H + 4, '#909090');
  }
}
window.LanRoomListScreen = LanRoomListScreen;
