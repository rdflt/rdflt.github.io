'use strict';
// ---------------------------------------------------------------------------
// OpusMC 2.1 · 玩家设备心跳（每 60 秒）
//   · 不上传存档内容；仅用于管理员控制台 2.0 查看在线设备、版本分布与联机状态
//   · 不申请任何新的 Android 权限：公网 IP 由服务端从连接观察，其余均来自 WebView 已有信息和本地桥
//   · APK 与 GitHub Pages 静态版共用；未配置服务器时自动跳过
// ---------------------------------------------------------------------------
(function () {
  if (typeof window === 'undefined' || window.OpusPresence) return;
  const LS_ID = 'mcjs-device-id';
  const INTERVAL = 60000;

  function randomId() {
    try {
      if (window.crypto && crypto.getRandomValues) {
        const a = new Uint8Array(8);
        crypto.getRandomValues(a);
        return Array.prototype.map.call(a, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
      }
    } catch (e) { }
    return String(Date.now()) + Math.random().toString(16).slice(2, 10);
  }

  function deviceId() {
    let id = '';
    try { id = localStorage.getItem(LS_ID) || ''; } catch (e) { }
    if (!/^[a-zA-Z0-9_-]{6,80}$/.test(id)) {
      id = 'd-' + randomId();
      try { localStorage.setItem(LS_ID, id); } catch (e) { }
    }
    return id;
  }

  function nativeCall(name) {
    try {
      const nb = window.NativeBridge;
      if (nb && typeof nb[name] === 'function') {
        const v = nb[name]();
        return v === undefined || v === null ? '' : String(v);
      }
    } catch (e) { }
    return '';
  }

  function parsePlatform() {
    const ua = navigator.userAgent || '';
    let os = navigator.platform || '';
    let model = '';
    const am = ua.match(/Android\s+([0-9._]+)/i);
    if (am) {
      os = 'Android ' + am[1];
      const mm = ua.match(/Android\s+[0-9._]+;\s*([^;)]+?)(?:\s+Build\/|\))/i);
      if (mm) {
        model = mm[1].trim();
        if (/^(K|wv|Mobile)$/i.test(model) || model.length > 48) model = '';
      }
    } else if (/Windows/i.test(ua)) os = 'Windows';
    else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
    else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
    else if (/Linux/i.test(ua)) os = 'Linux';
    const bridge = nativeCall('getVersion');
    const tag = (window.NativeBridge ? 'APK' : 'Web');
    return {
      platform: (tag + (os ? ' · ' + os : '') + (model ? ' · ' + model : '')).slice(0, 40),
      os: os.slice(0, 24),
      model: model.slice(0, 32),
      bridge: bridge || tag
    };
  }

  function collect() {
    const ua = navigator.userAgent || '';
    let lang = navigator.language || '';
    if (Array.isArray(navigator.languages) && navigator.languages.length > 1) {
      lang += ' / ' + navigator.languages.slice(0, 2).join(',');
    }
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { }
    let net = '';
    try {
      const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (c) net = c.effectiveType || c.type || '';
    } catch (e) { }
    const dpr = Math.round((window.devicePixelRatio || 1) * 100) / 100;
    const mem = Number(navigator.deviceMemory || 0);
    const info = parsePlatform();

    let page = '', state = '', room = '', online = false, ping = 0, worldName = '';
    try {
      const g = window.game;
      if (g) {
        state = String(g.state || '');
        const sc = g.ui && g.ui.screen;
        if (sc && sc.constructor && sc.constructor.name) page = String(sc.constructor.name);
        if (g.net) {
          const n = g.net;
          if (Number.isFinite(Number(n.ping))) ping = Math.max(0, Math.round(Number(n.ping)));
          if (n.room) room = String(n.room.code || n.room.id || '');
          online = !!(n.ws && n.ws.readyState === 1) || !!(n.joined && !n.closed);
        }
        if (!page) page = state === 'play' ? (room ? 'room' : 'world') : (state || 'menu');
        if (!room && g.room && g.room.code) room = String(g.room.code);
        // 2.2.0：本地房间（服务器中转的 P2P 房间）也要报房间号，好友才能看到「正在游玩的世界」并加入
        if (!room && g.p2pHost && g.p2pHost.code) room = String(g.p2pHost.code);
        if (!room && g.p2pGuest && g.p2pGuest.code) room = String(g.p2pGuest.code);
        if (g.worldMeta && g.worldMeta.name) worldName = String(g.worldMeta.name);
      }
    } catch (e) { }

    return {
      d: deviceId(),
      v: (typeof window.OPUSMC_VERSION === 'string' ? window.OPUSMC_VERSION : '2.1'),
      bridge: info.bridge,
      platform: info.platform,
      ua: ua.slice(0, 260),
      lang: lang.slice(0, 32),
      tz: tz.slice(0, 48),
      screen: (screen.width || 0) + 'x' + (screen.height || 0),
      vp: (window.innerWidth || 0) + 'x' + (window.innerHeight || 0),
      dpr: dpr,
      cores: Number(navigator.hardwareConcurrency || 0),
      mem: Number.isFinite(mem) ? mem : 0,
      touch: Number(navigator.maxTouchPoints || 0),
      net: net,
      localIp: nativeCall('getLanIp'),
      port: Number(nativeCall('getPort')) || 0,
      page: page.slice(0, 48),
      state: state.slice(0, 24),
      room: room.slice(0, 24),
      wn: worldName.slice(0, 40),
      online: online,
      ping: ping,
      fps: 0,
      up: Math.floor((Date.now() - STARTED) / 1000)
    };
  }

  const STARTED = Date.now();
  const P = {
    id: deviceId(),
    busy: false,
    lastSent: 0,
    lastLive: 0,
    frames: 0,
    fpsStart: 0,
    started: STARTED,
    timer: null,
    send: async function (force) {
      if (P.busy) return false;
      if (!force && document.visibilityState === 'hidden') return false;
      if (typeof RoomService === 'undefined' || !RoomService.base || !RoomService.base()) return false;
      if (navigator.onLine === false) return false;
      const now = Date.now();
      if (!force && now - P.lastSent < 45000) return false;
      const p = collect();
      if (P.frames > 0 && P.fpsStart > 0) {
        const dt = (now - P.fpsStart) / 1000;
        if (dt > 0.5) p.fps = Math.max(0, Math.min(240, Math.round(P.frames / dt)));
      }
      P.frames = 0;
      P.fpsStart = now;
      try {
        if (typeof Account !== 'undefined' && Account.token) p._t = Account.token;
      } catch (e) { }
      P.busy = true;
      P.lastSent = now;
      try {
        const r = await fetch(RoomService.base() + '/api/client/heartbeat', {
          method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(p), cache: 'no-store'
        });
        if (r.ok) {
          const j = await r.json().catch(function () { return null; });
          if (j && j.ok) {
            const lv = Number(j.live) || 0;
            if (j.live && typeof Live !== 'undefined' && Live && typeof Live.fetch === 'function') {
              Live.fetch(j.live);
            }
            // 2.2.1: a newer live version means the panel changed something (an announcement was published / deleted,
            // or the live settings changed) - let the announcement poller ask the server at once
            if (lv !== P.lastLive) { try { if (typeof window.OpusAnnounceNow === 'function') window.OpusAnnounceNow(); } catch (e) { } }
            P.lastLive = lv;
          }
        }
      } catch (e) { }
      P.busy = false;
      return true;
    },
    start: function () {
      if (P.timer) return;
      P.lastSent = 0;
      P.fpsStart = Date.now();
      setTimeout(function () { P.send(true); }, 3500);
      P.timer = setInterval(function () { P.send(false); }, INTERVAL);
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
          P.fpsStart = Date.now();
          P.frames = 0;
          if (Date.now() - P.lastSent >= 50000) P.send(false);
        }
      });
      window.addEventListener('pagehide', function () {
        // 仅在离开页面时尽量补发（由 send 内部检查频率与服务器地址）
        if (Date.now() - P.lastSent >= 30000) P.send(true);
      });
      (function tick() {
        if (document.visibilityState !== 'hidden') P.frames++;
        requestAnimationFrame(tick);
      })();
    }
  };

  window.OpusPresence = P;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', P.start);
  else P.start();
})();