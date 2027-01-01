'use strict';
// ---------------------------------------------------------------------------
// Phones (game/UX_IDEAS.md「手机端适配」), on top of the touch layer (touch.js):
//   - landscape: inside the Bilibili app the Toy container turns landscape and immersive (toy.setContainerMode); a
//     page held upright anywhere else (the Toy iframe may not go fullscreen, iPhones never lock the orientation) gets
//     the whole game turned on its side with CSS, touches turned with it - the player turns the phone and plays
//   - Bedrock's controls: a floating joystick (where the thumb lands is its centre; pushed all the way forward
//     sprints), a sneak button by it, drag the rest of the screen to look; Bedrock's "split" controls - a crosshair
//     with attack / use buttons (the only ones since 10-30; a tap on the world does nothing); jump (double tap in
//     creative flies, up / down while flying, swim up in water), hotbar tap / hold to
//     drop, the inventory button; pause, chat, quick chat and the view at the top
//   - vibration when a block breaks or the player is hurt; the buttons' layout edited by dragging
//   - 60 fps on high refresh phones unless 90 / 120 / 跟随屏幕 is chosen, back to 60 when the phone heats up and cannot
//     keep up (the gyroscope view taken down 11-05: the Toy page does not let the game read the motion sensors)
// ---------------------------------------------------------------------------
const Stage = {
  rot: false, el: null, inset: { top: 0, right: 0, bottom: 0, left: 0 }, toyLandscape: false,
  init() {
    if (this.el) return;
    const el = this.el = document.createElement('div'); el.id = 'stage';
    el.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;overflow:hidden';
    document.body.insertBefore(el, document.body.firstChild);
    // (the crosshair canvas goes between the 3D picture and the HUD, inside the stage so it turns with a rotated phone)
    for (const id of ['gl', 'crosshair', 'ui', 'textinput']) { const c = document.getElementById(id); if (c) el.appendChild(c); }
    // (once a frame however many come: an on-screen keyboard sliding up sends a resize for each step of it, and each
    // was a new size for both canvases and a layout - 11-07, iPhones in the Bilibili app: "一打开输入法就闪白")
    // (the next frame, or 120 ms on if frames don't come - a web view drawing nothing for the moment)
    addEventListener('resize', () => {
      if (this.pend) return; this.pend = true;
      const run = () => { if (!this.pend) return; this.pend = false; this.update(); };
      requestAnimationFrame(run); setTimeout(run, 120);
    });
    // (the 3D canvas keeps its size while a field is typed in on an Apple device - Renderer.resize below: the size it
    // missed, once the keyboard is gone)
    const inp = document.getElementById('textinput');
    if (inp) inp.addEventListener('blur', () => setTimeout(() => this.update(), 50));
    addEventListener('orientationchange', () => setTimeout(() => this.update(), 200));
    this.update();
  },
  want() {
    const g = typeof game !== 'undefined' && game;
    return !!g && TouchDevice.kind === 'phone' && g.settings.rotatePortrait !== false && innerHeight > innerWidth * 1.05;
  },
  update() {
    if (!this.el) return;
    const rot = this.want(), s = this.el.style, I = this.inset;
    if (rot) {
      s.left = '0px'; s.top = '0px'; s.width = innerHeight + 'px'; s.height = innerWidth + 'px';
      s.transformOrigin = '0 0'; s.transform = `translateX(${innerWidth}px) rotate(90deg)`;
    } else {
      // (the whole screen: the safe area - the Toy capsule, a notch - only keeps the controls and the HUD clear,
      // UI.safe; leaving it all black put a long black bar along the top)
      s.transform = ''; s.left = '0px'; s.top = '0px'; s.width = '100%'; s.height = '100%';
    }
    const was = this.rot; this.rot = rot;
    if (was !== rot || true) { const g = typeof game !== 'undefined' && game; if (g && g.renderer) g.resize(); }
  },
  w() { return this.el ? this.el.clientWidth : innerWidth; },
  h() { return this.el ? this.el.clientHeight : innerHeight; },
  // a point on the page -> the stage's own (unturned) pixels
  toStage(cx, cy) { return this.rot ? [cy, innerWidth - cx] : [cx, cy]; },
};
// the safe area in interface pixels (none while the page is turned by CSS: the turned stage is all safe)
UI.prototype.safe = function () {
  const I = Stage.inset, k = this.dpr / this.scale;
  if (Stage.rot || !I) return { t: 0, l: 0, r: 0, b: 0 };
  return { t: Math.ceil(I.top * k), l: Math.ceil(I.left * k), r: Math.ceil(I.right * k), b: Math.ceil(I.bottom * k) };
};
(() => {
  // the HUD up off the bottom edge, the chat in from the left one
  const hud = UI.prototype.drawHUD, chat = UI.prototype.drawChat;
  UI.prototype.drawHUD = function () { const s = this.safe(); if (!s.b) return hud.call(this); const c = this.ctx; c.save(); c.translate(0, -s.b); try { return hud.call(this); } finally { c.restore(); } };
  UI.prototype.drawChat = function () { const s = this.safe(); if (!s.l) return chat.call(this); const c = this.ctx; c.save(); c.translate(s.l, 0); try { return chat.call(this); } finally { c.restore(); } };
})();
// the renderer and the interface size themselves from the stage
Renderer.prototype.resize = function () {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let w = Math.floor(Stage.w() * dpr * this.resScale), h = Math.floor(Stage.h() * dpr * this.resScale);
  if (this.forceSize) [w, h] = this.forceSize; // panorama capture
  w = Math.max(1, w); h = Math.max(1, h);
  // typing on an Apple device's on-screen keyboard (the field focused): the 3D picture keeps its size, stretched for
  // the moment - a new size is a new drawing buffer (and the shader pack's), and the keyboard coming and going asked
  // for several; on iPhones in the Bilibili app the page died at it (feedback 11-07: "一打开输入法就崩了…几乎必现").
  // Stage's blur listener sizes it after
  if (typeof WEBKIT_GL !== 'undefined' && WEBKIT_GL && this.canvas.width > 1 && !this.forceSize && navigator.maxTouchPoints > 0) {
    const inp = document.getElementById('textinput');
    if (inp && document.activeElement === inp) return;
  }
  if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
};
UI.prototype.resize = function () {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // (only a new size is set: setting the same one still made the canvas over - a resize event that changed nothing)
  const cw = Math.floor(Stage.w() * dpr), ch = Math.floor(Stage.h() * dpr);
  if (this.canvas.width !== cw) this.canvas.width = cw;
  if (this.canvas.height !== ch) this.canvas.height = ch;
  const auto = Math.max(1, Math.min(Math.floor(this.canvas.width / 320), Math.floor(this.canvas.height / 240)));
  const pref = this.game.settings.guiScale;
  this.scale = pref ? Math.min(pref * dpr, auto) : Math.min(auto, Math.round(3 * dpr));
  this.scale = Math.max(1, Math.floor(this.scale));
  // (needW: a screen wider than vanilla's 320 - a mod's station with panels on both sides - gets a smaller scale while
  // it is open; ui.open / close size again around it)
  const need = this.screen && this.screen.needW;
  if (need) while (this.scale > 1 && this.canvas.width / this.scale < need) this.scale--;
  this.w = Math.ceil(this.canvas.width / this.scale); this.h = Math.ceil(this.canvas.height / this.scale);
  this.dpr = dpr;
  if (this.screen && this.screen.layout) this.screen.layout();
};
// page points -> the stage's: mouse events here; touches once, as they come in (the touch layer and the clicks it
// makes up then work in stage pixels, marked so they are not turned again)
UI.prototype.toGui = function (ev) { const [x, y] = ev.stage ? [ev.clientX, ev.clientY] : Stage.toStage(ev.clientX, ev.clientY); return [x * this.dpr / this.scale, y * this.dpr / this.scale]; };
(() => {
  const P = TouchControls.prototype;
  P.gui = function (cx, cy) { const k = this.ui.dpr / this.ui.scale; return [cx * k, cy * k]; };
  // (touches: the ids of all the fingers down - touch.js prune)
  const turn = (e) => ({ target: e.target, preventDefault: () => e.preventDefault(), touches: e.touches ? [...e.touches].map((t) => ({ identifier: t.identifier })) : null, changedTouches: [...e.changedTouches].map((t) => { const [x, y] = Stage.toStage(t.clientX, t.clientY); return { identifier: t.identifier, clientX: x, clientY: y }; }) });
  for (const k of ['onStart', 'onMove']) { const f = P[k]; P[k] = function (e) { return f.call(this, turn(e)); }; }
  const oe = P.onEnd; P.onEnd = function (e, cancel) { return oe.call(this, turn(e), cancel); };
  const sy = P.synth;
  P.synth = function (type, s, button, atStart) {
    const ev = { clientX: atStart ? s.sx : s.cx, clientY: atStart ? s.sy : s.cy, button, shiftKey: false, stage: true };
    if (type === 'down') this.ui.mouseDown(ev); else if (type === 'up') this.ui.mouseUp(ev); else this.ui.mouseMove(ev);
  };
  void sy;
})();
// inside Bilibili: the container turned landscape and immersive; its safe area kept clear
(async () => {
  if (TouchDevice.kind !== 'phone' && TouchDevice.kind !== 'tablet') return;
  if (!(await Toy.ready())) return;
  Stage.inToy = true;
  const apply = (st) => {
    if (!st) return;
    const a = st.safeArea || {};
    Stage.inset = { top: a.top || 0, right: a.right || 0, bottom: a.bottom || 0, left: a.left || 0 };
    Stage.toyLandscape = st.orientation === 'landscape';
    Stage.update();
  };
  try { await Toy.setContainerMode({ orientation: 'landscape', immersive: true }); } catch (e) { }
  try { apply(await Toy.containerState()); } catch (e) { }
  Toy.onContainerChange(apply);
})();

// ---- the controls ----
// the D-pad's buttons: [row, column] in its 3 x 3 (no diagonals; the centre is sneak)
const DPAD_RC = { up: [0, 1], left: [1, 0], sneak: [1, 1], right: [1, 2], down: [2, 1] };
(() => {
  const P = TouchControls.prototype;
  const stickOn = (g) => typeof touchModeStick === 'function' ? touchModeStick(g) : g.settings.touchStick !== false;
  // Joystick visibility: 固定 (Bedrock's default Visible Joystick: pinned at its place) / 可见 (visible at its place,
  // the thumb's touch becomes its centre) / 隐藏 (floating: shown only while a thumb is on the left half)
  const stickVis = (g) => g.settings.touchStickVis || 'fixed';
  const stickFixed = (g) => stickVis(g) === 'fixed';
  // inside Bilibili the container's capsule (分享 / ✕) floats over the top right corner whatever the safe area says
  const toyCapsule = (ui) => { if (!Stage.inToy || Stage.rot) return null; const k = ui.dpr / ui.scale; return { w: Math.ceil(100 * k), h: Math.ceil(48 * k) }; };
  const lay = P.layout;
  P.layout = function () {
    const L = lay.call(this), g = this.g, { W, H } = this.metrics(), { B, gp } = L, st = g.settings;
    L.W = W; L.H = H;
    if (stickOn(g)) {
      // the stick replaces the D-pad: the joystick is the left-bottom control
      L.dpad = null; L.cells = {}; L.x0 = L.y0 = -1e4;
      L.stickR = Math.round(B * 1.6);
      L.stickHome = { x: Math.round(W * 0.18), y: Math.round(H * 0.66) };
    } else { L.stickHome = null; L.stickR = 0; L.stickZone = null; }
    // kept clear of the safe area (the Toy capsule top right, a notch, the home bar)
    const sf = this.ui.safe();
    for (const id of ['pause', 'view', 'report', 'chat', 'emote']) { const r = L[id]; if (r) { r.x += sf.l; r.y += sf.t; } }
    for (const id of ['jump', 'sneak', 'use', 'attack', 'sprint', 'inv']) { const r = L[id]; if (r) { r.x -= sf.r; r.y -= sf.b; } }
    if (L.stickHome) { L.stickHome.x += sf.l; L.stickHome.y -= sf.b; }
    if (L.hotbar) { L.hotbar.y -= sf.b; L.inv.y -= sf.b; }
    // (the top row starts left of the capsule)
    const cap = toyCapsule(this.ui);
    if (cap && sf.t < cap.h) { const dx = Math.max(0, cap.w - sf.r - 4); for (const id of ['pause', 'view', 'report']) { const r = L[id]; if (r && r.y < cap.h) r.x = Math.max(0, r.x - dx); } }
    // the player's own arrangement (the layout editor): offsets per control
    const off = st.touchLayout || {};
    for (const id in off) { const r = L[id], o = off[id]; if (r && o && r.x !== undefined) { r.x = clamp(r.x + o[0], 0, W - r.w); r.y = clamp(r.y + o[1], 0, H - r.h); } }
    if (off.stick && L.stickHome) L.stickHome = { x: clamp(L.stickHome.x + off.stick[0], L.stickR, W - L.stickR), y: clamp(L.stickHome.y + off.stick[1], L.stickR, H - L.stickR) };
    // each control's own size (the layout editor: 50%-400%), grown about its centre
    const sc = st.touchScale || {};
    for (const id in sc) {
      const k = clamp(+sc[id] || 1, 0.5, 4); if (k === 1) continue;
      if (id === 'stick') { if (L.stickHome) { L.stickR = Math.round(L.stickR * k); L.stickHome = { x: clamp(L.stickHome.x, L.stickR, W - L.stickR), y: clamp(L.stickHome.y, L.stickR, H - L.stickR) }; } continue; }
      const r = L[id]; if (!r || r.x === undefined) continue;
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      r.w = Math.min(W, Math.round(r.w * k)); r.h = Math.min(H, Math.round(r.h * k));
      r.x = clamp(Math.round(cx - r.w / 2), 0, W - r.w); r.y = clamp(Math.round(cy - r.h / 2), 0, H - r.h);
    }
    // the D-pad moved or resized: its cells follow it
    if (L.dpad && L.dpad.x > -1e3) {
      const d = L.dpad;
      if ((+sc.dpad || 1) !== 1) L.dB = Math.max(4, Math.min(d.w, d.h) / 3);
      const b = L.dB || B, q = Math.max(1, Math.round(gp * b / B));
      L.x0 = d.x; L.y0 = d.y;
      const cell = (r, c) => ({ x: d.x + c * b + q, y: d.y + r * b + q, w: b - 2 * q, h: b - 2 * q });
      L.cells = { up: cell(0, 1), left: cell(1, 0), right: cell(1, 2), down: cell(2, 1) };
      if (g.player && !g.player.flying) L.cells.sneak = cell(1, 1);
    }
    // 2.4.3: chat stays between the thumbs - the lift is where a single row above the left controls would start (kept
    // up to date for any caller that still reads it; drawChat itself now uses the middle gap on touch screens)
    try {
      const ltop = L.stickHome ? L.stickHome.y - L.stickR : (L.cells && L.cells.up ? L.cells.up.y : H * 0.5);
      L.chatLift = Math.max(0, H - 48 - (ltop - 20));
    } catch (e) { }
    // joystick: where a thumb starts (floating = the left area; visible / fixed = around the drawn joystick)
    if (L.stickHome) {
      const vis = stickVis(g), moved = !!(off.stick && (off.stick[0] || off.stick[1])) || !!(sc.stick && sc.stick !== 1);
      if (vis === 'hide' && !moved) L.stickZone = { x: 0, y: Math.round(H * 0.12), w: Math.round(W * 0.42), h: H - Math.round(H * 0.12) };
      else {
        const zr = Math.round(L.stickR * (vis === 'hide' ? 1.8 : 1.35));
        const x0 = clamp(L.stickHome.x - zr, 0, W), y0 = clamp(L.stickHome.y - zr, 0, H);
        const x1 = clamp(L.stickHome.x + zr, 0, W), y1 = clamp(L.stickHome.y + zr, 0, H);
        L.stickZone = { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
      }
    }
    // (a button the player moved or sized under the capsule: down below it, where a finger reaches it again)
    if (cap) for (const id of ['pause', 'view', 'report', 'chat', 'emote', 'jump', 'sneak', 'use', 'attack', 'sprint', 'inv']) {
      const r = L[id]; if (r && r.x + r.w > W - cap.w && r.y < cap.h) r.y = Math.max(0, Math.min(H - r.h, cap.h + 2));
    }
    return L;
  };
  // (what the HUD puts at the top - status effects, the ping bars - below the capsule too)
  const ti = P.topInset;
  P.topInset = function () { const t = ti.call(this), cap = t ? toyCapsule(this.ui) : null; return cap ? Math.max(t, cap.h + 2) : t; };
  // a screen's close button: kept clear of the safe area; inside Bilibili top left, as the container's capsule
  const cr = P.closeRect;
  P.closeRect = function () {
    const r = cr.call(this); if (!r) return r;
    const sf = this.ui.safe();
    if (Stage.inToy) {
      r.x = 4 + sf.l; r.y = 4 + sf.t;
      if (typeof Minimap !== 'undefined' && Minimap.on(this.g)) { const m = Minimap.rect(this.ui); r.x = m.x + m.w + 4; }
    } else { r.x -= sf.r; r.y += sf.t; }
    return r;
  };
  const sp = P.startPlay;
  P.startPlay = function (s) {
    const r = sp.call(this, s);
    const g = this.g, th = g.touchHeld, L = this.L;
    if (s.kind !== 'look' || !L || !L.stickHome) return r;
    const z = L.stickZone;
    if (z && s.x >= z.x && s.x < z.x + z.w && s.y >= z.y && s.y < z.y + z.h && ![...this.t.values()].some((o) => o !== s && o.kind === 'stick')) {
      s.kind = 'stick';
      if (stickFixed(g)) { s.bx = L.stickHome.x; s.by = L.stickHome.y; }
      else { s.bx = clamp(s.x, L.stickR, L.W - L.stickR); s.by = clamp(s.y, L.stickR, L.H - L.stickR); }
      this.stick(s);
    }
    return r;
  };
  P.stick = function (s) {
    const g = this.g, th = g.touchHeld, L = this.L, R = L.stickR;
    let dx = (s.x - s.bx) / R, dy = (s.y - s.by) / R; const l = Math.hypot(dx, dy);
    if (l > 1) { dx /= l; dy /= l; }
    // (thumbs drift: past the rim the centre follows, so the stick never goes dead - unless it is pinned)
    if (l > 1.4 && !stickFixed(g)) { s.bx = s.x - dx * R; s.by = s.y - dy * R; }
    const m = Math.min(1, l), dead = 0.18, k = m < dead ? 0 : (m - dead) / (1 - dead);
    th.joy = k ? { x: dx / Math.max(1e-6, Math.min(1, l)) * k, y: dy / Math.max(1e-6, Math.min(1, l)) * k } : null;
    const fwd = th.joy && -th.joy.y > 0.35;
    if (fwd && !th.forward) { th.forward = true; pressAction(g, 'forward'); }
    if (!fwd && th.forward) { th.forward = false; releaseAction(g, 'forward'); }
    // 2.4.2: pushing the stick all the way forward and holding it for a moment starts sprinting (as the
    // controls comment has always promised). Moving the thumb back or off the stick cancels it at once.
    const full = !!(th.joy && -th.joy.y >= 0.86 && Math.abs(th.joy.x) <= 0.40);
    if (!full) { s.sprintAt = 0; th.joySprint = false; }
  };
  // the stick can stay still for a whole hold: time the "pushed all the way forward" sprint here, not only on moves
  const up = P.update;
  P.update = function (now) {
    const r = up.apply(this, arguments);
    try {
      const th = this.g.touchHeld;
      if (th) {
        let held = false;
        for (const s of this.t.values()) {
          if (s.kind !== 'stick') continue;
          held = true;
          const j = th.joy, full = !!(j && -j.y >= 0.86 && Math.abs(j.x) <= 0.40);
          if (!full) s.sprintAt = 0;
          else if (!s.sprintAt) s.sprintAt = now;
          if (s.sprintAt && now - s.sprintAt >= 350) th.joySprint = true;
        }
        if (!held) th.joySprint = false;
      }
    } catch (e) { }
    return r;
  };
  const mp = P.movePlay;
  P.movePlay = function (s, dx, dy) {
    if (s.kind === 'stick') { this.stick(s); return; }
    mp.call(this, s, dx, dy);
  };
  const ep = P.endPlay;
  P.endPlay = function (s, cancel) {
    const g = this.g, th = g.touchHeld;
    if (s.kind === 'stick') { th.joy = null; th.joySprint = false; if (th.forward) { th.forward = false; releaseAction(g, 'forward'); } return; }
    ep.call(this, s, cancel);
  };
  // the joystick: Mojang's official joystick_frame.png / joystick_knob.png (ui/touch/), pixelated and at the opacity
  const dr = P.draw;
  P.draw = function (ui) {
    dr.call(this, ui);
    const g = this.g;
    if (!this.on() || g.state !== 'play' || ui.screen) return;
    // 2.4.2: optional compact performance badge for touch players (FPS, plus ping when in a room).
    if (g.settings.touchPerfHud) {
      try {
        const c = ui.ctx, fps = g.fps | 0, n = g.net;
        const ping = n && Number.isFinite(n.ping) ? Math.round(n.ping) : null;
        const txt = fps + ' FPS' + (ping === null ? '' : ' · ' + ping + ' ms');
        const bad = fps < 28 || (ping !== null && ping > 300);
        // 2.4.3: on a fresh phone the badge sat on the minimap - put it just right of the map when the map is on
        let x = 4, y = (this.topInset ? this.topInset() : 0) + 4;
        try {
          if (typeof Minimap !== 'undefined' && Minimap.on && Minimap.on(g) && Minimap.rect) {
            const m = Minimap.rect(ui); if (m) { x = m.x + m.w + 4; y = m.y; }
          }
        } catch (e) { }
        c.fillStyle = 'rgba(0,0,0,0.55)'; c.fillRect(x, y, Font.width(txt) + 8, 12);
        Font.draw(c, txt, x + 4, y + 2, bad ? '#FF8080' : '#E8E8E8');
      } catch (e) { }
    }
    if (!this.L || !this.L.stickHome) return;
    const c = ui.ctx, L = this.L, s = [...this.t.values()].find((q) => q.kind === 'stick'), vis = stickVis(g);
    if (!(s || vis !== 'hide')) return;
    const bx = s ? s.bx : L.stickHome.x, by = s ? s.by : L.stickHome.y, R = L.stickR;
    let dx = 0, dy = 0;
    if (s) { dx = s.x - bx; dy = s.y - by; const l = Math.hypot(dx, dy); if (l > R) { dx *= R / l; dy *= R / l; } }
    // the knob slides half the joystick radius from the centre: its edge just reaches the frame
    const nx = bx + dx * 0.5, ny = by + dy * 0.5;
    c.save(); c.globalAlpha = g.settings.touchOpacity ?? 0.7; c.imageSmoothingEnabled = false;
    const fr = TouchArt.get('joy_frame', false), kb = TouchArt.get('joy_knob', false);
    if (fr) c.drawImage(fr, Math.round(bx - R), Math.round(by - R), 2 * R, 2 * R);
    else { c.fillStyle = 'rgba(200,200,200,0.3)'; c.strokeStyle = 'rgba(40,40,40,0.85)'; c.lineWidth = 1; c.fillRect(Math.round(bx - R), Math.round(by - R), 2 * R, 2 * R); c.strokeRect(Math.round(bx - R) + 0.5, Math.round(by - R) + 0.5, 2 * R - 1, 2 * R - 1); }
    if (kb) c.drawImage(kb, Math.round(nx - R * 0.5), Math.round(ny - R * 0.5), R, R);
    else { c.fillStyle = 'rgba(225,225,225,0.6)'; c.fillRect(Math.round(nx - R * 0.5), Math.round(ny - R * 0.5), R, R); c.strokeRect(Math.round(nx - R * 0.5) + 0.5, Math.round(ny - R * 0.5) + 0.5, R - 1, R - 1); }
    c.restore();
  };
  // the joystick moves analogue (half pushed = slower), like Bedrock's
  const ri = Game.prototype.readInput;
  Game.prototype.readInput = function () {
    const r = ri.call(this), th = this.touchHeld;
    if (th && th.joy) {
      r.fwd = clamp(-th.joy.y, -1, 1); r.strafe = clamp(th.joy.x, -1, 1);
      // (a boat turns at full speed for any sideways push: a thumb a little off straight made it sway - "开船一直晃")
      if (typeof Boat !== 'undefined' && this.player && this.player.vehicle instanceof Boat && Math.abs(r.strafe) < 0.35) r.strafe = 0;
      if (th.joySprint) r.sprint = true;
    }
    return r;
  };
})();

// the pause menu: the touch settings one tap away (they were four deep - players could not find the sensitivity)
// 2.4.3: it was a 64 x 18 button cramped into the bottom-left corner; now a full 98 x 20 button in the menu grid
// (row 4, beside 开本地房间 / 模式 / 房间; or the first free cell next to it), and never overlapping another button.
(() => {
  const pl = PauseScreen.prototype.layout;
  PauseScreen.prototype.layout = function () {
    pl.call(this);
    const g = this.game, u = g.ui;
    if (!touchOn(g)) return;
    const cx = u.w / 2, y = Math.floor((u.h - 166) / 4) + 50;
    const overlap = (a, b) => a.x < b.x + b.w + 2 && b.x < a.x + a.w + 2 && a.y < b.y + b.h + 2 && b.y < a.y + a.h + 2;
    // a full-width row at y+96 (本地房间 / 模式) gives up its right half
    const full = this.widgets.find((w) => w.y === y + 96 && w.w >= 150 && w.x < cx && w.x + w.w > cx);
    if (full) {
      // (two 98-wide keys with the usual 6 gap: cx-102..cx-4 and cx+4..cx+102, same width as a normal row)
      full.x = cx - 102; full.w = 98;
      this.widgets.push({ x: cx + 4, y: y + 96, w: 98, h: 20, label: '触控设置', tip: ['按钮大小、透明度、灵敏度、操作模式'], onClick: () => g.ui.open(new OptionsListScreen(g, this, '触控设置', 'touch')) });
      return;
    }
    const cands = [{ x: cx + 4, y: y + 96, w: 98, h: 20 }, { x: cx - 102, y: y + 96, w: 98, h: 20 }, { x: cx + 4, y: y + 120, w: 98, h: 20 }, { x: cx - 102, y: y + 120, w: 98, h: 20 }, { x: cx - 102, y: y + 144, w: 98, h: 20 }];
    const free = cands.find((c) => !this.widgets.some((w) => overlap(c, w)));
    if (free) this.widgets.push({ ...free, label: '触控设置', tip: ['按钮大小、透明度、灵敏度、操作模式'], onClick: () => g.ui.open(new OptionsListScreen(g, this, '触控设置', 'touch')) });
  };
})();

// ---- vibration: a block broken, being hurt ----
const buzz = (g, ms) => { if (touchOn(g) && g.settings.vibrate !== false && navigator.vibrate) try { navigator.vibrate(ms); } catch (e) { } };
(() => {
  const bb = Game.prototype.breakBlock;
  Game.prototype.breakBlock = function (x, y, z, natural, silent) { const r = bb.call(this, x, y, z, natural, silent); if (!natural && !silent) buzz(this, 15); return r; };
  const h = Player.prototype.hurt;
  Player.prototype.hurt = function (a, src) { const r = h.call(this, a, src); if (r) buzz(this.game, 40); return r; };
})();

// ---- quick chat: a phrase or an emoticon in one tap (typing on a phone is slow) ----
const QUICK_PHRASES = ['过来！', '救命！', '这里有钻石', '跟我来', '等等我', '谢谢！', '好的', '天黑了，回家', '小心苦力怕！', '我去挖矿', '我饿了', '晚安'];
const QUICK_EMOTES = ['(^_^)', '(T_T)', '(o_O)', '(>_<)', '(*^▽^*)', '(╯°□°)╯', '♥', '233'];
class QuickChatScreen extends MenuScreen {
  constructor(game) { super(game, '快捷聊天'); this.pauses = false; this.bgDim = 0.3; this.blurBg = false; this.titleY = 10; }
  layout() {
    const u = this.game.ui, cx = u.w / 2, cols = 3, w = Math.min(110, Math.floor((u.w - 24) / cols) - 4);
    this.widgets = [];
    QUICK_PHRASES.forEach((t, i) => this.widgets.push({ x: cx - (cols * (w + 4)) / 2 + (i % cols) * (w + 4), y: 24 + Math.floor(i / cols) * 24, w, h: 20, label: t, onClick: () => this.send(t) }));
    const ew = 46, n = QUICK_EMOTES.length, y = 24 + Math.ceil(QUICK_PHRASES.length / cols) * 24 + 6;
    QUICK_EMOTES.forEach((t, i) => this.widgets.push({ x: cx - (Math.min(n, 6) * (ew + 4)) / 2 + (i % 6) * (ew + 4), y: y + Math.floor(i / 6) * 24, w: ew, h: 20, label: t, onClick: () => this.send(t) }));
    this.widgets.push({ x: cx - 60, y: u.h - 28, w: 120, h: 20, label: '关闭', onClick: () => this.game.ui.close() });
  }
  send(t) {
    const g = this.game;
    if (g.net) g.net.chat(t); else g.ui.message('<' + ((typeof Account !== 'undefined' && Account.name) || g.settings.netName || '我') + '> ' + t);
    g.ui.close();
  }
  onEsc() { this.game.ui.close(); }
}

// ---- 编辑按钮布局: drag the controls where the thumbs want them ----
// a control touched is chosen: its size goes 50%-400% with - / +; 重置布局 puts every place and size back, 保存布局
// keeps them (done: what comes next - the first-start setup goes on from here), 不保存返回 puts back what was before
class TouchLayoutScreen extends MenuScreen {
  constructor(game, parent, done) {
    super(game, null); this.parent = parent; this.done = done || null; this.blurBg = false; this.bgDim = 0.35; this.pauses = false; this.drag = null; this.touchDrag = true; this.sel = null;
    const s = game.settings; this.was = { layout: JSON.stringify(s.touchLayout || {}), scale: JSON.stringify(s.touchScale || {}) };
  }
  scaleOf(id) { return (this.game.settings.touchScale || {})[id] || 1; }
  setScale(id, k) {
    const s = this.game.settings;
    s.touchScale = Object.assign({}, s.touchScale || {}, { [id]: Math.round(clamp(k, 0.5, 4) * 100) / 100 });
  }
  save() { this.game.saveSettings(); if (this.done) { const d = this.done; this.done = null; d(); } else this.game.ui.open(this.parent); }
  discard() { const s = this.game.settings; s.touchLayout = JSON.parse(this.was.layout); s.touchScale = JSON.parse(this.was.scale); this.game.saveSettings(); this.game.ui.open(this.parent); }
  // only the controls that exist in the current Bedrock mode are editable
  ids() { return ['stick', 'dpad', 'sneak', 'jump', 'attack', 'use', 'sprint', 'ai', 'inv', 'pause', 'view', 'report', 'chat', 'emote']; }
  rects() {
    const tc = this.game.ui.touch, out = {}, L = tc.layout();
    for (const id of this.ids()) {
      if (id === 'stick') { if (L.stickHome) out.stick = { x: L.stickHome.x - L.stickR, y: L.stickHome.y - L.stickR, w: 2 * L.stickR, h: 2 * L.stickR }; }
      else if (L[id]) out[id] = L[id];
    }
    return out;
  }
  layout() {
    // The toolbar sits at the BOTTOM, never over the game's own keys: at the top it covered the menu / fold / report
    // keys, which then could not be seen, picked or dragged (players' feedback). Every row is placed on the first
    // free line found going up from the bottom edge, so it stays clear of every control on the screen (and of the
    // hotbar under it), whatever their place and size are.
    const u = this.game.ui, cx = u.w / 2, g = this.game, tc = u.touch, R = this.rects(), L = tc.L || {};
    const blocked = [...Object.values(R), L.hotbar].filter((b) => b && b.w > 0 && b.h > 0);
    const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const H = 18, gap = 4;
    // a row of n buttons (each w wide) centred on the screen, at the first y <= y0 where none of them touches a control
    const row = (n, w, y0) => {
      const total = n * w + (n - 1) * gap, x0 = Math.round(cx - total / 2);
      for (let y = Math.min(y0, u.h - H - 2); y >= 2; y -= 2) {
        let ok = true;
        for (let i = 0; i < n && ok; i++) ok = !blocked.some((b) => hit({ x: x0 + i * (w + gap), y, w, h: H }, b));
        if (ok) return { x: x0, y, w, step: w + gap };
      }
      return { x: x0, y: Math.max(2, Math.min(y0, u.h - H - 2)), w, step: w + gap };
    };
    const n = this.done ? 2 : 3, bw = Math.max(40, Math.min(100, Math.floor((u.w - 12) / 3) - gap));
    const bar = row(n, bw, u.h - 24);
    this.widgets = [
      { x: bar.x, y: bar.y, w: bar.w, h: H, label: '重置布局', tip: ['所有按钮回到默认的位置和大小'], onClick: () => { g.settings.touchLayout = {}; g.settings.touchScale = {}; this.layout(); } },
      { x: bar.x + bar.step, y: bar.y, w: bar.w, h: H, label: '保存布局', gold: true, onClick: () => this.save() },
    ];
    if (!this.done) this.widgets.push({ x: bar.x + 2 * bar.step, y: bar.y, w: bar.w, h: H, label: '不保存返回', onClick: () => this.discard() });
    // the chosen control's size: the row above the toolbar
    let top = bar.y;
    if (this.sel) {
      const id = this.sel, y = bar.y - 22;
      const sizes = [{ w: 30, label: '－', enabled: this.scaleOf(id) > 0.5, onClick: () => { this.setScale(id, this.scaleOf(id) - 0.1); this.layout(); } },
        { w: 120, label: () => '大小：' + Math.round(this.scaleOf(this.sel) * 100) + '%', enabled: false },
        { w: 30, label: '＋', enabled: this.scaleOf(id) < 4, onClick: () => { this.setScale(id, this.scaleOf(id) + 0.1); this.layout(); } }];
      const sw = (n2, w2, y2) => { // (the same search, for a row of three buttons of unlike widths)
        const total = w2.reduce((a, b) => a + b, 0) + 2 * gap, x0 = Math.round(cx - total / 2);
        for (let yy = Math.min(y2, u.h - H - 2); yy >= 2; yy -= 2) {
          let ok = true, x = x0;
          for (const b of sizes) { if (blocked.some((o) => hit({ x, y: yy, w: b.w, h: H }, o))) { ok = false; break; } x += b.w + gap; }
          if (ok) return { x: x0, y: yy };
        }
        return { x: x0, y: Math.max(2, y2) };
      };
      const sr = sw(3, sizes.map((b) => b.w), y);
      let x = sr.x;
      for (const b of sizes) { this.widgets.push({ x, y: sr.y, w: b.w, h: H, label: b.label, enabled: b.enabled, onClick: b.onClick }); x += b.w + gap; }
      top = sr.y;
    }
    // the hint: above the size row or the toolbar, at the first free line going up
    const tipW = Font.width(this.sel ? '拖动按钮换位置；用 － ＋ 调这个按钮的大小' : '拖动按钮到顺手的位置；点一个按钮可以调它的大小') + 6;
    this.hintY = Math.max(2, top - 13);
    for (let y = this.hintY; y >= 2; y -= 2) if (!blocked.some((b) => hit({ x: Math.round(cx - tipW / 2), y: y - 2, w: tipW, h: 12 }, b))) { this.hintY = y; break; }
    this.hintX = Math.round(cx - tipW / 2);
    this.hintW = tipW;
  }
  mouseDown(ui, mx, my, b) {
    for (const w of this.widgets) if (ui.hit(w, mx, my)) return super.mouseDown(ui, mx, my, b);
    const R = this.rects();
    for (const id in R) { const r = R[id]; if (mx >= r.x && mx < r.x + r.w && my >= r.y && my < r.y + r.h) { const s = this.game.settings, o = (s.touchLayout || {})[id] || [0, 0]; this.drag = { id, mx, my, o: [...o] }; if (this.sel !== id) { this.sel = id; this.layout(); } return; } }
  }
  mouseMove(ui, mx, my) {
    if (!this.drag || !ui.mouse.down) return;
    const s = this.game.settings, d = this.drag;
    s.touchLayout = Object.assign({}, s.touchLayout || {}, { [d.id]: [Math.round(d.o[0] + mx - d.mx), Math.round(d.o[1] + my - d.my)] });
  }
  mouseUp() { if (this.drag) this.drag = null; }
  drawExtra(ui) {
    const c = ui.ctx, R = this.rects(), names = { stick: '摇杆', dpad: '方向键', sneak: '潜行/下降', jump: '跳跃/上升', attack: '攻击', use: '交互', sprint: '疾跑', ai: 'AI 伙伴', inv: '背包', pause: '菜单', view: '视角', report: '反馈', chat: '聊天', emote: '快捷聊天' };
    // (every box gets a dark 1px outline and a translucent backing: readable over snow, sky or a bright wall)
    const tip = this.sel ? '拖动按钮换位置；用 － ＋ 调这个按钮的大小' : '拖动按钮到顺手的位置；点一个按钮可以调它的大小', hy = this.hintY ?? (ui.h - 40);
    c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(this.hintX ?? Math.round(ui.w / 2 - Font.width(tip) / 2 - 3), hy - 2, this.hintW ?? (Font.width(tip) + 6), 12);
    Font.center(c, tip, ui.w / 2, hy, '#FFFFFF');
    for (const w of this.widgets) { c.fillStyle = 'rgba(0,0,0,0.5)'; c.fillRect(w.x - 1, w.y - 1, w.w + 2, w.h + 2); c.lineWidth = 1; c.strokeStyle = '#000000'; c.strokeRect(w.x - 1.5, w.y - 1.5, w.w + 3, w.h + 3); }
    for (const id in R) {
      const r = R[id];
      c.fillStyle = 'rgba(0,0,0,0.3)'; c.fillRect(r.x, r.y, r.w, r.h);
      c.fillStyle = this.drag && this.drag.id === id ? 'rgba(255,210,74,0.5)' : this.sel === id ? 'rgba(255,210,74,0.3)' : 'rgba(255,255,255,0.25)'; c.fillRect(r.x, r.y, r.w, r.h);
      c.strokeStyle = '#000000'; c.strokeRect(r.x - 0.5, r.y - 0.5, r.w + 1, r.h + 1);
      c.strokeStyle = '#FFD24A'; c.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1);
      // 2.4.2: keep a long label (潜行/下降, 跳跃/上升…) from spilling off the screen edge
      const label = names[id], tw = Font.width(label), lx = clamp(r.x + r.w / 2, tw / 2 + 2, ui.w - tw / 2 - 2);
      Font.center(c, label, lx, r.y + r.h / 2 - 4, '#FFFFFF');
    }
  }
  onEsc() { if (this.done) this.save(); else this.discard(); }
}

// ---- the frame-rate choice (触控设置, the first-run quality screen: onboard.js) ----
// A phone or tablet with a 90/120 Hz screen (FramePacer.auto60): 自动 (0, the default: 60) -> 90 -> 120 (what the screen
// has) -> 跟随屏幕 (-1) -> 无限制 (-2) - the user, 11-03: 60 unless the player wants more. A 60 there before (an older
// version, the heat fallback) reads as 60 and goes on to 90. Anything else (a 60 Hz screen, a touchscreen PC): 60 ... ->
// the screen's rate (0) -> 无限制 (-2), as before
const FpsChoice = {
  list(g) {
    const P = g.pacer, up = [90, 120].filter((r) => r <= (P ? P.hz : 60) + 5);
    return P && P.auto60 ? [0, ...up, -1, -2] : [60, ...up, 0, -2];
  },
  label(g, v) {
    const P = g.pacer, hz = P ? P.hz : 60;
    return v === -2 ? '无限制' : v > 0 ? v + ' 帧' : v === -1 || !(P && P.auto60) ? '跟随屏幕（' + hz + ' 帧）' : '自动（60 帧）';
  },
  next(g) {
    const s = g.settings, L = this.list(g), v = s.maxFps > 0 || s.maxFps === -1 || s.maxFps === -2 ? s.maxFps : 0;
    s.maxFps = L[(L.indexOf(v === 60 && L[0] === 0 ? 0 : v) + 1) % L.length];
  },
};

// ---- the touch options: Bedrock control mode, joystick, vibration, layout, frame rate, turning the screen ----
function setTouchMode(g, m) {
  const s = g.settings;
  // Four Bedrock modes: the split-control mode is stored as D-pad mode + the split flag (touchEffectiveMode).
  if (m === 'dpadAim') { s.touchMode = 'dpadTap'; s.touchSplit = true; }
  else { s.touchMode = m; s.touchSplit = false; }
  s.touchStick = m === 'joystickTap' || m === 'joystickAim';
  const tc = g.ui.touch;
  if (tc) tc.reset();
  g.touchPick = null; g.mouseBtn[0] = g.mouseBtn[2] = false; g.mouseClicked0 = false; g.useClicked = false;
  g.applySettings(); g.saveSettings();
}
function wrapTouchText(str, maxW) {
  // 2.4.2: Chinese punctuation must not start a new line (the mode description put “，” at the start of line 2).
  const noStart = '，。、；：！？）】》」』”’…', noEnd = '（【《「『“‘';
  const out = []; let line = '';
  for (const ch of String(str)) {
    if (ch === '\n') { out.push(line); line = ''; continue; }
    if (line && Font.width(line + ch) > maxW && !noStart.includes(ch) && !noEnd.includes(line[line.length - 1])) { out.push(line); line = ch; }
    else line += ch;
  }
  if (line) out.push(line);
  return out;
}
// Bedrock's Control Mode screen: the four touch modes, applied immediately (also while in a world)
class TouchModeScreen extends MenuScreen {
  constructor(game, parent) {
    super(game, '操作模式');
    this.parent = parent; this.pauses = game.state === 'play'; this.blurBg = true; this.bgDim = 0.5; this.titleY = 12;
  }
  pick(m) { setTouchMode(this.game, m); this.layout(); }
  layout() {
    const u = this.game.ui, g = this.game, cx = u.w / 2;
    const w = Math.min(310, Math.max(220, u.w - 24)), x = cx - w / 2;
    const eff = touchEffectiveMode(g);
    let y = 28; const list = [];
    for (const m of ['joystickTap', 'dpadTap', 'joystickAim', 'dpadAim']) {
      list.push({ x, y, w, h: 21, label: (eff === m ? '当前：' : '') + TOUCH_MODE_NAMES[m], gold: eff === m,
        onClick: () => this.pick(m) });
      y += 24;
    }
    y += 4;
    const desc = TOUCH_MODE_DESC[eff] || '';
    this.descLines = wrapTouchText(desc, w - 8);
    for (const ln of this.descLines) { list.push({ x: cx, y, w: 1, h: 10, text: true, text: ln, color: '#B8B8B8' }); y += 11; }
    y += 4;
    list.push({ x, y, w, h: 20, label: '完成', gold: true, onClick: () => this.back() });
    this.widgets = list;
  }
  back() { this.game.saveSettings(); this.game.ui.open(this.parent); }
  onEsc() { this.back(); }
}

(() => {
  const opts = OptionsListScreen.prototype.options;
  OptionsListScreen.prototype.options = function () {
    const list = opts.call(this);
    if (this.page !== 'touch') return list;
    const s = this.game.settings, g = this.game;
    const bt = (label, fn, extra) => ({ label, onClick: () => { fn(); g.applySettings(); g.saveSettings(); }, ...extra });
    const base = touchModeOf(g), eff = touchEffectiveMode(g);
    const modeBtn = Object.assign(bt(() => '操作模式：' + TOUCH_MODE_NAMES[eff], () => g.ui.open(new TouchModeScreen(g, this)),
      { tip: ['切换成 Minecraft 手机版（基岩版）的四种操作方式', '选中后立刻生效'] }), { glowBlue: true });
    const stick = base !== 'dpadTap' ? [Object.assign(bt(() => '摇杆可见性：' + { fixed: '固定（可见摇杆）', show: '可见', hide: '隐藏' }[s.touchStickVis || 'fixed'], () => {
      const o = ['fixed', 'show', 'hide']; s.touchStickVis = o[(o.indexOf(s.touchStickVis || 'fixed') + 1) % o.length];
    }), { tip: ['固定：摇杆一直显示在原位，中心不动（基岩版默认的可见摇杆）', '可见：摇杆闲置时显示在原位，按下后以手指位置为中心', '隐藏：闲置时不显示，按在左半屏时在手指处出现'] })] : [];
    // 2.4.3: everyday choices first - operation mode, joystick visibility, button size/opacity/sensitivity, sprint
    // key and the layout editor; display extras (vibration, fps, rotate, perf badge) stay at the bottom of the list.
    const editBtn = Object.assign(bt('编辑按钮布局…', () => g.ui.open(new TouchLayoutScreen(g, this))), { glowBlue: true });
    return [
      modeBtn, ...stick,
      ...list,
      editBtn,
      bt(() => '震动：' + (s.vibrate === false ? '关' : '开'), () => { s.vibrate = s.vibrate === false; }),
      Object.assign(bt(() => '帧率上限：' + FpsChoice.label(g, s.maxFps), () => FpsChoice.next(g)),
        { tip: ['越高越流畅，但更耗电、手机更热', '自动：90 / 120 Hz 的屏幕上是 60 帧', '无限制：强制解除自动 60 帧，仍受屏幕刷新率 / 垂直同步限制', '手机热到跟不上时会自动降回 60 帧（选“无限制”时不降）'] }),
      bt(() => '竖着拿手机时旋转画面：' + (s.rotatePortrait === false ? '关' : '开'), () => { s.rotatePortrait = s.rotatePortrait === false; Stage.update(); }),
      Object.assign(bt(() => '性能角标：' + (s.touchPerfHud ? '开' : '关'), () => { s.touchPerfHud = !s.touchPerfHud; }),
        { tip: ['在游戏画面显示当前 FPS（小地图开启时在地图右侧）', '联机时同时显示延迟（毫秒），卡顿时一眼能看到'] }),
    ];
  };
})();

// ---- a phone that cannot keep a frame rate above 60 (heat): back to 60, once ----
// (the limit in effect - FramePacer.playLimit, 0 = the screen's rate; the time between two checks counts only while
// this applies: 'last' stayed behind on the other paths and a pause menu of minutes came back as minutes of "too slow".
// Not under a pausing screen or the inactivity limit, nor for 2.5 s after - g.fps counts whole seconds)
(() => {
  let low = 0, last = performance.now();
  setInterval(() => {
    const g = typeof game !== 'undefined' && game, P = g && g.pacer, now = performance.now(), dt = now - last; last = now;
    const lim = P ? P.playLimit || P.hz : 0;
    if (!P || g.state !== 'play' || !touchOn(g) || lim <= 65 || g.settings.maxFps === -2) { low = 0; return; }
    if (document.hidden || now - P.cappedT < 2500 || !g.fps) return;
    if (g.fps < lim * 0.7) low += dt; else low = Math.max(0, low - dt / 2);
    if (low > 30000) { g.settings.maxFps = P.auto60 ? 0 : 60; g.saveSettings(); g.ui.message('手机有点热，帧率上限降到 60 帧（触控设置里可以改回来）', '#FFAA00'); low = 0; }
  }, 2000);
})();

addEventListener('load', () => Stage.init());
