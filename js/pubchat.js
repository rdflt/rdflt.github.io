'use strict';
// ---------------------------------------------------------------------------
// OpusMC 2.2.0 · 公屏 / 好友 / 私聊（标题 → 公屏）
//   · 公屏：服务器所有登录玩家都能看到、发言
//   · 好友：加好友（按游戏名）、同意 / 拒绝请求；好友在线时能看到「正在玩：世界名」，公开房间可以直接「加入」
//   · 私聊：和好友一对一聊天
//   · 图片表情包：从本机选图 → 本地压缩到 128KB 以内 → 上传 → 发送（点「图片」）
//   · 屏蔽词（广告 / 脏话 / 疑似不法信息）→ 服务端自动禁言 7 天；所有消息再由 AI 审核，严重违规永久禁言并锁定 IP / 设备
// 依赖：account.js（Account.api）、opus_server.js（服务器地址）、presence.js（设备号）
// ---------------------------------------------------------------------------
(function () {
  if (typeof FormScreen === 'undefined') return;

  const devId = () => { try { return (window.OpusPresence && OpusPresence.id) || ''; } catch (e) { return ''; } };
  const loggedIn = () => { try { return typeof Account !== 'undefined' && Account.loggedIn; } catch (e) { return false; } };
  const srvBase = () => { try { return (window.OpusServer && OpusServer.activeBase && OpusServer.activeBase()) || ''; } catch (e) { return ''; } };
  const MAX_IMG = 128 * 1024;

  function fmtTime(t) { try { const d = new Date(+t); const p = (n) => String(n).padStart(2, '0'); return p(d.getHours()) + ':' + p(d.getMinutes()); } catch (e) { return ''; } }
  function fmtLeft(ms) { const m = Math.max(0, Math.round(ms / 60000)); if (m >= 1440) return Math.round(m / 1440) + ' 天'; if (m >= 60) return Math.round(m / 60) + ' 小时'; return m + ' 分钟'; }
  function wrapText(text, maxW) {
    const out = [];
    for (const para of String(text || '').split('\n')) {
      let s = para;
      if (!s.length) { out.push(''); continue; }
      while (s.length) {
        let n = s.length;
        while (n > 1 && Font.width(s.slice(0, n)) > maxW) n--;
        out.push(s.slice(0, n)); s = s.slice(n);
      }
    }
    return out;
  }
  function dataUrlToBytes(u) {
    const i = u.indexOf(',') + 1, bin = atob(u.slice(i)), out = new Uint8Array(bin.length);
    for (let k = 0; k < bin.length; k++) out[k] = bin.charCodeAt(k);
    return out;
  }
  // 本地压缩：最长边 ≤ 512，逐步降质量 / 缩尺寸，直到 ≤ 128KB（JPEG）
  function compressImage(file, maxBytes) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        try {
          URL.revokeObjectURL(url);
          let w = img.naturalWidth || img.width || 1, h = img.naturalHeight || img.height || 1;
          const maxDim = 512;
          if (Math.max(w, h) > maxDim) { const s = maxDim / Math.max(w, h); w = Math.max(1, Math.round(w * s)); h = Math.max(1, Math.round(h * s)); }
          const cv = document.createElement('canvas'), ctx = cv.getContext('2d');
          let quality = 0.86, out = null;
          for (let attempt = 0; attempt < 16; attempt++) {
            cv.width = w; cv.height = h;
            ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
            try { ctx.drawImage(img, 0, 0, w, h); } catch (e) { }
            const b = dataUrlToBytes(cv.toDataURL('image/jpeg', quality));
            if (b.length <= maxBytes) { out = b; break; }
            if (quality > 0.42) quality = Math.max(0.38, quality - 0.1);
            else { w = Math.max(12, Math.round(w * 0.8)); h = Math.max(12, Math.round(h * 0.8)); }
          }
          if (out) resolve(out); else reject(new Error('图片压不到 128KB 以内，换一张小一点 / 简单一点的图'));
        } catch (e) { reject(new Error('压缩图片失败：' + (e && e.message || e))); }
      };
      img.onerror = () => { try { URL.revokeObjectURL(url); } catch (e) { } reject(new Error('读不了这张图片（格式不支持？）')); };
      img.src = url;
    });
  }
  async function uploadImage(bytes) {
    const b = srvBase(); if (!b) throw new Error('还没有连接服务器');
    let r;
    try { r = await fetch(b + '/api/social/image?_t=' + encodeURIComponent(Account.token) + '&d=' + encodeURIComponent(devId()), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: bytes, cache: 'no-store' }); }
    catch (e) { throw new Error('上传失败：连不上服务器'); }
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || j.error) throw new Error((j && j.error) || ('上传失败 HTTP ' + r.status));
    return j;
  }

  class PublicChatScreen extends FormScreen {
    constructor(game, parent) {
      super(game, '公屏', parent); this.titleY = 10;
      this.tab = 'chat'; this.msg = ''; this.state = null; this.msgs = []; this.lastId = 0;
      this.dmTo = null; this.dms = []; this.err = ''; this.loading = false; this.busy = false; this.sending = false;
      this._imgs = {}; this.rowInfos = []; this.pendingNote = ''; this.dmLastId = 0; this._accId = '';
      this.timer = setInterval(() => this.poll(false), 3000);
      this.poll(true);
    }
    say(t, bad) { this.note = t; this.noteColor = bad ? '#FF5555' : '#80FF80'; }
    _ensureTimer() {
      // 2.3.0：离开公屏（打开登录/房间/生存服等界面）时轮询会自动停表；以后重新打开同一个公屏界面时要恢复轮询
      if (this.timer) return;
      this.timer = setInterval(() => this.poll(false), 3000);
      setTimeout(() => this.poll(false), 80);
    }
    back() { if (this.timer) { clearInterval(this.timer); this.timer = null; } this.game.ui.hideInput(); this.game.ui.open(this.parent || new TitleScreen(this.game)); }
    onEsc() { this.back(); }

    // ---------------- 数据 ----------------
    async poll(first) {
      if (!first && this.game.ui.screen !== this) { if (this.timer) { clearInterval(this.timer); this.timer = null; } return; }
      if (!first && document.hidden) return;
      const lg = loggedIn();
      if (lg !== !!this._wasLogin) {
        this._wasLogin = lg;
        if (!first) { this.game.ui.hideInput(); this.field = null; this.layout(); }
      }
      if (!lg) {
        // 2.3.0：退出登录时清空上一个账号的公屏/私聊/会话，避免换号登录后还看到上一位账号的消息
        const had = !!(this._accId || this.state || this.msgs.length || this.dms.length || this.dmTo);
        this._accId = ''; this.state = null; this.msgs = []; this.lastId = 0; this.dms = []; this.dmLastId = 0; this.dmTo = null; this._imgs = {};
        if (had || first || !this._laid) { this._laid = true; this.loading = false; this.game.ui.hideInput(); this.field = null; this.layout(); }
        return;
      }
      if (this.loading) return;
      this.loading = true;
      try {
        const j = await Account.api('/api/social/state', { d: devId() });
        if (!loggedIn()) { this.loading = false; return; }
        // 2.3.0：登录账号变化（退出→换号，或同一页面直接切换账号）时重置全部列表和会话，防止串号
        const myId = (j && j.me && j.me.id) || '';
        if (myId && this._accId !== myId) {
          const prev = this._accId;
          this._accId = myId; this.msgs = []; this.lastId = 0; this.dms = []; this.dmLastId = 0; this.dmTo = null; this._imgs = {};
          if (prev) { if (this.tab === 'dm') this.tab = 'chat'; this.game.ui.hideInput(); this.field = null; this.say('已切换账号', false); }
        }
        this.state = j; this.err = '';
        await this.pollChat();
        if (this.tab === 'dm' && this.dmTo) await this.pollDM();
      } catch (e) { this.err = String(e && e.message || e); }
      this.loading = false;
      if (first || !this._laid) { this._laid = true; this.layout(); }
      else if (this.tab === 'friends' || (this.tab === 'dm' && !this.dmTo)) this.layout();
    }
    async pollChat() {
      const acc = this._accId;
      try {
        const j = await Account.api('/api/social/chat', { after: this.lastId, limit: 80 });
        if (this._accId !== acc) return; // 请求期间换了账号：旧响应丢弃
        this.mergeInto('msgs', Array.isArray(j.msgs) ? j.msgs : []);
      } catch (e) { }
    }
    async pollDM() {
      if (!this.dmTo) return;
      const acc = this._accId, to = this.dmTo.id, after = this.dmLastId;
      try {
        const j = await Account.api('/api/social/dm', { to, after });
        // 2.3.0：请求期间换了聊天对象/账号：旧会话响应不能合并进新会话
        if (this._accId !== acc || !this.dmTo || this.dmTo.id !== to) return;
        this.mergeInto('dms', Array.isArray(j.msgs) ? j.msgs : []);
      } catch (e) { }
    }
    mergeList(prev, list) { const m = new Map(); for (const x of prev.concat(list)) m.set(x.id, x); return [...m.values()].sort((a, b) => a.id - b.id); }
    mergeInto(key, list) {
      if (!list.length) return;
      this[key] = this.mergeList(this[key], list);
      if (key === 'msgs') for (const x of list) if (x.id > this.lastId) this.lastId = x.id;
      if (key === 'dms') for (const x of list) if (x.id > this.dmLastId) this.dmLastId = x.id;
    }

    // ---------------- 视图数据 ----------------
    viewRows() {
      const st = this.state || {}, out = [];
      if (this.tab === 'friends') {
        for (const q of st.incoming || []) out.push({ type: 'in', id: q.id, name: q.name });
        for (const f of st.friends || []) out.push({ type: 'fr', id: f.id, name: f.name, online: !!f.online, roomCode: f.roomCode, roomTitle: f.roomTitle, roomPlayers: f.roomPlayers, worldName: f.worldName, joinable: !!f.joinable });
        for (const q of st.outgoing || []) out.push({ type: 'out', id: q.id, name: q.name });
      } else if (this.tab === 'dm' && !this.dmTo) {
        for (const c of st.convs || []) {
          const last = c.last || {};
          const snip = last.img && !last.text ? '[图片]' : String(last.text || '').replace(/\n/g, ' ');
          out.push({ type: 'conv', id: c.id, name: c.name, online: !!c.online, snip: (last.from === (st.me && st.me.id) ? '我：' : '') + snip, at: last.at });
        }
      }
      return out;
    }
    friendPlayingText(r) {
      if (!r.online) return '离线';
      if (r.joinable) return '正在玩：' + (r.roomTitle || r.roomCode || '公开房间') + `（${r.roomPlayers || 1} 人）`;
      if (r.worldName) return '正在玩：' + r.worldName;
      return '在线';
    }

    // ---------------- 布局 ----------------
    layout() {
      this._ensureTimer();
      const u = this.game.ui, cx = u.w / 2, g = this.game, W = this.widgets = [];
      // 2.4.3: wider panel on a landscape screen (420 instead of 304); every button at least 48 x 20 (48 x 22 on the
      // compose row, 56 x 20 on the bottom bar); the status text no longer draws over the bottom buttons.
      const Wd = Math.min(420, u.w - 16), left = cx - Wd / 2;
      this.fields = {}; this._w = Wd; this._left = left;
      if (!loggedIn()) {
        // 2.4.6: the third hint line sits at y 92 - keep the button below it (it covered the text), and come back
        // to 公屏 after logging in (it used to drop the player on the title screen, so they had to open 公屏 again).
        W.push({ x: cx - 60, y: 108, w: 120, h: 20, gold: true, label: '去登录', onClick: () => {
          const self = this, backToChat = () => { g.ui.open(self); };
          const sc = new LoginScreen(g, backToChat, backToChat, backToChat);
          try { if (!sc.parent) sc.parent = self; } catch (e) { }
          g.ui.open(sc);
        } });
        W.push({ x: cx - 60, y: u.h - 28, w: 120, h: 20, label: '返回', onClick: () => this.back() });
        return;
      }
      // 三个页签：公屏 / 私聊 / 好友
      const tabs = [['chat', '公屏'], ['dm', '私聊'], ['friends', '好友']];
      tabs.forEach(([k, lab], i) => {
        const badge = k === 'friends' && this.state && this.state.incoming && this.state.incoming.length ? ' ' + this.state.incoming.length : '';
        W.push({ x: left + i * 88, y: 24, w: 84, h: 20, gold: this.tab === k, label: lab + badge, onClick: () => { this.tab = k; this.game.ui.hideInput(); this.field = null; this.layout(); } });
      });
      // 底部第一行：返回 / 刷新 /（私聊时）会话列表
      W.push({ x: left, y: u.h - 28, w: 56, h: 20, label: '返回', onClick: () => this.back() });
      W.push({ x: left + 60, y: u.h - 28, w: 56, h: 20, label: () => (this.loading ? '刷新中' : '刷新'), enabled: !this.loading, onClick: () => { this.poll(true); } });
      if (this.tab === 'dm' && this.dmTo) W.push({ x: left + 120, y: u.h - 28, w: 64, h: 20, label: '会话列表', onClick: () => { this.dmTo = null; this.dms = []; this.game.ui.hideInput(); this.field = null; this.layout(); this.poll(false); } });
      if (this.tab === 'chat' || (this.tab === 'dm' && this.dmTo) || this.tab === 'friends') {
        const canInput = !(this.tab === 'dm' && !this.dmTo);
        if (canInput) {
          const hint = this.tab === 'chat' ? '公屏消息（回车发送）' : this.tab === 'dm' ? '私聊 ' + this.dmTo.name + '（回车发送）' : '输入游戏名加好友（回车发送请求）';
          this.inputHint = hint;
          this.addField('msg', left, u.h - 50, Wd - 112, hint, 200, (v) => v);
        }
      }
      if (this.fields.msg) {
        const lbl = this.tab === 'friends' ? '添加' : '发送';
        W.push({ x: left + Wd - 104, y: u.h - 51, w: 48, h: 22, gold: true, label: () => (this.busy ? '…' : lbl), enabled: !this.busy, onClick: () => this.submit() });
        if (this.tab === 'chat' || (this.tab === 'dm' && this.dmTo)) W.push({ x: left + Wd - 52, y: u.h - 51, w: 48, h: 22, label: '图片', tip: ['从本机选一张图片或表情包（本地压缩到 128KB 以内再上传发送）'], onClick: () => this.pickImage() });
      }
      // 列表里的按钮
      const rows = this.rowInfos = this.viewRows();
      const maxRows = this.maxRows();
      rows.slice(0, maxRows).forEach((r, i) => {
        const y = 48 + i * 22;
        if (this.tab === 'friends') {
          if (r.type === 'in') {
            W.push({ x: left + Wd - 108, y, w: 52, h: 20, gold: true, label: '接受', onClick: () => this.friendAction('accept', r) });
            W.push({ x: left + Wd - 52, y, w: 52, h: 20, label: '拒绝', onClick: () => this.friendAction('decline', r) });
          } else if (r.type === 'fr') {
            W.push({ x: left + Wd - 108, y, w: 52, h: 20, label: '发消息', onClick: () => this.openDM(r) });
            if (r.joinable) W.push({ x: left + Wd - 52, y, w: 52, h: 20, gold: true, label: '加入', tip: ['加入 ' + r.name + ' 正在游玩的世界：' + (r.roomTitle || r.roomCode || '')], onClick: () => this.joinWorld(r) });
          }
        } else if (this.tab === 'dm' && !this.dmTo && r.type === 'conv') {
          W.push({ x: left + Wd - 52, y, w: 52, h: 20, label: '打开', onClick: () => this.openDM(r) });
        }
      });
      if (this.fields.msg && this.field !== 'msg') this.focus('msg');
      else if (!this.fields.msg) this.field = null;
    }
    // 2.4.3: the field label of the bottom compose row is drawn at (h-50)-11 = h-61 and the field itself from h-50;
    // rows end above the label (6 rows on a 260-high screen) and messages stop at y = h-64 instead of h-54.
    maxRows() { const h = this.game.ui.h; return Math.max(1, Math.floor((h - 64 - 48 - 20) / 22) + 1); }

    // ---------------- 操作 ----------------
    async submit() {
      if (!loggedIn() || this.busy) return;
      const text = String(this.msg || '').trim();
      if (this.tab === 'friends') { if (text) await this.addFriend(text); return; }
      if (this.tab === 'dm' && !this.dmTo) { this.say('先在会话列表或好友里选一个私聊对象', true); return; }
      if (!text) return;
      await this.sendText(text);
    }
    refocus() { if (this.fields.msg) { this.field = null; this.focus('msg'); } }
    async sendText(text) {
      const acc = this._accId, isDM = this.tab === 'dm', to = isDM && this.dmTo ? this.dmTo.id : null;
      if (isDM && !to) { this.say('先选一个私聊对象', true); return; }
      this.busy = true; this.sending = true;
      try {
        const j = isDM ? await Account.api('/api/social/dm', { to, text, d: devId() }) : await Account.api('/api/social/chat', { text, d: devId() });
        if (this._accId === acc) {
          if (!isDM || (this.dmTo && this.dmTo.id === to)) { this.msg = ''; this.refocus(); }
          if (j && j.msg) {
            if (j.msg.to) { if (isDM && this.dmTo && this.dmTo.id === to) this.mergeInto('dms', [j.msg]); }
            else if (!isDM) this.mergeInto('msgs', [j.msg]);
          }
          this.say('已发送', false);
        }
      } catch (e) { if (this._accId === acc) this.say(String(e && e.message || e), true); }
      this.busy = false; this.sending = false;
    }
    async addFriend(name) {
      this.busy = true;
      try {
        const j = await Account.api('/api/social/friend', { action: 'add', name, d: devId() });
        this.msg = ''; this.refocus();
        this.say(j && j.friend ? `你和 ${j.name || name} 成为好友了` : `已向 ${j && j.name || name} 发送好友请求，等对方同意`, false);
        await this.poll(false);
      } catch (e) { this.say(String(e && e.message || e), true); }
      this.busy = false;
    }
    async friendAction(action, r) {
      try {
        await Account.api('/api/social/friend', { action, id: r.id, d: devId() });
        this.say(action === 'accept' ? `已同意 ${r.name} 的好友请求` : `已拒绝 ${r.name}`, false);
      } catch (e) { this.say(String(e && e.message || e), true); }
      this.poll(false);
    }
    openDM(r) {
      this.tab = 'dm'; this.dmTo = { id: r.id, name: r.name }; this.dms = []; this.dmLastId = 0;
      this.game.ui.hideInput(); this.field = null;
      this.layout();
      this.pollDM().then(() => { if (this.game.ui.screen === this) this.layout(); });
    }
    joinWorld(r) {
      if (!r || !r.roomCode) return;
      // 2.3.0：好友正在常驻生存服（房间码 SURVIVE）→ 走常驻生存服进入流程（账号检查、随机出生点、回到上次位置）
      if (typeof Survival !== 'undefined' && Survival && typeof Survival.isOfficialCode === 'function' && Survival.isOfficialCode(r.roomCode)) {
        this.game.ui.hideInput();
        try { Survival.enter(this.game, this); } catch (e) { this.say(String(e && e.message || e), true); }
        return;
      }
      this.game.ui.hideInput();
      if (typeof window.joinLocalRoomNamed === 'function') window.joinLocalRoomNamed(this.game, r.roomCode, Account.name || '玩家', this);
      else this.say('加入功能不可用：请更新游戏', true);
    }
    pickImage() {
      if (this.busy) return;
      if (this.tab === 'friends' || (this.tab === 'dm' && !this.dmTo)) { this.say('先进入私聊或公屏再发图片', true); return; }
      let inp;
      try { inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*'; inp.style.display = 'none'; document.body.appendChild(inp); } catch (e) { this.say('打不开选图器', true); return; }
      inp.onchange = async () => { const f = inp.files && inp.files[0]; try { inp.remove(); } catch (e) { } if (f) await this.sendImage(f); };
      inp.click();
    }
    async sendImage(file) {
      if (this.busy) return;
      const acc = this._accId, startTab = this.tab, isDM = startTab === 'dm', to = isDM && this.dmTo ? this.dmTo.id : null;
      if (isDM && !to) { this.say('先选一个私聊对象', true); return; }
      this.busy = true;
      try {
        this.say(`正在压缩 ${String(file.name || '图片').slice(0, 20)}…`, false);
        const bytes = await compressImage(file, MAX_IMG);
        // 压缩/上传期间界面或账号切走了：不把图片错发到别的会话
        if (this._accId !== acc || this.tab !== startTab || (isDM && (!this.dmTo || this.dmTo.id !== to))) { this.say('界面已切换，已取消发送', true); this.busy = false; return; }
        this.say(`已压缩到 ${Math.max(1, Math.round(bytes.length / 1024))}KB，正在上传…`, false);
        const up = await uploadImage(bytes);
        if (this._accId !== acc || this.tab !== startTab || (isDM && (!this.dmTo || this.dmTo.id !== to))) { this.say('界面已切换，已取消发送', true); this.busy = false; return; }
        let j;
        if (isDM) j = await Account.api('/api/social/dm', { to, img: up.id, d: devId() });
        else j = await Account.api('/api/social/chat', { img: up.id, d: devId() });
        if (this._accId === acc) {
          if (j && j.msg) {
            if (j.msg.to) { if (isDM && this.dmTo && this.dmTo.id === to) this.mergeInto('dms', [j.msg]); }
            else if (!isDM) this.mergeInto('msgs', [j.msg]);
          }
          this.say(`图片已发送（${Math.max(1, Math.round((up.size || bytes.length) / 1024))}KB）`, false);
        }
      } catch (e) { if (this._accId === acc) this.say(String(e && e.message || e), true); }
      this.busy = false;
    }

    // ---------------- 绘制 ----------------
    imgOf(id) {
      let r = this._imgs[id];
      if (!r) {
        r = this._imgs[id] = { img: new Image(), ok: false, err: false, started: false };
        r.img.onload = () => { r.ok = true; };
        r.img.onerror = () => { r.err = true; };
      }
      if (!r.started) {
        r.started = true;
        r.img.src = srvBase() + '/api/social/image?id=' + encodeURIComponent(id);
      }
      return r;
    }
    msgCaption(m, isDM) {
      const me = this.state && this.state.me && this.state.me.id;
      const mine = me && m.from === me;
      const who = mine ? '我' : (m.name || '玩家');
      return (m.flagged ? '⚠ ' : '') + who + ' ' + fmtTime(m.at) + '：' + (m.kind === 'image' && m.img ? '[图片表情]' : '') + (m.text ? (m.kind === 'image' && m.img ? ' ' : '') + m.text : '');
    }
    drawMessages(ui, list) {
      const c = ui.ctx, left = this._left, Wd = this._w, areaTop = 48, areaBot = ui.h - 64, maxW = Wd - 8;
      const me = this.state && this.state.me && this.state.me.id;
      let y = areaBot;
      const blocks = [];
      for (let i = list.length - 1; i >= 0 && y > areaTop; i--) {
        const m = list[i];
        if (m.kind === 'image' && m.img) {
          const im = this.imgOf(m.img), cap = this.msgCaption(m, true);
          const bh = 11 + 58; if (y - bh < areaTop) break;
          blocks.unshift({ m, kind: 'img', y: y - bh, h: bh, cap, im });
          y -= bh + 2;
        } else {
          const lines = wrapText(this.msgCaption(m, true), maxW), bh = lines.length * 9 + 2;
          if (y - bh < areaTop) break;
          blocks.unshift({ m, kind: 'txt', y: y - bh, h: bh, lines });
          y -= bh + 1;
        }
      }
      if (!blocks.length) { Font.center(c, this.tab === 'dm' ? '还没有私聊消息，在下面说点什么吧' : '公屏还很安静，来说第一句话吧', left + Wd / 2, areaTop + 30, '#808080'); }
      for (const b of blocks) {
        const m = b.m, mine = me && m.from === me;
        const col = mine ? '#A8FFA8' : (m.flagged ? '#FFAA55' : '#FFFFFF');
        if (b.kind === 'img') {
          Font.draw(c, fitText(b.cap, maxW), left + 4, b.y, col);
          const iy = b.y + 11;
          if (b.im.ok) {
            const im = b.im.img, ih = 56;
            const iw = Math.max(16, Math.min(maxW, Math.round((im.naturalWidth || 64) * ih / Math.max(1, im.naturalHeight || 64))));
            c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(left + 3, iy - 1, iw + 2, ih + 2);
            try { c.drawImage(b.im.img, 0, 0, im.naturalWidth, im.naturalHeight, left + 4, iy, iw, ih); } catch (e) { }
          } else {
            c.fillStyle = 'rgba(0,0,0,0.4)'; c.fillRect(left + 4, iy, 110, 56);
            Font.draw(c, b.im.err ? '[图片加载失败]' : '[图片加载中…]', left + 10, iy + 24, '#909090');
          }
        } else {
          b.lines.forEach((ln, k) => Font.draw(c, ln, left + 4, b.y + k * 9, col));
        }
      }
    }
    drawList(ui, rows) {
      const c = ui.ctx, left = this._left, Wd = this._w, maxRows = this.maxRows();
      if (!rows.length) {
        const t = this.tab === 'friends' ? '还没有好友：在下面输入对方的游戏名，回车发送好友请求' : '还没有私聊会话：去「好友」里点「私聊」开始聊天';
        Font.center(c, fitText(t, Wd - 8), left + Wd / 2, 64, '#808080');
        return;
      }
      rows.slice(0, maxRows).forEach((r, i) => {
        const y = 48 + i * 22;
        c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillRect(left, y, Wd, 20);
        if (this.tab === 'friends') {
          let line2 = '', col2 = '#909090';
          if (r.type === 'in') line2 = '请求加你为好友';
          else if (r.type === 'out') line2 = '已发送好友请求，等对方同意';
          else { line2 = this.friendPlayingText(r); col2 = r.joinable ? '#80FF80' : (r.online ? '#90C890' : '#808080'); }
          const wText = r.type === 'in' || r.type === 'fr' ? Wd - 114 : Wd - 8;
          Font.draw(c, fitText((r.type === 'in' ? '＋ ' : r.type === 'out' ? '… ' : '') + r.name, wText), left + 4, y + 1, '#FFFFFF');
          Font.draw(c, fitText(line2, wText), left + 4, y + 10, col2);
        } else {
          const conv = this.tab === 'dm' && !this.dmTo, wText = Wd - (conv ? 62 : 54);
          Font.draw(c, fitText((r.online ? '● ' : '○ ') + r.name, wText), left + 4, y + 1, r.online ? '#FFFFFF' : '#C0C0C0');
          Font.draw(c, fitText(r.snip || '（还没有消息）', wText), left + 4, y + 11, '#909090');
          if (r.at && !conv) Font.draw(c, fmtTime(r.at), left + Wd - 36, y + 11, '#707070');
        }
      });
      if (rows.length > maxRows) Font.draw(c, `…还有 ${rows.length - maxRows} 条`, left + 4, 48 + maxRows * 22 + 2, '#707070');
    }
    drawExtra(ui) {
      const c = ui.ctx, cx = ui.w / 2, left = this._left, Wd = this._w;
      if (!loggedIn()) {
        Font.center(c, '公屏 / 好友 / 私聊需要登录服务器账号', cx, 62, '#FFFFFF');
        Font.center(c, fitText('登录后可以：在公屏聊天、加好友、私聊、发图片表情包、看好友正在玩的世界并加入', Wd), cx, 78, '#A0A0A0');
        Font.center(c, fitText('所有消息都会经过屏蔽词与 AI 审核', Wd), cx, 92, '#808080');
        return;
      }
      const st = this.state || {}, me = st.me || {};
      if (this.tab === 'chat' || (this.tab === 'dm' && this.dmTo)) {
        this.drawMessages(ui, this.tab === 'dm' ? this.dms : this.msgs);
      } else {
        this.drawList(ui, this.rowInfos);
      }
      // 禁言提示
      let warn = '';
      if (me.muted) warn = me.permanent ? '你已被永久禁言' : `你已被禁言，还剩 ${fmtLeft((me.muteUntil || 0) - (st.serverNow || Date.now()))}`;
      if (this.fields.msg) { const nt = this.note; this.note = ''; this.drawFields(ui); this.note = nt; } // 2.4.3: FormScreen.drawFields also drew note at h-52 - clear it during the call (no double / clipped text)
      else if (this.tab === 'dm' && !this.dmTo) Font.center(c, '点会话右边的「打开」进入私聊', cx, ui.h - 40, '#808080');
      // 底部行：提示 / 错误 (right of the bottom buttons, not across them)
      const msg = warn || this.note || this.err;
      if (msg) {
        const avail = Math.max(60, Wd - 192), t = fitText(msg, avail);
        Font.draw(c, t, left + Wd - Font.width(t), ui.h - 22, warn ? '#FF5555' : (this.err ? '#FF6060' : this.noteColor));
      }
      const rightTxt = (this.tab === 'chat' || this.tab === 'dm' || this.tab === 'friends') ? `屏蔽词 ${st.wordCount || 0} 条 · ${st.ai ? 'AI 审核开' : 'AI 审核关'}` : '';
      if (rightTxt && Font.width(rightTxt) <= Wd - 272) Font.draw(c, rightTxt, left + Wd - Font.width(rightTxt), 34, '#707070');
    }
  }
  window.PublicChatScreen = PublicChatScreen;
})();