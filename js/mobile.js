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
    for (const id of ['gl', 'ui', 'textinput']) { const c = document.getElementById(id); if (c) el.appendChild(c); }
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
// (no pixel icons any more: touch.js draws its icons as vectors; there are no attack / use buttons either)
// the D-pad's buttons: [row, column] in its 3 x 3
const DPAD_RC = { ul: [0, 0], up: [0, 1], ur: [0, 2], left: [1, 0], sneak: [1, 1], right: [1, 2], down: [2, 1] };
// the fly-down button follows jump unless given a place or a size of its own (an offset saved before the editor marked
// it as the player's own - touchDescOwn - is the copy of jump's older versions made, stale once jump moved)
const touchDescFollows = (st) => {
  const d = (st.touchLayout || {}).descend, k = (st.touchScale || {}).descend;
  return !(k && k !== 1) && (!d || !st.touchDescOwn);
};
(() => {
  const P = TouchControls.prototype;
  const stickOn = (g) => g.settings.touchStick !== false;
  // the NetEase stick: hidden while nobody touches it - the left half of the screen is the movement zone and the
  // centre is where the thumb lands. 摇杆可见性 (the setting): 隐藏 (the default) / 可见 / 固定
  const stickVis = (g) => g.settings.touchStickVis || 'hide';
  const stickFixed = (g) => stickVis(g) === 'fixed';
  // inside Bilibili the container's capsule (分享 / ✕) floats over the top right corner whatever the safe area says: it
  // covered 聊天 and 暂停 (a new player's screenshot, 11-13), and buttons moved under it in 触控设置 could not be dragged
  // back - the touches went to the capsule. Its box in interface pixels: CSS 100 x 48 (the capsule ~87 x 32 with its
  // margins); none outside Bilibili or while the page is turned by CSS (the turned stage is all safe - UI.safe)
  const toyCapsule = (ui) => { if (!Stage.inToy || Stage.rot) return null; const k = ui.dpr / ui.scale; return { w: Math.ceil(100 * k), h: Math.ceil(48 * k) }; };
  const lay = P.layout;
  P.layout = function () {
    const L = lay.call(this), g = this.g, { W, H } = this.metrics(), { B, gp } = L, st = g.settings;
    L.W = W; L.H = H;
    if (stickOn(g)) {
      // the stick replaces the D-pad: the left part of the screen is the movement zone
      L.cells = {}; L.dpad = null; L.x0 = L.y0 = -1e4; // (no D-pad cells left to hit)
      L.stickR = Math.round(B * 1.2);
      L.stickHome = { x: Math.round(W * 0.21), y: Math.round(H * 0.62) };
      L.stickZone = { x: 0, y: Math.round(H * 0.14), w: Math.round(W * 0.45), h: H - Math.round(H * 0.14) };
      // the stick mode's own sneak key: the down triangle at the left, below the middle (same default as touch.js:
      // 7% x 14% of the screen, roughly square - the old 5.5% x 12% was too small on a phone)
      L.stickSneak = { x: Math.round(W * 0.18), y: Math.round(H * 0.68), w: Math.round(W * 0.07), h: Math.round(H * 0.14) };
    }
    // kept clear of the safe area (the Toy capsule top right, a notch, the home bar)
    const sf = this.ui.safe();
    for (const id of ['pause', 'view', 'report', 'chat', 'emote', 'stickSneak']) if (L[id]) { L[id].x += sf.l; L[id].y += sf.t; }
    for (const id of ['jump', 'sneak', 'moveMode']) if (L[id]) { L[id].x -= sf.r; L[id].y -= sf.b; }
    if (L.stickHome) { L.stickHome.x += sf.l; L.stickZone.x += sf.l; }
    if (L.hotbar) { L.hotbar.y -= sf.b; L.inv.y -= sf.b; }
    // (the top row starts left of the capsule)
    const cap = toyCapsule(this.ui);
    if (cap && sf.t < cap.h) { const dx = Math.max(0, cap.w - sf.r - 4); for (const id of ['pause', 'view', 'report']) if (L[id] && L[id].y < cap.h) L[id].x = Math.max(0, L[id].x - dx); }
    // the player's own arrangement (the layout editor): offsets per control
    const off = st.touchLayout || {};
    const dp0 = L.dpad && L.x0 > -1e3 ? { x: L.dpad.x, y: L.dpad.y } : null;
    if (L.descend) L.descBase = { ...L.descend }; // (where it is before the player's offset: the editor's starting point)
    for (const id in off) { const r = L[id], o = off[id]; if (r && o && r.x !== undefined) { r.x = clamp(r.x + o[0], 0, W - r.w); r.y = clamp(r.y + o[1], 0, H - r.h); } }
    if (dp0 && (L.dpad.x !== dp0.x || L.dpad.y !== dp0.y)) { // (the D-pad moved: its cells and corner with it)
      const dx = L.dpad.x - dp0.x, dy = L.dpad.y - dp0.y; L.x0 += dx; L.y0 += dy;
      for (const k in L.cells) { L.cells[k].x += dx; L.cells[k].y += dy; }
    }
    if (off.stick && L.stickHome) { L.stickHome = { x: clamp(L.stickHome.x + off.stick[0], L.stickR, W - L.stickR), y: clamp(L.stickHome.y + off.stick[1], L.stickR, H - L.stickR) }; }
    // each control's own size (the layout editor: 50%-400%, the user 2026-11-01), grown about its centre
    const sc = st.touchScale || {};
    for (const id in sc) {
      const k = clamp(+sc[id] || 1, 0.5, 4); if (k === 1) continue;
      if (id === 'stick') { if (L.stickHome) { L.stickR = Math.round(L.stickR * k); L.stickHome = { x: clamp(L.stickHome.x, L.stickR, W - L.stickR), y: clamp(L.stickHome.y, L.stickR, H - L.stickR) }; } continue; }
      const r = L[id]; if (!r || r.x === undefined) continue;
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      r.w = Math.min(W, Math.round(r.w * k)); r.h = Math.min(H, Math.round(r.h * k));
      r.x = clamp(Math.round(cx - r.w / 2), 0, W - r.w); r.y = clamp(Math.round(cy - r.h / 2), 0, H - r.h);
    }
    // the D-pad resized: its buttons and where they answer with it (only the frame grew - the buttons stayed as they were)
    if (L.dpad && L.x0 > -1e3 && (+sc.dpad || 1) !== 1) {
      const d = L.dpad, b = Math.min(d.w, d.h) / 3, q = Math.max(1, Math.round(gp * b / B));
      L.x0 = d.x; L.y0 = d.y; L.dB = b;
      for (const k in L.cells) { const [r, c] = DPAD_RC[k]; L.cells[k] = { x: d.x + c * b + q, y: d.y + r * b + q, w: b - 2 * q, h: b - 2 * q }; }
    }
    // the lower key (sneak / fly down) sits under the upper one and goes with it, moved or resized, unless the player
    // placed or sized it
    if (L.descend && touchDescFollows(st)) {
      const j = L.jump, d = L.descend, w = d.w, h = d.h, gapY = Math.max(gp, Math.round(H * 0.21));
      const others = ['jump', 'moveMode', 'hotbar', 'inv'].map((k) => L[k]).filter(Boolean);
      const hit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      const fits = (r, all) => r.x >= 0 && r.y >= 0 && r.x + w <= W && r.y + h <= H - sf.b && !(all ? others : [j]).some((o) => hit(o, { ...r, w, h }));
      const spots = [{ x: j.x, y: j.y + j.h + gapY }, { x: j.x - gp - w, y: j.y + j.h - h }, { x: j.x - gp - w, y: j.y }];
      const at = spots.find((r) => fits(r, true)) || spots.find((r) => fits(r, false));
      if (at) { d.x = at.x; d.y = at.y; } else { d.x = clamp(j.x, 0, W - w); d.y = clamp(j.y + j.h + gapY, 0, H - h); }
    }
    // a joystick moved or resized: where a thumb starts it goes with it (it stayed the bottom left - the stick drawn
    // somewhere else answered nothing, the player could not walk: players' feedback 2026-11-01)
    if (L.stickHome && ((off.stick && (off.stick[0] || off.stick[1])) || (sc.stick && sc.stick !== 1))) {
      const R2 = L.stickR * 2, x0 = Math.max(0, L.stickHome.x - R2), y0 = Math.max(0, L.stickHome.y - R2);
      L.stickZone = { x: x0, y: y0, w: Math.min(W, L.stickHome.x + R2) - x0, h: Math.min(H, L.stickHome.y + R2) - y0 };
    }
    // (a button the player moved or sized under the capsule: down below it, where a finger reaches it again)
    if (cap) for (const id of ['pause', 'view', 'report', 'chat', 'emote', 'stickSneak', 'jump', 'sneak', 'moveMode', 'inv']) {
      const r = L[id]; if (r && r.x + r.w > W - cap.w && r.y < cap.h) r.y = Math.max(0, Math.min(H - r.h, cap.h + 2));
    }
    return L;
  };
  // (what the HUD puts at the top - status effects, the ping bars - below the capsule too)
  const ti = P.topInset;
  P.topInset = function () { const t = ti.call(this), cap = t ? toyCapsule(this.ui) : null; return cap ? Math.max(t, cap.h + 2) : t; };
  // a screen's close button: kept clear of the safe area; inside Bilibili top left, as the container's capsule
  // (… and ✕) floats over the top right corner whatever the safe area says
  const cr = P.closeRect;
  P.closeRect = function () {
    const r = cr.call(this); if (!r) return r;
    const sf = this.ui.safe();
    if (Stage.inToy) {
      r.x = 4 + sf.l; r.y = 4 + sf.t;
      if (typeof Minimap !== 'undefined' && Minimap.on(this.g)) { const m = Minimap.rect(this.ui); r.x = m.x + m.w + 4; } // (beside the minimap)
    } else { r.x -= sf.r; r.y += sf.t; }
    return r;
  };
  const sp = P.startPlay;
  P.startPlay = function (s) {
    const g = this.g, th = g.touchHeld, L = this.layout(), x = s.x, y = s.y;
    if (stickOn(g)) {
      // the stick mode's own sneak key (the down triangle at the left)
      if (L.stickSneak && this.hitL(L.stickSneak, x, y, 1)) { s.kind = 'none'; th.sneak = !th.sneak; return; }
      for (const id of ['pause', 'view', 'report', 'chat', 'emote', 'moveMode', 'inv']) if (this.hitL(L[id], x, y, 1)) return sp.call(this, s);
      if (L.hotbar && this.hitL(L.hotbar, x, y, 0)) return sp.call(this, s);
      if (this.hitL(L.jump, x, y) || this.hitL(L.sneak, x, y)) return sp.call(this, s);
      const z = L.stickZone;
      if (x >= z.x && x < z.x + z.w && y >= z.y && y < z.y + z.h && ![...this.t.values()].some((o) => o !== s && o.kind === 'stick')) {
        // the stick's centre where the thumb lands (kept whole on the screen)
        s.kind = 'stick';
        if (stickFixed(g)) { s.bx = L.stickHome.x; s.by = L.stickHome.y; } else { s.bx = clamp(x, L.stickR, L.W - L.stickR); s.by = clamp(y, L.stickR, L.H - L.stickR); }
        this.stick(s); return;
      }
    }
    sp.call(this, s);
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
    th.joySprint = false; // (sprinting is the movement-mode key's job)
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
  // the stick while a thumb is on it (or always, if the player chose 可见 / 固定): a rounded square, see-through light
  // grey, 1px dark outline, and a smaller lighter square knob. Made once a size, then copied.
  const discs = new Map();
  const pixDisc = (R, kind) => {
    const key = kind + R; if (discs.has(key)) return discs.get(key);
    const cv = document.createElement('canvas'); cv.width = cv.height = 2 * R;
    const x = cv.getContext('2d'), base = kind === 'base';
    const rad = Math.max(1, Math.min(3, Math.round(R * 0.12)));
    x.beginPath();
    x.moveTo(rad + 0.5, 0.5); x.arcTo(2 * R - 0.5, 0.5, 2 * R - 0.5, 2 * R - 0.5, rad); x.arcTo(2 * R - 0.5, 2 * R - 0.5, 0.5, 2 * R - 0.5, rad);
    x.arcTo(0.5, 2 * R - 0.5, 0.5, 0.5, rad); x.arcTo(0.5, 0.5, 2 * R - 0.5, 0.5, rad); x.closePath();
    x.fillStyle = base ? 'rgba(200,200,200,0.28)' : 'rgba(225,225,225,0.6)';
    x.fill();
    x.strokeStyle = 'rgba(60,60,60,0.8)'; x.lineWidth = 1; x.stroke();
    discs.set(key, cv); return cv;
  };
// drawing: the stick (only while a thumb is on it, unless the player chose 可见 / 固定) and its sneak triangle
  const dr = P.draw;
  P.draw = function (ui) {
    dr.call(this, ui);
    const g = this.g;
    if (!this.on() || g.state !== 'play' || ui.screen || !this.L) return;
    const c = ui.ctx, L = this.L, th = g.touchHeld;
    c.save(); c.globalAlpha = g.settings.touchOpacity ?? 0.7;
    if (L.stickHome) {
      const s = [...this.t.values()].find((q) => q.kind === 'stick'), vis = stickVis(g);
      if (s || vis !== 'hide') {
        const bx = s ? s.bx : L.stickHome.x, by = s ? s.by : L.stickHome.y, R = L.stickR;
        const kx = s ? bx + clamp(s.x - bx, -R, R) : bx, ky = s ? by + clamp(s.y - by, -R, R) : by, kl = Math.hypot(kx - bx, ky - by), kk = kl > R ? R / kl : 1;
        const nx = bx + (kx - bx) * kk, ny = by + (ky - by) * kk, sm = c.imageSmoothingEnabled;
        c.imageSmoothingEnabled = true;
        const B = pixDisc(R, 'base'), K = pixDisc(Math.max(3, Math.round(R * 0.5)), 'knob');
        c.drawImage(B, Math.round(bx - R), Math.round(by - R));
        c.drawImage(K, Math.round(nx - K.width / 2), Math.round(ny - K.height / 2));
        c.imageSmoothingEnabled = sm;
      }
      if (L.stickSneak) this.btn(c, L.stickSneak, 'sneak', !!th.sneak || th.moveMode === 'sneak');
    }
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
    }
    // the movement-mode key: walk / sprint / sneak, locked until it is pressed again
    if (th && th.moveMode === 'sprint') r.sprint = true;
    if (th && th.moveMode === 'sneak') r.sneak = true;
    return r;
  };
})();

// the pause menu: the touch settings one tap away (they were four deep - players could not find the sensitivity)
(() => {
  const pl = PauseScreen.prototype.layout;
  PauseScreen.prototype.layout = function () {
    pl.call(this);
    const g = this.game, u = g.ui;
    if (touchOn(g)) this.widgets.push({ x: 4, y: u.h - 22, w: 64, h: 18, label: '触控设置', onClick: () => g.ui.open(new OptionsListScreen(g, this, '触控设置', 'touch')) });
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
    const s = game.settings; this.was = { layout: JSON.stringify(s.touchLayout || {}), scale: JSON.stringify(s.touchScale || {}), descOwn: s.touchDescOwn };
  }
  scaleOf(id) { return (this.game.settings.touchScale || {})[id] || 1; }
  setScale(id, k) {
    const s = this.game.settings;
    if (id === 'descend') { if (touchDescFollows(s)) s.touchLayout = Object.assign({}, s.touchLayout || {}, { descend: this.descOffset() }); s.touchDescOwn = true; } // (stays where it is)
    s.touchScale = Object.assign({}, s.touchScale || {}, { [id]: Math.round(clamp(k, 0.5, 4) * 100) / 100 });
  }
  // the fly-down button's place now as an offset of its own (while it follows jump its offset says nothing)
  descOffset() {
    const L = this.game.ui.touch.L, r = L && L.descend, b = L && L.descBase;
    return r && b ? [Math.round(r.x + r.w / 2 - b.x - b.w / 2), Math.round(r.y + r.h / 2 - b.y - b.h / 2)] : [0, 0];
  }
  save() { this.game.saveSettings(); if (this.done) { const d = this.done; this.done = null; d(); } else this.game.ui.open(this.parent); }
  discard() { const s = this.game.settings; s.touchLayout = JSON.parse(this.was.layout); s.touchScale = JSON.parse(this.was.scale); s.touchDescOwn = this.was.descOwn; this.game.saveSettings(); this.game.ui.open(this.parent); }
  ids() { return ['stick', 'dpad', 'stickSneak', 'sneak', 'jump', 'descend', 'moveMode', 'inv', 'pause', 'view', 'report', 'chat', 'emote', 'ai']; }
  rects() {
    // (editAll: fly-down, interact and the stick's sneak too, which the game only shows now and then - touch.js layout)
    const tc = this.game.ui.touch, out = {};
    let L;
    tc.editAll = true;
    try { L = tc.layout(); } finally { tc.editAll = false; }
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
    for (const id in R) { const r = R[id]; if (mx >= r.x && mx < r.x + r.w && my >= r.y && my < r.y + r.h) { const s = this.game.settings, o = id === 'descend' && touchDescFollows(s) ? this.descOffset() : (s.touchLayout || {})[id] || [0, 0]; this.drag = { id, mx, my, o: [...o] }; if (this.sel !== id) { this.sel = id; this.layout(); } return; } }
  }
  mouseMove(ui, mx, my) {
    if (!this.drag || !ui.mouse.down) return;
    const s = this.game.settings, d = this.drag, follows = d.id === 'jump' && touchDescFollows(s);
    s.touchLayout = Object.assign({}, s.touchLayout || {}, { [d.id]: [Math.round(d.o[0] + mx - d.mx), Math.round(d.o[1] + my - d.my)] });
    if (follows) delete s.touchLayout.descend; // (an old copy of jump's offset: fly-down keeps following it)
    if (d.id === 'descend') s.touchDescOwn = true;
  }
  mouseUp() { if (this.drag) this.drag = null; }
  drawExtra(ui) {
    const c = ui.ctx, R = this.rects(), names = { stick: '摇杆', dpad: '方向键', stickSneak: '潜行', sneak: '潜行', jump: '跳跃', descend: '下降', moveMode: '运动模式', inv: '背包', pause: '菜单', view: '折叠', report: '举报', chat: '聊天', emote: '表情', ai: 'AI' };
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
      Font.center(c, names[id], r.x + r.w / 2, r.y + r.h / 2 - 4, '#FFFFFF');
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

// ---- the touch options: joystick, vibration, layout, frame rate, turning the screen ----
(() => {
  const opts = OptionsListScreen.prototype.options;
  OptionsListScreen.prototype.options = function () {
    const list = opts.call(this);
    if (this.page !== 'touch') return list;
    const s = this.game.settings, g = this.game;
    const bt = (label, fn, extra) => ({ label, onClick: () => { fn(); g.applySettings(); g.saveSettings(); }, ...extra });
    return [
      bt(() => '移动：' + (s.touchStick === false ? '方向键' : '摇杆'), () => { s.touchStick = s.touchStick === false; }),
      ...(s.touchStick === false ? [] : [
        Object.assign(bt(() => '摇杆可见性：' + { hide: '隐藏', show: '可见', fixed: '固定' }[s.touchStickVis || 'hide'], () => { const o = ['hide', 'show', 'fixed']; s.touchStickVis = o[(o.indexOf(s.touchStickVis || 'hide') + 1) % 3]; }),
          { tip: ['隐藏：左半屏是移动热区，按下时才画出摇杆（网易版默认）', '可见：摇杆一直显示在原位，按在它附近都以它为中心', '固定：摇杆一直显示，中心固定不动'] }),
      ]),
      ...list,
      Object.assign(bt(() => '点击模式：轻点放置 / 长按挖掘', () => { }), { tip: ['轻点屏幕：放置方块 / 使用物品 / 攻击点到的生物 / 与方块互动', '按住不动：挖掘点到的方块（手持食物、弓等则为使用）', '在屏幕上拖动：转动视角'] }),
      bt(() => '震动：' + (s.vibrate === false ? '关' : '开'), () => { s.vibrate = s.vibrate === false; }),
      bt('编辑按钮布局…', () => g.ui.open(new TouchLayoutScreen(g, this))),
      Object.assign(bt(() => '帧率上限：' + FpsChoice.label(g, s.maxFps), () => FpsChoice.next(g)),
        { tip: ['越高越流畅，但更耗电、手机更热', '自动：90 / 120 Hz 的屏幕上是 60 帧', '无限制：强制解除自动 60 帧，仍受屏幕刷新率 / 垂直同步限制', '手机热到跟不上时会自动降回 60 帧（选“无限制”时不降）'] }),
      bt(() => '竖着拿手机时旋转画面：' + (s.rotatePortrait === false ? '关' : '开'), () => { s.rotatePortrait = s.rotatePortrait === false; Stage.update(); }),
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
