'use strict';
// ---------------------------------------------------------------------------
// Touch input. Detects the device (phones / tablets get touch controls by default), makes every menu usable
// by touch (tap = click, drag = scroll or move a slider; in inventories a long press = right click and a
// double tap = shift-click) and, while playing, draws Bedrock-style on-screen controls: a D-pad with sneak in
// the middle, jump / fly-down / sprint buttons, drag anywhere to look, tap to use or attack, hold to mine
// (or to eat / draw a bow), tap a hotbar slot to select it and hold it to drop the stack.
// ---------------------------------------------------------------------------
const TouchDevice = (() => {
  const ua = navigator.userAgent || '', mq = (q) => !!(window.matchMedia && matchMedia(q).matches);
  const points = navigator.maxTouchPoints || 0, touch = points > 0 || 'ontouchstart' in window;
  const iPadOS = /Macintosh/.test(ua) && points > 1;
  const mobile = !!(navigator.userAgentData && navigator.userAgentData.mobile) || /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i.test(ua) || iPadOS;
  const tablet = iPadOS || /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua));
  const kind = mobile ? (tablet ? 'tablet' : 'phone') : touch ? 'touchpc' : 'pc';
  return {
    kind, touch,
    // a touchscreen PC only defaults to touch when it has no mouse / trackpad
    defaultOn: mobile || (touch && mq('(pointer: coarse)') && !mq('(any-pointer: fine)')),
    name: { phone: '手机', tablet: '平板', touchpc: '触屏电脑', pc: '电脑' }[kind],
  };
})();
// (touchPick: the first-run device choice - only where the game starts, touching / the mouse still switch; settings.touch
// is the option's own on / off)
// the look speed: a multiple of the old default (0.0045 rad a CSS pixel), 25%-500%; if never set 150% on phones (their
// players 10-31 to 11-02: too slow, even the old most - 1.8x - was not enough), 100% elsewhere (the user, 11-03).
// An old touchSens is carried over once
function touchLook(st) {
  if (st.touchLook === undefined && st.touchSens !== undefined && st.touchSens !== 0.5) st.touchLook = Math.round((st.touchSens * 1.6 + 0.2) * 20) / 20;
  return st.touchLook ?? (TouchDevice.kind === 'phone' ? 1.5 : 1);
}
// the buttons' size: tablets start larger (their buttons were too small to hit: feedback 11-01/02)
const touchSizeOf = (st) => st.touchSize ?? (TouchDevice.kind === 'tablet' ? 1.3 : 1);
const touchOn = (g) => g.settings.touch ?? g.touchAuto ?? (g.settings.touchPick ? g.settings.touchPick === 'phone' : TouchDevice.defaultOn);
// items whose use is held (eating, drinking, drawing a bow ...): a long press uses them instead of mining
function touchHoldUse(st) {
  const d = st && ITEMS[st.id];
  return !!d && (!!d.food || /^(bow|crossbow|trident|shield|spyglass|milk_bucket|potion|honey_bottle|goat_horn)$/.test(d.key));
}

// Icons are drawn as vectors (TouchControls.drawIcon) as a fallback; the Bedrock movement / action buttons use
// Mojang's official touch textures (resource_pack/textures/ui, copied to ui/touch/). No generated art.
const TOUCH_ICONS = {};
const TouchArt = {
  files: {
    attack: ['attack.png', 'attack_pressed.png'],
    interact: ['interact.png', 'interact_pressed.png'],
    jump: ['jump.png', 'jump_pressed.png'],
    up: ['dpad_up.png', 'dpad_up_pressed.png'],
    sneak: ['sneak.png', 'sneak_pressed.png'],
    sneakOn: ['sneak_pressed.png', 'sneak_pressed.png'],
    down: ['dpad_down.png', 'dpad_down_pressed.png'],
    sprint: ['sprint.png', 'sprint_pressed.png'],
    left: ['dpad_left.png', 'dpad_left_pressed.png'],
    right: ['dpad_right.png', 'dpad_right_pressed.png'],
    ascend: ['flyingascend.png', 'flyingascend_pressed.png'],
    descend: ['flyingdescend.png', 'flyingdescend_pressed.png'],
    water_ascend: ['waterascend.png', 'waterascend_pressed.png'],
    water_descend: ['waterdescend.png', 'waterdescend_pressed.png'],
    ai: ['ai.png', 'ai_pressed.png'],
    chat: ['chat.png', 'chat_pressed.png'],
    emote: ['emote.png', 'emote_pressed.png'],
    pause: ['pause.png', 'pause_pressed.png'],
    view: ['view.png', 'view_pressed.png'],
    report: ['report.png', 'report_pressed.png'],
    joy_frame: ['joystick_frame.png', 'joystick_frame.png'],
    joy_knob: ['joystick_knob.png', 'joystick_knob.png'],
  },
  img: {}, gen: 0,
  preload() {
    for (const k in this.files) for (let i = 0; i < 2; i++) {
      const key = k + (i ? '_on' : ''), im = new Image();
      im.onload = () => { this.gen++; }; im.onerror = () => { this.gen++; };
      im.src = 'ui/touch/' + this.files[k][i]; this.img[key] = im;
    }
  },
  get(icon, on) {
    const im = this.img[icon + (on ? '_on' : '')];
    return im && im.complete && im.naturalWidth ? im : null;
  },
};
TouchArt.preload();

// Bedrock touch control modes (Minecraft Wiki Keybind / Bedrock touch controls):
//   joystickTap : Joystick & tap to interact (no crosshair, tap / hold the world itself)
//   dpadTap     : D-pad & tap to interact   (split controls off)
//   joystickAim : Joystick & aim crosshair (crosshair + attack / interact buttons)
// touchSplit turns the D-pad mode into the fourth Bedrock mode, Split controls (D-pad + crosshair, tap anywhere to use,
// hold anywhere to mine). touchModeOf / touchEffectiveMode work on a game or on a settings object.
const TOUCH_MODE_NAMES = { joystickTap: '摇杆 + 点击互动', dpadTap: '方向键 + 点击互动', joystickAim: '摇杆 + 准星瞄准', dpadAim: '拆分控制（方向键 + 准星）' };
const TOUCH_MODE_DESC = {
  joystickTap: '左下摇杆移动，拖动屏幕转视角。轻点/长按屏幕上的方块或生物直接互动，没有准星和攻击/交互按钮。',
  dpadTap: '左下方向键移动，拖动屏幕转视角。轻点/长按屏幕上的方块或生物直接互动，没有准星和攻击/交互按钮。',
  joystickAim: '左下摇杆移动，屏幕中心显示准星；用右侧的攻击（剑）和交互（加号）按钮破坏/放置方块，轻点屏幕不互动。',
  dpadAim: '方向键移动，屏幕中心显示准星；轻点屏幕任意处放置/使用，长按屏幕任意处挖掘（拆分控制）。',
};
function touchModeOf(g) {
  const s = g && g.settings ? g.settings : (g || {});
  const m = s.touchMode;
  if (m === 'joystickTap' || m === 'dpadTap' || m === 'joystickAim') return m;
  return s.touchStick === false ? 'dpadTap' : 'joystickTap';
}
function touchEffectiveMode(g) {
  const m = touchModeOf(g), s = g && g.settings ? g.settings : (g || {});
  return (m === 'dpadTap' && s.touchSplit) ? 'dpadAim' : m;
}
function touchModeAim(g) { const m = touchEffectiveMode(g); return m === 'joystickAim' || m === 'dpadAim'; }
function touchModeTapPick(g) { const m = touchEffectiveMode(g); return m === 'joystickTap' || m === 'dpadTap'; }
function touchModeButtons(g) { return touchEffectiveMode(g) === 'joystickAim'; }
function touchModeStick(g) { const m = touchModeOf(g); return m === 'joystickTap' || m === 'joystickAim'; }

class TouchControls {
  constructor(g) {
    this.g = g; this.ui = g.ui; this.t = new Map(); this.pend = []; this.lastSlotTap = null;
    g.touchHeld = {};
    const opt = { passive: false };
    window.addEventListener('touchstart', (e) => this.onStart(e), opt);
    window.addEventListener('touchmove', (e) => this.onMove(e), opt);
    window.addEventListener('touchend', (e) => this.onEnd(e, false), opt);
    window.addEventListener('touchcancel', (e) => this.onEnd(e, true), opt);
    document.addEventListener('gesturestart', (e) => e.preventDefault()); // iOS pinch zoom
    // the text field (chat, signs, names ...): focused by the tap itself. On iPhones the browser's own handling took
    // the first tap as a "hover" and needed a second one, and the second was a double tap that zoomed the page
    const inp = this.ui.input;
    if (inp) inp.addEventListener('touchend', (e) => {
      if (inp.style.display === 'none' || document.activeElement === inp) return; // (focused: a tap moves the caret)
      e.preventDefault();
      inp.focus();
    }, opt);
  }
  on() { return touchOn(this.g); }
  playing() { return this.g.state === 'play' && !this.ui.screen; }
  gui(cx, cy) { const r = this.ui.canvas.getBoundingClientRect(), k = this.ui.dpr / this.ui.scale; return [(cx - r.left) * k, (cy - r.top) * k]; }
  reset() {
    const g = this.g;
    for (const s of this.t.values()) {
      if (s.holding) g.mouseBtn[s.holdBtn] = false;
      if (s.kind === 'attack') g.mouseBtn[0] = false;
      if (s.kind === 'use') g.mouseBtn[2] = false;
    }
    this.t.clear(); this.pend.length = 0;
    if (g.touchHeld && g.touchHeld.forward) releaseAction(g, 'forward');
    const mode = g.touchHeld && g.touchHeld.moveMode; // (legacy movement mode kept harmlessly)
    g.touchHeld = {};
    if (mode) g.touchHeld.moveMode = mode;
  }

  // ---- events -------------------------------------------------------------------------------
  onStart(e) {
    const ui = this.ui;
    if (e.target === ui.input) return; // the text field takes the tap itself (opens the on-screen keyboard)
    // 文件选择用的 input 要让浏览器自己处理；这里 preventDefault 会把 iOS 的原生文件选择器直接掐掉
    if (e.target && e.target.tagName === 'INPUT' && e.target.type === 'file') return;
    ui.lastTouch = performance.now();
    this.prune(e);
    const play = this.playing();
    if (play && !this.on()) return; // touch controls off: leave the browser's mouse emulation alone
    e.preventDefault();
    Sound.init();
    for (const ct of e.changedTouches) {
      const [x, y] = this.gui(ct.clientX, ct.clientY);
      const s = { sx: ct.clientX, sy: ct.clientY, cx: ct.clientX, cy: ct.clientY, x0: x, y0: y, x, y, t0: performance.now() };
      // (an id given again while the old touch is still here, its end lost: that one is ended first)
      const old = this.t.get(ct.identifier);
      if (old) { this.t.delete(ct.identifier); this.endTouch(old, true); }
      this.t.set(ct.identifier, s);
      if (play) this.startPlay(s); else this.startMenu(s);
    }
  }
  endTouch(s, cancel) { if (s.kind === 'menu') this.endMenu(s, cancel); else this.endPlay(s, cancel); }
  // touches whose end never came (a system gesture - a screenshot, the notification shade - took the touchend): ended as
  // cancelled once an event lists the fingers down without them. Kept, the joystick (or the attack / use button) stayed
  // held - the player walked or mined on alone and a new thumb on the stick did nothing (feedback 11-01 to 11-11)
  prune(e) {
    if (!e.touches || !this.t.size) return;
    const live = new Set();
    for (const ct of e.touches) live.add(ct.identifier);
    for (const [id, s] of [...this.t]) if (!live.has(id)) { this.t.delete(id); this.endTouch(s, true); }
  }
  onMove(e) {
    this.prune(e);
    let mine = false;
    for (const ct of e.changedTouches) {
      const s = this.t.get(ct.identifier);
      if (!s) continue;
      mine = true;
      const pcx = s.cx, pcy = s.cy;
      s.cx = ct.clientX; s.cy = ct.clientY;
      [s.x, s.y] = this.gui(s.cx, s.cy);
      if ((s.cx - s.sx) ** 2 + (s.cy - s.sy) ** 2 > 100) s.moved = true;
      if (s.kind === 'menu') this.moveMenu(s); else this.movePlay(s, s.cx - pcx, s.cy - pcy);
    }
    if (mine) e.preventDefault();
  }
  onEnd(e, cancel) {
    let mine = false;
    this.ui.lastTouch = performance.now();
    for (const ct of e.changedTouches) {
      const s = this.t.get(ct.identifier);
      if (!s) continue;
      mine = true;
      this.t.delete(ct.identifier);
      this.endTouch(s, cancel);
    }
    this.prune(e);
    if (!mine) return;
    e.preventDefault();
    Sound.init();
    // first tap in touch mode in a world: go fullscreen in landscape, like an app. Not on the first-run screens (it
    // was the very first tap, on the agreement - players on tablets and learning phones: 「一点同意就卡死」, feedback
    // 2026-11-02) and not inside the Bilibili app, whose own container is fullscreen already
    if (this.on() && !this.fsTried && !cancel && this.g.state === 'play' && !/BiliApp/i.test(navigator.userAgent)) {
      this.fsTried = true;
      // (screens.js's checks: iPads and older Safari only have the webkit-prefixed call, iPhones none at all, a frame
      // may not - fullscreenEnabled false)
      const de = document.documentElement, req = de.requestFullscreen || de.webkitRequestFullscreen;
      if (!fsElement() && req && fsSupported()) {
        // (counted and sent first: a device that hangs here still tells)
        if (typeof Telemetry !== 'undefined' && Telemetry.count) { Telemetry.count('fs_try'); Telemetry.flush && Telemetry.flush(false); }
        try {
          const r = req.call(de, { navigationUI: 'hide' });
          if (r && r.then) r.then(() => { Telemetry.count && Telemetry.count('fs_ok'); if (screen.orientation && screen.orientation.lock) return screen.orientation.lock('landscape'); }).catch(() => { });
        } catch (e) { }
      }
    }
  }
  synth(type, s, button, atStart) {
    const ev = { clientX: atStart ? s.sx : s.cx, clientY: atStart ? s.sy : s.cy, button, shiftKey: false };
    if (type === 'down') this.ui.mouseDown(ev); else if (type === 'up') this.ui.mouseUp(ev); else this.ui.mouseMove(ev);
  }
  focusInput() {
    const ui = this.ui;
    if (ui.screen && ui.screen.isChat && ui.input.style.display === 'block' && document.activeElement !== ui.input) ui.input.focus();
  }

  // ---- menus --------------------------------------------------------------------------------------
  startMenu(s) {
    const ui = this.ui, sc = ui.screen;
    s.kind = 'menu'; s.mode = 'pending';
    const cr = this.closeRect();
    if (cr && ui.hit(cr, s.x, s.y)) { s.mode = 'close'; return; }
    if (document.activeElement === ui.input && !(ui.inputBox && ui.hit(ui.inputBox, s.x, s.y))) ui.input.blur();
    ui.mouse.x = s.x; ui.mouse.y = s.y;
    if (!sc) return;
    // (a list that scrolls smoothly - mods_ui.js: a finger down stops it flying on)
    if (sc.touchHold) sc.touchHold();
    const slider = !(sc instanceof ContainerScreen) && sc.widgets && sc.widgets.some(w => w.slider && w.enabled !== false && ui.hit(w, s.x, s.y));
    const scrollbar = sc instanceof CreativeScreen && s.x >= sc.x + 172 && s.x < sc.x + 190 && s.y >= sc.y + 16 && s.y < sc.y + 132;
    // (sc.touchDrag: a screen that is all dragging - the button layout editor - gets the finger as a held mouse)
    if (slider || scrollbar || sc.touchDrag) { this.synth('down', s, 0); s.mode = 'drag'; }
  }
  moveMenu(s) {
    const ui = this.ui, sc = ui.screen;
    if (s.mode === 'drag' || s.mode === 'down' || s.mode === 'long') { this.synth('move', s); return; }
    if (s.mode === 'scroll') { this.scrollBy(s); return; }
    if (s.mode !== 'pending' || !s.moved) return;
    const cont = sc instanceof ContainerScreen, dx = s.cx - s.sx, dy = s.cy - s.sy;
    const from = cont && sc.slotAt ? sc.slotAt(s.x0, s.y0) : null;
    // a stack under the finger goes with it whichever way it is dragged (#B1, 11-11: a screen with a list to scroll took
    // every upright drag for its list - in the crafting table, the inventory, trading ... a stack could not be dragged up
    // or down). Not the creative list's own items, nor where the screen's list lies over the slots (a recipe book on a
    // narrow screen: sc.scrollsAt)
    const grab = !ui.cursor && !!from && !!from.get() && !from.creative && !(sc.scrollsAt && sc.scrollsAt(s.x0, s.y0));
    if (sc && sc.wheel && (!cont || (!ui.cursor && !grab && Math.abs(dy) > Math.abs(dx)))) { s.mode = 'scroll'; s.acc = 0; s.ly = s.y0; this.scrollBy(s); }
    else if (cont) {
      // a stack dragged from its slot with nothing in hand: carried, and put down where the finger lets go (11-03:
      // before, it stayed on the finger and needed another tap - "背包里放东西不舒服")
      if (!ui.cursor && from && from.get()) s.carry = from;
      this.synth('down', s, 0, true); s.mode = 'down'; this.synth('move', s);
    }
    else s.mode = 'none';
  }
  scrollBy(s) {
    const sc = this.ui.screen;
    // (one that scrolls by the pixel - mods_ui.js, 11-12: follows the finger exactly, not in steps of a row)
    if (sc && sc.scrollPx) { sc.scrollPx(s.y - s.ly); s.ly = s.y; return; }
    const step = sc instanceof WorldListScreen ? 36 : sc instanceof OptionsListScreen ? 25 : sc instanceof ContainerScreen ? 18 : 20;
    s.acc += s.y - s.ly; s.ly = s.y;
    while (Math.abs(s.acc) >= step) { const d = Math.sign(s.acc); s.acc -= d * step; this.ui.wheel(-d); }
  }
  endMenu(s, cancel) {
    const ui = this.ui;
    switch (s.mode) {
      case 'close': { const cr = this.closeRect(); if (!cancel && cr && ui.hit(cr, s.x, s.y)) this.closeScreen(); break; }
      case 'pending': if (!cancel) this.tap(s); break;
      case 'drag': case 'down':
        this.synth('up', s, 0);
        if (s.carry && !cancel) this.dropCarried(s);
        break;
      case 'long': this.synth('up', s, 2); break;
      // (let go: it flies on at the finger's speed)
      case 'scroll': if (ui.screen && ui.screen.scrollRelease) ui.screen.scrollRelease(); break;
    }
    // no hover highlight left behind on buttons (inventories keep the position for the carried stack)
    if (!(ui.screen instanceof ContainerScreen)) { ui.mouse.x = -1000; ui.mouse.y = -1000; }
  }
  // the carried stack let go: onto the slot under the finger (a click there: put down, stacked on the same, or swapped
  // - the swapped one goes back where the carried came from); let go off the slots or back on its own slot, it goes
  // home (never dropped into the world by a finger slipping off the window)
  dropCarried(s) {
    const ui = this.ui, sc = ui.screen;
    if (!(sc instanceof ContainerScreen) || !ui.cursor) return;
    const to = sc.slotAt(s.x, s.y), home = s.carry;
    // (no double click made of these: a quick flick put back on its own slot within 300 ms of the pick-up was one, and
    // gathered the stack up again instead of putting it down - #B1)
    const clickAt = (atStart) => { sc.lastClick = null; this.synth('down', s, 0, atStart); this.synth('up', s, 0, atStart); };
    if (to && to !== home && !to.output) {
      clickAt(false);
      if (ui.cursor && !home.output && !home.get()) clickAt(true); // (the swapped stack: into the emptied slot)
    } else if (!home.output && !home.get()) clickAt(true);
    sc.lastClick = null; // (no double click made of these)
  }
  tap(s) {
    const sc = this.ui.screen;
    if (sc instanceof ContainerScreen && this.quickMoveTap(s)) return;
    this.synth('down', s, 0, true); this.synth('up', s, 0, true);
    this.focusInput();
  }
  // double tap a slot: the first tap picked the stack up, the second puts it back and shift-clicks it
  quickMoveTap(s) {
    const ui = this.ui, sc = ui.screen, slot = sc.slotAt(s.x0, s.y0), now = performance.now(), last = this.lastSlotTap;
    this.lastSlotTap = slot ? { slot, sc, t: now } : null;
    if (!slot || !last || last.slot !== slot || last.sc !== sc || now - last.t > 350) return false;
    if (slot.output || !ui.cursor || slot.get() || !sc.canPlace(slot, ui.cursor)) return false;
    if (sc.net) { sc.net.click(sc, slot.v, 0, 0); sc.net.click(sc, slot.v, 0, 1); this.lastSlotTap = null; return true; } // a server's window: as clicks
    slot.set(ui.cursor); ui.cursor = null;
    sc.quickMove(slot); sc.changed();
    this.lastSlotTap = null;
    return true;
  }
  closeRect() {
    const g = this.g, sc = this.ui.screen;
    if (!sc || g.state !== 'play' || !this.on()) return null;
    // (sc.touchClose: a screen of a mod's own with nothing to close it on a phone - 匠魂's books, 11-13)
    if (!(sc instanceof ContainerScreen || sc.isChat || sc.touchClose || (typeof CreditsScreen !== 'undefined' && sc instanceof CreditsScreen))) return null;
    const { B } = this.metrics(), ts = B; // 2.4.3: same full size as the action keys (was 90%, still hard to hit)
    return { x: this.ui.w - 4 - ts, y: 4, w: ts, h: ts };
  }
  closeScreen() {
    const ui = this.ui, sc = ui.screen;
    if (sc.onEsc) sc.onEsc(); else ui.close();
  }

  // ---- playing ------------------------------------------------------------------------------------------
  metrics() {
    const ui = this.ui, W = ui.w, H = ui.h, st = this.g.settings;
    // Bedrock's touch buttons are square (22 x 22 sprites): size them from the screen height so a 16:9 phone gets the
    // same proportions as Bedrock (about 9.5% of the height, the joystick about 30% across).
    let B = Math.round(H * 0.095 * touchSizeOf(st));
    B = Math.max(12, Math.min(B, Math.floor(W * 0.11), Math.floor((H - 40) / 3.6)));
    return { B, m: Math.max(3, Math.round(B * 0.3)), gp: Math.max(1, Math.round(B * 0.06)), W, H };
  }
  layout() {
    const { B, m, gp, W, H } = this.metrics(), g = this.g, p = g.player, th = g.touchHeld;
    const fly = !!(p && p.flying), st = g.settings;
    const mode = touchEffectiveMode(g), stick = touchModeStick(g), aimButtons = touchModeButtons(g);
    const L = { B, gp, x0: m, y0: H - m - 3 * B, mode, stick, aim: touchModeAim(g), buttons: aimButtons };
    const sq = (x, y, w, h) => ({ x: Math.round(W * x), y: Math.round(H * y), w: Math.round(W * w), h: Math.round(H * h) });
    // 2.4.3: right side, Bedrock's two columns anchored to the bottom-right thumb corner (jump / sneak / interact on
    // the outer row, sprint / attack inside them). They used to float at 14% / 34% / 54% of the height - high above
    // the thumb, and the four keys below them were empty screen. The gap is 1.35 x B so a 25 px key leaves 34 px
    // steps (about 47 px of finger target), with an 8 px margin from the bottom edge.
    const xo = Math.max(m, W - m - B), xi = Math.max(0, xo - B - gp);
    const step = Math.max(B, Math.round(B * 1.35));
    const yb = H - m - B;                       // bottom key row = jump
    L.jump = { x: xo, y: yb, w: B, h: B };
    L.sneak = { x: xo, y: yb - step, w: B, h: B };
    if (aimButtons) {
      L.use = { x: xo, y: yb - 2 * step, w: B, h: B };
      L.attack = { x: xi, y: L.sneak.y + Math.round(step * 0.5), w: B, h: B };
    }
    // 2.4.3: the sprint key is also shown in the D-pad modes (before, the option said 显示 but only the joystick
    // built the key - players in D-pad mode could not tap sprint at all)
    if (st.touchSprintBtn !== false) {
      // 2.4.3: in the aim mode the inner column carries both sprint and attack - stagger them (sprint between the
      // interact / sneak rows, attack between the sneak / jump rows) instead of drawing both at the same spot
      const sy = (aimButtons && L.attack) ? L.use.y + Math.round(step * 0.5) : L.jump.y - Math.round(step * 0.5);
      L.sprint = { x: xi, y: sy, w: B, h: B };
    }
    // left: chat and quick chat (above the joystick / D-pad); the AI key sits below them (opusai_entry.js).
    // 2.4.3: on a fresh phone the minimap (top-left, 64 x 64) sat right on the chat key and its coordinates were
    // drawn across the key - drop the column below the minimap when it is on.
    const lx = m, ly0 = Math.round(H * 0.17), lg = Math.max(1, gp);
    let ly = ly0;
    try {
      if (typeof Minimap !== 'undefined' && Minimap.on && Minimap.on(g) && Minimap.rect) {
        const mm = Minimap.rect(this.ui);
        if (mm) ly = Math.max(ly, mm.y + mm.h + 12);
      }
    } catch (e) { }
    L.chat = { x: lx, y: ly, w: B, h: B };
    L.emote = { x: lx, y: ly + B + lg, w: B, h: B };
    // top: three keys - menu (pause), fold (view), report; square and centred like Bedrock's top bar
    // (2.4.3: 4 px down from the very edge so a thumb is not under the status bar)
    const tgap = Math.max(1, Math.round(B * 0.12)), topY = 4;
    let tx = Math.round(W / 2 - (3 * B + 2 * tgap) / 2);
    L.pause = { x: tx, y: topY, w: B, h: B }; tx += B + tgap;
    L.view = { x: tx, y: topY, w: B, h: B }; tx += B + tgap;
    L.report = { x: tx, y: topY, w: B, h: B };
    L.f3 = null;
    // left movement: D-pad in the D-pad modes (3 x 3 with sneak in the centre, no diagonals); the joystick (mobile.js)
    // replaces it in the joystick modes
    L.dpad = { x: L.x0, y: L.y0, w: 3 * B, h: 3 * B };
    if (!stick) {
      const cell = (r, c) => ({ x: L.x0 + c * B + gp, y: L.y0 + r * B + gp, w: B - 2 * gp, h: B - 2 * gp });
      L.cells = { up: cell(0, 1), left: cell(1, 0), right: cell(1, 2), down: cell(2, 1) };
      if (!fly) L.cells.sneak = cell(1, 1);
    } else { L.dpad = null; L.cells = {}; L.x0 = L.y0 = -1e4; }
    if (g.mode !== 'spectator') {
      // 2.4.3: the whole hotbar + backpack button sits 6 px higher (it touched the home bar / gesture line), and
      // the backpack is a full 25 x 25 key with its own icon instead of a 20 px strip of three dots.
      const hx = Math.floor(W / 2 - 91), hy = H - 22 - 6;
      L.hotbar = { x: hx, y: hy, w: 182, h: 22 };
      L.inv = { x: hx + 184, y: hy - 1, w: B, h: B };
    }
    L.chatLift = Math.max(0, m + 3 * B - 38);
    return (this.L = L);
  }
  hitL(r, x, y, pad = this.L.gp) { return !!r && x >= r.x - pad && y >= r.y - pad && x < r.x + r.w + pad && y < r.y + r.h + pad; }
  dpadCell(x, y, start) {
    const L = this.L, B = L.dB || L.B, pad = start ? 0 : B * 0.75; // (dB: the D-pad's own cell size, resized - mobile.js)
    if (x < L.x0 - pad || y < L.y0 - pad || x >= L.x0 + 3 * B + pad || y >= L.y0 + 3 * B + pad) return null;
    const c = clamp(Math.floor((x - L.x0) / B), 0, 2), r = clamp(Math.floor((y - L.y0) / B), 0, 2);
    if (r < 0 || r > 2 || c < 0 || c > 2) return null;
    // 2.4.2: the four empty corners move diagonally (Bedrock lets a thumb slide around the D-pad), so going around
    // obstacles doesn't force players to zig-zag with two separate presses. The centre still toggles sneaking.
    const corner = [[ 'ul', null, 'ur' ], [null, null, null], [ 'dl', null, 'dr' ]][r][c];
    if (corner) return corner;
    const id = [[null, 'up', null], ['left', 'sneak', 'right'], [null, 'down', null]][r][c];
    if (!id) return null;
    if (id === 'sneak') return start && L.cells.sneak ? 'sneak' : null;
    return id;
  }
  setDir(c) {
    const g = this.g, th = g.touchHeld;
    const f = c === 'up' || c === 'ul' || c === 'ur', was = !!th.forward;
    th.forward = f;
    th.back = c === 'down' || c === 'dl' || c === 'dr';
    th.left = c === 'left' || c === 'ul' || c === 'dl';
    th.right = c === 'right' || c === 'ur' || c === 'dr';
    if (f && !was) pressAction(g, 'forward'); // double tap forward sprints, like the keyboard
    if (!f && was) { releaseAction(g, 'forward'); th.sprint = false; }
  }
  hotbarAt(s) {
    const L = this.L, p = this.g.player;
    const i = clamp(Math.floor((s.x - L.hotbar.x - 1) / 20), 0, 8);
    if (i !== s.slot) { s.slot = i; s.t0 = performance.now(); s.dropped = false; p.inv.sel = i; }
  }
  startPlay(s) {
    const g = this.g, th = g.touchHeld, L = this.layout(), x = s.x, y = s.y;
    s.kind = 'look';
    for (const id of ['pause', 'view', 'report', 'chat', 'emote', 'sprint', 'inv']) if (this.hitL(L[id], x, y, 1)) { s.kind = 'button'; s.btn = id; return; }
    if (L.hotbar && this.hitL(L.hotbar, x, y, 0)) { s.kind = 'hotbar'; this.hotbarAt(s); return; }
    if (L.attack && this.hitL(L.attack, x, y)) { s.kind = 'attack'; this.pressAttack(); return; }
    if (L.use && this.hitL(L.use, x, y)) { s.kind = 'use'; this.pressUse(); return; }
    if (this.hitL(L.jump, x, y)) { s.kind = 'jump'; th.jump = true; pressAction(g, 'jump'); return; }
    if (this.hitL(L.sneak, x, y)) {
      // flying: the lower key goes down; on the ground it toggles sneaking
      if (g.player.flying) { s.kind = 'descend'; th.down = true; } else { s.kind = 'none'; th.sneak = !th.sneak; }
      return;
    }
    const c = this.dpadCell(x, y, true);
    if (c === 'sneak') { s.kind = 'none'; th.sneak = !th.sneak; return; }
    if (c) { s.kind = 'dpad'; s.cell = c; this.setDir(c); }
  }
  pressAttack() {
    const g = this.g, p = g.player;
    g.mouseBtn[0] = true; g.mouseClicked0 = true; g.attackCd = Math.min(g.attackCd, 0);
    if (!g.target && !g.targetEntity && p) p.swing();
    if (navigator.vibrate) try { navigator.vibrate(8); } catch (e) { }
  }
  pressUse() {
    const g = this.g;
    g.mouseBtn[2] = true; g.useClicked = true; g.useCd = 0;
    if (navigator.vibrate) try { navigator.vibrate(8); } catch (e) { }
  }
  movePlay(s, dx, dy) {
    const g = this.g, p = g.player, st = g.settings;
    if (s.kind === 'look') {
      // radians per CSS pixel (touchLook: 1 = the old default, a swipe across a phone about 180°)
      const k = 0.0045 * touchLook(st);
      p.yaw -= dx * k * (st.invertX ? -1 : 1);
      p.pitch = clamp(p.pitch - dy * k * (st.invertY ? -1 : 1), -Math.PI / 2 + 0.001, Math.PI / 2 - 0.001);
    } else if (s.kind === 'dpad') {
      const c = this.dpadCell(s.x, s.y, false);
      if (c !== s.cell) { s.cell = c; this.setDir(c); }
    } else if (s.kind === 'hotbar' && this.hitL(this.L.hotbar, s.x, s.y, 4)) this.hotbarAt(s);
  }
  endPlay(s, cancel) {
    const g = this.g, th = g.touchHeld;
    switch (s.kind) {
      case 'look':
        if (s.holding) g.mouseBtn[s.holdBtn] = false;
        else if (!s.moved && !cancel && performance.now() - s.t0 < 350) {
          // no-crosshair modes: tap on an entity interacts when it can (boat / villager / frame / mount ...),
          // otherwise it is an attack, like right-click vs left-click on PC
          if (g.targetEntity) { if (!(g.touchTapEntity && g.touchTapEntity())) this.click(0); }
          else this.click(2);
        }
        break;
      case 'attack': if (![...this.t.values()].some(o => o !== s && o.kind === 'attack')) g.mouseBtn[0] = false; break;
      case 'use': if (![...this.t.values()].some(o => o !== s && o.kind === 'use')) g.mouseBtn[2] = false; break;
      case 'dpad': this.setDir(null); break;
      case 'jump': th.jump = false; break;
      case 'descend': th.down = false; break;
      case 'button': if (!cancel && this.hitL(this.L[s.btn], s.x, s.y)) this.button(s.btn); break;
    }
  }
  // a tap: press the attack (0) or use (2) button for one game tick
  click(b) {
    // a single tap (look-tap interaction): use the one-tick clicked flags, not a held mouseBtn, so the tap places /
    // attacks exactly once and never leaves the use button stuck down.
    const g = this.g, p = g.player;
    if (b === 0) { g.mouseClicked0 = true; g.attackCd = Math.min(g.attackCd, 0); if (!g.targetEntity && !g.target) p.swing(); }
    else { g.useClicked = true; g.useCd = 0; }
  }
  button(id) {
    const g = this.g;
    switch (id) {
      case 'pause': g.ui.open(new PauseScreen(g)); break;
      case 'chat': pressAction(g, 'chat'); this.focusInput(); break;
      case 'view': pressAction(g, 'togglePerspective'); break;
      case 'inv': pressAction(g, 'inventory'); break;
      case 'emote': g.ui.open(new QuickChatScreen(g)); break;
      case 'f3': g.ui.debug = !g.ui.debug; if (typeof PerfMon !== 'undefined') PerfMon.gpuOn = g.ui.debug; break;
      case 'report': g.reportIssue && g.reportIssue(); break;
      // Bedrock's sprint button: tap to toggle sprint on / off (it stays lit while on)
      case 'sprint': {
        const th = g.touchHeld; th.sprint = !th.sprint;
        if (navigator.vibrate) try { navigator.vibrate(10); } catch (e) { }
        break;
      }
      // legacy movement-mode button (kept for old layouts)
      case 'moveMode': {
        const th = g.touchHeld, order = ['walk', 'sprint', 'sneak'];
        th.moveMode = order[(order.indexOf(th.moveMode || 'walk') + 1) % 3];
        if (th.moveMode !== 'sneak') th.sneak = false;
        if (th.moveMode !== 'sprint') th.sprint = false;
        break;
      }
    }
  }
  // timers: long presses, one-tick taps
  update(now) {
    const g = this.g, p = g.player, th = g.touchHeld;
    for (let i = this.pend.length - 1; i >= 0; i--) {
      const q = this.pend[i];
      if (g.tickCount > q.tick) { if (![...this.t.values()].some(s => s.holding && s.holdBtn === q.b)) g.mouseBtn[q.b] = false; this.pend.splice(i, 1); }
    }
    if (!p) return;
    if (p.flying && th.sneak) th.sneak = false;
    for (const s of this.t.values()) {
      if (s.kind === 'attack' && this.playing() && g.mode !== 'spectator') {
        g.mouseBtn[0] = true;
        // holding the attack button at a mob keeps attacking, at the weapon's full charge (Bedrock's held attack)
        if (g.targetEntity && g.attackCd <= 0 && (!g.attackStrength || g.attackStrength(0) >= 0.95)) g.mouseClicked0 = true;
      } else if (s.kind === 'use' && this.playing() && g.mode !== 'spectator') {
        g.mouseBtn[2] = true;
      }
      if (s.kind === 'look' && !s.moved && !s.holding && now - s.t0 >= 300 && this.playing() && g.mode !== 'spectator') {
        // hold: mine (attack) — or keep using a held-use item like food or a bow
        s.holding = true;
        // (the other hand's - a shield - when the main hand has no use of its own and is no digging tool; a shield goes
        // up at a mob too: "手机长按不能举盾"). Not at a block: there a long press digs, as with nothing in the other hand
        const hd = p.inv.held && ITEMS[p.inv.held.id], off = p.inv.slots[40];
        const offUse = (!g.target || !!g.targetEntity) && !touchHoldUse(p.inv.held) && touchHoldUse(off) && !(hd && (g.mainHandBusy(p.inv.held, hd) || (hd.tool && hd.tool.type !== 'sword')));
        const st = offUse ? off : p.inv.held;
        s.holdBtn = touchHoldUse(st) && (!g.targetEntity || ITEMS[st.id].key === 'shield') ? 2 : 0;
        if (s.holdBtn === 2) { g.mouseBtn[2] = true; g.useCd = 0; }
        else { g.mouseBtn[0] = true; g.mouseClicked0 = true; g.attackCd = Math.min(g.attackCd, 0); if (!g.target && !g.targetEntity) p.swing(); }
        if (navigator.vibrate) try { navigator.vibrate(10); } catch (e) { }
      }
      if (s.kind === 'hotbar' && !s.dropped && now - s.t0 >= 600 && this.playing()) {
        s.dropped = true; pressAction(g, 'drop', { ctrlKey: true }); // hold a slot: drop the whole stack
        if (navigator.vibrate) try { navigator.vibrate(20); } catch (e) { }
      }
      if (s.kind === 'menu' && s.mode === 'pending' && now - s.t0 >= 350 && this.ui.screen instanceof ContainerScreen) {
        s.mode = 'long'; this.synth('down', s, 2, true); this.synth('move', s); // long press = right click
        if (navigator.vibrate) try { navigator.vibrate(10); } catch (e) { }
      }
    }
  }
  topInset() { return this.on() && this.g.state === 'play' && !this.ui.screen && this.L ? Math.round(this.L.B * 0.7) + 6 : 0; }
  chatLift() { return this.on() && this.g.state === 'play' && !this.ui.screen && this.L ? this.L.chatLift : 0; }

  // ---- drawing ---------------------------------------------------------------------------------------
  // one NetEase key: a rounded rectangle, see-through light grey (a grey haze over the picture), a 1px dark grey
  // outline; pressed it turns brighter. The icon is drawn by the caller in dark grey.
  glassBtn(c, x, y, w, h, on) {
    const x0 = Math.round(x), y0 = Math.round(y), w0 = Math.round(w), h0 = Math.round(h);
    if (w0 <= 0 || h0 <= 0) return;
    const r = Math.max(1, Math.min(3, Math.round(Math.min(w0, h0) * 0.12)));
    c.beginPath();
    c.moveTo(x0 + r + 0.5, y0 + 0.5); c.arcTo(x0 + w0 - 0.5, y0 + 0.5, x0 + w0 - 0.5, y0 + h0 - 0.5, r);
    c.arcTo(x0 + w0 - 0.5, y0 + h0 - 0.5, x0 + 0.5, y0 + h0 - 0.5, r);
    c.arcTo(x0 + 0.5, y0 + h0 - 0.5, x0 + 0.5, y0 + 0.5, r);
    c.arcTo(x0 + 0.5, y0 + 0.5, x0 + w0 - 0.5, y0 + 0.5, r);
    c.closePath();
    c.fillStyle = on ? 'rgba(255,255,255,0.62)' : 'rgba(200,200,200,0.35)';
    c.fill();
    c.strokeStyle = 'rgba(60,60,60,0.8)'; c.lineWidth = 1; c.stroke();
  }
  // (kept as names: the movement / function keys are the same plate now)
  moveBtnRaw(c, x, y, w, h, icon, on) { this.funcBtnRaw(c, x, y, w, h, icon, on); }
  funcBtnRaw(c, x, y, w, h, icon, on, text) {
    this.glassBtn(c, x, y, w, h, on);
    if (text) { Font.center(c, text, x + w / 2, Math.round(y + (h - 8) / 2), 'rgba(40,40,40,0.95)'); return; }
    this.drawIcon(c, icon, x + w / 2, y + h / 2, Math.min(w, h), on);
  }
  btnRaw(c, x, y, w, h, icon, on, text) {
    if (!text) {
      const im = TouchArt.get(icon, on);
      if (im) { const sm = c.imageSmoothingEnabled; c.imageSmoothingEnabled = false; c.drawImage(im, x, y, w, h); c.imageSmoothingEnabled = sm; return; }
    }
    this.funcBtnRaw(c, x, y, w, h, icon, on, text);
  }
  // a dark grey, solid geometric icon centred on (cx, cy), s = the key's size
  drawIcon(c, name, cx, cy, s, on, col) {
    const q = s * 0.2, ink = col || (on ? 'rgba(20,20,20,0.95)' : 'rgba(40,40,40,0.9)');
    c.save(); c.translate(cx, cy);
    c.strokeStyle = ink; c.fillStyle = ink;
    c.lineWidth = Math.max(1.2, s * 0.07); c.lineCap = 'round'; c.lineJoin = 'round';
    const line = (...p) => { c.beginPath(); c.moveTo(p[0], p[1]); for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]); c.stroke(); };
    const dot = (x, y, r) => { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); };
    const tri = (ang, sc = 1) => { // a solid triangle pointing along ang
      c.save(); c.rotate(ang); const d = q * 0.78 * sc, v = q * 0.62 * sc;
      c.beginPath(); c.moveTo(0, -v); c.lineTo(d, v * 0.7); c.lineTo(-d, v * 0.7); c.closePath(); c.fill(); c.restore();
    };
    const arrow = (ang, sc = 1) => { // a solid arrow (head + stem) pointing along ang
      c.save(); c.rotate(ang); const d = q * 0.66 * sc, v = q * 0.6 * sc;
      c.beginPath(); c.moveTo(0, -v); c.lineTo(d, -v + d * 1.1); c.lineTo(-d, -v + d * 1.1); c.closePath(); c.fill();
      c.fillRect(-q * 0.17 * sc, -v + d * 1.0, q * 0.34 * sc, v * 1.75 - d);
      c.restore();
    };
    const bars = (n, w, h, gap, y0) => { for (let i = 0; i < n; i++) c.fillRect(-w / 2, y0 + i * (h + gap), w, h); };
    const figs = (kind) => { // the little figure of the movement-mode key
      dot(0, -q * 0.62, q * 0.26);
      if (kind === 'sneak') { c.fillRect(-q * 0.3, -q * 0.28, q * 0.6, q * 0.5); c.fillRect(-q * 0.34, q * 0.24, q * 0.3, q * 0.5); c.fillRect(q * 0.04, q * 0.24, q * 0.3, q * 0.5); }
      else { line(0, -q * 0.3, kind === 'sprint' ? -q * 0.22 : 0, q * 0.22); line(kind === 'sprint' ? -q * 0.22 : 0, q * 0.22, -q * 0.3, q * 0.88); line(kind === 'sprint' ? -q * 0.22 : 0, q * 0.22, q * 0.3, q * 0.88); line(0, -q * 0.2, -q * 0.44, q * 0.08); line(0, -q * 0.2, q * 0.44, q * 0.08); }
    };
    const box = (bx, by, bw, bh, br) => {
      c.beginPath();
      c.moveTo(bx + br, by);
      c.arcTo(bx + bw, by, bx + bw, by + bh, br);
      c.arcTo(bx + bw, by + bh, bx, by + bh, br);
      c.arcTo(bx, by + bh, bx, by, br);
      c.arcTo(bx, by, bx + bw, by, br);
      c.closePath(); c.stroke();
    };
    switch (name) {
      // the D-pad's arrows (only with the D-pad option) and the stick mode's sneak triangle
      case 'up': case 'jump': case 'ascend': arrow(0); break;
      case 'right': arrow(Math.PI / 2); break;
      case 'down': case 'descend': arrow(Math.PI); break;
      case 'left': arrow(-Math.PI / 2); break;
      case 'ul': arrow(-Math.PI / 4, 0.8); break;
      case 'ur': arrow(Math.PI / 4, 0.8); break;
      case 'sprint': tri(Math.PI / 2, 0.8); tri(Math.PI / 2, 0.8); break;
      case 'sneak': case 'sneakOn': tri(Math.PI); break;
      case 'moveWalk': figs('walk'); break;
      case 'moveSprint': figs('sprint'); break;
      case 'moveSneak': figs('sneak'); break;
      case 'pause': bars(3, q * 1.7, q * 0.3, q * 0.22, -q * 0.78); break;
      case 'fold': tri(Math.PI, 0.85); break;
      case 'report':
        tri(0, 1.15);
        c.fillStyle = 'rgba(200,200,200,0.9)'; c.fillRect(-q * 0.09, -q * 0.3, q * 0.18, q * 0.52); dot(0, q * 0.46, q * 0.11);
        c.fillStyle = ink;
        break;
      case 'chat':
        c.beginPath(); c.moveTo(-q * 0.95, -q * 0.75); c.lineTo(q * 0.95, -q * 0.75); c.lineTo(q * 0.95, q * 0.4); c.lineTo(-q * 0.15, q * 0.4);
        c.lineTo(-q * 0.55, q * 0.95); c.lineTo(-q * 0.55, q * 0.4); c.lineTo(-q * 0.95, q * 0.4); c.closePath(); c.fill();
        break;
      case 'view': case 'fold2': tri(Math.PI, 0.85); break;
      case 'close': line(-q * 0.7, -q * 0.7, q * 0.7, q * 0.7); line(q * 0.7, -q * 0.7, -q * 0.7, q * 0.7); break;
      case 'inv':
        // 2.4.3: a backpack silhouette (was three dots that read as "more options", not "open inventory"):
        // body, narrow grab loop, flap line, two side pockets and the front clasp - not a wide padlock-like arc
        box(-q * 0.66, -q * 0.14, q * 1.32, q * 1.0, q * 0.18);
        c.beginPath(); c.arc(0, -q * 0.14, q * 0.24, Math.PI, Math.PI * 2); c.stroke();
        line(-q * 0.66, q * 0.14, q * 0.66, q * 0.14);
        c.fillRect(-q * 0.66, q * 0.38, q * 0.18, q * 0.34);
        c.fillRect(q * 0.48, q * 0.38, q * 0.18, q * 0.34);
        dot(0, q * 0.14, q * 0.11);
        break;
      case 'emote':
        dot(-q * 0.36, -q * 0.32, q * 0.34); c.fillRect(-q * 0.9, q * 0.12, q * 1.08, q * 0.72);
        dot(q * 0.44, -q * 0.5, q * 0.24); c.fillRect(q * 0.14, -q * 0.2, q * 0.6, q * 0.5);
        break;
      default: dot(0, 0, q * 0.28);
    }
    c.restore();
  }
  // (the old name: a square icon area, centred, drawn as a vector now)
  icon(c, name, r, color) {
    const a0 = c.globalAlpha; c.globalAlpha = 1;
    this.drawIcon(c, name, r.x + r.w / 2, r.y + r.h / 2, Math.min(r.w, r.h), false);
    c.globalAlpha = a0;
  }
  // the movement-mode key: the small green key - a green plate, the white figure of the mode, brighter while it
  // locks sprint or sneak
  modeBtn(c, r, mode, on) {
    const x = Math.round(r.x), y = Math.round(r.y), w = Math.round(r.w), h = Math.round(r.h), rad = Math.max(1, Math.min(3, Math.round(Math.min(w, h) * 0.14)));
    if (w <= 0 || h <= 0) return;
    c.beginPath();
    c.moveTo(x + rad + 0.5, y + 0.5); c.arcTo(x + w - 0.5, y + 0.5, x + w - 0.5, y + h - 0.5, rad); c.arcTo(x + w - 0.5, y + h - 0.5, x + 0.5, y + h - 0.5, rad);
    c.arcTo(x + 0.5, y + h - 0.5, x + 0.5, y + 0.5, rad); c.arcTo(x + 0.5, y + 0.5, x + w - 0.5, y + 0.5, rad); c.closePath();
    c.fillStyle = on ? 'rgba(150,235,120,0.85)' : 'rgba(70,150,60,0.7)';
    c.fill();
    c.strokeStyle = 'rgba(30,70,25,0.85)'; c.lineWidth = 1; c.stroke();
    const icon = mode === 'sprint' ? 'moveSprint' : mode === 'sneak' ? 'moveSneak' : 'moveWalk';
    this.drawIcon(c, icon, x + w / 2, y + h / 2, Math.min(w, h), on, '#FFFFFF');
  }
  // drawn once into a canvas of its own (device pixels, at the opacity) and copied from then on. Keyed by all the
  // picture depends on; let go when the screen, the scale, the opacity or the layout's sizes change
  btn(c, r, icon, on, text) {
    if (!r) return;
    const x = Math.round(r.x), y = Math.round(r.y), w = Math.round(r.w), h = Math.round(r.h), s = this.ui.scale, a = c.globalAlpha;
    if (w <= 0 || h <= 0) return;
    const S = this.spr || (this.spr = new Map()), key = (text ? '"' + text : icon) + '|' + (on ? 1 : 0) + '|' + w + '|' + h + '|' + a + '|' + s;
    let cv = S.get(key);
    if (cv) { S.delete(key); S.set(key, cv); }
    else {
      cv = document.createElement('canvas'); cv.width = w * s; cv.height = h * s;
      const k = cv.getContext('2d'); k.setTransform(s, 0, 0, s, 0, 0); k.imageSmoothingEnabled = false; k.globalAlpha = a;
      this.btnRaw(k, 0, 0, w, h, icon, on, text);
      S.set(key, cv); if (S.size > 64) S.delete(S.keys().next().value);
    }
    c.globalAlpha = 1; c.drawImage(cv, x, y, w, h); c.globalAlpha = a;
  }
  draw(ui) {
    const g = this.g, c = ui.ctx, st = g.settings;
    this.update(performance.now());
    if (!this.on()) return;
    // (the buttons' pictures: kept while nothing they depend on changed - the cap of 64 lets go of the rest meanwhile)
    const sig = ui.canvas.width + 'x' + ui.canvas.height + 'x' + ui.scale + 'x' + (st.touchOpacity ?? 0.7) + 'x' + (st.touchSize ?? '') + 'x' + TouchArt.gen;
    if (this.spr && (this.sprSig !== sig || this.sprScale !== st.touchScale)) this.spr.clear();
    this.sprSig = sig; this.sprScale = st.touchScale;
    if (ui.h > ui.w) {
      const t = '横屏游玩体验更佳', w = Font.width(t) + 8;
      c.fillStyle = 'rgba(0,0,0,0.6)'; c.fillRect(Math.floor(ui.w / 2 - w / 2), 2, w, 12);
      Font.center(c, t, ui.w / 2, 4, '#FFFF55');
    }
    if (g.state !== 'play') return;
    if (ui.screen) { const r = this.closeRect(); if (r) this.btn(c, r, 'close', false); return; }
    const L = this.layout(), th = g.touchHeld, p = g.player;
    const active = new Set([...this.t.values()].map(s => s.kind === 'dpad' ? s.cell : s.kind === 'button' ? s.btn : s.kind));
    c.save();
    c.globalAlpha = g.settings.touchOpacity ?? 0.7;
    // (the D-pad's own keys, only with the D-pad option; in the stick mode the left side is drawn by mobile.js)
    for (const id in L.cells) this.btn(c, L.cells[id], id, id === 'sneak' ? (!!th.sneak || active.has(id)) : active.has(id));
    // the right side: Bedrock's outer column (jump/fly up, sneak/fly down, interact) and inner column (sprint, attack)
    const upKey = p.flying ? (p.inWater ? 'water_ascend' : 'ascend') : 'jump';
    const dnKey = p.flying ? (p.inWater ? 'water_descend' : 'descend') : 'sneak';
    this.btn(c, L.jump, upKey, !!th.jump);
    this.btn(c, L.sneak, dnKey, p.flying ? !!th.down : !!th.sneak);
    if (L.sprint) this.btn(c, L.sprint, 'sprint', !!(th.sprint || active.has('sprint')));
    if (L.attack) this.btn(c, L.attack, 'attack', active.has('attack'));
    if (L.use) this.btn(c, L.use, 'interact', active.has('use'));
    // the top three keys: menu, fold (view), report; the two small keys on the left: chat, quick chat
    this.btn(c, L.pause, 'pause', active.has('pause'));
    this.btn(c, L.view, 'view', active.has('view'));
    this.btn(c, L.report, 'report', active.has('report'));
    this.btn(c, L.chat, 'chat', active.has('chat'));
    this.btn(c, L.emote, 'emote', active.has('emote'));
    if (L.inv) this.btn(c, L.inv, 'inv', active.has('inv'));
    c.restore();
    // holding a hotbar slot: a bar fills up until the stack is dropped
    for (const s of this.t.values()) if (s.kind === 'hotbar' && !s.dropped && p.inv.held) {
      const f = clamp((performance.now() - s.t0 - 150) / 450, 0, 1);
      if (f > 0) { c.fillStyle = '#FFFFFF'; c.fillRect(L.hotbar.x + 3 + s.slot * 20, L.hotbar.y - 3, Math.round(16 * f), 2); }
    }
  }
}

function bindTouch(g) {
  // first start on a phone / tablet: lighter defaults and auto-jump, like Bedrock on touch
  const saved = g.loadSettings();
  // 「用电脑玩」on the first-run screen used to set touch off for good: on a phone no buttons, touching did nothing and
  // the pause screen kept coming back (feedback 2026-11-01, 262 devices picked it on a phone) - that off becomes the
  // choice it was, once
  if (g.settings.touch === false && !g.settings.touchMig && g.settings.onboarded) { delete g.settings.touch; g.settings.touchPick = 'pc'; }
  if (!g.settings.touchMig) { g.settings.touchMig = 1; g.saveSettings(); }
  // Bedrock control mode: an old install with no touchMode keeps its D-pad / joystick choice; everyone else starts
  // on Bedrock's default Joystick & tap to interact (no crosshair). The four modes are switchable in 触控设置.
  // 2.3.0 forced the old default joystickAim (crosshair always on); migrate that one-time default back to tap once.
  if (!g.settings.touchModeMig2) {
    if (!g.settings.touchMode) g.settings.touchMode = g.settings.touchStick === false ? 'dpadTap' : 'joystickTap';
    else if (g.settings.touchMode === 'joystickAim') g.settings.touchMode = 'joystickTap';
    g.settings.touchModeMig2 = 1;
    g.settings.touchStick = g.settings.touchMode !== 'dpadTap';
    g.saveSettings();
  }
  if (TouchDevice.defaultOn) {
    if (saved.renderDist === undefined) g.settings.renderDist = 6;
    if (saved.autoJump === undefined) g.settings.autoJump = true;
    g.applySettings();
  }
  const tc = g.ui.touch = new TouchControls(g);
  window.addEventListener('blur', () => tc.reset());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    tc.reset();
    if (touchOn(g) && g.state === 'play' && !g.ui.screen) g.ui.open(new PauseScreen(g));
  });
  // a touchscreen PC, or a tablet / phone asking for the desktop site, without the touch controls by default: touching
  // the game turns them on for this session, the mouse turns them off again (unless chosen in the settings). Before,
  // 「回到游戏」took the pointer lock, the next touch let it go and the pause screen came back - players stuck in the
  // menu (feedback 2026-10-31). (pointerdown comes before touchstart / mousedown, which then see the new mode)
  // The same the other way on a phone / tablet, touch by default: a Bluetooth mouse clicked in the world plays by mouse
  // (before, only a touch PC switched back - on a tablet the pointer stayed out and could not be locked). Only where
  // the system says a fine pointer is there: a web view that called a finger a mouse would lose its buttons
  const fine = () => !!(window.matchMedia && matchMedia('(any-pointer: fine)').matches);
  window.addEventListener('pointerdown', (e) => {
    if (g.settings.touch !== undefined || g.state !== 'play') return;
    if ((e.pointerType === 'touch' || e.pointerType === 'pen') && !touchOn(g)) { g.touchAuto = true; g.releasePointer(); }
    else if (e.pointerType === 'mouse' && touchOn(g) && !g.ui.screen && (g.touchAuto || fine())) { tc.reset(); g.touchAuto = false; }
  }, true);
  // touch mode plays without pointer lock
  const capture = Game.prototype.capturePointer;
  Game.prototype.capturePointer = function () { if (!touchOn(this)) capture.call(this); };
}
{
  const bind = bindInput;
  bindInput = function (g) { bind(g); bindTouch(g); };
}
