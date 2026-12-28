'use strict';
// ---------------------------------------------------------------------------
// 本地联机（无需房间服务器）：PeerJS 只负责交换 WebRTC 的握手信息，真正传输
// 世界数据仍然是两台设备之间的直连。原来的本地房间依赖 B站 Toy 的房间服务，
// 离线版/下载版会被它以“不允许从这个网页访问”拒绝；这里把同一套 LocalHost /
// LocalGuest 世界同步逻辑接到 PeerJS 上。
// ---------------------------------------------------------------------------
(() => {
  // 配对服务器设置：留空就走官方 PeerJS；填 wss:// 地址就走自建 PeerServer。
  // 只影响 WebRTC 握手，世界数据仍然是两端直传，不经过服务器。
  const PEER_STORE = 'opusmc_peer_server';
  const PeerServerConfig = {
    normalize(raw) {
      let s = String(raw || '').trim();
      if (!s) return '';
      s = s.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
      if (!/^(wss?):\/\//i.test(s)) {
        if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
        s = 'wss://' + s;
      }
      try {
        const u = new URL(s);
        if (u.protocol !== 'ws:' && u.protocol !== 'wss:') return s;
        u.hash = '';
        return u.toString();
      } catch (e) { return s; }
    },
    get() {
      try {
        const q = new URLSearchParams(location.search).get('peer');
        if (q) return this.normalize(q);
      } catch (e) { }
      try {
        const v = localStorage.getItem(PEER_STORE);
        if (v !== null) return this.normalize(v);
      } catch (e) { }
      return this.normalize(window.NET_CONFIG && window.NET_CONFIG.peer);
    },
    set(raw) {
      const v = this.normalize(raw);
      try { v ? localStorage.setItem(PEER_STORE, v) : localStorage.removeItem(PEER_STORE); } catch (e) { }
      return v;
    },
    label() {
      const v = this.get();
      if (!v) return '官方';
      try {
        const u = new URL(v);
        return u.host + (u.pathname && u.pathname !== '/' ? u.pathname : '');
      } catch (e) { return '自定义'; }
    },
    options() {
      const v = this.get();
      const base = {
        debug: 0,
        config: {
          // 同一 Wi-Fi 下不需要 STUN；跨网络时用公共 STUN + 免费 TURN 兜底。
          // TURN 只在双方都在严格 NAT 后面时才用到，世界数据仍然端到端加密直传。
          iceServers: [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            // PeerJS 官方 TURN：双方都在严格 NAT 后面时兜底；不保证在所有网络都可达，
            // 但比只靠 STUN 更容易连上。世界数据仍然端到端加密。
            { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
          ],
        },
      };
      if (!v) return base;
      try {
        const u = new URL(v);
        const secure = u.protocol === 'wss:' || u.protocol === 'https:';
        return Object.assign(base, {
          host: u.hostname,
          port: Number(u.port) || (secure ? 443 : 80),
          path: u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : '/',
          secure,
          key: u.searchParams.get('key') || 'opusmc',
        });
      } catch (e) { return base; }
    },
  };
  window.PeerServerConfig = PeerServerConfig;
  // 本 APK 的壳注入的是 NativeBridge（getLanIp / getPort）；旧壳的 AndroidBridge 才有 lanInfo() / localServer()。
  // 两个都认：没有 lanInfo() 时用 getLanIp() + getPort() 顶出来（「联机服务器」页的本机按钮、开房间时自动切到
  // 本机配对服务都靠它；以前 AndroidBridge 恒 undefined，这些入口在真机上全部静默消失）。
  function androidLan() {
    try {
      if (!window.OPUSMC_ANDROID) return null;
      const B = window.AndroidBridge || window.NativeBridge;
      if (!B) return null;
      if (typeof B.lanInfo === 'function') { const j = JSON.parse(B.lanInfo() || '{}'); return j && j.running ? j : null; }
      if (typeof B.getLanIp !== 'function' || typeof B.getPort !== 'function') return null;
      const ip = String(B.getLanIp() || ''), port = Number(B.getPort()) || 0;
      if (!ip || ip === '127.0.0.1' || ip === 'localhost' || !port) return null;
      return { running: true, ip, port };
    } catch (e) { return null; }
  }
  const peerCode = (code) => String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
  const hostId = (code) => 'opusmc-lr-' + peerCode(code);
  const friendly = (e) => {
    const t = e && e.type;
    if (t === 'unavailable-id') return '这个邀请码已经被占用，换一个再开';
    if (t === 'peer-unavailable') return '没有找到这个房间：邀请码不对，或者房主还没开房间';
    if (t === 'network' || t === 'server-error') return '联机配对服务器连不上，请检查网络后再试';
    if (t === 'browser-incompatible') return '这个浏览器不支持 WebRTC，不能联机';
    if (t === 'invalid-id') return '邀请码格式不对';
    return String((e && e.message) || e || '联机失败');
  };
  // PeerJS 的数据通道在收到对象/字符串/二进制时会给出不同形态：统一成现有 P2P 代码认识的格式
  const normalize = (d) => {
    if (typeof d === 'string') { try { return JSON.parse(d); } catch (e) { return null; } }
    if (d instanceof ArrayBuffer) return new Uint8Array(d);
    if (d && ArrayBuffer.isView(d) && !(d instanceof Uint8Array)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
    return d;
  };

  class PeerLink {
    constructor(conn) { this.conn = conn; }
    send(o) {
      const c = this.conn;
      if (!c || !c.open) return false;
      try { c.send(o); return true; }
      catch (e) {
        // 少数浏览器只接受 ArrayBuffer，退一步再发一次二进制
        if (o instanceof Uint8Array) { try { c.send(o.buffer); return true; } catch (err) { } }
        console.warn('peer send', e);
        return false;
      }
    }
    maxSize() {
      const dc = this.conn && this.conn.dataChannel;
      const n = dc && dc.maxMessageSize > 0 ? dc.maxMessageSize : 65536;
      return Math.min(n, 262144);
    }
    backlog() { const dc = this.conn && this.conn.dataChannel; return (dc && dc.bufferedAmount) || 0; }
    close() { try { this.conn && this.conn.close(); } catch (e) { } }
  }

  // ---- the host: open a PeerJS id built from the room code; guests connect to it ----
  LocalHost.prototype.open = function () {
    return new Promise((resolve, reject) => {
      if (typeof Peer === 'undefined') { reject(new Error('联机组件没有加载：请用最新下载的 OpusMC')); return; }
      if (!this.g || !this.g.world || !this.g.worldMeta || this.g.state !== 'play') { reject(new Error('先在单人游戏里进入一个世界，再开本地房间')); return; }
      if (!/^[A-Za-z0-9]{6,12}$/.test(String(this.code || ''))) { reject(new Error('邀请码要 6–12 位英文字母或数字')); return; }
      const id = hostId(this.code);
      let settled = false, peer;
      // APK：同一 Wi-Fi 的局域网房间优先用内置配对服务，断网也能开；
      // 只有用户没填过配对服务器（默认官方）时才自动切，手填的地址不会被覆盖。
      let popts = PeerServerConfig.options();
      try {
        const info = androidLan();
        if (info) {
          const current = PeerServerConfig.get();
          const privateWs = !current || /^ws:\/\/(127\.|localhost|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/i.test(current);
          if (info && info.running && info.ip && info.ip !== '127.0.0.1' && info.ip !== 'null' && privateWs) {
            const local = 'ws://' + info.ip + ':' + info.port;
            if (current !== local) PeerServerConfig.set(local);
            popts = PeerServerConfig.options();
          }
        }
      } catch (e) { }
      try {
        peer = new Peer(id, popts);
      } catch (e) { reject(e); return; }
      this.peer = peer; this.peerId = id; this.ice = { iceServers: [] }; this.state = 'connecting';
      const fail = (e) => {
        const msg = friendly(e);
        if (!settled) { settled = true; this.state = 'closed'; reject(new Error(msg)); }
        else if (this.state === 'open') this.g.ui.message(msg + '：已经在房间里的朋友不受影响，新的人暂时进不来', '#FFAA00');
      };
      peer.on('open', () => { if (settled) return; settled = true; this.state = 'open'; resolve(); });
      peer.on('connection', (conn) => this.addPeerConn(conn));
      peer.on('error', fail);
      peer.on('disconnected', () => {
        // 配对服务器掉线时先尝试接回去；已经连上的 WebRTC 数据通道不受影响
        if (this.state === 'open') setTimeout(() => { try { peer.reconnect(); } catch (e) { } }, 1200);
      });
      setTimeout(() => { if (!settled) { settled = true; this.state = 'closed'; reject(new Error('开房间超时：联机配对服务器没有响应，请检查网络')); } }, 20000);
    });
  };

  LocalHost.prototype.addPeerConn = function (conn) {
    if (!conn) return;
    const peers = [...this.peers.values()].filter((p) => p.joined);
    if (peers.length >= P2P_MAX - 1) {
      try { conn.on('open', () => { conn.send({ t: 'kicked', reason: '房间已经满了（最多 4 人）' }); setTimeout(() => conn.close(), 300); }); } catch (e) { }
      return;
    }
    const id = conn.peer || ('peer' + (this.nextEnt++));
    const meta = conn.metadata && typeof conn.metadata === 'object' ? conn.metadata : {};
    const name = String(meta.name || '玩家').replace(/[<>\n\r]/g, '').slice(0, 16) || '玩家';
    const p = { id, name, avatar: null, state: null, look: null, joined: false };
    p.link = new PeerLink(conn);
    this.peers.set(id, p);
    conn.on('data', (d) => { const m = normalize(d); if (m && this.peers.get(id) === p) this.onMsg(p, m); });
    conn.on('close', () => this.dropPeer(id, '离开了'));
    conn.on('error', () => this.dropPeer(id, '连接出错了'));
    const enter = () => { if (this.peers.get(id) !== p || p.joined) return; try { this.welcome(p); } catch (e) { console.warn('peer welcome', e); this.dropPeer(id, '没能进入'); } };
    if (conn.open) enter(); else conn.on('open', enter);
  };

  const oldHostClose = LocalHost.prototype.close;
  LocalHost.prototype.close = function () {
    oldHostClose.call(this);
    try { this.peer && this.peer.destroy(); } catch (e) { }
    try { window.LanRooms && LanRooms.stopAnnounce(); } catch (e) { }
  };

  // ---- the guest: connect to the host's PeerJS id; no room service, no account gate ----
  LocalGuest.prototype.join = function () {
    return new Promise((resolve, reject) => {
      if (typeof Peer === 'undefined') { reject(new Error('联机组件没有加载：请用最新下载的 OpusMC')); return; }
      if (!/^[A-Za-z0-9]{6,12}$/.test(String(this.code || ''))) { reject(new Error('邀请码要 6–12 位英文字母或数字')); return; }
      this.res = resolve; this.rej = reject; this.state = 'connecting';
      let peer;
      // 给客人一个临时 ID：PeerJS 在 id=null 时会额外请求服务器的 /id 接口，
      // 自建/局域网配对服务不提供这个接口，直接用显式临时 ID 最稳。
      const guestId = 'opusmc-guest-' + Math.random().toString(36).slice(2, 8);
      try { peer = new Peer(guestId, PeerServerConfig.options()); } catch (e) { reject(e); return; }
      this.peer = peer;
      let conn = null, timer = null;
      const fail = (e) => {
        const msg = friendly(e);
        if (this.state === 'connecting') { this.state = 'left'; clearTimeout(timer); reject(new Error(msg)); }
        else this.lost(msg);
      };
      peer.on('open', () => {
        try { conn = peer.connect(hostId(this.code), { reliable: true, serialization: 'binary', metadata: { name: this.name } }); }
        catch (e) { fail(e); return; }
        this.conn = conn;
        conn.on('open', () => { if (!this.link) this.link = new PeerLink(conn); });
        conn.on('data', (d) => { const m = normalize(d); if (m) this.onMsg(m); });
        conn.on('close', () => { if (this.state !== 'left') this.lost('和房主的连接断开了'); });
        conn.on('error', (e) => { if (this.state !== 'left') this.lost('连接失败：' + friendly(e)); });
      });
      peer.on('error', fail);
      timer = setTimeout(() => { if (this.state === 'connecting') this.lost('连接超时：房主没开房间，或者网络不通'); }, 30000);
    });
  };

  const oldWelcome = LocalGuest.prototype.onWelcome;
  LocalGuest.prototype.onWelcome = async function (m) {
    if (m && m.host) this.hostName = m.host;
    return oldWelcome.call(this, m);
  };

  const oldGuestLost = LocalGuest.prototype.lost;
  LocalGuest.prototype.lost = function (why) {
    oldGuestLost.call(this, why);
    try { this.peer && this.peer.destroy(); } catch (e) { }
  };
  const oldGuestLeave = LocalGuest.prototype.leave;
  LocalGuest.prototype.leave = function () {
    oldGuestLeave.call(this);
    setTimeout(() => { try { this.peer && this.peer.destroy(); } catch (e) { } }, 350);
  };

  // ---- joining from the title: ask for a name and code, then connect ----
  class LocalRoomJoinScreen extends FormScreen {
    constructor(game, parent) {
      super(game, '直接连接', parent);
      this.code = '';
      this.name = (typeof Account !== 'undefined' && Account.loggedIn && Account.name) || game.settings.netName || '';
      this.busy = false;
      this.titleY = 18;
    }
    layout() {
      const u = this.game.ui, cx = u.w / 2;
      this.fields = {};
      this.addField('name', cx - 152, 78, 148, '你的名字（英文、数字、下划线）', 16, nameOnly);
      this.addField('code', cx + 4, 78, 98, '房主的邀请码', 12, (v) => v.replace(/[^A-Za-z0-9]/g, '').slice(0, 12));
      this.widgets = [
        { x: cx - 152, y: 50, w: 150, h: 16, label: () => '联机服务器：' + PeerServerConfig.label(), tip: ['点这里填自己的 wss:// 配对服务器；留空走官方'], onClick: () => this.game.ui.open(new PeerServerScreen(this.game, this)) },
        { x: cx + 106, y: 78, w: 46, h: 20, label: () => (this.busy ? '连接中…' : '加入'), enabled: !this.busy, onClick: () => this.submit() },
        { x: cx - 100, y: u.h - 30, w: 200, h: 20, label: '返回', onClick: () => this.back() },
      ];
      this.focus('code');
    }
    submit() {
      if (this.busy) return;
      const code = String(this.code || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
      const name = nameOnly(this.name);
      if (code.length < 6) { this.say('邀请码要 6–12 位英文字母或数字', true); this.focus('code'); return; }
      if (!name) { this.say('先输入你的名字', true); this.focus('name'); return; }
      this.busy = true;
      this.game.settings.netName = name;
      this.game.saveSettings();
      joinLocalRoomNamed(this.game, code, name, this);
    }
    drawExtra(ui) {
      const c = ui.ctx, cx = ui.w / 2, w = Math.min(340, ui.w - 16), x = Math.floor(cx - w / 2);
      const psp = typeof window !== 'undefined' && window.PSP_MODE;
      const cardY = psp ? 104 : 112;
      drawCard(c, x, cardY, w, 78, true);
      const lines = [
        ['房主：进入一个世界 → 暂停 → 开房间，把邀请码发给你。', '#FFFFFF'],
        ['这里输入邀请码就能加入；房间最多 4 人。', '#A0A0A0'],
        ['联网配对用官方；APK 版可在「联机服务器」填房主的 ws://IP:8765，同一 Wi‑Fi 断网也能连。', '#A0A0A0'],
      ];
      let y = cardY + 6;
      for (const [t, col] of lines) {
        let s = t;
        while (s.length) {
          let n = s.length;
          while (n > 1 && Font.width(s.slice(0, n)) > w - 12) n--;
          Font.draw(c, s.slice(0, n), x + 6, y, col);
          s = s.slice(n); y += 10;
        }
        y += 2;
      }
      this.drawFields(ui);
      if (this.code && this.code.length < 6) Font.center(c, '邀请码还差几位', cx, psp ? 170 : 196, '#FF8080');
      if (this.note) Font.center(c, fitText(this.note, ui.w - 8), cx, ui.h - 52, this.noteColor);
    }
  }

  // 本地联机的配对服务器：留空走官方，填 wss:// 走自建 PeerServer
  class PeerServerScreen extends FormScreen {
    constructor(game, parent) {
      super(game, '联机服务器', parent);
      this.url = PeerServerConfig.get();
      this.busy = false;
    }
    layout() {
      const u = this.game.ui, cx = u.w / 2;
      this.fields = {};
      this.addField('url', cx - 155, 70, 310, 'wss://你的域名:端口/路径（留空 = 官方免费服务器）', 200, (v) => String(v).trim().slice(0, 200));
      const lan = androidLan();
      this.widgets = [
        { x: cx - 155, y: 100, w: 100, h: 20, gold: true, label: '保存', enabled: !this.busy, onClick: () => { PeerServerConfig.set(this.url); this.back(); } },
        { x: cx - 51, y: 100, w: 100, h: 20, label: () => (this.busy ? '测试中…' : '测试连接'), enabled: !this.busy, onClick: () => this.test() },
        { x: cx + 53, y: 100, w: 102, h: 20, label: '恢复官方', enabled: !this.busy, onClick: () => { this.url = ''; PeerServerConfig.set(''); this.say('已恢复官方 PeerJS', false); this.focus('url'); } },
        lan ? { x: cx - 155, y: 124, w: 150, h: 20, label: '用本机内置服务', tip: ['仅房主：把配对服务跑在这台手机，同一 Wi‑Fi 没网也能连'], onClick: () => { this.url = 'ws://' + lan.ip + ':' + lan.port; this.say('已填入本机内置服务；朋友要填你的局域网地址', false); this.layout(); } } : null,
        lan ? { x: cx + 4, y: 124, w: 151, h: 20, label: '本机局域网地址', tip: ['复制 ws://你的内网IP:8765，发给同一 Wi‑Fi 的朋友'], onClick: async () => { const u = 'ws://' + lan.ip + ':' + lan.port; this.say((await copyText(u)) ? '已复制：' + u : u, false); } } : null,
        { x: cx - 100, y: u.h - 28, w: 200, h: 20, label: '返回', onClick: () => this.back() },
      ].filter(Boolean);
      this.focus('url');
    }
    async test() {
      if (this.busy) return;
      const raw = String(this.url || '').trim();
      if (!raw) { this.say('留空就是官方服务器，不需要测试', false); return; }
      const prev = PeerServerConfig.get();
      const v = PeerServerConfig.set(raw);
      this.busy = true; this.say('正在连接 ' + PeerServerConfig.label() + '…', false); this.layout();
      try {
        await this.probe();
        this.say('连接成功：' + PeerServerConfig.label(), false);
      } catch (e) {
        PeerServerConfig.set(prev);
        this.say('连不上：' + (e && e.message || e), true);
      }
      this.busy = false; this.layout();
    }
    probe() {
      return new Promise((resolve, reject) => {
        if (typeof Peer === 'undefined') { reject(new Error('联机组件没有加载')); return; }
        let done = false, peer;
        const finish = (err) => {
          if (done) return; done = true;
          try { peer && peer.destroy(); } catch (e) { }
          err ? reject(err) : resolve();
        };
        try { peer = new Peer('opusmc-probe-' + Math.random().toString(36).slice(2, 8), PeerServerConfig.options()); }
        catch (e) { reject(e); return; }
        peer.on('open', () => finish());
        peer.on('error', (e) => finish(new Error(PeerServerFriendly(e))));
        setTimeout(() => finish(new Error('连接超时：检查 WSS 地址、证书和端口')), 15000);
      });
    }
    drawExtra(ui) {
      const c = ui.ctx, cx = ui.w / 2;
      Font.center(c, '只换配对服务器；世界数据仍是两端直传，不经过服务器', cx, 126, '#A0A0A0');
      Font.center(c, '自建服务器一般是 wss://域名:8443/opusmc，不是网页地址', cx, 138, '#A0A0A0');
      const lan = androidLan();
      if (lan) {
        Font.center(c, fitText('APK 内置：房主点「用本机内置服务」；朋友填 ws://' + lan.ip + ':' + lan.port, ui.w - 8), cx, 152, '#80FF80');
        Font.center(c, '同一 Wi‑Fi、完全断网也能配对；跨网络请用官方或自建 WSS', cx, 164, '#A0A0A0');
      } else {
        Font.center(c, '改完房主和客人都要保存同一个地址，再重开房间/重新加入', cx, 150, '#FFD24A');
      }
      this.drawFields(ui);
    }
  }
  function PeerServerFriendly(e) { return String((e && e.message) || e || '联机失败'); }

  async function joinLocalRoomNamed(g, code, name, parent) {
    g.ui.hideInput();
    g.ui.open(new LoadingScreen(g, '正在连接本地房间 ' + code + '…'));
    const G = new LocalGuest(g, code, name);
    try { await G.join(); }
    catch (e) { g.ui.open(new ConfirmScreen(g, '没能进入本地房间', e.message, '返回', () => g.ui.open(parent || new TitleScreen(g)))); }
  }
  // 旧入口（公开房间输入框命中本地房间时）也走这里
  window.joinLocalRoomNamed = joinLocalRoomNamed;

  // 给开房页一个入口（p2p.js 在另一个作用域里）
  window.PeerServerScreen = PeerServerScreen;
  window.LocalRoomJoinScreen = LocalRoomJoinScreen;
  window.openPeerServerSettings = (g, parent) => g.ui.open(new PeerServerScreen(g, parent));

})();
