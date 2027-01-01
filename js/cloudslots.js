'use strict';
// ---------------------------------------------------------------------------
// 云存档槽位（1.7.17）：
//   每个账号 2 个槽位，每个槽位最多 25 MB（账号合计最多 50 MB）。
//   一个槽位保存一个完整世界的 .opusmc 文件（与「进行备份 / 导出存档」同一格式）；
//   由玩家手动上传 / 覆盖 / 下载并导入 / 删除，不做后台自动同步。
//   下载后导入成一个新的本地世界（新 id，不覆盖已有世界）。
// ---------------------------------------------------------------------------
const CloudSlots = {
  SLOT_MAX: 25 * 1048576,
  _base() {
    const b = (typeof RoomService !== 'undefined' && RoomService.base) ? RoomService.base() : '';
    if (!b) throw new Error('还没有连接游戏服务器');
    if (typeof Account === 'undefined' || !Account.token) throw new Error('请先登录账号');
    return b;
  },
  _clearAuth() {
    try { if (typeof Account !== 'undefined') { Account.token = ''; Account.data = null; Account.save(); } } catch (e) { }
  },
  async list() {
    if (typeof RoomService === 'undefined' || !RoomService.base()) throw new Error('还没有连接游戏服务器');
    if (typeof Account === 'undefined' || !Account.token) throw new Error('请先登录账号');
    return Account.api('/api/cloud/slots', {});
  },
  upload(slot, bytes, opts) {
    opts = opts || {};
    return new Promise((resolve, reject) => {
      let base; try { base = this._base(); } catch (e) { reject(e); return; }
      const q = '?_t=' + encodeURIComponent(Account.token)
        + '&name=' + encodeURIComponent(opts.name || '')
        + '&wid=' + encodeURIComponent(opts.wid || '')
        + '&device=' + encodeURIComponent(opts.device || '');
      const x = new XMLHttpRequest();
      x.open('POST', base + '/api/cloud/upload/' + slot + q);
      x.timeout = 600000;
      // 简单请求（text/plain 不触发跨域预检）；服务器按原始字节读取请求体
      x.setRequestHeader('Content-Type', 'text/plain');
      x.upload.onprogress = (e) => { if (e.lengthComputable && e.total > 0 && opts.onProgress) opts.onProgress(Math.min(1, e.loaded / e.total)); };
      x.onload = () => {
        let j = null; try { j = JSON.parse(x.responseText); } catch (e) { }
        if (x.status === 200 && j && !j.error) { resolve(j); return; }
        if (x.status === 401) this._clearAuth();
        reject(new Error((j && j.error) || ('上传失败（HTTP ' + x.status + '）')));
      };
      x.onerror = () => reject(new Error('网络错误，上传失败'));
      x.ontimeout = () => reject(new Error('上传超时，请检查网络后重试'));
      try { x.send(bytes); } catch (e) { reject(e); }
    });
  },
  download(slot, onProgress) {
    return new Promise((resolve, reject) => {
      let base; try { base = this._base(); } catch (e) { reject(e); return; }
      const x = new XMLHttpRequest();
      x.open('POST', base + '/api/cloud/slot/' + slot);
      x.responseType = 'arraybuffer';
      x.timeout = 300000;
      x.setRequestHeader('Content-Type', 'text/plain');
      x.onprogress = (e) => { if (e.lengthComputable && e.total > 0 && onProgress) onProgress(Math.min(1, e.loaded / e.total)); };
      x.onload = () => {
        if (x.status === 200 && x.response) { resolve(new Uint8Array(x.response)); return; }
        let j = null;
        try { j = JSON.parse(new TextDecoder().decode(new Uint8Array(x.response || new ArrayBuffer(0)))); } catch (e) { }
        if (x.status === 401) this._clearAuth();
        reject(new Error((j && j.error) || ('下载失败（HTTP ' + x.status + '）')));
      };
      x.onerror = () => reject(new Error('网络错误，下载失败'));
      x.ontimeout = () => reject(new Error('下载超时，请检查网络后重试'));
      try { x.send(JSON.stringify({ _t: Account.token })); } catch (e) { reject(e); }
    });
  },
  remove(slot) {
    if (typeof RoomService === 'undefined' || !RoomService.base()) throw new Error('还没有连接游戏服务器');
    return Account.api('/api/cloud/slot/' + slot + '/delete', {});
  },
};

class CloudSlotsScreen extends MenuScreen {
  constructor(game, parent, world) {
    super(game, '云端存档');
    this.titleY = 8;
    this.parent = parent || null;
    this.world = world || null;
    this.cur = 0;                 // 当前选中的槽位（0 = 槽位 1）
    this.slots = 2; this.slotMax = CloudSlots.SLOT_MAX; this.totalMax = 2 * CloudSlots.SLOT_MAX; this.used = 0;
    this.items = [];
    this.locals = []; this.srcIdx = 0;
    this.loading = true; this.busy = ''; this.err = ''; this.note = ''; this.noteColor = '#FFFF55';
    this.initSrc = true;
    this.reload();
  }
  applyData(j) {
    if (!j) return;
    const ns = parseInt(j.slots, 10);
    if (ns > 0) this.slots = ns; else if (!this.slots) this.slots = 2;
    this.slotMax = j.slotMax || this.slotMax || CloudSlots.SLOT_MAX;
    this.totalMax = j.totalMax || this.slots * this.slotMax;
    this.used = j.used || 0;
    this.items = Array.isArray(j.items) ? j.items.slice() : [];
    while (this.items.length < this.slots) this.items.push({ slot: this.items.length + 1, empty: true, size: 0 });
    if (this.cur >= this.slots) this.cur = 0;
  }
  async reload() {
    this.loading = true; this.err = ''; this.layout();
    try {
      const j = await CloudSlots.list();
      this.applyData(j);
      this.locals = await DB.listWorlds();
      if (this.initSrc) {
        let pw = this.world;
        if (!pw && this.parent && typeof this.parent.shown === 'function') pw = this.parent.shown()[this.parent.sel];
        const idx = pw ? this.locals.findIndex((w) => w.id === pw.id) : -1;
        if (idx >= 0) this.srcIdx = idx;
      }
      this.initSrc = false;
      if (this.srcIdx >= this.locals.length) this.srcIdx = 0;
    } catch (e) {
      this.initSrc = false;
      this.items = this.items.length ? this.items : [{ slot: 1, empty: true, size: 0 }, { slot: 2, empty: true, size: 0 }];
      if (!Account.loggedIn) this.err = '登录已失效，请返回重新登录';
      else this.err = '读取云存档失败: ' + String((e && e.message) || e);
    }
    this.loading = false;
    this.layout();
  }
  slotEmpty(i) { const it = this.items[i]; return !it || !!it.empty; }
  slotLabel(i) {
    const w = Math.min(320, this.game.ui.w - 20) - 12;
    const it = this.items[i];
    if (this.loading || !it) return '槽位 ' + (i + 1);
    if (it.empty) return fitText('槽位 ' + (i + 1) + '：空（点击选择）', w);
    return fitText('槽位 ' + (i + 1) + '：' + (it.name || '未命名存档') + ' · ' + SaveShare.fmtSize(it.size || 0), w);
  }
  srcLabel() {
    const w = Math.min(320, this.game.ui.w - 20) - 12;
    if (!this.locals.length) return '本地没有世界可上传';
    const s = this.locals[this.srcIdx] || this.locals[0];
    return fitText('要上传的世界：' + (s.name || s.id) + '（' + (this.srcIdx + 1) + '/' + this.locals.length + '）', w);
  }
  layout() {
    const u = this.game.ui, cx = u.w / 2, w = Math.min(320, u.w - 20);
    const dis = !!this.busy || this.loading;
    const ws = [];
    for (let i = 0; i < this.slots; i++) {
      ws.push({
        x: cx - w / 2, y: 34 + i * 25, w, h: 20, gold: this.cur === i,
        enabled: !dis && this.items.length > i,
        label: () => this.slotLabel(i),
        onClick: () => { if (this.busy) return; this.cur = i; this.err = ''; this.note = ''; this.layout(); },
      });
    }
    const ySrc = u.h - 86, y1 = u.h - 60, y2 = u.h - 34;
    ws.push({
      x: cx - 110, y: ySrc, w: 220, h: 20,
      enabled: !dis && this.locals.length > 1,
      label: () => this.srcLabel(),
      onClick: () => { if (dis) return; this.cycleSrc(); },
    });
    ws.push({
      x: cx - 110, y: y1, w: 104, h: 20,
      enabled: !dis && this.locals.length > 0,
      gold: !dis && this.slotEmpty(this.cur),
      label: () => this.busy === 'pack' ? '正在打包…' : (this.slotEmpty(this.cur) ? '上传到槽 ' + (this.cur + 1) : '覆盖槽 ' + (this.cur + 1)),
      onClick: () => this.upload(),
    });
    ws.push({
      x: cx + 6, y: y1, w: 104, h: 20,
      enabled: !dis && !this.slotEmpty(this.cur),
      label: '下载并导入',
      onClick: () => this.download(),
    });
    ws.push({
      x: cx - 110, y: y2, w: 104, h: 20,
      enabled: !dis && !this.slotEmpty(this.cur),
      label: '删除槽 ' + (this.cur + 1),
      onClick: () => this.remove(),
    });
    ws.push({
      x: cx + 6, y: y2, w: 104, h: 20,
      enabled: !this.busy,
      label: '返回',
      onClick: () => this.back(),
    });
    this.widgets = ws;
  }
  fmtTime(ms) {
    const d = new Date(ms || 0);
    if (isNaN(d.getTime())) return '未知时间';
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  drawExtra(ui) {
    const c = ui.ctx, cx = ui.w / 2, it = this.items[this.cur];
    Font.center(c, fitText('已用 ' + SaveShare.fmtSize(this.used || 0) + ' / ' + SaveShare.fmtSize(this.totalMax || 0) + ' · 每槽最多 ' + SaveShare.fmtSize(this.slotMax || CloudSlots.SLOT_MAX), ui.w - 12), cx, 20, '#A0E0A0');
    if (this.loading) { Font.center(c, '正在读取云存档…', cx, 96, '#AAAAAA'); return; }
    if (it && !it.empty) {
      Font.center(c, fitText('槽位 ' + (this.cur + 1) + '：' + (it.name || '未命名存档'), ui.w - 12), cx, 88, '#FFFFFF');
      Font.center(c, fitText('大小 ' + SaveShare.fmtSize(it.size || 0) + ' / ' + SaveShare.fmtSize(this.slotMax || CloudSlots.SLOT_MAX) + ' · 上传于 ' + this.fmtTime(it.updated || it.at), ui.w - 12), cx, 102, '#C8C8C8');
      const sub = (it.wid ? '原世界 ID：' + it.wid : '原世界 ID：未知') + (it.device ? ' · 设备：' + it.device : '');
      Font.center(c, fitText(sub, ui.w - 12), cx, 116, '#A0A0A0');
    } else {
      Font.center(c, '槽位 ' + (this.cur + 1) + '：空', cx, 88, '#FFFFFF');
      Font.center(c, '还没有上传过存档', cx, 102, '#C8C8C8');
      Font.center(c, fitText('从下方选一个本地世界，上传到这个槽位（≤ ' + SaveShare.fmtSize(this.slotMax || CloudSlots.SLOT_MAX) + '）', ui.w - 12), cx, 116, '#A0A0A0');
    }
    if (this.busy) Font.center(c, fitText(this.busy, ui.w - 12), cx, 144, '#FFFF55');
    else if (this.err && !this.loading && this.err !== '') Font.center(c, fitText(this.err, ui.w - 12), cx, 144, '#FF8080');
    else if (this.note) Font.center(c, fitText(this.note, ui.w - 12), cx, 144, this.noteColor || '#FFFF55');
    else if (this.err) Font.center(c, fitText(this.err, ui.w - 12), cx, 144, '#FF8080');
  }
  cycleSrc() {
    if (this.busy || this.locals.length < 2) return;
    this.srcIdx = (this.srcIdx + 1) % this.locals.length;
    this.err = ''; this.note = '';
    this.layout();
  }
  back() {
    if (this.busy) return;
    const g = this.game;
    const p = this.parent || new WorldListScreen(g);
    g.ui.open(p);
    if (this.parent && typeof this.parent.shown === 'function' && typeof DB !== 'undefined') DB.listWorlds().then((w) => { try { this.parent.worlds = w; this.parent.layout(); } catch (e) { } }).catch(() => { });
  }
  onEsc() { this.back(); }
  upload() {
    if (this.busy || this.loading) return;
    if (!this.locals.length) { this.err = '本地还没有世界可上传，请先创建一个世界并进入一次'; this.note = ''; this.layout(); return; }
    const slot = this.cur + 1, src = this.locals[this.srcIdx] || this.locals[0];
    const doUpload = async () => {
      if (this.busy) return;
      this.err = ''; this.note = ''; this.busy = '正在打包世界…'; this.layout();
      try {
        const g = this.game;
        // 2.4.7: uploading from the pause menu used to pack the last autosave from DB, not the live world: a bed /
        // spawnpoint / position / blocks changed since that save were missing from the cloud copy (after importing
        // it, every death brought the player back to the old spawn). Save the live world first, like 编辑世界→备份.
        if (g && g.state === 'play' && g.worldMeta && g.worldMeta.id === src.id) {
          this.busy = '正在保存当前世界…'; this.layout();
          const ok = await g.saveWorld(true);
          if (ok === false) throw new Error('保存当前世界失败，上传已中止');
          this.busy = '正在打包世界…'; this.layout();
        }
        const file = await SaveShare.buildFile(src.id, (a, b) => { this.busy = '正在打包世界… ' + Math.min(99, Math.round(a / Math.max(1, b) * 100)) + '%'; });
        if (file.size > CloudSlots.SLOT_MAX) throw new Error('打包后 ' + SaveShare.fmtSize(file.size) + '，超过单槽 ' + SaveShare.fmtSize(CloudSlots.SLOT_MAX) + ' 上限，请换一个更小的世界');
        this.busy = '正在上传… 0%'; this.layout();
        await CloudSlots.upload(slot, file.bytes, {
          name: src.name || file.meta.name, wid: src.id, device: typeof Account.device === 'function' ? Account.device() : '',
          onProgress: (p) => { this.busy = '正在上传… ' + Math.round(p * 100) + '%'; },
        });
        let j = null; try { j = await CloudSlots.list(); } catch (e) { j = null; }
        if (j) this.applyData(j);
        this.cur = slot - 1;
        this.busy = '';
        this.note = '已上传到槽位 ' + slot + '：' + (src.name || file.meta.name) + '（' + SaveShare.fmtSize(file.size) + '）';
        this.noteColor = '#55FF55';
        this.layout();
        try { this.game.ui.message(this.note, '#55FF55'); } catch (e) { }
      } catch (e) {
        this.busy = '';
        this.note = '';
        this.err = '上传失败: ' + String((e && e.message) || e);
        this.layout();
        try { this.game.ui.message(this.err, '#FF5555'); } catch (e2) { }
      }
    };
    const it = this.items[this.cur];
    if (it && !it.empty) {
      this.game.ui.open(new ConfirmScreen(this.game, '覆盖云存档槽位',
        '槽位 ' + slot + ' 已有「' + (it.name || '未命名存档') + '」（' + SaveShare.fmtSize(it.size || 0) + '），要用「' + (src.name || src.id) + '」覆盖吗？',
        '覆盖并上传', (yes) => { this.game.ui.open(this); if (yes) doUpload(); }));
    } else doUpload();
  }
  download() {
    if (this.busy || this.loading) return;
    const it = this.items[this.cur];
    if (!it || it.empty) { this.err = '这个槽位是空的'; this.layout(); return; }
    const slot = this.cur + 1;
    this.err = ''; this.note = ''; this.busy = '正在下载… 0%'; this.layout();
    (async () => {
      try {
        const bytes = await CloudSlots.download(slot, (p) => { this.busy = '正在下载… ' + Math.round(p * 100) + '%'; });
        this.busy = '正在校验存档…'; this.layout();
        const pack = await SaveShare.readBytes(bytes);
        const total = SaveShare.validatePack(pack);
        if (!total) throw new Error('这个云存档里没有区块数据');
        this.busy = '正在导入为新世界…'; this.layout();
        const res = await SaveShare.importPack(pack, (a, b) => { this.busy = '正在导入为新世界… ' + Math.round(a / Math.max(1, b) * 100) + '%'; });
        this.busy = '';
        try { this.game.ui.message('已下载并导入为新世界「' + res.meta.name + '」', '#55FF55'); } catch (e) { }
        // 2.4.7: opened from the pause menu the game is still playing the current world - opening the world list
        // right over it left the live world ticking behind the title screen and lost unsaved progress. Stay here
        // and let the player save & return to title, where the imported world is in the list.
        if (this.game.state === 'play') {
          this.note = '已下载并导入为新世界「' + res.meta.name + '」；保存并退回标题后，在世界列表里进入';
          this.noteColor = '#55FF55';
          this.layout();
        } else this.game.ui.open(new WorldListScreen(this.game, res.meta.id));
      } catch (e) {
        this.busy = '';
        this.err = '下载失败: ' + String((e && e.message) || e);
        this.layout();
        try { this.game.ui.message(this.err, '#FF5555'); } catch (e2) { }
      }
    })();
  }
  remove() {
    if (this.busy || this.loading) return;
    const it = this.items[this.cur];
    if (!it || it.empty) return;
    const slot = this.cur + 1;
    this.game.ui.open(new ConfirmScreen(this.game, '删除云存档槽位',
      '确定删除槽位 ' + slot + ' 的云存档「' + (it.name || '未命名存档') + '」吗？删除后无法恢复。',
      '删除', async (yes) => {
        this.game.ui.open(this);
        if (!yes) return;
        this.busy = '正在删除…'; this.err = ''; this.note = ''; this.layout();
        try {
          const j = await CloudSlots.remove(slot);
          this.applyData(j);
          this.busy = '';
          this.note = '已删除槽位 ' + slot; this.noteColor = '#55FF55';
          this.layout();
        } catch (e) {
          this.busy = '';
          this.err = '删除失败: ' + String((e && e.message) || e);
          this.layout();
        }
      }));
  }
}

window.CloudSlots = CloudSlots;
window.CloudSlotsScreen = CloudSlotsScreen;

// 世界列表：登录并连接服务器后，在搜索框右侧显示「云端」入口
(function () {
  if (typeof WorldListScreen === 'undefined') return;
  const orig = WorldListScreen.prototype.layout;
  WorldListScreen.prototype.layout = function () {
    if (orig) orig.call(this);
    try {
      {
        const u = this.game.ui;
        const logged = typeof Account !== 'undefined' && Account.loggedIn && typeof RoomService !== 'undefined' && RoomService.base();
        const pos = this.topRight || { cloudX: Math.min(u.w - 60, Math.round(u.w / 2) + 104) };
        this.widgets.push({
          x: pos.cloudX, y: 22, w: 50, h: 20, label: '云存档',
          tip: logged ? ['云存档：2 个槽位，每个最大 25 MB'] : ['登录账号后使用云存档（2 槽 × 25 MB）'],
          onClick: () => {
            u.hideInput();
            if (!logged) {
              try { u.message('云存档需要先登录账号', '#FFFF55'); u.open(new LoginScreen(this.game, this)); } catch (e) { }
              return;
            }
            u.open(new CloudSlotsScreen(this.game, this));
          },
        });
      }
    } catch (e) { }
  };
})();