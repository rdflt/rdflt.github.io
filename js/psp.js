'use strict';
// ---------------------------------------------------------------------------
// PSP / 480x272 build.
//
// This is a *screen and control* adaptation, not a native PSP executable: the
// game still needs a browser with WebGL2. The build flag FORCE_PSP makes the
// page render exactly 480x272 at UI scale 1, letterboxed into whatever window
// it is opened in, and adds a gamepad layout close to the PSP's buttons.
//
// PSP layout:
//   D-pad / left stick  move        right stick  look
//   Cross (A) jump     Circle (B) use     Square (X) attack
//   Triangle (Y) inventory           L sprint / R sneak
//   Select hotbar next                Start pause
// With a controller that has only one stick, the stick looks and the D-pad moves.
// ---------------------------------------------------------------------------
(function () {
  const params = new URLSearchParams(location.search || '');
  const forced = !!(window.FORCE_PSP || params.get('psp') === '1' || location.hash === '#psp');
  if (!forced) return;

  const PW = 480, PH = 272;
  window.PSP_MODE = true;
  window.PSP = { W: PW, H: PH };
  document.title = 'OpusMC PSP';

  // ---- fixed 480x272 canvas, scaled up / letterboxed -------------------------------------
  function layout() {
    const aw = Math.max(1, window.innerWidth), ah = Math.max(1, window.innerHeight);
    const k = Math.min(aw / PW, ah / PH);
    const cw = Math.max(1, Math.floor(PW * k)), ch = Math.max(1, Math.floor(PH * k));
    const left = Math.floor((aw - cw) / 2), top = Math.floor((ah - ch) / 2);
    for (const id of ['gl', 'ui']) {
      const cv = document.getElementById(id);
      if (!cv) continue;
      cv.style.left = left + 'px'; cv.style.top = top + 'px';
      cv.style.width = cw + 'px'; cv.style.height = ch + 'px';
      cv.style.transform = 'none';
      cv.style.imageRendering = 'pixelated';
    }
    // the loading / error layers stay page-sized and centered
    window.PSP_BOX = { scale: k, left, top, w: cw, h: ch };
    if (window.game && window.game.ui) {
      try { window.game.sizeCanvas(); window.game.ui.resize(); } catch (e) { }
    }
  }
  window.addEventListener('resize', layout);
  window.addEventListener('orientationchange', () => setTimeout(layout, 200));
  layout();

  // mobile.js would turn the whole page and make a 100%-sized stage; not here
  if (typeof Stage !== 'undefined') Stage.init = function () { };

  // the renderer keeps 480x272 backing-store pixels (resScale is forced to 1 at start)
  Renderer.prototype.resize = function () {
    const w = Math.max(1, Math.floor(PW * (this.resScale || 1)));
    const h = Math.max(1, Math.floor(PH * (this.resScale || 1)));
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
  };

  // interface: 480x272 canvas, 1.25x UI. The extra quarter keeps Chinese glyphs readable
    // on a real 480x272 screen (at 1x they are 8 px and lose strokes). Logical area: 384x218.
  UI.prototype.resize = function () {
    if (this.canvas.width !== PW) this.canvas.width = PW;
    if (this.canvas.height !== PH) this.canvas.height = PH;
    this.scale = 1.25; this.dpr = 1;
    this.w = Math.ceil(PW / this.scale); this.h = Math.ceil(PH / this.scale);
    if (this.screen && this.screen.layout) this.screen.layout();
  };

  // page pixels -> the 480x272 canvas (the canvas is letterboxed and scaled)
  UI.prototype.toGui = function (ev) {
    if (ev && ev.stage) return [ev.clientX, ev.clientY];
    const r = this.canvas.getBoundingClientRect();
    if (!r.width || !r.height) return [this.w / 2, this.h / 2];
    return [(ev.clientX - r.left) * this.w / r.width, (ev.clientY - r.top) * this.h / r.height];
  };

  // text fields are DOM elements: move them with the scaled canvas
  const showInput = UI.prototype.showInput;
  UI.prototype.showInput = function (x, y, w, h, value, onEnter, opts) {
    showInput.call(this, x, y, w, h, value, onEnter, opts);
    const el = this.input, r = this.canvas.getBoundingClientRect();
    if (!el || !r.width || !r.height) return;
    const sx = r.width / this.w, sy = r.height / this.h;
    el.style.left = (r.left + x * sx) + 'px';
    el.style.top = (r.top + y * sy) + 'px';
    el.style.width = (w * sx) + 'px';
    el.style.height = (h * sy) + 'px';
    el.style.fontSize = Math.max(navigator.maxTouchPoints > 0 ? 16 : 12, (h * sy - 6)) + 'px';
  };

  if (typeof TouchControls !== 'undefined') {
    TouchControls.prototype.gui = function (cx, cy) {
      const r = this.ui.canvas.getBoundingClientRect();
      if (!r.width || !r.height) return [0, 0];
      return [(cx - r.left) * this.ui.w / r.width, (cy - r.top) * this.ui.h / r.height];
    };
  }

  // at 10 physical pixels the 16 px bitmap font needs a smooth downscale; nearest-neighbour dropped
    // whole columns of Chinese glyphs, leaving them unreadable
  const drawRaw = Font.drawRaw;
  Font.drawRaw = function (ctx, str, x, y, color) {
    const smooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = true;
    const r = drawRaw.call(this, ctx, str, x, y, color);
    ctx.imageSmoothingEnabled = smooth;
    return r;
  };

  // ---- gamepad: PSP-style buttons ---------------------------------------------------------
  class PSPPad {
    constructor(game) {
      this.g = game;
      this.pad = null; this.prev = []; this.lastScreen = null; this.padWas = false;
      this.cursor = { x: 192, y: 109 };
      this.fwd = 0; this.strafe = 0; this.jump = false; this.sneak = false; this.sprint = false;
      this.lookX = 0; this.lookY = 0;
      this.connected = false;
      window.addEventListener('gamepadconnected', (e) => {
        if (!this.pad) this.pad = e.gamepad;
        this.connected = true;
        try { this.g.ui.message('PSP 手柄已连接：十字键移动，右摇杆视角，×跳跃 / ○使用 / □攻击 / △背包，L疾跑 / R潜行，Select 换快捷栏，Start 暂停', '#FFFF55'); } catch (e2) { }
      });
      window.addEventListener('gamepaddisconnected', (e) => {
        if (this.pad && this.pad.index === e.gamepad.index) { this.pad = null; this.clear(); }
      });
    }
    get axes() { return this.pad ? (this.pad.axes || []) : []; }
    get buttons() { return this.pad ? (this.pad.buttons || []) : []; }
    down(i) { const b = this.buttons[i]; return !!(b && b.pressed); }
    pressed(i) { return this.down(i) && !this.prev[i]; }
    released(i) { return !this.down(i) && !!this.prev[i]; }
    clear() {
      this.fwd = this.strafe = this.lookX = this.lookY = 0;
      this.jump = this.sneak = this.sprint = false;
      this.cursor = { x: 192, y: 109 };
    }
    poll() {
      let pads = [];
      try { pads = navigator.getGamepads ? [...navigator.getGamepads()] : []; } catch (e) { }
      const pad = pads.find((p) => p && p.connected);
      if (pad) this.pad = pad;
      else if (this.pad && !this.pad.connected) this.pad = null;
    }
    screenChanged(s) {
      if (s === this.lastScreen) return;
      this.lastScreen = s;
      if (!s) { this.cursor = { x: 192, y: 109 }; return; }
      // start on the most likely button (single player on the title, otherwise the first real button)
      let w = null;
      if (typeof TitleScreen !== 'undefined' && s instanceof TitleScreen && s.widgets) w = s.widgets.find((b) => String(typeof b.label === 'function' ? b.label() : b.label) === '单人游戏');
      if (!w && s.widgets) w = s.widgets.find((b) => b && b.enabled !== false && b.w >= 20 && b.h >= 16);
      if (w) this.cursor = { x: w.x + w.w / 2, y: w.y + w.h / 2 };
      else this.cursor = { x: 192, y: 109 };
    }
    frame(dt) {
      this.poll();
      const g = this.g, ui = g.ui, s = ui && ui.screen;
      // the first frame with a pad: place the cursor on the current screen's first button
      if (!this.padWas && this.pad) this.lastScreen = null;
      this.padWas = !!this.pad;
      this.screenChanged(s || null);
      const pad = this.pad;
      if (!pad) { this.prev = []; this.clear(); return; }
      const ax = this.axes, n = ax.length;
      if (s) this.menuStep(dt, s, n);
      else if (g.state === 'play') this.playStep(dt, n);
      this.prev = this.buttons.map((b) => !!(b && b.pressed));
    }
    menuStep(dt, s, n) {
      const g = this.g, ui = g.ui;
      let dx = 0, dy = 0;
      if (n >= 2) { dx = ax0(this.axes, 0); dy = ax0(this.axes, 1); }
      if (this.down(14)) dx -= 1; if (this.down(15)) dx += 1;
      if (this.down(12)) dy -= 1; if (this.down(13)) dy += 1;
      if (Math.abs(dx) < 0.18) dx = 0; if (Math.abs(dy) < 0.18) dy = 0;
      const v = 220 * dt;
      this.cursor.x = Math.max(2, Math.min(ui.w - 2, this.cursor.x + dx * v));
      this.cursor.y = Math.max(2, Math.min(ui.h - 2, this.cursor.y + dy * v));
      ui.mouse.x = this.cursor.x; ui.mouse.y = this.cursor.y;
      if (s.mouseMove) s.mouseMove(ui, ui.mouse.x, ui.mouse.y);
      if (this.pressed(0)) {
        try {
          ui.mouse.down = true; ui.mouse.button = 0;
          if (s.mouseDown) s.mouseDown(ui, ui.mouse.x, ui.mouse.y, 0, false);
          ui.mouse.down = false;
          if (s.mouseUp) s.mouseUp(ui, ui.mouse.x, ui.mouse.y, 0);
        } catch (e) { }
      }
      if (this.pressed(1)) {
        if (s.onEsc) s.onEsc();
        else if (ui.close) ui.close();
      }
      if (this.pressed(9) && g.state === 'play') {
        if (s.onEsc) s.onEsc();
        else if (ui.close) ui.close();
      }
      if (this.pressed(8) && g.state === 'play') { g.ui.close(); }
    }
    playStep(dt, n) {
      const g = this.g, p = g.player;
      if (!p) return;
      // one stick: analog looks, D-pad moves; two sticks: left moves, right looks
      let mx = 0, my = 0, lx = 0, ly = 0;
      if (n >= 2) {
        if (n >= 4) { mx = this.axes[0] || 0; my = this.axes[1] || 0; lx = this.axes[2] || 0; ly = this.axes[3] || 0; }
        else { lx = this.axes[0] || 0; ly = this.axes[1] || 0; }
      }
      if (this.down(14)) mx -= 1; if (this.down(15)) mx += 1;
      if (this.down(12)) my -= 1; if (this.down(13)) my += 1;
      if (Math.abs(mx) < 0.15) mx = 0; if (Math.abs(my) < 0.15) my = 0;
      if (Math.abs(lx) < 0.15) lx = 0; if (Math.abs(ly) < 0.15) ly = 0;
      this.fwd = -my; this.strafe = mx;
      this.lookX = lx; this.lookY = ly;
      this.jump = this.down(0);
      this.sneak = this.down(5);
      this.sprint = this.down(4);
      // jump is also a press action: double tap toggles creative flight (vanilla-style)
      if (this.pressed(0)) { try { pressAction(g, 'jump', {}) } catch (e) { } }
      if (this.pressed(1)) { try { pressAction(g, 'use', {}) } catch (e) { } }
      if (this.released(1)) { try { releaseAction(g, 'use') } catch (e) { } }
      if (this.pressed(2)) { try { pressAction(g, 'attack', {}) } catch (e) { } }
      if (this.released(2)) { try { releaseAction(g, 'attack') } catch (e) { } }
      if (this.pressed(3)) { try { pressAction(g, 'inventory', {}) } catch (e) { } }
      if (this.pressed(9)) { try { g.ui.open(new PauseScreen(g)); } catch (e) { } }
      if (this.pressed(8)) { p.inv.sel = (p.inv.sel + 1) % 9; }
      // look: same units as the mouse, without the pointer-lock
      if (this.lookX || this.lookY) {
        const st = g.settings, k = 2.2 * dt;
        p.yaw -= this.lookX * k * (st.invertX ? -1 : 1);
        p.pitch = Math.max(-Math.PI / 2 + 0.001, Math.min(Math.PI / 2 - 0.001, p.pitch - this.lookY * k * (st.invertY ? -1 : 1)));
      }
    }
  }
  const ax0 = (a, i) => (a && a.length > i ? (a[i] || 0) : 0);

  // movement / held flags feed the game's normal readInput, so keyboard and touch still work
  const readInput = Game.prototype.readInput;
  Game.prototype.readInput = function () {
    const r = readInput.call(this), p = this.psp;
    if (p && p.pad) {
      r.fwd = Math.max(-1, Math.min(1, r.fwd + p.fwd));
      r.strafe = Math.max(-1, Math.min(1, r.strafe + p.strafe));
      r.jump = r.jump || p.jump;
      r.sneak = r.sneak || p.sneak;
      r.sprint = r.sprint || p.sprint;
    }
    return r;
  };

  // the title's PSP layout: 4 rows plus the footer, so all buttons and the attribution fit 218 px
  const titleLayout = TitleScreen.prototype.layout;
  TitleScreen.prototype.layout = function () {
    titleLayout.call(this);
    if (!window.PSP_MODE) return;
    const u = this.game.ui, cx = u.w / 2, l = 96;
    const labelOf = (w) => String(typeof w.label === 'function' ? w.label() : (w.label || ''));
    const row4 = cx - 155;
    for (const w of this.widgets) {
      const s = labelOf(w);
      if (s === '单人游戏') { w.x = cx - 100; w.y = l; w.w = 200; }
      else if (s === '皮肤和装饰') { w.x = cx - 100; w.y = l + 24; w.w = 98; }
      else if (s === '反馈问题') { w.x = cx + 2; w.y = l + 24; w.w = 98; }
      else if (s === '模组') { w.x = cx - 100; w.y = l + 48; w.w = 200; }
      else if (s === '选项…') { w.x = row4; w.y = l + 72; w.w = 98; }
      else if (s === '本地联机') { w.x = row4 + 104; w.y = l + 72; w.w = 98; }
      else if (s === '退出游戏') { w.x = row4 + 208; w.y = l + 72; w.w = 98; }
      else if (!s && w.w === 20 && w.h === 20 && w.y >= l + 60) {
        // the language / fullscreen icon buttons: keep them out of the three-button row
        w.y = l + 72;
        w.x = w.tip && String(w.tip[0]).includes('全屏') ? u.w - 26 : 6;
      }
    }
  };

  // draw a small gamepad cursor over menus
  const draw = UI.prototype.draw;
  UI.prototype.draw = function () {
    const r = draw.call(this);
    const g = this.game, p = g && g.psp;
    if (!p || !p.pad || !this.screen) return r;
    const c = this.ctx, x = Math.round(this.mouse.x), y = Math.round(this.mouse.y);
    c.save(); c.lineWidth = 1;
    c.beginPath(); c.moveTo(x, y); c.lineTo(x, y + 10); c.lineTo(x + 3, y + 7); c.lineTo(x + 7, y + 7); c.closePath();
    c.fillStyle = '#FFFFFF'; c.fill();
    c.strokeStyle = '#000000'; c.stroke();
    c.restore();
    return r;
  };

  // start-up: force the screen size and low-end defaults, then attach the pad
  window.addEventListener('load', () => {
    const g = window.game;
    if (!g) return;
    g.psp = new PSPPad(g);
    // render at native 480x272, a short view distance and 60 fps: the PSP-sized screen.
    // Once only: after that the player's own settings are kept.
    if (!g.settings.pspInit) {
      g.settings.resScale = 1;
      g.settings.renderDist = Math.min(g.settings.renderDist || 8, 4);
      g.settings.maxFps = 60;
      g.settings.guiScale = 0;
      g.settings.pspInit = 1;
      g.applySettings();
      g.saveSettings();
    }
    layout();
    try { g.resize(); } catch (e) { }
    const frame = g.frame;
    g.frame = function (dt, now) {
      if (this.psp) this.psp.frame(Math.max(0, Math.min(0.1, dt)));
      return frame.call(this, dt, now);
    };
    setTimeout(() => { try { g.ui.message('PSP 适配版 · 480×272：可用手柄或键盘；手柄按 ×跳跃 / ○使用 / □攻击 / △背包', '#FFFF55'); } catch (e) { } }, 1800);
  });
})();
