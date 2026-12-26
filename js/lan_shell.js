'use strict';
// ---------------------------------------------------------------------------
// 壳（com.opusmc.offline）里的局域网联机：把 LocalHost / LocalGuest 重新接到壳自带的
// HTTP 服务（http://0.0.0.0:<port>，WebSocket 只认 path 精确等于 /p2p）上。
//
// 靠壳的能力：
//   - NativeBridge.getPort() / getLanIp()：本机服务端口、wlan IPv4。
//   - 壳的 /p2p WebSocket：文本消息只认 t = host / join / leave；**没有 signal 分支**，
//     所以 WebRTC 的 SDP / ICE 不能用 JSON 文本交换（原来的 {t:'signal'} 全部被静默丢弃）。
//   - 壳的二进制中继：payload[1..4] 是小端 u32 的目标 id；转发前壳把字节 1..4 覆写成
//     **发送方**的 id。所以客人发出的帧到房主手里时，字节 1..4 就是它的 guestId。
//   - 壳的 GET /api/p2p/has?code=XXX（精确 equals，带 Access-Control-Allow-Origin: *）。
//
// 不靠壳（纯 JS / 浏览器能力）：
//   - WebRTC（RTCPeerConnection + DataChannel）：世界数据仍然两端直连，走 p2p.js 原有的
//     p2pFrame / p2pFrames 二进制协议，**不经过壳**。
//   - iceServers 恒为空数组（壳不返回 STUN/TURN，也不允许自己加）：同一 Wi-Fi 下靠 host
//     candidate 直连；跨网段 / 跨网络没有 STUN/TURN 就连不上。
//   - **同一 Wi-Fi 自动发现做不到**：壳没有 UDP 广播能力，纯 JS 也没有 UDP API，所以房主
//     必须在界面上把「本机地址 IP:端口 + 邀请码」发给客人，客人手动填地址。
//
// 本文件不修改 p2p.js / peerroom.js / lanrooms.js / net.js / android.js：全部是重新给
// prototype 赋值。加载顺序必须在 peerroom.js 之后（index.html 末尾）。
// ---------------------------------------------------------------------------
(() => {
  // --------------------------------------------------------------- UTF-8 编解码
  // TextEncoder / TextDecoder 在旧 Android WebView 上可能缺失：纯 JS 兜底（encodeURIComponent + unescape）。
  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') {
      try { return new TextEncoder().encode(str); } catch (e) { /* fall through */ }
    }
    let bin = '';
    try { bin = unescape(encodeURIComponent(String(str))); } catch (e) { bin = String(str); }
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
    return out;
  }
  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      try { return new TextDecoder().decode(bytes); } catch (e) { /* fall through */ }
    }
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    try { return decodeURIComponent(escape(bin)); } catch (e) { return bin; }
  }

  // --------------------------------------------------------------- 信令帧
  // [0x53 'S'][u32 小端 目标 id][UTF-8 的 JSON]（JSON 就是原来 signal 的 data：{sdp:...} / {cand:...}）
  const SIG_KIND = 0x53;
  function sigFrame(targetId, data) {
    const body = utf8Encode(JSON.stringify(data));
    const out = new Uint8Array(5 + body.length);
    out[0] = SIG_KIND;
    const id = Number(targetId) || 0;
    out[1] = id & 0xff; out[2] = (id >>> 8) & 0xff; out[3] = (id >>> 16) & 0xff; out[4] = (id >>> 24) & 0xff;
    out.set(body, 5);
    return out;
  }
  function toU8(data) {
    if (!data) return null;
    if (data instanceof Uint8Array) return data;
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return new Uint8Array(data);
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    return null;
  }
  // → { from, data }（from 是壳覆写后的发送方 id），不是信令帧则 null
  function parseSigFrame(raw) {
    const u8 = toU8(raw);
    if (!u8 || u8.length < 5 || u8[0] !== SIG_KIND) return null;
    const from = u8[1] + (u8[2] << 8) + (u8[3] << 16) + (u8[4] * 16777216);
    let data = null;
    try { data = JSON.parse(utf8Decode(u8.subarray(5))); } catch (e) { return null; }
    if (!data || typeof data !== 'object') return null;
    return { from, data };
  }

  // --------------------------------------------------------------- 本机地址
  const HOST_STORE = 'opusmc-lan-host';
  function lanInfo() {
    let ip = '', port = 0;
    try { if (window.NativeBridge && NativeBridge.getLanIp) ip = String(NativeBridge.getLanIp() || ''); } catch (e) { }
    try { if (window.NativeBridge && NativeBridge.getPort) port = Number(NativeBridge.getPort()) || 0; } catch (e) { }
    if (!port) { try { port = Number(location.port) || 0; } catch (e) { } }
    if (!ip) { try { ip = String(location.hostname || ''); } catch (e) { } }
    const ok = !!ip && ip !== '127.0.0.1' && ip !== 'localhost' && ip !== '::1' && !!port;
    return { ip, port, ok, addr: ok ? ip + ':' + port : '', ws: ok ? 'ws://' + ip + ':' + port : '' };
  }
  function lanNormAddr(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    s = s.replace(/^(ws|wss|http|https):\/\//i, '').replace(/\/.*$/, '');
    const m = /^(\[[0-9a-fA-F:]+\]|[0-9A-Za-z._-]+)(?::(\d{1,5}))?$/.exec(s);
    if (!m) return '';
    const port = m[2] ? Number(m[2]) : 18080;
    if (!(port > 0 && port < 65536)) return '';
    return m[1] + ':' + port;
  }
  function lanHostWsUrl() {
    let port = 0;
    try { if (window.NativeBridge && NativeBridge.getPort) port = Number(NativeBridge.getPort()) || 0; } catch (e) { }
    if (!port) { try { port = Number(location.port) || 0; } catch (e) { } }
    return 'ws://127.0.0.1:' + (port || 18080) + '/p2p';
  }
  function lanGuestWsUrl(addr) { return 'ws://' + addr + '/p2p'; }
  function readHostAddr() {
    try { const v = localStorage.getItem(HOST_STORE); if (v) return lanNormAddr(v); } catch (e) { }
    return '';
  }
  function saveHostAddr(v) { try { v ? localStorage.setItem(HOST_STORE, v) : localStorage.removeItem(HOST_STORE); } catch (e) { } }
  let pendingAddr = '';
  function guestHostAddr() { return pendingAddr || readHostAddr() || lanNormAddr(window.__LAN_HOST_ADDR || ''); }
  // 壳的 /api/p2p/has 是精确 equals：不要拼成 /api/p2p/has/{code}
  function lanProbe(addr, code, ms) {
    return new Promise((resolve, reject) => {
      if (typeof fetch !== 'function') { reject(new Error('这个浏览器不支持 fetch')); return; }
      const url = 'http://' + addr + '/api/p2p/has?code=' + encodeURIComponent(code);
      let done = false;
      const fin = (fn, v) => { if (!done) { done = true; fn(v); } };
      const t = setTimeout(() => fin(reject, new Error('超时（' + Math.round((ms || 5000) / 1000) + ' 秒）')), ms || 5000);
      let p;
      try { p = fetch(url, { method: 'GET', cache: 'no-store' }); } catch (e) { clearTimeout(t); fin(reject, e); return; }
      p.then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then((j) => { clearTimeout(t); fin(resolve, j && typeof j === 'object' ? j : {}); })
        .catch((e) => { clearTimeout(t); fin(reject, e); });
    });
  }

  const hostName = (g) => ((typeof Account !== 'undefined' && Account.loggedIn && Account.name) || (g && g.settings && g.settings.netName) || 'Host');

  // ============================================================ 房主
  LocalHost.prototype.open = function () {
    return new Promise((resolve, reject) => {
      const g = this.g;
      if (!g || !g.world || !g.worldMeta || g.state !== 'play') { reject(new Error('先在单人游戏里进入一个世界，再开本地房间')); return; }
      if (!/^[A-Za-z0-9]{6,12}$/.test(String(this.code || ''))) { reject(new Error('邀请码要 6–12 位英文字母或数字')); return; }
      this.state = 'connecting';
      let ws;
      try { ws = this.ws = new WebSocket(lanHostWsUrl()); } catch (e) { this.state = 'closed'; reject(new Error('连不上本机的联机服务：' + (e && e.message || e))); return; }
      ws.binaryType = 'arraybuffer';
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; fn(v); } };
      ws.onopen = () => { try { ws.send(JSON.stringify({ t: 'host', code: this.code, name: hostName(g) })); } catch (e) { } };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') { this.onBin(e.data); return; } // 信令隧道
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === 'hosted') {
          this.ice = m.ice || { iceServers: [] };
          this.sponsor = m.sponsorText ? { text: m.sponsorText, seconds: m.sponsorSeconds } : null;
          this.state = 'open'; done(resolve);
        } else if (m.t === 'error') { this.state = 'closed'; done(reject, new Error(m.reason || '开房间失败')); }
        else if (m.t === 'peer') { try { const r = this.addPeer(m.id, m.name); if (r && r.catch) r.catch((err) => console.warn('lan addPeer', err)); } catch (err) { console.warn('lan addPeer', err); } }
        else if (m.t === 'gone') this.dropPeer(m.id, '离开了');
      };
      ws.onerror = () => { if (this.state === 'connecting') { this.state = 'closed'; done(reject, new Error('连不上本机的联机服务（壳的服务没有起来？）')); } };
      ws.onclose = () => {
        if (this.state === 'connecting') { this.state = 'closed'; done(reject, new Error('连不上本机的联机服务（壳的服务没有起来？）')); }
        else if (this.state === 'open') { this.state = 'closed'; try { this.g.ui.message('本机的联机服务断开了：已经在房间里的朋友不受影响，新的人暂时进不来', '#FFAA00'); } catch (e) { } }
      };
      setTimeout(() => { if (this.state === 'connecting') { this.state = 'closed'; try { ws.close(); } catch (e) { } done(reject, new Error('开房间超时：本机的联机服务没有响应')); } }, 20000);
    });
  };
  // 原来的 sig 发的是 {t:'signal',to,data}（壳静默丢弃）；现在发二进制帧，目标 id = guestId
  LocalHost.prototype.sig = function (id, data) {
    const ws = this.ws; if (!ws || ws.readyState !== 1) return;
    try { ws.send(sigFrame(id, data).buffer); } catch (e) { console.warn('lan sig', e); }
  };
  // 客人发来的信令：壳把字节 1..4 覆写成了它的 guestId
  LocalHost.prototype.onBin = function (raw) {
    const f = parseSigFrame(raw); if (!f) return;
    const p = this.peers.get(f.from);
    if (!p || !p.link) {
      // 客人的第一包信令（offer）可能比 {t:'peer'} 先到：先存起来，等 addPeer 建好 peer 再补投，别直接丢
      if (!this._early) this._early = new Map();
      const q = this._early.get(f.from) || [];
      if (q.length < 32) q.push(raw);
      this._early.set(f.from, q);
      return;
    }
    try { const r = p.link.signal(f.data, (d) => this.sig(p.id, d)); if (r && r.catch) r.catch((err) => console.warn('lan signal', err)); } catch (err) { console.warn('lan signal', err); }
  };
  // addPeer 建好 p.link（peers.set 在第一个 await 之前同步完成）后，把先前缓存的信令补投进去
  if (LocalHost.prototype.addPeer && !LocalHost.prototype.addPeer.__opusEarly) {
    const _addPeer = LocalHost.prototype.addPeer;
    const wrappedAddPeer = function (id, name) {
      const r = _addPeer.apply(this, arguments);
      try {
        const q = this._early && this._early.get(id);
        if (q && this.peers.get(id)) {
          this._early.delete(id);
          for (const raw of q) { try { this.onBin(raw); } catch (e) { } }
        }
      } catch (e) { }
      return r;
    };
    wrappedAddPeer.__opusEarly = true;
    LocalHost.prototype.addPeer = wrappedAddPeer;
  }

  // ============================================================ 客人
  LocalGuest.prototype.join = function () {
    return new Promise((resolve, reject) => {
      this.res = resolve; this.rej = reject; this.state = 'connecting';
      const code = String(this.code || '');
      if (!/^[A-Za-z0-9]{6,12}$/.test(code)) { this.state = 'left'; reject(new Error('邀请码要 6–12 位英文字母或数字')); return; }
      const addr = guestHostAddr();
      if (!addr) { this.state = 'left'; reject(new Error('先填房主地址（IP:端口）：在「多人游戏 → 邀请码」里填房主发给你的「本机地址」')); return; }
      let ws;
      try { ws = this.ws = new WebSocket(lanGuestWsUrl(addr)); } catch (e) { this.state = 'left'; reject(new Error('房主地址不对：' + (e && e.message || e))); return; }
      ws.binaryType = 'arraybuffer';
      const send = (d) => { if (ws.readyState === 1) { try { ws.send(sigFrame(0, d).buffer); } catch (e) { console.warn('lan sig', e); } } };
      ws.onopen = () => { try { ws.send(JSON.stringify({ t: 'join', code, name: this.name })); } catch (e) { } };
      const onSig = (raw) => {
        const f = parseSigFrame(raw); if (!f) return false;
        if (!this.link) return false; // link 还没建好（joined 未到）：交给外层缓存
        try { const r = this.link.signal(f.data, send); if (r && r.catch) r.catch((err) => console.warn('lan signal', err)); } catch (err) { console.warn('lan signal', err); }
        return true;
      };
      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') {
          if (!onSig(e.data)) {
            // 房主的 offer 可能比 joined 先到：先存起来，joined 建好 link 后补投
            this._earlySig = this._earlySig || [];
            if (this._earlySig.length < 32) this._earlySig.push(e.data);
          }
          return;
        }
        let m; try { m = JSON.parse(e.data); } catch (err) { return; }
        if (m.t === 'joined') {
          this.hostName = m.host;
          // 壳给的 iceServers 恒为空数组：同一 Wi-Fi 下靠 host candidate 直连，不加 STUN（断网时加 STUN 反而会卡）
          this.link = new P2PLink(m.ice || { iceServers: [] }, (x) => this.onMsg(x), (st) => {
            if ((st === 'failed' || st === 'closed' || st === 'disconnected') && this.state !== 'left') this.lost(st === 'failed' ? '没连上房主（网络不通：确认两台手机在同一个 Wi-Fi）' : '和房主的连接断开了');
          });
          const pc = this.link.make(send);
          pc.ondatachannel = (ev) => this.link.wire(ev.channel);
          if (this._earlySig && this._earlySig.length) {
            const q = this._earlySig; this._earlySig = null;
            for (const raw of q) onSig(raw);
          }
          setTimeout(() => { if (this.state === 'connecting') this.lost('连接超时：房主的网络可能不通'); }, 30000);
        } else if (m.t === 'error') { this.state = 'left'; reject(new Error(m.reason || '没能进入房间')); }
        else if (m.t === 'closed') this.lost('房主关闭了房间');
      };
      ws.onerror = () => { if (this.state === 'connecting') { this.state = 'left'; reject(new Error('连不上房主：检查房主地址（IP:端口）和 Wi-Fi')); } };
      ws.onclose = () => { if (this.state === 'connecting') { this.state = 'left'; reject(new Error('连不上房主：检查房主地址（IP:端口）和 Wi-Fi')); } };
    });
  };

  // ============================================================ 界面
  // p2p.js 的 lanAddress() 原来读 AndroidBridge.lanInfo()（本壳没有）：让它不要再显示误导性的
  // 「朋友填到联机服务器」提示；下面的界面自己画本机地址。
  try { lanAddress = function () { return ''; }; } catch (e) { }

  function copyAddr(v, screen) {
    return Promise.resolve(copyText(v)).then((ok) => { screen.note = ok ? '已复制：' + v : '复制失败：' + v; screen.noteColor = ok ? '#80FF80' : '#FF6060'; return ok; });
  }
  const addrLines = (c, cx, y, info) => {
    if (info.ok) { Font.center(c, fitText('本机地址 ' + info.addr + '（和邀请码一起发给朋友）', 300), cx, y, '#80FF80'); }
    else Font.center(c, '未连接 Wi-Fi：朋友现在连不上这台手机', cx, y, '#FF8080');
  };

  // ---- 开房间页：显示 / 复制本机地址 ----
  const roomLayout = LocalRoomScreen.prototype.layout;
  LocalRoomScreen.prototype.layout = function () {
    roomLayout.call(this);
    const u = this.game.ui, cx = u.w / 2, info = lanInfo();
    this.widgets.push({
      x: cx - 100, y: 8, w: 100, h: 14, label: '复制本机地址', enabled: info.ok, gold: info.ok,
      tip: info.ok ? ['把 ' + info.addr + ' 和邀请码一起发给朋友'] : ['未连接 Wi-Fi'],
      onClick: () => { copyAddr(info.addr, this).then(() => this.layout()); },
    });
  };
  const roomDraw = LocalRoomScreen.prototype.drawExtra;
  LocalRoomScreen.prototype.drawExtra = function (ui) {
    roomDraw.call(this, ui);
    addrLines(ui.ctx, ui.w / 2, 130, lanInfo());
  };

  // ---- 房间状态页（暂停 → 本地房间…）----
  LocalRoomStatusScreen.prototype.layout = function () {
    const u = this.game.ui, cx = u.w / 2, H = this.H, info = lanInfo();
    this.widgets = [];
    if (H) {
      [...H.peers.values()].filter((p) => p.joined).forEach((p, i) => this.widgets.push({ x: cx + 80, y: 80 + i * 22, w: 60, h: 18, label: '请离开', onClick: () => { H.kick(p.id); setTimeout(() => this.layout(), 400); } }));
      this.widgets.push(
        { x: cx - 152, y: 30, w: 72, h: 20, gold: true, label: '复制邀请', onClick: () => { copyAddr(`来我的 OpusMC 本地房间玩：标题 →「多人游戏」→「邀请码」，房主地址 ${info.addr || '（房主没连 Wi-Fi）'}，邀请码 ${H.code}`, this).then(() => this.layout()); } },
        { x: cx - 78, y: 30, w: 72, h: 20, label: '邀请码', onClick: () => { copyAddr(H.code, this).then(() => this.layout()); } },
        { x: cx - 4, y: 30, w: 82, h: 20, label: '本机地址', enabled: info.ok, tip: info.ok ? ['复制 ' + info.addr + '，朋友填在「房主地址」里'] : ['未连接 Wi-Fi'], onClick: () => { copyAddr(info.addr, this).then(() => this.layout()); } },
        { x: cx + 80, y: 30, w: 72, h: 20, label: '关闭房间', onClick: () => { H.close(); this.game.ui.message('本地房间已关闭', '#AAAAAA'); this.game.ui.open(this.parent); } },
      );
    }
    this.widgets.push({ x: cx - 100, y: u.h - 28, w: 200, h: 20, label: '完成', onClick: () => this.game.ui.open(this.parent) });
  };
  const statusDraw = LocalRoomStatusScreen.prototype.drawExtra;
  LocalRoomStatusScreen.prototype.drawExtra = function (ui) {
    statusDraw.call(this, ui);
    if (this.H) addrLines(ui.ctx, ui.w / 2, 68, lanInfo());
  };

  // ---- 客人加入页：加「房主地址」输入框 + 「测试连接」----
  const JoinScreen = window.LocalRoomJoinScreen;
  if (JoinScreen) {
    JoinScreen.prototype.layout = function () {
      const u = this.game.ui, cx = u.w / 2;
      if (this.addr === undefined || this.addr === null) this.addr = readHostAddr();
      this.fields = {};
      this.addField('name', cx - 152, 78, 148, '你的名字（英文、数字、下划线）', 16, nameOnly);
      this.addField('code', cx + 4, 78, 98, '房主的邀请码', 12, (v) => v.replace(/[^A-Za-z0-9]/g, '').slice(0, 12));
      this.addField('addr', cx - 152, 104, 200, '房主地址 IP:端口（例 192.168.1.5:18080）', 40, (v) => String(v).replace(/[^0-9A-Za-z.:_\-[\]]/g, '').slice(0, 40));
      this.widgets = [
        { x: cx - 152, y: 50, w: 150, h: 16, label: () => '联机服务器：' + (window.PeerServerConfig ? PeerServerConfig.label() : '官方'), tip: ['点这里填自己的 wss:// 配对服务器；留空走官方'], onClick: () => this.game.ui.open(new PeerServerScreen(this.game, this)) },
        { x: cx + 106, y: 78, w: 46, h: 20, label: () => (this.busy ? '连接中…' : '加入'), enabled: !this.busy, onClick: () => this.submit() },
        { x: cx + 52, y: 104, w: 100, h: 20, label: () => (this.probing ? '测试中…' : '测试连接'), enabled: !this.busy && !this.probing, onClick: () => this.probeHost() },
        { x: cx - 100, y: u.h - 30, w: 200, h: 20, label: '返回', onClick: () => this.back() },
      ];
      this.focus(this.field && this.fields[this.field] ? this.field : 'code');
    };
    JoinScreen.prototype.submit = function () {
      if (this.busy) return;
      const code = String(this.code || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
      const name = nameOnly(String(this.name || ''));
      const addr = lanNormAddr(this.addr);
      if (code.length < 6) { this.say('邀请码要 6–12 位英文字母或数字', true); this.focus('code'); return; }
      if (!name) { this.say('先输入你的名字', true); this.focus('name'); return; }
      if (!addr) { this.say('先填房主地址：IP:端口（房主的「本机地址」）', true); this.focus('addr'); return; }
      this.busy = true;
      this.game.settings.netName = name;
      this.game.saveSettings();
      saveHostAddr(addr);
      pendingAddr = addr;
      joinLocalRoomNamed(this.game, code, name, this);
    };
    JoinScreen.prototype.probeHost = async function () {
      if (this.probing || this.busy) return;
      const addr = lanNormAddr(this.addr);
      const code = String(this.code || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
      if (!addr) { this.say('先填房主地址：IP:端口', true); this.focus('addr'); return; }
      if (code.length < 6) { this.say('先填 6–12 位邀请码', true); this.focus('code'); return; }
      this.probing = true; this.say('正在测试 ' + addr + ' …', false); this.layout();
      try {
        const r = await lanProbe(addr, code, 5000);
        this.say(r && r.has ? '房主可达：邀请码 ' + code + ' 已经开好，可以加入' : '房主可达，但没开邀请码 ' + code + ' 的房间', !(r && r.has));
      } catch (e) { this.say('连不上房主：' + ((e && e.message) || e), true); }
      this.probing = false;
      this.layout();
    };
    JoinScreen.prototype.drawExtra = function (ui) {
      const c = ui.ctx, cx = ui.w / 2, w = Math.min(340, ui.w - 16), x = Math.floor(cx - w / 2);
      const cardY = 130, cardH = 52;
      drawCard(c, x, cardY, w, cardH, true);
      const lines = [
        ['房主：进入世界 → 暂停 → 开本地房间，把「本机地址」和邀请码发给你。', '#FFFFFF'],
        ['两台手机连同一个 Wi-Fi，完全断网也能进；没有自动发现，地址要手填。', '#A0A0A0'],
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
      const nt = this.note; this.note = ''; this.drawFields(ui); this.note = nt;
      const ny = Math.min(cardY + cardH + 8, ui.h - 42);
      if (this.note) Font.center(c, fitText(this.note, ui.w - 8), cx, ny, this.noteColor);
      else if (this.code && this.code.length < 6) Font.center(c, '邀请码还差几位', cx, ny, '#FF8080');
    };
  }

  window.LanShell = {
    info: lanInfo, hostWsUrl: lanHostWsUrl, guestWsUrl: lanGuestWsUrl, normAddr: lanNormAddr,
    probe: lanProbe, readHostAddr, saveHostAddr, setPending: (v) => { pendingAddr = lanNormAddr(v); return pendingAddr; },
    encode: utf8Encode, decode: utf8Decode, frame: sigFrame, parse: parseSigFrame,
  };
})();
