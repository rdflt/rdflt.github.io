'use strict';
// ---------------------------------------------------------------------------
// 画自己的披风：10 x 16 像素的披风正面，画笔 / 橡皮 / 油漆桶 / 撤销，保存后穿在身上。
// 数据存在本机 localStorage（Capes 的 custom 设计），不登录也能用。
// ---------------------------------------------------------------------------
class CapePaintScreen extends MenuScreen {
  constructor(game, parent, look) {
    super(game, '画自己的披风');
    this.parent = parent;
    this.look = look || (parent && parent.look) || {};
    this.px = (typeof Capes !== 'undefined' ? Capes.customPixels() : null) || new Array(160).fill('#30405e');
    this.color = '#E8B830';
    this.tool = 'brush';
    this.undoStack = [];
    this.cell = null;
    this.buttons = [];
    this.grid = null;
    this.palette = [
      '#FFFFFF', '#E6E6E6', '#9E9E9E', '#5A5A5A', '#171717',
      '#F7DC6F', '#E8B830', '#B48420', '#7A4A1E', '#4A2E18',
      '#FF7B7B', '#C62828', '#E86A9A', '#FCE4EE', '#FF9F43',
      '#7BC24F', '#356B32', '#1ABC9C', '#3498DB', '#30405E',
      '#5B2C83', '#A569BD', '#2C3E50', '#8D6E63', '#D7CCC8',
    ];
  }
  get S() {
    const ui = this.game.ui, compact = ui.h < 520;
    // compact: title 39 + grid 16S + 8 + tools 19 + 4 + actions 19 + 4 <= ui.h  ->  S <= (ui.h - 93) / 16
    return compact ? Math.max(7, Math.min(12, Math.floor((ui.h - 96) / 16), Math.floor((ui.w - 24) / 10)))
      : Math.max(8, Math.min(32, Math.floor((ui.h - 300) / 16), Math.floor((ui.w - 24) / 10)));
  }
  layout() { this.buttons = []; this.grid = null; }
  rect(x, y, w, h, id, label, onClick) { const b = { x, y, w, h, id, label, onClick }; this.buttons.push(b); return b; }
  // ---- 绘图 ----
  draw(ui) {
    ui.menuBackground();
    const c = ui.ctx, W = ui.w, H = ui.h;
    const compact = H < 520;
    Font.center(c, '画自己的披风', W / 2, compact ? 9 : 16, '#FFFFFF');
    Font.center(c, '10 × 16 像素，画好后点“保存并穿上”', W / 2, compact ? 24 : 32, '#A0A0A0');
    const S = this.S, gw = 10 * S, gh = 16 * S;
    const gx = Math.floor((W - gw) / 2), gy = compact ? 39 : 50;
    this.grid = { x: gx, y: gy, w: gw, h: gh, s: S };
    // 棋盘底，方便看清颜色；披风本身是不透明的
    c.imageSmoothingEnabled = false;
    for (let y = 0; y < 16; y++) for (let x = 0; x < 10; x++) {
      c.fillStyle = ((x + y) & 1) ? '#2B2B2B' : '#3A3A3A';
      c.fillRect(gx + x * S, gy + y * S, S, S);
      c.fillStyle = this.px[y * 10 + x] || '#30405e';
      c.fillRect(gx + x * S, gy + y * S, S, S);
    }
    c.strokeStyle = '#FFFFFF'; c.lineWidth = 2; c.strokeRect(gx - 1, gy - 1, gw + 2, gh + 2);
    c.strokeStyle = 'rgba(0,0,0,.45)'; c.lineWidth = 1;
    for (let x = 0; x <= 10; x++) { c.beginPath(); c.moveTo(gx + x * S, gy); c.lineTo(gx + x * S, gy + gh); c.stroke(); }
    for (let y = 0; y <= 16; y++) { c.beginPath(); c.moveTo(gx, gy + y * S); c.lineTo(gx + gw, gy + y * S); c.stroke(); }
    // 格子高亮
    if (this.cell) {
      c.strokeStyle = '#FFFF55'; c.lineWidth = 2;
      c.strokeRect(gx + this.cell.x * S + 1, gy + this.cell.y * S + 1, S - 2, S - 2);
    }
    // 调色板
    // (compact: the palette sits to the right of the grid when there is room (5 columns), so the tool bar and the
    // action bar no longer share the same strip of the screen; before they overlapped by 15 px at 400x240 and
    // 清空 / 返回 / 保存 were unreachable in the middle)
    const pw = compact ? 16 : 26, gap = compact ? 2 : 4;
    let cols = 5, palW = cols * pw + (cols - 1) * gap, palX, palY, side = false;
    if (compact) {
      if (gx + gw + 8 + palW + 4 <= W) { side = true; palX = gx + gw + 8; palY = gy; }
      else { cols = 10; palW = cols * pw + (cols - 1) * gap; palX = Math.floor((W - palW) / 2); palY = gy + gh + 6; }
    } else { palX = Math.floor((W - palW) / 2); palY = gy + gh + 12; }
    const rows = Math.ceil(this.palette.length / cols);
    this.paletteRects = [];
    this.palette.forEach((col, i) => {
      const x = palX + (i % cols) * (pw + gap), y = palY + Math.floor(i / cols) * (pw + gap);
      this.paletteRects.push({ x, y, w: pw, h: pw, color: col });
      c.fillStyle = col; c.fillRect(x, y, pw, pw);
      c.strokeStyle = this.color === col ? '#FFFF55' : '#111111'; c.lineWidth = this.color === col ? 3 : 1;
      c.strokeRect(x - .5, y - .5, pw + 1, pw + 1);
    });
    // 工具
    const bh = compact ? 19 : 22;
    const by = compact ? (side ? gy + gh + 8 : palY + rows * (pw + gap) + 5) : palY + rows * (pw + gap) + 8;
    const tools = [['brush', '画笔'], ['eraser', '橡皮'], ['fill', '填充'], ['undo', '撤销']];
    const tw = Math.min(100, Math.floor((W - 20) / 4) - 4);
    this.toolRects = [];
    tools.forEach(([id, label], i) => {
      const x = 10 + i * (tw + 6), y = by;
      this.rect(x, y, tw, bh, id, label, () => this.toolClick(id));
      this.toolRects.push({ x, y, w: tw, h: bh, id });
      ui.button({ x, y, w: tw, h: bh, label, color: this.tool === id ? '#FFFF55' : undefined });
    });
    // 操作
    const act = [['clear', '清空', '#FF8080'], ['save', '保存并穿上', '#55FF55'], ['back', '返回', undefined]];
    const aw = Math.min(150, Math.floor((W - 20) / 3) - 4);
    const ay = compact ? by + bh + 4 : H - bh - 7;
    this.actionRects = [];
    act.forEach(([id, label, color], i) => {
      const x = 10 + i * (aw + 6), y = ay;
      this.actionRects.push({ x, y, w: aw, h: bh, id });
      ui.button({ x, y, w: aw, h: bh, label, color, gold: id === 'save' });
    });
    // 当前颜色
    const swx = compact ? (side ? palX : gx + gw + 8) : gx + gw + 8;
    const swy = compact ? (side ? palY + rows * (pw + gap) + 4 : gy + 4) : gy + 4;
    c.fillStyle = this.color; c.fillRect(swx, swy, 14, 14);
    c.strokeStyle = '#FFFFFF'; c.lineWidth = 1; c.strokeRect(swx, swy, 14, 14);
  }
  // ---- 鼠标 ----
  inRect(r, x, y) { return r && x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h; }
  cellAt(x, y) {
    const g = this.grid; if (!g || x < g.x || y < g.y || x >= g.x + g.w || y >= g.y + g.h) return null;
    return { x: Math.floor((x - g.x) / g.s), y: Math.floor((y - g.y) / g.s) };
  }
  mouseDown(ui, mx, my, b) {
    if (b !== 0) return;
    const cell = this.cellAt(mx, my);
    if (cell) {
      this.pushUndo();
      this.cell = cell; this.paint(cell.x, cell.y);
      Sound.click();
      return;
    }
    for (const p of (this.paletteRects || [])) if (this.inRect(p, mx, my)) { this.color = p.color; Sound.click(); return; }
    for (const r of (this.toolRects || [])) if (this.inRect(r, mx, my)) { this.toolClick(r.id); Sound.click(); return; }
    for (const r of (this.actionRects || [])) if (this.inRect(r, mx, my)) {
      Sound.click();
      if (r.id === 'save') this.save(); else if (r.id === 'back') this.back(); else if (r.id === 'clear') this.clear();
      return;
    }
  }
  mouseMove(ui, mx, my) {
    if (!ui.mouse.down) { this.cell = this.cellAt(mx, my); return; }
    const cell = this.cellAt(mx, my); if (!cell) return;
    if (this.tool === 'fill') return;
    // 拖动时补上中间的点，快速画也不会断
    if (this.cell && (this.cell.x !== cell.x || this.cell.y !== cell.y)) {
      let x0 = this.cell.x, y0 = this.cell.y, x1 = cell.x, y1 = cell.y;
      const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
      let err = dx - dy;
      while (true) {
        this.paint(x0, y0);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 > -dy) { err -= dy; x0 += sx; }
        if (e2 < dx) { err += dx; y0 += sy; }
      }
    } else this.paint(cell.x, cell.y);
    this.cell = cell;
  }
  mouseUp() { this.cell = null; }
  key(ui, ev) { if (ev.key === 'Escape') { this.back(); return true; } return false; }
  // ---- 编辑 ----
  pushUndo() { this.undoStack.push(this.px.slice()); if (this.undoStack.length > 40) this.undoStack.shift(); }
  paint(x, y) {
    if (x < 0 || x > 9 || y < 0 || y > 15) return;
    if (this.tool === 'fill') { this.flood(x, y); return; }
    this.px[y * 10 + x] = this.tool === 'eraser' ? '#30405e' : this.color;
  }
  flood(x, y) {
    const target = this.px[y * 10 + x], col = this.color; if (target === col) return;
    const q = [[x, y]], seen = new Set();
    while (q.length) {
      const [a, b] = q.pop(), k = b * 10 + a;
      if (a < 0 || a > 9 || b < 0 || b > 15 || seen.has(k) || this.px[k] !== target) continue;
      seen.add(k); this.px[k] = col;
      q.push([a + 1, b], [a - 1, b], [a, b + 1], [a, b - 1]);
    }
  }
  toolClick(id) {
    if (id === 'undo') {
      const p = this.undoStack.pop(); if (p) this.px = p;
      return;
    }
    this.tool = id;
  }
  clear() {
    this.pushUndo();
    this.px = new Array(160).fill('#30405e');
    this.tool = 'brush';
  }
  save() {
    try {
      Capes.setCustom(this.px);
      if (this.look) { this.look.cape = 'custom'; if (this.parent && this.parent.look) this.parent.look.cape = 'custom'; }
      if (typeof Skins !== 'undefined') Skins.saveLocalLook(this.look || {});
      if (this.parent && typeof this.parent.saveLook === 'function') this.parent.saveLook();
      if (this.parent && typeof this.parent.say === 'function') this.parent.say('已穿上自己画的披风');
      // 回到衣柜，让刚画的披风立刻出现在预览里
      if (this.parent) { this.parent.layout(); this.game.ui.open(this.parent); }
    } catch (e) { this.game.ui.message('保存失败：' + (e && e.message ? e.message : e), '#FF5555'); }
  }
  back() {
    if (this.parent) { this.parent.layout(); this.game.ui.open(this.parent); }
    else super.key(this.game.ui, { key: 'Escape' });
  }
}
