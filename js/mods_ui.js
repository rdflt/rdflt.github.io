'use strict';
// ---------------------------------------------------------------------------
// The mods' screen (title: the 模组 button: download / delete), the mods each world has (ticked in 创建新的世界,
// 编辑世界 and the world list's 模组管理; the page loads the world's own - mods.js), the mods' credits.
// (the user 11-12: the lists scroll up and down - smoothly, no pages; each mod a card: an item it is known for
// (index.json "icon"), its Chinese and English names, a line of what it is; a world's mods ticked in a list)
// ---------------------------------------------------------------------------
const MOD_BLUE = 'rgba(120,200,255,0.55)';

// ---- smooth scrolling: the list follows a finger / the mouse dragging it and flies on when let go, slowing down;
// past either end it gives like rubber and springs back; the wheel glides to where it points ----
class SmoothScroll {
  constructor() { this.y = 0; this.goal = 0; this.v = 0; this.max = 0; this.held = false; this.t = 0; this.trail = []; }
  setMax(m) { this.max = Math.max(0, m); if (!this.held && !this.v) this.goal = clamp(this.goal, 0, this.max); }
  // the finger moved by d (GUI px, down +): the list goes with it - less and less the further past an end
  drag(d) {
    const out = this.y < 0 ? -this.y : this.y > this.max ? this.y - this.max : 0;
    this.y -= d * (out > 0 ? Math.max(0.12, 0.5 - out / 100) : 1);
    this.goal = this.y; this.held = true; this.v = 0;
    const now = performance.now(); this.trail.push([now, this.y]);
    while (this.trail.length > 2 && now - this.trail[0][0] > 90) this.trail.shift();
  }
  // let go: on at the speed it was moving the last moment (none if the finger had stopped)
  release() {
    const tr = this.trail, now = performance.now(); this.held = false; this.trail = []; this.goal = clamp(this.y, 0, this.max);
    if (tr.length < 2 || now - tr[tr.length - 1][0] > 70) return;
    const dt = (tr[tr.length - 1][0] - tr[0][0]) / 1000;
    if (dt > 0.005) this.v = clamp((tr[tr.length - 1][1] - tr[0][1]) / dt, -3000, 3000);
  }
  wheel(d) { this.v = 0; this.goal = clamp(this.goal + d, 0, this.max); }
  // each frame: flying on (slowing down; hard past the ends), else gliding to the goal (a wheel's, or back in)
  step() {
    const now = performance.now(), dt = this.t ? Math.min(0.05, (now - this.t) / 1000) : 0; this.t = now;
    if (this.held || !dt) return;
    const out = () => this.y < 0 || this.y > this.max;
    if (this.v) {
      this.y += this.v * dt;
      this.v *= Math.exp(-(out() ? 30 : 3) * dt);
      if (Math.abs(this.v) < 8) this.v = 0;
      this.goal = clamp(this.y, 0, this.max);
      if (!out()) return;
    }
    const goal = clamp(this.goal, 0, this.max), d = goal - this.y;
    this.y = Math.abs(d) < 0.05 ? goal : this.y + d * (1 - Math.exp(-15 * dt));
  }
  moving() { return this.held || !!this.v || Math.abs(clamp(this.goal, 0, this.max) - this.y) > 0.05; }
}

// ---- a screen with a list of rows that scrolls that way: rows [{ h }] top to bottom, drawRow(ui, row, y) and
// clickRow(row, mx, y in the row) of its own; the list in this.area ----
class ModListScreen extends MenuScreen {
  constructor(game, title) {
    super(game, title); this.titleY = 10; this.pauses = false;
    this.sc = new SmoothScroll(); this.rows = []; this.contentH = 0; this.area = { x: 0, y: 34, w: 0, h: 0 }; this.t0 = performance.now();
  }
  // the rows' places in the list (y from its top) and how far it scrolls
  place() {
    let y = 4;
    for (const r of this.rows) { r.y = y; y += r.h + 4; }
    this.contentH = y; this.sc.setMax(y - this.area.h);
  }
  // (the scroll on whole device pixels: smooth, and the pixel font stays sharp)
  offset(ui) { return Math.round(this.sc.y * ui.scale) / ui.scale; }
  // (a mouse notch is ~100 CSS px; a touchpad sends small steps as it goes)
  wheel(ui, dy) { this.sc.wheel(Math.abs(dy) < 4 ? Math.sign(dy) * 30 : clamp(dy * ui.dpr / ui.scale, -90, 90)); }
  // touch (touch.js): a finger down stops the list flying (and that tap isn't a click), its move, letting go
  touchHold() { this.halted = Math.abs(this.sc.v) > 60; this.sc.v = 0; }
  scrollPx(d) { this.sc.drag(d); }
  scrollRelease() { this.sc.release(); }
  inArea(mx, my) { const a = this.area; return mx >= a.x - 4 && mx < a.x + a.w + 8 && my >= a.y && my < a.y + a.h; }
  // the mouse: pressed in the list, it drags it once moved; let go without moving, a click on the row there
  mouseDown(ui, mx, my, b) {
    if (b === 0 && this.inArea(mx, my)) {
      this.press = { y: my, ly: my, moved: false, stop: this.halted || Math.abs(this.sc.v) > 60 };
      this.halted = false; this.sc.v = 0;
      return;
    }
    super.mouseDown(ui, mx, my, b);
  }
  mouseMove(ui, mx, my) {
    const p = this.press;
    if (p && ui.mouse.down) {
      if (!p.moved && Math.abs(my - p.y) > 3) { p.moved = true; p.ly = p.y; }
      if (p.moved) { this.sc.drag(my - p.ly); p.ly = my; }
      return;
    }
    super.mouseMove(ui, mx, my);
  }
  mouseUp(ui, mx, my) {
    const p = this.press; this.press = null;
    if (p && p.moved) this.sc.release();
    else if (p && !p.stop && this.inArea(mx, my)) {
      const ly = my - this.area.y + this.offset(ui), r = this.rows.find((r) => ly >= r.y && ly < r.y + r.h);
      if (r) this.clickRow(r, mx, ly - r.y);
    }
    super.mouseUp(ui, mx, my);
  }
  // the row under the mouse (not while the list is dragged; a finger leaves the mouse off the screen)
  hover(ui, r, y) {
    const a = this.area, mx = ui.mouse.x, my = ui.mouse.y;
    return !(this.press && this.press.moved) && !this.sc.held && mx >= a.x && mx < a.x + a.w && my >= Math.max(a.y, y) && my < Math.min(a.y + a.h, y + r.h);
  }
  // the list: its background, the rows in view (each fading in a little after the one above when the list comes),
  // shadows where it goes on under the edges, the bar on the right
  drawList(ui) {
    this.sc.step();
    const c = ui.ctx, a = this.area, oy = this.offset(ui), t = performance.now() - this.t0;
    ui.listBackground(a.y, a.y + a.h);
    c.save(); c.beginPath(); c.rect(a.x, a.y, a.w, a.h); c.clip();
    this.rows.forEach((r, i) => {
      const y = a.y + r.y - oy;
      if (y + r.h < a.y || y > a.y + a.h) return;
      const k = clamp((t - i * 45) / 220, 0, 1);
      if (k <= 0) return;
      c.globalAlpha = k; this.drawRow(ui, r, y + Math.round((1 - k) * (1 - k) * 8)); c.globalAlpha = 1;
    });
    let g = c.createLinearGradient(0, a.y, 0, a.y + 6); g.addColorStop(0, 'rgba(0,0,0,0.5)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g; c.fillRect(0, a.y, ui.w, 6);
    g = c.createLinearGradient(0, a.y + a.h - 6, 0, a.y + a.h); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.5)');
    c.fillStyle = g; c.fillRect(0, a.y + a.h - 6, ui.w, 6);
    c.restore();
    if (this.sc.max > 0) {
      const h = a.h - 4, bh = Math.max(16, Math.round(h * a.h / this.contentH)), f = clamp(this.sc.y / this.sc.max, 0, 1);
      const bx = a.x + a.w + 4, by = a.y + 2 + Math.round((h - bh) * f);
      c.fillStyle = 'rgba(0,0,0,0.45)'; c.fillRect(bx, a.y + 2, 3, h);
      c.fillStyle = this.sc.moving() ? 'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.45)'; c.fillRect(bx, by, 3, bh);
    }
  }
}

// a mod's icon (index.json "icon": 16 px pictures drawn sharp, the 3D block ones bigger and smooth) in a slot like
// the inventory's; a mod without one (one installed with the SDK): the first character of its name
const modIconImgs = new Map();
function drawModIcon(ui, m, x, y, s) {
  const c = ui.ctx;
  c.fillStyle = '#373737'; c.fillRect(x, y, s + 2, s + 2);
  c.fillStyle = '#FFFFFF'; c.fillRect(x + 1, y + 1, s + 1, s + 1);
  c.fillStyle = '#8B8B8B'; c.fillRect(x + 1, y + 1, s, s);
  let im = m.icon ? modIconImgs.get(m.id) : null;
  if (m.icon && !im) { im = new Image(); im.src = m.icon; modIconImgs.set(m.id, im); }
  if (im && im.complete && im.naturalWidth) {
    c.imageSmoothingEnabled = im.naturalWidth > 16; c.imageSmoothingQuality = 'high';
    c.drawImage(im, x + 1, y + 1, s, s);
    c.imageSmoothingEnabled = false;
  } else Font.center(c, String(m.name || m.id).slice(0, 1), x + 1 + s / 2, y + 1 + Math.floor((s - 8) / 2), '#FFFFFF');
}
// a card's frame: 1 px round it
function modFrame(c, x, y, w, h) { c.fillRect(x, y, w, 1); c.fillRect(x, y + h - 1, w, 1); c.fillRect(x, y + 1, 1, h - 2); c.fillRect(x + w - 1, y + 1, 1, h - 2); }
// text in lines of at most w, at most max of them (the last cut with …); a line ends after a comma / 、 / space near its
// end when there is one (金属 was split over two lines), and no line starts with one
function modWrap(text, w, max) {
  const lines = [], BRK = '，、。；：！？ ,;:'; let line = '';
  for (const ch of String(text || '')) {
    if (line && Font.width(line + ch) > w && !BRK.includes(ch)) {
      let cut = -1;
      for (let i = line.length - 1; i >= Math.max(1, line.length - 8); i--) if (BRK.includes(line[i])) { cut = i + 1; break; }
      if (cut > 0 && cut < line.length) { lines.push(line.slice(0, cut)); line = line.slice(cut); } else { lines.push(line); line = ''; }
    }
    line += ch;
  }
  if (line) lines.push(line);
  if (lines.length > max) { lines.length = max; lines[max - 1] = fitText(lines[max - 1] + '……', w); }
  return lines.length ? lines : [''];
}
const modMB = (n) => (n < 102400 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB');
// the name: Chinese, then the English one in grey (cut to what is left of w)
function drawModName(c, m, x, y, w) {
  const zh = fitText(m.name || m.id, w), nw = Font.width(zh);
  Font.draw(c, zh, x, y, '#FFFFFF');
  if (m.en && nw + 6 < w - 12) Font.draw(c, fitText(m.en, w - nw - 6), x + nw + 6, y, '#9A9A9A');
}

// ---- the mods' screen: every mod as a card - download, delete, or built in ----
class ModsScreen extends ModListScreen {
  constructor(game, parent) {
    super(game, '模组'); this.parent = parent;
    this.tab = 0; this.packList = null; this.packNote = ''; this.packNoteColor = '#A0A0A0'; this.packBusy = false; this.modBusy = false; this.modNote = '';
    this.query = ''; this.sort = 0; this.preShow = true; this.selId = null; this.wide = true; this.narrowDetail = false;
    this.list = null; this.note = '正在读取模组列表…'; this.noteColor = '#A0A0A0';
    this.title = null; // (the list's half has its own title; the detail's half has the drag hint)
    Mods.loadIndex().then((ix) => { this.list = Mods.listed(ix); this.note = ''; this.t0 = performance.now(); this.layout(); if (Mods.dl && !Mods.dl.background) this.follow((ix.mods || []).find((m) => m.id === Mods.dl.id)); })
      .catch((e) => { this.list = []; this.note = e.message; this.noteColor = '#FF5555'; this.layout(); });
    this.takeGift();
  }
  // the chef's hat (the user 11-13): given the first time the screen is really opened, logged in - the room service
  // gives it once (POST /api/account/gift/mods); shown as a little ceremony over the list. A guest is told to log in
  // and come back
  async takeGift() {
    const C = typeof Cosmetics !== 'undefined' ? Cosmetics : null;
    if (!C || typeof Account === 'undefined' || typeof RoomService === 'undefined' || !RoomService.base()) return;
    if (!Account.loggedIn) { this.guestGift = !C.has(MODS_GIFT); return; }
    if (C.has(MODS_GIFT) || ModsScreen.giftAsked) return;
    ModsScreen.giftAsked = true;
    try {
      const r = await Account.api('/api/account/gift/mods', {});
      if (r.account) Account.took({ account: r.account });
      if (!r.fresh) return;
      if (typeof Telemetry !== 'undefined' && Telemetry.count) Telemetry.count('mods_gift');
      this.pop = { id: r.gift || MODS_GIFT, t0: performance.now() };
      Sound.ev && Sound.ev('entity.player.levelup', null, 0.8, 1);
      this.layout();
    } catch (e) { ModsScreen.giftAsked = false; } // (asked again next time)
  }
  // the gift's card: its two buttons
  popButtons() {
    const u = this.game.ui, cx = Math.floor(u.w / 2), cy = Math.floor(u.h / 2), P = { x: cx - 110, y: cy - 62, w: 220, h: 124 };
    return { P, wear: { x: cx - 104, y: P.y + P.h - 26, w: 102, h: 20, label: '去穿戴', gold: true, act: () => { this.pop = null; Cosmetics.openWardrobe(this.game, this, MODS_GIFT); } },
      ok: { x: cx + 2, y: P.y + P.h - 26, w: 102, h: 20, label: '好的', act: () => { this.pop = null; this.layout(); } } };
  }
  mouseDown(ui, mx, my, b) {
    if (this.pop) {
      if (b === 0 && performance.now() - this.pop.t0 > 400) for (const k of ['wear', 'ok']) { const w = this.popButtons()[k]; if (ui.hit(w, mx, my)) { Sound.click(); w.act(); return; } }
      return;
    }
    if (b === 0 && this.tabs) for (const t of this.tabs) if (ui.hit(t, mx, my)) { t.onClick(); return; }
    // 材质包页的按钮直接处理：部分浏览器里这个页面会先被 resize / layout 抢一次点击，
    // 交给父类时按钮已经没响应（导入原版材质包点了没反应）
    if (b === 0 && this.tab === 1) for (const w of (this.widgets || [])) {
      if (w && !w.text && w.enabled !== false && ui.hit(w, mx, my)) { Sound.click(); w.onClick(); return; }
    }
    super.mouseDown(ui, mx, my, b);
  }
  drawPop(ui) {
    const c = ui.ctx, t = (performance.now() - this.pop.t0) / 1000, { P, wear, ok } = this.popButtons();
    const k = Math.min(1, t / 0.35), e = 1 - (1 - k) ** 3;
    c.fillStyle = 'rgba(0,0,0,' + (0.55 * e).toFixed(3) + ')'; c.fillRect(0, 0, ui.w, ui.h);
    c.save();
    // (the card flies in: grows from the middle, a little overshoot)
    const s = k < 1 ? 0.6 + 0.4 * e + Math.sin(k * Math.PI) * 0.08 : 1, cx = P.x + P.w / 2, cy = P.y + P.h / 2;
    c.translate(cx, cy); c.scale(s, s); c.translate(-cx, -cy); c.globalAlpha = e;
    c.fillStyle = 'rgba(16,12,4,0.92)'; c.fillRect(P.x, P.y, P.w, P.h);
    c.fillStyle = '#F2C94C'; modFrame(c, P.x, P.y, P.w, P.h); c.fillStyle = 'rgba(242,201,76,0.35)'; modFrame(c, P.x + 2, P.y + 2, P.w - 4, P.h - 4);
    // the light behind the hat: rays turning slowly, sparks
    const ix = cx, iy = P.y + 38;
    c.save(); c.translate(ix, iy); c.rotate(t * 0.6);
    for (let i = 0; i < 12; i++) { c.rotate(Math.PI / 6); c.fillStyle = i % 2 ? 'rgba(255,226,122,0.18)' : 'rgba(255,240,190,0.10)'; c.beginPath(); c.moveTo(0, 0); c.lineTo(-5, -34); c.lineTo(5, -34); c.closePath(); c.fill(); }
    c.restore();
    for (let i = 0; i < 10; i++) {
      const a = i * 2.4 + t * 0.9, r = 20 + ((t * 18 + i * 7) % 18), tw = Math.max(0, Math.sin(t * 5 + i * 1.7));
      c.fillStyle = 'rgba(255,236,150,' + (0.8 * tw).toFixed(3) + ')'; c.fillRect(Math.round(ix + Math.cos(a) * r), Math.round(iy + Math.sin(a) * r * 0.8), 1, 1);
    }
    const bounce = t < 0.9 ? Math.abs(Math.sin(t * 7)) * (0.9 - t) * 10 : Math.sin(t * 2.2) * 1.2, S = 32;
    Cosmetics.drawIcon(c, this.pop.id, Math.round(ix - S / 2), Math.round(iy - S / 2 - bounce), S, false);
    Font.center(c, '第一次来模组界面', cx, P.y + 64, '#E0E0E0');
    Font.center(c, '送你一顶「' + Cosmetics.name(this.pop.id) + '」！', cx, P.y + 76, '#FFD24A');
    ui.button(wear); ui.button(ok);
    c.restore();
  }
  layout() {
    const u = this.game.ui, W = u.w, H = u.h, M = Math.max(8, Math.round(W * 0.012)), gap = Math.max(8, Math.round(W * 0.014));
    const bottomY = H - 20;
    // 手机竖屏：列表往下让出两行工具栏，导入按钮独占一行，避免右侧被切掉
    const portraitNarrow = W / H < 1.55 && W < 560 && H > W * 1.2;
    let listY = Math.max(44, Math.min(Math.round(H * 0.1875), 68));
    if (portraitNarrow) listY = Math.max(listY, 84);
    const listBottom = bottomY;
    this.title = null;
    this.wide = W / H >= 1.55;
    let leftX = M, leftW = W - M * 2, rightX = 0, rightW = 0;
    this.detailArea = null;

    if (this.tab === 0 && this.wide) {
      leftW = Math.floor((W - M * 2 - gap) * 0.49);
      rightW = W - M * 2 - gap - leftW;
      rightX = leftX + leftW + gap;
      this.detailArea = { x: rightX, y: listY, w: rightW, h: listBottom - listY };
    }
    if (this.tab === 0 && !this.wide && this.narrowDetail) this.detailArea = { x: leftX, y: listY, w: leftW, h: listBottom - listY };
    if (this.tab === 1) { leftW = W - M * 2; this.detailArea = null; }

    this.listX = leftX; this.listW = leftW; this.listY = listY; this.listBottom = listBottom;
    const narrowDetail = this.tab === 0 && !this.wide && this.narrowDetail;
    this.area = { x: leftX, y: listY, w: leftW - (this.tab === 0 && !narrowDetail ? 8 : 0), h: listBottom - listY };
    this.textW = this.area.w - 52;

    // (the small way to the other section; the title stays where the picture has it)
    const tw = Math.max(40, Math.min(62, Math.round(W * 0.075)));
    this.tabs = [{ x: leftX + leftW - tw, y: 2, w: tw, h: 10, label: this.tab === 0 ? '材质包' : '模组', onClick: () => this.setTab(this.tab === 0 ? 1 : 0) }];

    if (this.tab === 1) {
      const localPackW = Math.min(300, leftW);
      this.rows = (this.packList || []).map((p) => ({ pack: p, h: 32 }));
      this.widgets = [
        { x: Math.floor(leftX + leftW / 2) - Math.floor(localPackW / 2), y: H - 52, w: localPackW, h: 20, glowBlue: true, filePick: 'pack', label: () => (this.packBusy ? (this.packNote || '正在读取材质包…') : '导入原版材质包（26.2）'), onClick: () => this.importPack() },
        { x: leftX, y: bottomY, w: Math.floor((leftW - 4) / 2), h: 20, label: '恢复原版材质', onClick: () => this.resetPacks() },
        { x: leftX + Math.floor((leftW - 4) / 2) + 4, y: bottomY, w: leftW - Math.floor((leftW - 4) / 2) - 4, h: 12, label: '完成', onClick: () => this.back() },
      ];
      this.place();
      this.placeFilePickers();
      return;
    }

    this.rows = this.buildRows();
    this.place();
    if (this.rows.length && !this.rows.some((r) => this.rowKey(r) === this.selId)) this.selId = this.rowKey(this.rows[1] || this.rows[0]);
    if (!this.rows.length) this.selId = null;

    const widgets = [];
    // 搜索框 + 图片里那一条工具栏；窄竖屏分两行，导入键不再被挤出屏幕
    const toolRows = !this.wide && W < 560;
    const searchY = listY - (toolRows ? 43 : 27);
    this.search = { x: leftX, y: searchY, w: leftW, h: 15 };
    const tw0 = Math.floor((leftW - 12) * 0.31), tw1 = Math.floor((leftW - 12) * 0.31);
    if (!narrowDetail) {
      if (toolRows) {
        const rowY = listY - 24, importY = listY - 10;
        widgets.push({ x: leftX, y: rowY, w: tw0, h: 10, label: () => '排序方式: ' + (this.sort === 0 ? 'A-Z' : 'Z-A'), onClick: () => { this.sort = this.sort === 0 ? 1 : 0; this.layout(); } });
        widgets.push({ x: leftX + tw0 + 4, y: rowY, w: tw1, h: 10, label: () => '前置模组: ' + (this.preShow ? '显示' : '隐藏'), onClick: () => { this.preShow = !this.preShow; this.layout(); } });
        const rescanX = leftX + tw0 + tw1 + 8;
        widgets.push({ x: rescanX, y: rowY, w: leftX + leftW - rescanX, h: 10, label: '重新扫描', onClick: () => this.rescan() });
        widgets.push({ x: leftX, y: importY, w: leftW, h: 10, label: '导入 ZIP / JS...', filePick: 'mod', onClick: () => this.importMod() });
      } else {
        const toolY = listY - 11, bw = Math.max(72, Math.floor((leftW - 12) * 0.18));
        widgets.push({ x: leftX, y: toolY, w: tw0, h: 10, label: () => '排序方式: ' + (this.sort === 0 ? 'A-Z' : 'Z-A'), onClick: () => { this.sort = this.sort === 0 ? 1 : 0; this.layout(); } });
        widgets.push({ x: leftX + tw0 + 4, y: toolY, w: tw1, h: 10, label: () => '前置模组: ' + (this.preShow ? '显示' : '隐藏'), onClick: () => { this.preShow = !this.preShow; this.layout(); } });
        widgets.push({ x: leftX + tw0 + tw1 + 8, y: toolY, w: bw, h: 10, label: '重新扫描', onClick: () => this.rescan() });
        const importW = Math.max(80, leftX + leftW - (leftX + tw0 + tw1 + 8 + bw + 4));
        widgets.push({ x: leftX + tw0 + tw1 + 8 + bw + 4, y: toolY, w: importW, h: 10, label: '导入 ZIP / JS...', filePick: 'mod', onClick: () => this.importMod() });
      }
    }

    // 底部：左「模组文件夹」，右「完成」；窄屏时选中一行后，详情盖住列表
    if (narrowDetail) {
      widgets.push({ x: leftX, y: bottomY, w: Math.floor((leftW - 4) / 2), h: 12, label: '返回列表', onClick: () => { this.narrowDetail = false; this.layout(); } });
      widgets.push({ x: leftX + Math.floor((leftW - 4) / 2) + 4, y: bottomY, w: leftW - Math.floor((leftW - 4) / 2) - 4, h: 12, label: '完成', onClick: () => this.back() });
    } else {
      const folderW = this.wide ? Math.min(110, Math.floor(leftW * 0.45)) : Math.floor((leftW - 4) / 2);
      widgets.push({ x: leftX + (this.wide ? Math.floor(leftW * 0.44) : 0), y: bottomY, w: folderW, h: 12, label: '模组文件夹', onClick: () => { this.note = '模组文件夹：游戏内的 mods/ 目录（导入的本地模组存在浏览器里）'; this.noteColor = '#A0A0A0'; this.layout(); } });
      const doneX = this.wide ? rightX : leftX + folderW + 4, doneW = this.wide ? rightW : leftW - folderW - 4;
      widgets.push({ x: doneX, y: bottomY, w: doneW, h: 12, label: '完成', onClick: () => this.back() });
    }

    // 右侧详情的四个操作按钮
    const shown = this.tab === 0 && this.detailArea && (!this.wide ? this.narrowDetail : true);
    const row = this.selectedRow();
    if (shown && row) {
      const a = this.detailArea, bW = Math.floor((a.w - 12) / 4), bY = a.y + a.h - 42;
      this.detailButtons(row).forEach((b, i) => widgets.push({ x: a.x + 4 + i * (bW + 2), y: bY, w: bW, h: 12, label: b.label, enabled: b.enabled !== false, onClick: b.act }));
    }
    this.widgets = widgets;
    this.placeFilePickers();

    if (this.tab === 0 && !narrowDetail) {
      // 搜索框不要自动抢键盘：模组页打开后如果立刻导入文件，焦点会被它抢走，文件选择器会被顶掉
      u.showInput(this.search.x + 4, this.search.y + 5, this.search.w - 8, 6, this.query, () => { }, { onInput: (v) => { this.query = v; this.selId = null; this.layout(); }, onEsc: () => this.back(), max: 30, focus: false });
    } else u.hideInput();
  }

  rowKey(r) { return r.lm ? 'l:' + r.lm.id : r.pack ? 'p:' + r.pack.id : 'm:' + (r.m && r.m.id); }
  selectedRow() { return this.rows.find((r) => this.rowKey(r) === this.selId) || null; }
  // the list, before the search / sort / 前置 filter is put over it
  buildRows() {
    const q = this.query.trim().toLowerCase(), has = (s) => String(s || '').toLowerCase().includes(q);
    let local = (typeof LocalMods !== 'undefined') ? LocalMods.list() : [];
    local = local.filter((lm) => !q || has(lm.name) || has('本地模组') || has('JS 模组') || has('JS 脚本') || has(lm.author));
    let remote = (this.list || []).filter((m) => this.preShow || !Mods.always.includes(m.id));
    remote = remote.filter((m) => !q || has(m.name) || has(m.en) || has(m.brief) || has(m.desc) || has(m.author) || has(m.id));
    const key = (o) => String(o.name || o.id || '').toLowerCase();
    const cmp = (a, b) => key(a).localeCompare(key(b), 'zh-Hans-CN');
    local.sort(cmp); remote.sort(cmp);
    const rows = [...local.map((lm) => ({ lm, h: 22 })), ...remote.map((m) => ({ m, h: 22 }))];
    return this.sort === 0 ? rows : rows.reverse();
  }
  back() { this.game.ui.hideInput(); this.game.ui.open(this.parent); }
  onEsc() { if (!this.wide && this.narrowDetail) { this.narrowDetail = false; this.layout(); return; } this.back(); }
  // 重新扫描：index.json 与本地模组都再看一遍
  async rescan() {
    this.note = '正在重新扫描…'; this.noteColor = '#A0A0A0'; this.layout();
    try {
      Mods.index = null;
      const ix = await Mods.loadIndex();
      this.list = Mods.listed(ix);
      this.packList = null;
      this.note = '已重新扫描：' + (this.list || []).length + ' 个模组'; this.noteColor = '#80FF80';
    } catch (e) {
      this.note = '重新扫描失败：' + String(e && e.message || e); this.noteColor = '#FF5555';
    }
    if (this.tab === 1) await this.reloadPacks();
    if (this.game.ui.screen === this) this.layout();
  }
  // 右侧详情的四个按钮。内置模组不能卸载；下载的模组在世界的「模组管理」里决定装不装。
  detailButtons(row) {
    if (row.lm) {
      const lm = row.lm;
      return [
        { label: lm.enabled ? '禁用' : '启用', act: () => this.toggleLocal(lm) },
        { label: '重载', act: () => this.reloadGame() },
        { label: '卸载', act: () => this.deleteLocal(lm) },
        { label: '删除', act: () => this.deleteLocal(lm) },
      ];
    }
    const m = row.m, built = Mods.always.includes(m.id), got = Mods.isDownloaded(m.id);
    return [
      { label: '禁用', act: () => { this.note = m.name + ' 的启用 / 停用在「世界的模组管理」里设置'; this.noteColor = '#FFD24A'; this.layout(); } },
      { label: '重载', act: () => this.reloadGame() },
      { label: '卸载', act: () => { if (built) { this.note = '内置模组不能卸载'; this.noteColor = '#FFD24A'; this.layout(); return; } if (!got) { this.note = '请先下载' + m.name; this.noteColor = '#FFD24A'; this.layout(); return; } this.note = '已卸载 ' + m.name + '：重新载入后生效'; this.noteColor = '#A0A0A0'; this.remove(m); } },
      { label: '删除', act: () => { if (built) { this.note = '内置模组不能删除'; this.noteColor = '#FFD24A'; this.layout(); return; } this.deleteRemote(m); } },
    ];
  }
  reloadGame() { location.reload(); }
  deleteRemote(m) {
    const g = this.game, self = this;
    g.ui.open(new ConfirmScreen(g, '删除模组', `删除「${m.name}」下载的资源？`, '删除', (yes) => {
      if (yes) { Mods.remove(m.id); self.note = '已删除「' + m.name + '」'; self.noteColor = '#A0A0A0'; }
      g.ui.open(self); self.layout();
    }));
  }
  setTab(i) {
    if (this.tab === i) return;
    this.tab = i; this.narrowDetail = false; this.selId = null;
    this.game.ui.hideInput();
    if (typeof Sound !== 'undefined' && Sound.click) Sound.click();
    this.layout();
    if (i === 1 && !this.packList) this.reloadPacks();
  }
  async reloadPacks() {
    try { this.packList = await ResourcePacks.list(); } catch (e) { this.packList = []; this.packNote = '读取材质包失败: ' + String(e && e.message || e); this.packNoteColor = '#FF5555'; }
    if (this.tab === 1) this.layout();
  }
  importPack() {
    if (this.packBusy) return;
    if (typeof ResourcePacks === 'undefined') { this.packNote = '材质包功能不可用：这是旧版本文件，请用最新下载的 OpusMC'; this.packNoteColor = '#FF5555'; return; }
    this.game.ui.hideInput();
    const inp = makeFileInput('.zip,.mcpack,.jar,application/zip', () => { if (this.game.ui.screen === this) this.layout(); });
    inp.onchange = () => { const f = inp.files && inp.files[0]; inp.value = ''; if (f) this.importPackFile(f); };
    openFilePicker(inp);
  }
  async importPackFile(f) {
    if (!f || this.packBusy) return;
    this.packBusy = true; this.packNote = '正在读取材质包…'; this.packNoteColor = '#A0A0A0';
    try {
      const p = await ResourcePacks.importZip(f, (a, b) => { this.packNote = `正在读取贴图… ${Math.round((a / Math.max(1, b)) * 100)}%`; });
      this.packBusy = false;
      await this.reloadPacks();
      this.packNote = `已导入「${p.name}」，正在套用…`;
      const n = await ResourcePacks.apply(p.id, this.game);
      const nm = p.models ? Object.keys(p.models).length : 0;
      const what = [n ? `替换 ${n} 张贴图` : '', nm ? `改动 ${nm} 个方块模型` : ''].filter(Boolean).join('，');
      this.packNote = p.java ? `已导入「${p.name}」：${what}（Java 模组代码网页版跑不了）` : `已导入并应用「${p.name}」：${what}`;
      this.packNoteColor = '#80FF80';
      await this.reloadPacks();
    } catch (e) {
      console.error(e);
      this.packBusy = false;
      this.packNote = '导入失败: ' + String(e && e.message || e); this.packNoteColor = '#FF5555';
      this.layout();
    }
  }
  async applyPack(p) {
    if (!p || p.current) return;
    this.packNote = `正在套用「${p.name}」…`; this.packNoteColor = '#A0A0A0';
    try {
      const n = await ResourcePacks.apply(p.id, this.game);
      this.packNote = `已应用「${p.name}」：${n} 张贴图`; this.packNoteColor = '#80FF80';
    } catch (e) { this.packNote = '套用失败: ' + String(e && e.message || e); this.packNoteColor = '#FF5555'; }
    await this.reloadPacks();
  }
  async resetPacks() {
    const cur = (this.packList || []).find((p) => p.current);
    if (!cur) { this.packNote = '现在用的就是原版材质'; this.packNoteColor = '#A0A0A0'; return; }
    await ResourcePacks.restore(this.game);
    this.packNote = '已恢复原版材质'; this.packNoteColor = '#80FF80';
    await this.reloadPacks();
  }
  deletePack(p) {
    const g = this.game, self = this;
    g.ui.open(new ConfirmScreen(g, '删除材质包', `删除「${p.name}」？`, '删除', async (yes) => {
      if (yes) {
        if (p.current) await ResourcePacks.restore(g); // 正在用的包删了，材质先还原
        await ResourcePacks.remove(p.id);
        self.packNote = '已删除「' + p.name + '」'; self.packNoteColor = '#A0A0A0';
        await self.reloadPacks();
      }
      g.ui.open(self);
    }));
  }
  // ---- 本地模组（导入的 Java 模组转换出来的）----
  importMod() {
    if (this.modBusy) return;
    if (typeof LocalMods === 'undefined') { this.note = '这个版本没有本地模组功能，请用最新下载的 OpusMC'; this.noteColor = '#FF5555'; this.layout(); return; }
    this.game.ui.hideInput();
    const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const inp = makeFileInput(iOS ? '' : '.jar,.mcaddon,.mcpack,.zip,.js,.mjs,application/java-archive,application/zip,application/javascript,text/javascript,application/octet-stream', () => { if (this.game.ui.screen === this) this.layout(); });
    inp.onchange = () => { const f = inp.files && inp.files[0]; inp.value = ''; if (f) this.importModFile(f); };
    openFilePicker(inp);
  }
  async importModFile(f) {
    if (!f || this.modBusy) return;
    if (typeof LocalMods === 'undefined') { this.note = '这个版本没有本地模组功能，请用最新下载的 OpusMC'; this.noteColor = '#FF5555'; this.layout(); return; }
    const self = this, g = this.game;
    const isJS = /\.(js|mjs)$/i.test(f.name || '') || /javascript/i.test(f.type || '');
    this.modBusy = true; this.modNote = isJS ? '正在读取 JS 模组…' : '正在读取 jar…'; this.noteColor = '#A0A0A0'; this.layout();
    try {
      let spec;
      if (isJS) {
        if (typeof JSMods === 'undefined') throw new Error('这个版本没有 JS 模组加载器，请用最新下载的 OpusMC');
        spec = await JSMods.read(f, (txt) => { this.modNote = txt; });
      } else {
        if (typeof ModConverter === 'undefined') throw new Error('这个版本没有 Java / 基岩版模组转换功能，请用最新下载的 OpusMC');
        spec = await (ModConverter.convertAny || ModConverter.convert)(f, (txt) => { this.modNote = txt; });
      }
      if (isJS && typeof Mods !== 'undefined' && Mods.always && Mods.always.includes(spec.id)) throw new Error('JS 模组的 ID「' + spec.id + '」和内置模组重名，请改一个');
      this.modNote = '正在保存…';
      try { LocalMods.save(spec); }
      catch (e) { throw new Error('模组太大，存不进浏览器（' + modMB(spec.bytes) + '），换个小一点的模组试试'); }
      this.modBusy = false; this.modNote = '';
      const info = isJS
        ? `「${spec.name}」JS 模组导入完成（${modMB(spec.bytes)}）。脚本会在重新载入后执行；用 OpusMC.js 写的数据、贴图和代码会一起加载。`
        : `「${spec.name}」转换完成：${spec.blocks} 个方块、${spec.items} 个物品、${spec.recipes} 条配方` +
          (spec.entityModels ? `、${spec.entityModels} 个生物模型（静态摆件）` : '') +
          (spec.skipped ? `（跳过 ${spec.skipped} 个无法识别的）` : '');
      this.note = info; this.noteColor = '#80FF80';
      g.ui.open(new ConfirmScreen(g, isJS ? 'JS 模组已导入' : '模组已转换', info + '。\n\n模组数据要在重新载入游戏后生效。', '立即重新载入', (yes) => {
        if (yes) location.reload();
        else g.ui.open(self);
      }));
    } catch (e) {
      console.error(e);
      this.modBusy = false; this.modNote = '';
      this.note = '导入失败：' + String(e && e.message || e); this.noteColor = '#FF5555';
      this.layout();
    }
  }
  // 原生文件输入框覆盖在「导入」按钮上：直接点它 -> 浏览器自己弹选择器，
  // 绕开 canvas 的 mousedown / 搜索框焦点 / resize，手机上也稳定
  ensureFilePickers() {
    const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const make = (accept, onFile) => {
      const inp = document.createElement('input');
      inp.type = 'file'; if (accept) inp.accept = accept;
      // iOS 竖屏时整个游戏舞台会被 CSS 旋转 90°；文件输入必须放进舞台里，才能跟着按钮一起转。
      // 之前挂在 body 上用的是 viewport 坐标，iPhone 上覆盖层根本不在按钮上，点它等于点空白。
      const host = (typeof Stage !== 'undefined' && Stage.el) ? Stage.el : (document.getElementById('stage') || document.body);
      inp.style.cssText = 'position:absolute;display:none;z-index:99999;opacity:0;cursor:pointer;padding:0;margin:0;border:0';
      if (host === document.body) inp.style.position = 'fixed';
      for (const t of ['pointerdown', 'mousedown', 'touchstart', 'click']) inp.addEventListener(t, (e) => e.stopPropagation());
      inp.onchange = () => { const f = inp.files && inp.files[0]; inp.value = ''; if (f) onFile(f); };
      host.appendChild(inp);
      return inp;
    };
    if (!this.modPick) this.modPick = make('', (f) => this.importModFile(f));
    if (!this.packPick) this.packPick = make('.zip,.mcpack,.jar,application/zip', (f) => this.importPackFile(f));
    // 舞台可能比模组界面晚创建：每次 layout 都把输入框挪进真正存在的 stage，避免还挂在 body 上
    const host = (typeof Stage !== 'undefined' && Stage.el) ? Stage.el : (document.getElementById('stage') || document.body);
    for (const inp of [this.modPick, this.packPick]) {
      if (inp && inp.parentElement !== host) {
        host.appendChild(inp);
        inp.style.position = host === document.body ? 'fixed' : 'absolute';
      }
    }
  }
  hideFilePickers() {
    if (this.modPick) this.modPick.style.display = 'none';
    if (this.packPick) this.packPick.style.display = 'none';
  }
  placeFilePickers() {
    this.ensureFilePickers();
    this.hideFilePickers();
    const u = this.game.ui;
    const want = this.tab === 0 ? 'mod' : 'pack';
    const w = (this.widgets || []).find((x) => x.filePick === want);
    const inp = want === 'mod' ? this.modPick : this.packPick;
    if (!w || !inp) return;
    const inStage = !!(inp.parentElement && inp.parentElement.id === 'stage');
    let wpx, hpx, left, top;
    if (inStage) {
      const sx = u.canvas.clientWidth / Math.max(1, u.w), sy = u.canvas.clientHeight / Math.max(1, u.h);
      wpx = Math.max(1, w.w * sx); hpx = Math.max(44, w.h * sy);
      left = w.x * sx; top = w.y * sy - (hpx - w.h * sy) / 2;
    } else {
      const s = u.scale / u.dpr, r = u.canvas.getBoundingClientRect();
      wpx = Math.max(1, w.w * s); hpx = Math.max(44, w.h * s);
      left = r.left + w.x * s; top = r.top + w.y * s - (hpx - w.h * s) / 2;
    }
    inp.style.display = 'block';
    inp.style.left = left + 'px'; inp.style.top = top + 'px';
    inp.style.width = wpx + 'px'; inp.style.height = hpx + 'px';
  }
  close() { this.hideFilePickers(); }
  localAction(r, y) {
    const a = this.area;
    return { x: a.x + a.w - 66, y: y + Math.floor((r.h - 18) / 2), w: 60, h: 18, label: '删除', act: () => this.deleteLocal(r.lm) };
  }
  toggleLocal(lm) {
    LocalMods.setEnabled(lm.id, !lm.enabled);
    this.note = `「${lm.name}」已${lm.enabled ? '停用' : '启用'}，重新载入后生效`; this.noteColor = '#FFD24A';
    const g = this.game, self = this;
    g.ui.open(new ConfirmScreen(g, '重新载入', '改动要重新载入游戏后才生效。现在重新载入？', '重新载入', (yes) => {
      if (yes) location.reload();
      else { g.ui.open(self); self.layout(); }
    }));
  }
  deleteLocal(lm) {
    const g = this.game, self = this;
    g.ui.open(new ConfirmScreen(g, '删除本地模组', `删除「${lm.name}」？存档里它的方块会变回未知块。`, '删除', (yes) => {
      if (yes) { LocalMods.remove(lm.id); self.note = '已删除「' + lm.name + '」，重新载入后生效'; self.noteColor = '#A0A0A0'; }
      g.ui.open(self); self.layout();
    }));
  }
  drawLocalRow(ui, r, y) {
    const c = ui.ctx, a = this.area, lm = r.lm, hov = this.hover(ui, r, y), x = a.x, W = a.w, sel = this.selId === this.rowKey(r);
    c.fillStyle = sel ? 'rgba(0,0,0,0.9)' : hov ? 'rgba(255,255,255,0.10)' : 'rgba(8,16,27,0.62)'; c.fillRect(x, y, W, r.h);
    c.fillStyle = sel ? '#FFFFFF' : hov ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.15)'; modFrame(c, x, y, W, r.h);
    if (lm.enabled) { c.fillStyle = '#5FD35F'; c.fillRect(x + 1, y + 1, 2, r.h - 2); }
    drawModIcon(ui, { id: lm.id, name: lm.name }, x + 6, y + Math.floor((r.h - 20) / 2), 20);
    const tx = x + 34, tw = this.textW;
    const zh = fitText(lm.name, tw - 46), nw = Font.width(zh);
    Font.draw(c, zh, tx, y + 4, '#FFFFFF');
    Font.draw(c, fitText(lm.js ? 'JS 模组' : '本地模组', tw - nw - 6), tx + nw + 6, y + 4, lm.js ? '#FFD24A' : '#8FD6FF');
    if (!lm.enabled) Font.draw(c, '已停用', tx + tw - 36, y + 4, '#A0A0A0');
    const meta = lm.js
      ? `JS 脚本 · 方块 ${lm.blocks} · 物品 ${lm.items} · ${modMB(lm.bytes || 0)}`
      : `方块 ${lm.blocks} · 物品 ${lm.items} · ${modMB(lm.bytes || 0)}`;
    Font.draw(c, fitText(meta, tw), tx, y + 13, '#9A9A9A');
    
  }
  packAction(r, y) {
    const a = this.area;
    return { x: a.x + a.w - 66, y: y + Math.floor((r.h - 18) / 2), w: 60, h: 18, label: '删除', act: () => this.deletePack(r.pack) };
  }
  drawPackRow(ui, r, y) {
    const c = ui.ctx, a = this.area, p = r.pack, hov = this.hover(ui, r, y), x = a.x, W = a.w;
    c.fillStyle = hov ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.42)'; c.fillRect(x, y, W, r.h);
    c.fillStyle = hov ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.13)'; modFrame(c, x, y, W, r.h);
    if (p.current) { c.fillStyle = '#5FD35F'; c.fillRect(x + 1, y + 1, 2, r.h - 2); }
    Font.draw(c, fitText(p.name, W - 84), x + 6, y + 6, '#FFFFFF');
    const nmodel = p.models ? Object.keys(p.models).length : 0;
    const meta = `${p.count} 张贴图${nmodel ? ` · ${nmodel} 个模型改动` : ''} · ${modMB(p.bytes || 0)}${p.java ? ' · Java 模组' : ''}${p.current ? ' · 使用中' : ''}`;
    Font.draw(c, fitText(meta, W - 84), x + 6, y + 20, p.current ? '#FFD24A' : '#9A9A9A');
    ui.button(this.packAction(r, y));
  }
  // the player's download going on (not one fetched ahead), or its bar still running
  busy(id) { return (!!Mods.dl && !Mods.dl.background && Mods.dl.id === id) || (!!this.anim && this.anim.id === id); }
  anyBusy() { return (!!Mods.dl && !Mods.dl.background) || !!this.anim; }
  // the bar: the real progress - but at least a second and a half from the click to full, also when everything was
  // already fetched ahead
  shown() {
    const d = Mods.dl, real = d && !d.background ? (d.total ? Math.min(1, d.done / d.total) : 0) : 1;
    return this.anim ? Math.min(real, (performance.now() - this.anim.t0) / 1500) : real;
  }
  download(m) { this.anim = { id: m.id, t0: performance.now() }; Mods.download(m).catch(() => { }); this.layout(); this.follow(m); }
  // the end of a download (started here or before): its note, the buttons again
  async follow(m) {
    if (!m || !Mods.dl) { this.anim = null; return; }
    let ok = true;
    try { await Mods.dl.promise; } catch (e) { ok = false; this.note = '下载失败：' + e.message + '（再点下载会从断开的地方接着下）'; this.noteColor = '#FF5555'; }
    if (ok && this.anim) { const left = 1500 - (performance.now() - this.anim.t0); if (left > 0) await new Promise((r) => setTimeout(r, left)); }
    this.anim = null;
    if (ok) { this.note = m.name + ' 下载好了：在「单人游戏」里选中世界，点「模组管理」装上'; this.noteColor = '#80FF80'; }
    if (this.game.ui.screen === this) this.layout();
  }
  remove(m) { Mods.remove(m.id); this.note = '已删除 ' + m.name + ' 的资源'; this.noteColor = '#A0A0A0'; this.layout(); }
  // a card's button (none for one built in), at the card's y
  // the right column of a card: its button (download / delete; none built in) over its tutorial map's, when it has one -
  // the two centred together
  btnY(r, y, i) { const two = !!r.m.tutorial && (typeof Live === 'undefined' || Live.on('mods.tutorials')); return y + Math.floor((r.h - (two ? 38 : 18)) / 2) + (two ? i * 20 : 0); }
  action(r, y) {
    const m = r.m, a = this.area;
    if (Mods.always.includes(m.id)) return null;
    const got = Mods.isDownloaded(m.id), busy = this.busy(m.id);
    return { x: a.x + a.w - 66, y: this.btnY(r, y, 0), w: 60, h: 18, enabled: !this.anyBusy(), glowBlue: !got && !busy,
      label: busy ? Math.round(this.shown() * 100) + '%' : got ? '删除' : '下载', act: () => (got ? this.remove(m) : this.download(m)) };
  }
  // 教程地图 (the user 11-13: the demo maps made for the videos, in the game): a world of its own with the mod and the map
  tutorial(r, y) {
    const m = r.m, a = this.area, t = m.tutorial;
    if (!t || !(typeof Live === 'undefined' || Live.on('mods.tutorials'))) return null; // (the admin panel can hide them: js/live.js)
    const got = Mods.isDownloaded(m.id);
    return { x: a.x + a.w - 66, y: this.btnY(r, y, 1), w: 60, h: 18, enabled: got && !this.anyBusy(), gold: got, label: '教程地图',
      tip: got ? ['一张专门的教程世界：沿路线体验' + m.name + '的玩法', '输入 /demo reset 整张地图重置'] : ['先下载' + m.name], act: () => openTutorial(this.game, m) };
  }
  clickRow(r, mx, ry) {
    Sound.init(); Sound.click();
    if (r.pack) {
      const b = this.packAction(r, 0);
      if (mx >= b.x && mx < b.x + b.w && ry >= b.y - 1 && ry < b.y + b.h + 1) { b.act(); return; }
      this.applyPack(r.pack);
      return;
    }
    this.selId = this.rowKey(r);
    if (!this.wide) { this.narrowDetail = true; this.game.ui.hideInput(); }
    this.layout();
  }
  draw(ui) { super.draw(ui); if (this.pop) this.drawPop(ui); }
  // (the list stays put under the gift's card)
  wheel(ui, dy) { if (!this.pop) super.wheel(ui, dy); }
  scrollPx(d) { if (!this.pop) super.scrollPx(d); }
  drawRow(ui, r, y) {
    if (r.lm) return this.drawLocalRow(ui, r, y);
    if (r.pack) return this.drawPackRow(ui, r, y);
    const c = ui.ctx, a = this.area, m = r.m, hov = this.hover(ui, r, y), x = a.x, W = a.w, sel = this.selId === this.rowKey(r);
    const built = Mods.always.includes(m.id), got = Mods.isDownloaded(m.id), busy = this.busy(m.id);
    c.fillStyle = sel ? 'rgba(0,0,0,0.9)' : hov ? 'rgba(255,255,255,0.10)' : 'rgba(8,16,27,0.62)'; c.fillRect(x, y, W, r.h);
    c.fillStyle = sel ? '#FFFFFF' : hov ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.15)'; modFrame(c, x, y, W, r.h);
    if (built || got) { c.fillStyle = built ? '#E8B73A' : '#5FD35F'; c.fillRect(x + 1, y + 1, 2, r.h - 2); }
    drawModIcon(ui, m, x + 6, y + Math.floor((r.h - 20) / 2), 20);
    const tx = x + 34, tw = this.textW;
    const zh = fitText(m.name || m.id, tw - 40), nw = Font.width(zh);
    Font.draw(c, zh, tx, y + 4, '#FFFFFF');
    if (built) Font.draw(c, '内置', tx + nw + 6, y + 4, '#5FD35F');
    else if (m.en && nw + 6 < tw - 34) Font.draw(c, fitText(m.en, tw - nw - 6), tx + nw + 6, y + 4, '#8F8F8F');
    Font.draw(c, fitText(m.brief || m.desc || '', tw), tx, y + 13, '#C8C8C8');
    if (busy) {
      c.fillStyle = 'rgba(0,0,0,0.55)'; c.fillRect(x + 1, y + r.h - 3, W - 2, 2);
      c.fillStyle = '#4AA8FF'; c.fillRect(x + 1, y + r.h - 3, Math.round((W - 2) * this.shown()), 2);
    }
  }
  drawExtra(ui) {
    const c = ui.ctx, cx = ui.w / 2, lcx = this.listX + this.listW / 2;
    for (const t of this.tabs || []) ui.button({ ...t, gold: false });
    Font.center(c, this.tab === 0 ? '模组' : '材质包', this.tab === 0 ? lcx : cx, 10, '#FFFFFF');
    if (this.tab === 1) {
      Font.center(c, fitText('资源包 / 模组 jar 都能导；模组代码跑不了，只取贴图和模型', ui.w - 16), cx, 22, '#A0A0A0');
      this.drawList(ui);
      if (this.packList && !this.packList.length && !this.packBusy) Font.center(c, '还没有材质包：点下面的「导入原版材质包（26.2）」', cx, this.area.y + 20, '#A0A0A0');
      if (this.packNote) Font.center(c, fitText(this.packNote, ui.w - 16), cx, ui.h - 66, this.packNoteColor);
      return;
    }

    // 右上是拖动导入的提示（和图片一样）
    if (this.wide) {
      const t1 = '将文件拖放至此窗口以添加模组', t2 = '重启游戏后生';
      Font.draw(c, t1, this.detailArea.x + this.detailArea.w - Font.width(t1) - 2, 6, '#93B9D8');
      Font.draw(c, t2, this.detailArea.x + this.detailArea.w - Font.width(t2) - 2, 16, '#E8D9A8');
    }

    if (!this.wide && this.narrowDetail) {
      this.drawDetail(ui, { x: this.listX, y: this.listY, w: this.listW, h: this.listBottom - this.listY });
      if (this.note) Font.center(c, fitText(this.note, this.listW - 12), lcx, this.listBottom - 12, this.noteColor);
      return;
    }

    // 搜索框：黑底白边，里面是输入框
    if (this.search) {
      c.fillStyle = 'rgba(0,0,0,0.72)'; c.fillRect(this.search.x, this.search.y, this.search.w, this.search.h);
      c.fillStyle = '#FFFFFF'; modFrame(c, this.search.x, this.search.y, this.search.w, this.search.h);
      if (!this.query) Font.draw(c, '搜索模组', this.search.x + 5, this.search.y + 5, '#8C8C8C');
    }
    this.drawList(ui);
    if (!this.list && !this.rows.length) Font.center(c, '正在读取模组列表…', lcx, this.area.y + 20, '#A0A0A0');
    else if (!this.rows.length) Font.center(c, this.query ? '没有找到匹配的模组' : '还没有模组', lcx, this.area.y + 20, '#A0A0A0');

    if (this.wide) this.drawDetail(ui, this.detailArea);
    if (this.note) Font.center(c, fitText(this.note, this.wide ? this.listW : ui.w - 12), lcx, this.listBottom - 12, this.noteColor);
  }
  // 右侧详情：大图标、名字、版本、作者、简介、版本 / ID / 文件夹 / 权限 / 状态，底部四个操作按钮在 widgets 里
  drawDetail(ui, a) {
    const c = ui.ctx, row = this.selectedRow();
    if (!a) return;
    c.fillStyle = 'rgba(6,15,26,0.56)'; c.fillRect(a.x, a.y, a.w, a.h);
    c.fillStyle = 'rgba(255,255,255,0.14)'; modFrame(c, a.x, a.y, a.w, a.h);
    if (!row) { Font.center(c, '选一个模组查看详情', a.x + a.w / 2, a.y + 24, '#A0A0A0'); return; }
    const m = row.m || row.lm, built = row.m && Mods.always.includes(row.m.id), got = row.m ? Mods.isDownloaded(row.m.id) : true;
    const compact = a.h < 190, icon = compact ? 30 : 38;
    drawModIcon(ui, m, a.x + 9, a.y + 8, icon);
    const tx = a.x + (compact ? 48 : 58), tw = a.w - (compact ? 56 : 66);
    const zh = fitText(m.name || m.id, tw - (built ? 34 : 0));
    Font.draw(c, zh, tx, a.y + 6, '#FFFFFF');
    if (built) Font.draw(c, '内置', tx + Font.width(zh) + 6, a.y + 6, '#5FD35F');
    Font.draw(c, 'v' + (m.version || '—'), tx, a.y + (compact ? 18 : 21), '#A8A8A8');
    Font.draw(c, fitText('作者：' + ((m.author) || '未知'), tw), tx, a.y + (compact ? 29 : 34), '#C8C8C8');
    const desc = m.brief || m.desc || '';
    const dy = a.y + (compact ? 44 : 56), lines = modWrap(desc, a.w - 18, compact ? 1 : 3);
    lines.forEach((l, i) => Font.draw(c, l, a.x + 9, dy + i * 10, '#D0D0D0'));
    let yy = dy + lines.length * 10 + (compact ? 2 : 6);
    const st = row.lm ? (row.lm.enabled ? '已启用' : '已停用') : got ? '已启用' : '未下载';
    const lh = compact ? 11 : 12;
    Font.draw(c, fitText('版本: ' + (m.version || '—'), a.w - 18), a.x + 9, yy, '#B8B8B8'); yy += lh;
    Font.draw(c, fitText('ID: ' + (m.id || '—'), a.w - 18), a.x + 9, yy, '#B8B8B8'); yy += lh;
    Font.draw(c, fitText('文件夹: ' + (m.id || '—'), a.w - 18), a.x + 9, yy, '#B8B8B8'); yy += lh;
    Font.draw(c, fitText('权限: 无限制', a.w - 18), a.x + 9, yy, '#B8B8B8'); yy += lh;
    Font.draw(c, fitText('状态: ' + st, a.w - 18), a.x + 9, yy, st === '已启用' ? '#5FD35F' : st === '已停用' ? '#FFD24A' : '#FF9090');
    if (!compact) {
      if (row.lm && row.lm.js) Font.draw(c, 'JS 模组 · OpusMC 脚本，可用 OpusMC.js / OpusMC.code', a.x + 9, yy + 14, '#8F8F8F');
      else if (row.lm && row.lm.bedrock) Font.draw(c, '基岩版数据 · 含生物模型摆件', a.x + 9, yy + 14, '#8F8F8F');
      else if (row.m && row.m.tutorial) Font.draw(c, '含教程地图', a.x + 9, yy + 14, '#8F8F8F');
    }
  }
}

// ---- a world's mods (创建新的世界 / 编辑世界 / 模组管理): every mod with a box to tick; one not downloaded yet
// is shown greyed out - a tap on it opens the mods' screen to download it ----
class ModPickScreen extends ModListScreen {
  constructor(game, parent, chosen, onDone, opts = {}) {
    super(game, opts.title || '世界的模组'); this.parent = parent; this.chosen = new Set(worldMods(chosen)); this.was = new Set(worldMods(opts.was || chosen)); this.onDone = onDone; this.opts = opts;
    this.list = null;
    Mods.loadIndex().then((ix) => { this.list = Mods.listed(ix); this.t0 = performance.now(); this.layout(); })
      .catch(() => { this.list = []; this.layout(); });
  }
  layout() {
    const u = this.game.ui, cx = u.w / 2, W = Math.min(u.w - 28, 320);
    this.area = { x: Math.floor(cx - W / 2), y: 34, w: W, h: u.h - 34 - 50 };
    this.rows = (this.list || []).map((m) => ({ m, h: 32 }));
    this.place();
    const bw = Math.min(100, Math.floor((Math.min(u.w - 16, 316) - 8) / 3)), x0 = Math.floor(cx - (bw * 3 + 8) / 2);
    this.widgets = [
      { x: x0, y: u.h - 28, w: bw, h: 20, label: '完成', onClick: () => this.done() },
      { x: x0 + bw + 4, y: u.h - 28, w: bw, h: 20, label: '下载模组…', onClick: () => this.toDownloads() },
      { x: x0 + 2 * bw + 8, y: u.h - 28, w: bw, h: 20, label: '取消', onClick: () => this.onEsc() },
    ];
  }
  // (back here after, with the ticks as they are)
  toDownloads() { this.game.ui.open(new ModsScreen(this.game, new ModPickScreen(this.game, this.parent, [...this.chosen], this.onDone, Object.assign({}, this.opts, { was: [...this.was] })))); }
  done() { this.onDone([...this.chosen]); this.game.ui.open(this.parent); }
  onEsc() { this.game.ui.open(this.parent); }
  gone() { return [...this.was].filter((id) => !this.chosen.has(id)); }
  clickRow(r) {
    const id = r.m.id;
    Sound.init(); Sound.click();
    if (!Mods.isDownloaded(id)) { this.toDownloads(); return; }
    if (this.chosen.has(id)) this.chosen.delete(id); else this.chosen.add(id);
    r.flip = performance.now();
  }
  drawRow(ui, r, y) {
    if (r.pack) return this.drawPackRow(ui, r, y);
    const c = ui.ctx, a = this.area, m = r.m, hov = this.hover(ui, r, y), x = a.x, W = a.w;
    const got = Mods.isDownloaded(m.id), on = got && this.chosen.has(m.id);
    if (!got) c.globalAlpha *= 0.6;
    c.fillStyle = on ? (hov ? 'rgba(70,150,255,0.34)' : 'rgba(50,130,255,0.24)') : hov ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.42)'; c.fillRect(x, y, W, r.h);
    c.fillStyle = on ? 'rgba(120,190,255,0.85)' : hov ? 'rgba(255,255,255,0.5)' : 'rgba(255,255,255,0.13)'; modFrame(c, x, y, W, r.h);
    // the box: ticked with a pop (it grows from small for a moment)
    const bx = x + 8, by = y + 10;
    c.fillStyle = hov ? '#FFFFFF' : '#A0A0A0'; modFrame(c, bx, by, 12, 12);
    c.fillStyle = on ? '#2F7FE0' : '#101010'; c.fillRect(bx + 1, by + 1, 10, 10);
    if (on) {
      const k = r.flip ? clamp((performance.now() - r.flip) / 140, 0, 1) : 1, s = 0.55 + 0.45 * k;
      c.save(); c.translate(bx + 6, by + 6); c.scale(s, s); c.fillStyle = '#FFFFFF';
      // (the tick, 2 px thick: down the short side, up the long one)
      for (let i = 0; i < 3; i++) c.fillRect(-4 + i, -1 + i, 2, 2);
      for (let i = 0; i < 5; i++) c.fillRect(-1 + i, 1 - i, 2, 2);
      c.restore();
    }
    drawModIcon(ui, m, x + 26, y + 3, 24);
    const tx = x + 58, tw = W - 58 - (got ? 8 : 52);
    drawModName(c, m, tx, y + 6, tw);
    Font.draw(c, fitText(m.brief || m.desc || '', tw), tx, y + 18, '#A8A8A8');
    if (!got) Font.draw(c, '未下载', x + W - 46, y + 12, '#FF9090');
    if (!got) c.globalAlpha /= 0.6;
  }
  drawExtra(ui) {
    const c = ui.ctx, cx = ui.w / 2;
    Font.center(c, fitText(this.opts.world ? '世界：' + this.opts.world.name : '勾选这个世界要装的模组（可以装多个）', ui.w - 16), cx, 22, '#A0A0A0');
    this.drawList(ui);
    if (!this.list) Font.center(c, '正在读取模组列表…', cx, this.area.y + 20, '#A0A0A0');
    else if (!this.list.length) Font.center(c, '还没有模组', cx, this.area.y + 20, '#A0A0A0');
    // (taking one away from a world that has it: its blocks and items there are gone)
    const gone = this.gone();
    if (this.opts.existing && gone.length) Font.center(c, fitText('去掉 ' + gone.map((id) => Mods.nameOf(id)).join('、') + ' 后，世界里它的方块和物品会消失', ui.w - 16), cx, ui.h - 43, '#FF5555');
    else Font.center(c, fitText('已选 ' + [...this.chosen].filter((id) => Mods.isDownloaded(id)).length + ' 个 · 只在单人游戏里生效', ui.w - 16), cx, ui.h - 43, '#A0A0A0');
  }
}
// the way into the mods' screen (the title's 模组 button, the wardrobe's chef's hat): one place, so a condition can be
// put in front of it later (the user 11-13: e.g. following and 三连 a new video)
const MODS_GIFT = 'hat:chef';
// a mod's tutorial map (index.json "tutorial": { mod, name, seed, difficulty }): its world if there is one, else made -
// superflat, survival with cheats on, with the mod and the map's own (it builds itself on entering: tcdemo, fddemo)
async function openTutorial(g, m) {
  const t = m.tutorial; if (!t) return;
  if (!Mods.isDownloaded(t.mod)) Mods.markDownloaded(t.mod); // (the mod downloaded before tutorials came)
  if (typeof Telemetry !== 'undefined' && Telemetry.count) Telemetry.count('mods_tutorial:' + m.id);
  let list = [];
  try { list = await DB.listWorlds(); } catch (e) { }
  const w = list.find((x) => (x.mods || []).includes(t.mod));
  if (w) { g.ui.hideInput && g.ui.hideInput(); g.loadWorld(w.id); return; }
  Mods.reloadWith([m.id, t.mod], { create: [t.name, t.seed, 'survival', true, { cheats: true, difficulty: t.difficulty || 0 }] });
}
// the 模组 screen, and choosing a world's mods, ask what playing online asks (the user, 11-13): an account that follows
// the UP and gave the new video a 三连 (the service's gate, /api/gate). What the service already saw is enough - an
// account logged in by its identity code somewhere without Bilibili goes straight in; in Bilibili it's checked again
// on the way (unfollowed, it's asked again). A super administrator, and a page without a room service (a test page),
// go straight in. Only past this does the 模组 screen open - and give its gift (ModsScreen.takeGift)
async function modsGate(g, then, parent) {
  if (typeof RoomService === 'undefined' || !RoomService.base() || typeof Account === 'undefined') return then();
  const gate = await Account.loadGate();
  if (!gate.requireAccount && !gate.follow && !gate.triple) return then();
  if (!Account.loggedIn) { Telemetry.count && Telemetry.count('gate_mods_login'); return g.ui.open(new LoginScreen(g, () => modsGate(g, then, parent), () => g.ui.open(parent || new TitleScreen(g)))); }
  if ((Account.data && Account.data.super) || Account.has('online')) { then(); Account.checkUnlocks(true).catch(() => { }); return; }
  try { await Account.checkUnlocks(true); } catch (e) { }
  if (Account.has('online')) return then();
  Telemetry.count && Telemetry.count('gate_mods');
  g.ui.open(new UnlockScreen(g, parent, gate.triple && gate.videos && gate.videos.length ? '模组需要关注 UP 主并给新视频三连（老视频的三连不算）' : '模组需要关注 UP 主', () => modsGate(g, then, parent)));
}
function openModsScreen(g, parent) { modsGate(g, () => g.ui.open(new ModsScreen(g, parent)), parent); }
const modNames = (ids) => (ids && ids.length ? ids.map((id) => Mods.nameOf(id)).join('、') : '无');
// 本地导入的模组（localmods.js）是整页常驻的，不算某个世界装的模组：世界卡片、存档、世界模组列表里都不该出现
const localMod = (id) => typeof Mods.localIds === 'function' && Mods.localIds().includes(id);
// 方块撤离行动：新建世界时默认带上它和战术枪械（子弹来自枪械模组）。
// 只在建世界那一刻作为初始值；世界保存的是玩家自己勾的列表 —— 玩家在「模组管理」里取消后，
// 这里绝不能再把它们补回去（1.3.0 的缺陷：worldMods 每次都强行补 DF_DEFAULT，取消后照样被加载）。
const DF_DEFAULT = ['guns', 'dfextract'];
const worldMods = (ids) => [...new Set((ids || []).filter((id) => !localMod(id)))];
// 一个世界实际装着哪些模组：有保存的列表就用它（玩家说了算）；没有列表的旧世界跟着当前页面已加载的走
const modsOfWorld = (w) => (w && Array.isArray(w.mods) ? worldMods(w.mods) : worldMods(typeof Mods !== 'undefined' ? Mods.active : []));

// the title: a 模组 button under the others
(() => {
  const lay = TitleScreen.prototype.layout;
  TitleScreen.prototype.layout = function () {
    lay.call(this);
    // (a row of its own: 皮肤和装饰 / 反馈问题 share l + 48, the options row is at l + 96, so the mods button
    //  sits between them at l + 72. It used to be a 200 wide bar over that row - a tap meant for 模组 landed on
    //  反馈问题, and the feedback screen opened instead, feedback 11-29)
    // (glowBlue: the blue shine of 触控设置 - the flat light-blue fill looked plain, the user 11-07)
    const u = this.game.ui, cx = u.w / 2, l = Math.floor(u.h / 4 + 48);
    // (the admin panel can take the mods' ways in away: js/live.js title.mods)
    if ((typeof Live === 'undefined' || Live.on('title.mods'))) {
    this.widgets.push({ x: cx - 100, y: l + 72, w: 200, h: 20, label: '模组', glowBlue: true, tip: ['下载模组；在「单人游戏」里选中世界，点「模组管理」勾选'], onClick: () => openModsScreen(this.game, this) });
    }
    // (the page loaded again for a world: on into it, once)
    const b = Mods.boot;
    if (b && !b.done && (b.open || b.create)) {
      b.done = true;
      const g = this.game;
      setTimeout(() => { if (b.open) g.loadWorld(b.open); else g.createWorld(...b.create); }, 0);
    }
  };
  Mods.loadIndex().catch(() => { });
})();

// ---- a world's mods ----
(() => {
  // making one: the mods picked (CreateWorldScreen's 游戏 tab); other than those loaded - the page loads again with them
  const cl = CreateWorldScreen.prototype.layout;
  CreateWorldScreen.prototype.layout = function () {
    // (只有全新世界才带默认模组；重建世界沿用它自己的列表)
    if (this.mods === undefined) this.mods = this.from ? modsOfWorld(this.from) : [...DF_DEFAULT];
    cl.call(this);
    if (this.tab !== 0) return;
    const u = this.game.ui, cx = u.w / 2, foot = this.widgets.find((w) => w.label === '创建新的世界');
    const last = this.widgets.filter((w) => w !== foot && w.label !== '取消').reduce((a, w) => Math.max(a, w.y), 0);
    const y = Math.min(last + 28, u.h - 56);
    this.widgets.push({ x: cx - 105, y, w: 210, h: 20, glowBlue: true, label: () => fitText('模组：' + modNames(this.mods), 200),
      tip: ['这个世界装的模组（可以装多个）'], onClick: () => { this.game.ui.hideInput(); modsGate(this.game, () => this.game.ui.open(new ModPickScreen(this.game, this, this.mods, (m) => { this.mods = m; })), this); } });
  };
  const cc = CreateWorldScreen.prototype.create;
  CreateWorldScreen.prototype.create = function () {
    const mods = this.mods || [];
    // 刚导入 / 刚启用的本地模组还没进这次页面：建世界前先整页重载，别让新世界带着“没装上的模组”开起来
    const localPending = typeof LocalMods !== 'undefined' && LocalMods.pending ? LocalMods.pending() : [];
    if (localPending.length || !Mods.same(mods, Mods.active)) {
      const hc = this.mode === 'hardcore';
      this.game.ui.hideInput();
      Mods.reloadWith(mods, { create: [this.name.trim() || '新的世界', this.seed.trim(), hc ? 'survival' : this.mode, this.flat,
        { hardcore: hc, difficulty: hc ? 3 : this.difficulty, cheats: !hc && this.cheats, structures: this.structures, bonus: this.bonus }] });
      return;
    }
    return cc.call(this);
  };
  // (重建 keeps the world's mods: CreateWorldScreen(game, parent, from) - this.from)
  // a world saved without a list of mods (one just made - createWorld saves it, then opens it): it has the mods this
  // page runs (the page always runs the mods of the world being played)
  if (typeof DB !== 'undefined' && DB.putWorld) {
    const pw = DB.putWorld.bind(DB);
    DB.putWorld = function (m, ...a) { if (m && m.mods === undefined) m.mods = worldMods(Mods.active); return pw(m, ...a); };
  }
  // editing one: its mods changed (a mod taken away: its blocks there are gone the next time it is opened)
  const el = EditWorldScreen.prototype.layout;
  EditWorldScreen.prototype.layout = function () {
    if (this.mods === undefined) this.mods = modsOfWorld(this.world);
    el.call(this);
    const u = this.game.ui, cx = u.w / 2;
    this.widgets.push({ x: cx - 100, y: 197, w: 200, h: 20, glowBlue: true, label: () => fitText('模组：' + modNames(this.mods), 190),
      tip: ['这个世界装的模组（可以装多个）'], onClick: () => { this.game.ui.hideInput(); modsGate(this.game, () => this.game.ui.open(new ModPickScreen(this.game, this, this.mods, (m) => { this.mods = m; }, { existing: true })), this); } });
  };
  const es = EditWorldScreen.prototype.save;
  EditWorldScreen.prototype.save = async function () { this.world.mods = worldMods(this.mods); return es.call(this); };
  // opening one: its mods downloaded (else the mods' screen), the page loaded with them (else loaded again for it)
  const lw = Game.prototype.loadWorld;
  Game.prototype.loadWorld = async function (id) {
    const meta = await DB.getWorld(id), want = modsOfWorld(meta);
    // (the list only names the mods: not waited for without any, nor more than 3 s - on a stalled connection the click
    // seemed to do nothing, 11-10)
    if (want.length) try { await Promise.race([Mods.loadIndex(), new Promise((r) => setTimeout(r, 3000))]); } catch (e) { }
    const missing = want.filter((m) => !Mods.isDownloaded(m));
    if (missing.length) {
      this.ui.open(new ConfirmScreen(this, '这个世界用了模组：' + modNames(missing), '先在「模组」里下载，再打开这个世界', '去模组',
        (yes) => (yes ? openModsScreen(this, new WorldListScreen(this)) : this.ui.open(new WorldListScreen(this)))));
      return;
    }
    // 本地 JS 模组 / 刚导入的模组：当前页面没有它们的方块和代码，进世界前必须重载一次
    const localPending = typeof LocalMods !== 'undefined' && LocalMods.pending ? LocalMods.pending() : [];
    if (localPending.length) {
      if (this.ui && this.ui.hideInput) this.ui.hideInput();
      if (this.ui && this.ui.open) this.ui.open(new LoadingModsScreen(this, localPending.map((m) => m.id)));
      Mods.reloadWith(want, { open: id });
      return;
    }
    if (!Mods.same(want, Mods.active)) { this.ui.hideInput && this.ui.hideInput(); this.ui.open(new LoadingModsScreen(this, want)); Mods.reloadWith(want, { open: id }); return; }
    return lw.call(this, id);
  };
  // the world list: 模组管理 - a row of its own under the other buttons (they and the list's bottom move up for it), lit
  // and clickable once a world is picked: its mods ticked in a list (the user 11-12)
  const wl = WorldListScreen.prototype.layout;
  WorldListScreen.prototype.layout = function () {
    wl.call(this);
    if (!(typeof Live === 'undefined' || Live.on('title.mods'))) return;
    const u = this.game.ui, cx = u.w / 2, g = this.game, w = this.shown()[this.sel];
    for (const b of this.widgets) b.y -= 24;
    this.listBottom -= 24;
    this.widgets.push({ x: cx - 154, y: u.h - 28, w: 308, h: 20, enabled: !!w, glowBlue: !!w,
      label: () => { const wm = w ? modsOfWorld(w) : []; return (!w ? '模组管理（先选中一个世界）' : fitText('模组管理' + (wm.length ? '：' + modNames(wm) : '：没有装模组'), 296)); },
      tip: ['选中的世界装哪些模组：勾选（可以装多个）'],
      onClick: () => {
        g.ui.hideInput();
        modsGate(g, () => g.ui.open(new ModPickScreen(g, this, modsOfWorld(w), async (m) => { w.mods = worldMods(m); try { await DB.putWorld(w); } catch (e) { console.error(e); } }, { existing: true, title: '模组管理', world: w })), this);
      } });
  };
  // the world list: a world's mods under its name
  const wd = WorldListScreen.prototype.drawExtra;
  WorldListScreen.prototype.drawExtra = function (ui) {
    wd.call(this, ui);
    if (!this.worlds) return;
    const c = ui.ctx, cx = ui.w / 2, top = this.listTop, bottom = this.listBottom, rowH = 36, x0 = Math.floor(cx - this.rowW / 2) + 2;
    const list = this.shown(), vis = Math.floor((bottom - top - 4) / rowH);
    c.save(); c.beginPath(); c.rect(0, top, ui.w, bottom - top); c.clip();
    list.slice(this.scroll, this.scroll + vis + 1).forEach((w, i) => {
      const wm = modsOfWorld(w);
      if (!wm.length) return;
      const y = top + 4 + i * rowH, t = '模组：' + modNames(wm), tw = Font.width(t);
      Font.draw(c, fitText(t, 110), x0 + this.rowW - 6 - Math.min(110, tw), y + 1, '#80C8FF');
    });
    c.restore();
  };
})();
// (while the page loads again for a world's mods)
class LoadingModsScreen extends MenuScreen {
  constructor(game, mods) { super(game, null); this.mods = mods; this.pauses = false; }
  layout() { this.widgets = []; }
  drawExtra(ui) { Font.center(ui.ctx, mods_loadingText(this.mods), ui.w / 2, ui.h / 2 - 4, '#FFFFFF'); }
}
const mods_loadingText = (mods) => (mods.length ? '正在加载模组：' + modNames(mods) + '…' : '正在卸下模组…');

// the SDK's local test (?modtest=... on this computer - tools/modsdk): straight on to the title and the test world, without
// the agreement and the first-run questions (patched once every script is in: onboard.js comes after this file)
if (Mods.testing.length && typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) {
  document.addEventListener('DOMContentLoaded', () => {
    const st = Game.prototype.startTitle;
    Game.prototype.startTitle = function (...a) {
      const s = this.settings;
      if (!s.onboarded) { s.onboarded = true; s.playerKind = s.playerKind || 'vet'; }
      s.seenBuild = GAME_BUILD;
      if (typeof LEGAL !== 'undefined') s.legalV = LEGAL.v;
      if (typeof FPS_TEST_V !== 'undefined' && (s.fpsTestV || 0) < FPS_TEST_V) s.fpsTestV = FPS_TEST_V;
      this.saveSettings();
      return st.apply(this, a);
    };
  });
}
