'use strict';
// ---------------------------------------------------------------------------
// 1.7.8 服务器大厅 + 通过自己服务器的房间
//   · 房主在暂停菜单「开本地房间」：世界/存档仍然只跑在房主这台设备上（不上传服务器）；
//     服务器只登记房间（公开/私有、房间名、模式、人数）并中转 WebRTC 握手（/p2p）。
//   · 标题「多人游戏」→ 服务器大厅：列出服务器上所有公开房间，点「进入」即加入；
//     没有公开房间（或朋友开了私有房间）时，输入邀请码点「加入」。
//   · 没连服务器时仍可走原来的 PeerJS / 局域网方式（本文件不改它们）。
// 依赖：p2p.js（LocalHost / LocalGuest / P2PLink）、peerroom.js、lan_shell.js、opus_server.js。
// ---------------------------------------------------------------------------
(function () {
  if (typeof LocalHost === 'undefined' || typeof LocalGuest === 'undefined') return;
  const peerOpen = LocalHost.prototype.open;
  const peerJoin = LocalGuest.prototype.join;
  const prevSig = LocalHost.prototype.sig;

  // 1.7.8：从大厅点「创建房间」去建新世界时，带模组的新世界会先刷新页面加载模组再自动进世界，
  // 只放在 game 上的待办会随刷新丢掉，所以同时记在 sessionStorage 里跨刷新保留。
  const PENDING_KEY = 'opusmc-host-room-pending';
  const hostFlag = {
    set() { try { sessionStorage.setItem(PENDING_KEY, String(Date.now())); } catch (e) { } },
    clear() { try { sessionStorage.removeItem(PENDING_KEY); } catch (e) { } },
    get() { try { const v = +sessionStorage.getItem(PENDING_KEY) || 0; return v > 0 && Date.now() - v < 10 * 60 * 1000; } catch (e) { return false; } },
  };
  window.HostRoomPending = hostFlag;

  const srvBase = () => { try { return (window.OpusServer && OpusServer.activeBase && OpusServer.activeBase()) || ''; } catch (e) { return ''; } };
  const p2pWsUrl = (base) => String(base).replace(/^http/i, 'ws').replace(/\/+$/, '') + '/p2p';
  const hostNameOf = (g) => { try { return ((typeof Account !== 'undefined' && Account.loggedIn && Account.name) || (g && g.settings && g.settings.netName) || '房主'); } catch (e) { return '房主'; } };
  const cleanCode = (c) => String(c || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 12);

  // ------------------------------------------------------------ 房主：连服务器登记房间
  LocalHost.prototype.open = function () {
    const base = srvBase();
    if (!base) return peerOpen.call(this); // 没连服务器：保留原方式（PeerJS / 局域网）
    return new Promise((resolve, reject) => {
      const g = this.g;
      if (!g || !g.world || !g.worldMeta || g.state !== 'play') { reject(new Error('先在单人游戏里进入一个世界，再开房间')); return; }
      if (!/^[A-Za-z0-9]{4,12}$/.test(String(this.code || ''))) { reject(new Error('邀请码要 4–12 位英文字母或数字')); return; }
      const pub = this.pub !== false;
      const nm = hostNameOf(g), title = String(this.title || '').trim().slice(0, 24) || (nm + ' 的世界');
      const mode = (g.mode === 'creative' || g.mode === 'adventure' || g.mode === 'spectator') ? g.mode : 'survival';
      this._srvMode = true; this.serverBase = base; this.public = pub; this.title = title; this.mode = mode;
      this.state = 'connecting'; this.peers.clear();
      let ws;
      try { ws = this.ws = new WebSocket(p2pWsUrl(base)); } catch (e) { this.state = 'closed'; reject(new Error('连不上服务器：' + (e && e.message || e))); return; }
      let settled = false;
      const finish = (fn, v) => { if (settled) return; settled = true; clearTimeout(timer); fn(v); };
      const timer = setTimeout(() => { if (!settled) { this.state = 'closed'; try { ws.close(); } catch (e) { } finish(reject, new Error('开房间超时：服务器没有响应，请检查服务器地址')); } }, 15000);
      ws.onopen = () => { try { ws.send(JSON.stringify({ t: 'host', code: cleanCode(this.code), token: (typeof Account !== 'undefined' && Account.token) || undefined, name: nm, public: pub, title, mode, max: 4 })); } catch (e) { } };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === 'hosted') { this.ice = m.ice || { iceServers: [] }; this.sponsor = m.sponsorText ? { text: m.sponsorText, seconds: m.sponsorSeconds } : null; this.state = 'open'; finish(resolve); }
        else if (m.t === 'error') { this.state = 'closed'; finish(reject, new Error(m.reason || '开房间失败')); }
        else if (m.t === 'peer') { try { const r = this.addPeer(m.id, m.name); if (r && r.catch) r.catch((err) => console.warn('lobby addPeer', err)); } catch (err) { console.warn('lobby addPeer', err); } }
        else if (m.t === 'signal') { const p = this.peers.get(m.from); if (p && p.link) { try { p.link.signal(m.data, (d) => this.sig(p.id, d)).catch((err) => console.warn('lobby signal', err)); } catch (err) { } } }
        else if (m.t === 'gone') { try { this.dropPeer(m.id, '离开了'); } catch (err) { } }
      };
      ws.onerror = () => { if (!settled) { this.state = 'closed'; finish(reject, new Error('连不上服务器：请检查网络后重试')); } };
      ws.onclose = () => {
        if (!settled) { this.state = 'closed'; finish(reject, new Error('连不上服务器：请检查网络后重试')); return; }
        if (this.state === 'open') { this.state = 'closed'; try { this.g.ui.message('和服务器断开了：已经在房间里的朋友不受影响，新的人暂时进不来', '#FFAA00'); } catch (e) { } }
      };
    });
  };
  // 服务器中转的信令是 JSON 文本 {t:'signal',to,data}（壳的二进制隧道不参与服务器房间）
  LocalHost.prototype.sig = function (id, data) {
    if (!this._srvMode) return prevSig.call(this, id, data);
    const ws = this.ws; if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify({ t: 'signal', to: id, data })); } catch (e) { } }
  };

  // ------------------------------------------------------------ 客人：连服务器加入房间（公开或邀请码都可）
  LocalGuest.prototype.join = function () {
    const base = srvBase();
    if (!base) return peerJoin.call(this); // 没连服务器：保留原方式
    return new Promise((resolve, reject) => {
      this.state = 'connecting'; this._srvMode = true;
      let settled = false;
      const finish = (fn, v) => { if (settled) return; settled = true; fn(v); };
      const code = cleanCode(this.code);
      if (!/^[A-Z0-9]{4,12}$/.test(code)) { this.state = 'left'; reject(new Error('邀请码要 4–12 位英文字母或数字')); return; }
      this.code = code;
      this.res = (v) => finish(resolve, v);
      this.rej = (e) => finish(reject, e);
      let ws, joined = false;
      try { ws = this.ws = new WebSocket(p2pWsUrl(base)); } catch (e) { this.state = 'left'; reject(new Error('连不上服务器：' + (e && e.message || e))); return; }
      const failConn = (msg) => { if (this.state === 'connecting') { this.state = 'left'; if (!settled) finish(reject, new Error(msg)); } };
      const timer = setTimeout(() => { if (this.state === 'connecting') this.lost('连接超时：房主的网络可能不通，或者房主已经关了房间'); }, 30000);
      ws.onopen = () => { try { ws.send(JSON.stringify({ t: 'join', code, token: (typeof Account !== 'undefined' && Account.token) || undefined, name: this.name, d: (window.OpusPresence && OpusPresence.id) || undefined })); } catch (e) { } };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === 'joined') {
          joined = true; clearTimeout(timer); this.hostName = m.host;
          this.link = new P2PLink(m.ice || { iceServers: [] }, (x) => this.onMsg(x), (st) => {
            if ((st === 'failed' || st === 'closed' || st === 'disconnected') && this.state !== 'left') this.lost(st === 'failed' ? '没连上房主：双方网络不通（可以换个网络，或者让房主改用别的网络）' : '和房主的连接断开了');
          });
          const pc = this.link.make((d) => { if (ws.readyState === 1) { try { ws.send(JSON.stringify({ t: 'signal', data: d })); } catch (err) { } } });
          pc.ondatachannel = (ev) => this.link.wire(ev.channel);
        } else if (m.t === 'signal') {
          if (this.link) { try { this.link.signal(m.data, (d) => { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'signal', data: d })); }).catch((err) => console.warn('lobby guest signal', err)); } catch (err) { } }
        } else if (m.t === 'error') { this.state = 'left'; clearTimeout(timer); if (!settled) finish(reject, new Error(m.reason || '没能进入房间')); }
        else if (m.t === 'closed') this.lost('房主关闭了房间');
      };
      ws.onerror = () => failConn(joined ? '和服务器断开了' : '连不上服务器：请检查网络后重试');
      ws.onclose = () => {
        if (this.state === 'connecting' && !settled) failConn(joined ? '和服务器断开了' : '连不上服务器：请检查网络后重试');
        else if (this.state !== 'left' && joined) this.lost('和服务器断开了');
      };
    });
  };

  // ------------------------------------------------------------ 服务器大厅界面
  const GM_CN = { survival: '生存', creative: '创造', adventure: '冒险', spectator: '旁观' };
  const ageText = (t) => { if (!t) return ''; const m = Math.max(0, Math.floor((Date.now() - (+t)) / 60000)); return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`; };

  class ServerLobbyScreen extends FormScreen {
    constructor(game, parent) {
      super(game, '服务器大厅', parent);
      const s = game.settings;
      this.name = (typeof Account !== 'undefined' && Account.loggedIn && Account.name) || s.netName || ('Steve' + Math.floor(Math.random() * 900 + 100));
      this.code = ''; this.list = null; this.loading = false; this.err = ''; this.page = 0; this.loadedAt = 0; this.field = null;
      this.load();
    }
    base() { return srvBase(); }
    svOn() { const sv = window.Survival && Survival.info; return !!(sv && sv.enabled); }
    listTop() { return this.svOn() ? 134 : 84; }
    // 2.4.3: the list stops at the top of the bottom button row (h - 52). Before, with the survival server enabled
    // it tried 4 rows - the 4th row (y 206..226) sat under 创建房间 / 刷新列表 (y 208..228) and could not be clicked.
    rows() { return Math.max(1, Math.floor((this.game.ui.h - 52 - this.listTop() - 2) / 24)); }
    async load(silent) {
      if (this.loading) return;
      const base = this.base();
      if (!base) { this.list = null; this.err = ''; return; }
      this.loading = true; if (!silent) this.err = '';
      const svP = window.Survival ? Survival.refresh().catch(() => null) : Promise.resolve(null);
      try {
        const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 7000);
        let r;
        try { r = await fetch(base + '/api/public', { cache: 'no-store', signal: ac.signal }); } finally { clearTimeout(t); }
        const j = await r.json().catch(() => null);
        if (!r.ok || !j || j.error) throw new Error((j && j.error) || ('HTTP ' + r.status));
        this.list = (Array.isArray(j.rooms) ? j.rooms : []).filter((r) => !(window.Survival && Survival.isOfficialCode(r.code)));
        this.err = '';
      } catch (e) {
        this.err = '连不上服务器：' + (e && e.name === 'AbortError' ? '超时' : (e.message || e));
        if (!this.list) this.list = [];
      }
      await svP;
      this.loading = false; this.loadedAt = Date.now();
      if (this.game.ui.screen === this) this.layout();
    }
    layout() {
      const u = this.game.ui, cx = u.w / 2, n = this.rows(), list = this.list || [];
      this.fields = {};
      const logged = typeof Account !== 'undefined' && Account.loggedIn;
      if (!logged) this.addField('name', cx - 152, 42, 148, '你的名字（英文、数字、下划线）', 16, nameOnly);
      else this.name = Account.name;
      this.addField('code', cx + 4, 42, 98, '邀请码', 8, codeOnly);
      const pages = Math.max(1, Math.ceil(list.length / n));
      this.page = clamp(this.page, 0, pages - 1);
      this._pages = pages;
      this.widgets = [
        { x: cx + 106, y: 42, w: 50, h: 20, label: '加入', tip: ['输入朋友给你的邀请码，加入他的房间'], onClick: () => this.submit() },
        // 2.4.3: pagination moved from beside the room (22 x 14 squeezed by the first row) to the free right end
        // of the bottom row, 24 x 20; the page number is in the 公开房间 header.
        { x: cx + 106, y: u.h - 28, w: 24, h: 20, label: '<', enabled: this.page > 0, onClick: () => { this.page--; this.layout(); } },
        { x: cx + 132, y: u.h - 28, w: 24, h: 20, label: '>', enabled: this.page < pages - 1, onClick: () => { this.page++; this.layout(); } },
      ];
      const sv = this.svOn() ? Survival.info : null;
      if (sv) {
        this.widgets.push({ x: cx + 54, y: 83, w: 50, h: 22, label: '管理员', tip: ['输入管理员密码解锁：踢出玩家、拉黑玩家 / 设备 / IP、使用指令与鲸鲸指令'],
          onClick: () => { this.game.ui.hideInput(); this.game.ui.open(new Survival.adminScreen(this.game, this)); } });
        this.widgets.push({ x: cx + 106, y: 83, w: 50, h: 22, gold: true, label: () => (sv.hosted ? '进入' : '上线中'), enabled: !!sv.hosted,
          tip: ['官方常驻生存服（24 小时在线）', '默认世界 · 普通难度 · 禁止指令', '第一次进入会传送到 10 万格以内的随机坐标（高度 128），并得到 30 秒缓降'].concat(sv.hosted ? [] : ['房主正在上线，请稍后点「刷新列表」']),
          onClick: () => { this.game.ui.hideInput(); Survival.enter(this.game, this); } });
      }
      list.slice(this.page * n, this.page * n + n).forEach((r, i) => {
        const full = (+r.players || 0) >= (+r.max || 4);
        this.widgets.push({ x: cx + 106, y: this.listTop() + i * 24, w: 50, h: 20, label: full ? '已满' : '进入', enabled: !full,
          tip: [String(r.name || r.title || '房间'), `房主 ${r.host || r.owner || '?'}，${(+r.players || 0)}/${(+r.max || 4)} 人，${GM_CN[r.mode || r.gamemode] || ''}`].concat(full ? ['房间满了，等里面的人出来再进'] : []),
          onClick: () => this.enter(r.code) });
      });
      this.widgets.push(
        { x: cx - 152, y: u.h - 52, w: 98, h: 20, gold: true, label: '创建房间', tip: ['用你本机的存档开一个房间（存档不上传），公开后会出现在这个大厅里'], onClick: () => this.create() },
        { x: cx - 50, y: u.h - 52, w: 98, h: 20, label: () => (this.loading ? '刷新中…' : '刷新列表'), enabled: !this.loading, onClick: () => { this.load(false); } },
        { x: cx + 52, y: u.h - 52, w: 100, h: 20, label: '局域网联机', tip: ['同一个 Wi‑Fi 下直连，不需要服务器'], onClick: () => { this.game.ui.hideInput(); this.game.ui.open(new LanRoomListScreen(this.game, this)); } },
        { x: cx - 152, y: u.h - 28, w: 98, h: 20, label: '返回', onClick: () => this.back() },
        { x: cx - 50, y: u.h - 28, w: 150, h: 20, label: '服务器设置', onClick: () => { this.game.ui.hideInput(); this.game.ui.open(new ServerConfigScreen(this.game, this)); } },
      );
      if (this.field && this.fields[this.field]) this.focus(this.field); else this.field = null;
    }
    okName() {
      const logged = typeof Account !== 'undefined' && Account.loggedIn && Account.name;
      const n = logged || nameOnly(this.name);
      if (!n) { this.say('先输入你的名字', true); this.focus('name'); return null; }
      const g = this.game; g.settings.netName = n; g.saveSettings(); return n;
    }
    submit() {
      const code = codeOnly(this.code);
      if (code.length < 4) { this.say('输入朋友给你的邀请码，或者从上面的公开房间里点「进入」', true); this.focus('code'); return; }
      if (!this.base()) { this.say('还没有连接服务器：点下面的「服务器设置」先连上', true); return; }
      const n = this.okName(); if (!n) return;
      this.game.ui.hideInput();
      if (typeof window.joinLocalRoomNamed === 'function') window.joinLocalRoomNamed(this.game, code, n, this);
    }
    enter(code) {
      if (!code) return;
      const n = this.okName(); if (!n) return;
      this.game.ui.hideInput();
      if (typeof window.joinLocalRoomNamed === 'function') window.joinLocalRoomNamed(this.game, code, n, this);
    }
    create() {
      const n = this.okName(); if (!n) return;
      const g = this.game; g.ui.hideInput();
      if (g.state === 'play' && g.world && !g.p2pHost && !g.p2pGuest && !(g.net && g.net.room)) { g.ui.open(new LocalRoomScreen(g, new PauseScreen(g))); return; }
      if (!this.base()) { this.say('还没有连接服务器：点下面的「服务器设置」先连上，再创建房间', true); return; }
      g.pendingHostRoom = true; hostFlag.set();
      g.ui.open(new ConfirmScreen(g, '创建房间', '先用你本机的一个存档进入单人世界（存档留在你本机，不上传），进去后会自动打开发房页。', '去选存档', (yes) => {
        if (yes) g.ui.open(new WorldListScreen(g));
        else { g.pendingHostRoom = false; hostFlag.clear(); }
      }));
    }
    back() { this.game.ui.hideInput(); this.game.ui.open(this.parent || new TitleScreen(this.game)); }
    drawExtra(ui) {
      if (this.base() && !this.loading && !this.field && (!this.list || this.err || Date.now() - this.loadedAt > 4000)) this.load(!!this.list);
      const c = ui.ctx, cx = ui.w / 2, n = this.rows(), list = this.list || [], base = this.base();
      const nt = this.note; this.note = ''; this.drawFields(ui); this.note = nt;
      const logged = typeof Account !== 'undefined' && Account.loggedIn;
      if (logged) { Font.draw(c, '你的名字', cx - 152, 31, '#A0A0A0'); Font.draw(c, fitText(Account.name, 146), cx - 150, 48, '#FFFFFF'); }
      if (!base) {
        Font.center(c, '还没有连接服务器', cx, 108, '#FFD24A');
        Font.center(c, fitText('点下面的「服务器设置」连接服务器，就能查看公开房间、创建或加入房间', ui.w - 16), cx, 128, '#A0A0A0');
        Font.center(c, fitText('不连服务器也可以点「局域网联机」和同一 Wi‑Fi 的朋友直连', ui.w - 16), cx, 144, '#A0A0A0');
      } else {
        if (!this.list) Font.center(c, this.err ? this.err : '正在读取公开房间…', cx, 112, this.err ? '#FF6060' : '#A0A0A0');
        else if (!list.length) {
          const ey = this.listTop() + 20;
          Font.center(c, '现在没有公开房间', cx, ey, '#FFFFFF');
          Font.center(c, fitText('输入朋友的邀请码点「加入」，或者点「创建房间」把你的世界公开出来', ui.w - 16), cx, ey + 18, '#A0A0A0');
          if (this.err) Font.center(c, fitText(this.err, ui.w - 16), cx, ey + 34, '#FF6060');
        } else if (this.err) Font.draw(c, fitText('刷新失败：' + this.err, 200), cx - 50, 69, '#FF6060');
        const sv = this.svOn() ? Survival.info : null;
        if (sv) {
          const y0 = 80;
          c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(cx - 152, y0, 304, 48);
          c.strokeStyle = '#FFD24A'; c.lineWidth = 1; c.strokeRect(cx - 152.5, y0 + 0.5, 304, 47);
          Font.draw(c, fitText('★ 官方常驻生存服 · ' + (sv.name || ''), 196), cx - 148, y0 + 4, '#FFD24A');
          Font.draw(c, sv.hosted ? `运行中 · 在线 ${sv.online | 0} 人` : (sv.error ? '状态未知' : '房主正在上线…'), cx - 148, y0 + 15, sv.hosted ? '#80FF80' : '#FFAA55');
          Font.draw(c, fitText('默认世界 · 普通难度 · 禁止指令 · 24 小时在线', 298), cx - 148, y0 + 27, '#D0D0D0');
          Font.draw(c, fitText('首次进入随机传送 ±10 万格 · 高度 128 · 30 秒缓降', 298), cx - 148, y0 + 37, '#A0A0A0');
        }
        const pgTxt = (this._pages > 1) ? ' · 第 ' + (this.page + 1) + '/' + this._pages + ' 页' : '';
        const hTxt = fitText('公开房间' + (list.length ? '（' + list.length + '）' : '') + pgTxt, 180);
        Font.draw(c, hTxt, cx - 152, 69, '#FFFFFF');
        list.slice(this.page * n, this.page * n + n).forEach((r, i) => {
          const y = this.listTop() + i * 24;
          c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(cx - 152, y, 254, 20);
          Font.draw(c, fitText(String(r.name || r.title || '房间'), 248), cx - 149, y + 2, '#FFFFFF');
          const st = `${(+r.players || 0)}/${(+r.max || 4)} 人 · ${GM_CN[r.mode || r.gamemode] || '生存'} · ${ageText(r.started || r.created)}`;
          Font.draw(c, fitText(`房主 ${r.host || r.owner || '?'} · ${st}`, 248), cx - 149, y + 11, '#90C890');
        });
        // 2.4.3: right-aligned server address after the (wider) room header - it used to collide with '第 1/2 页'
        const sTxt = fitText('服务器 ' + base.replace(/^https?:\/\//, ''), Math.max(60, Math.min(170, ui.w - 8 - (cx - 152 + Font.width(hTxt) + 10))));
        Font.draw(c, sTxt, ui.w - 8 - Font.width(sTxt), 69, '#808080');
      }
      // 2.4.3: a short banner near the top (the old h-62 line sat on the last room row now that the list uses 5 rows)
      if (this.note) {
        const t = fitText(this.note, ui.w - 16), tw = Font.width(t) + 8;
        c.fillStyle = 'rgba(0,0,0,0.72)'; c.fillRect(Math.round(cx - tw / 2), 62, tw, 12);
        Font.center(c, t, cx, 64, this.noteColor);
      }
    }
  }
  window.ServerLobbyScreen = ServerLobbyScreen;

  // 从世界列表取消/返回标题 → 清掉「从大厅去创建房间」的待办（避免之后某次正常建/进世界时突然弹开房页）。
  // 注意不能在 TitleScreen.layout 里清：新建带模组的世界会先刷新页面、标题会 layout 好几次（还有自动建世界），
  // 待办要留到真正进入世界（game.js 的 play 处）才用掉。
  if (typeof WorldListScreen !== 'undefined') {
    const wEsc = WorldListScreen.prototype.onEsc;
    WorldListScreen.prototype.onEsc = function () {
      try { if (this.game) this.game.pendingHostRoom = false; hostFlag.clear(); } catch (e) { }
      return wEsc.call(this);
    };
  }

  // 暂停 → 本地房间（房主状态页）：服务器房间显示「公开在大厅 / 仅邀请码」，复制邀请文案也换成大厅版
  if (typeof LocalRoomStatusScreen !== 'undefined') {
    const stLay = LocalRoomStatusScreen.prototype.layout;
    LocalRoomStatusScreen.prototype.layout = function () {
      stLay.call(this);
      const H = this.H; if (!H || !H._srvMode) return;
      // 服务器房间不用给局域网 IP：客人是在服务器大厅或输入邀请码进
      this.widgets = this.widgets.filter((x) => x.label !== '本机地址');
      const w = this.widgets.find((x) => x.label === '复制邀请');
      if (w) w.onClick = async () => {
        const txt = `来我的 OpusMC 房间玩：标题 →「多人游戏」→ 服务器大厅` + (H.public !== false ? '（公开房间列表里能看到）' : '') + `，或在「邀请码」里填 ${H.code}`;
        this.note = (await copyText(txt)) ? '邀请文字已复制' : '复制失败';
        this.layout();
      };
    };
    const stDraw = LocalRoomStatusScreen.prototype.drawExtra;
    LocalRoomStatusScreen.prototype.drawExtra = function (ui) {
      const H = this.H;
      if (!H || !H._srvMode) return stDraw.call(this, ui);
      const c = ui.ctx, cx = ui.w / 2, ps = [...H.peers.values()].filter((p) => p.joined);
      Font.draw(c, `邀请码 ${H.code}　·　${ps.length + 1} / ${P2P_MAX} 人`, cx - 152, 56, '#FFFF55');
      Font.draw(c, fitText(H.public !== false ? '已公开在服务器大厅（标题 → 多人游戏 → 服务器大厅）' : '未公开：只有邀请码能加入（输入邀请码照样能进）', 290), cx - 152, 68, H.public !== false ? '#80FF80' : '#FFD24A');
      const rows = [{ name: ((Account.loggedIn && Account.name) || '你') + '（房主）' }, ...ps];
      rows.forEach((p, i) => { const y = 80 + i * 22; c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(cx - 152, y, 290, 18); Font.draw(c, p.name, cx - 148, y + 5, '#FFFFFF'); });
      if (!ps.length) Font.draw(c, fitText('还没有人进来：朋友在「多人游戏 → 服务器大厅」看到就能进，或输入邀请码加入', 290), cx - 152, 80 + 26, '#A0A0A0');
      if (this.note) Font.center(c, this.note, cx, ui.h - 40, '#80FF80');
    };
  }
})();
