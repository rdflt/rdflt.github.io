'use strict';
// ---------------------------------------------------------------------------
// 网易版（中国版）摇杆模式的点按交互：没有十字准星，点哪里就与哪里互动。
//   · 短按（轻点）屏幕（未明显拖动、按下后 tapMs 内松手）= 对「点到的那个方块 / 生物」执行一次使用 / 放置 / 攻击；
//   · 长按屏幕（>= holdMs）= 对「按下的那个方块」持续挖掘，点到生物则持续攻击，
//     手持食物 / 弓等持续使用物品时改为持续使用；长按后拖动视角，仍继续挖按下时的那个方块；
//   · 在屏幕上拖动 = 转动视角（沿用原 movePlay 的 look 逻辑）；
//   · 触点反馈（网易版原版）：短按时触点画一个白色小圆点；长按触发后在触点画白色 2px 细圆环
//     （直径 ui.h * 0.14），环内浅蓝白半透明圆盘随挖掘进度增大，挖完或松手消失。
//   实现方式：只读外挂 —— 包装 Game.prototype.updateTarget（用屏幕拾取射线覆盖 target /
//   targetEntity / targetPart）与 TouchControls.prototype.startPlay / movePlay / endPlay / update / reset，
//   以及 UI.prototype.drawChat（在其后画触点反馈）；不重写原实现；任何异常都被吞掉，绝不影响原有玩法。
// ---------------------------------------------------------------------------
(function () {
  const CFG_KEY = 'opusmc-touch-ring';
  // 长按阈值 400ms、短按 250ms（网易官方文档的数值），都可用 localStorage['opusmc-touch-ring'] 覆盖。
  // 2026-12-16：原 250/400 之间有 150ms 死区 —— 既不放置也不挖掘、手指稍慢就「按了没反应」。
  // 现在 tapMs 默认等于 holdMs，250~400ms 的按压按轻点处理（放置），不再有死区。
  const DEF = { holdMs: 400, tapMs: 400, movePx: 10 };
  const cfg = Object.assign({}, DEF);
  // 当前有效操作模式：只有「摇杆/方向键 + 点击互动」才做屏幕点按拾取；摇杆+准星模式完全交回准星与攻击/交互按钮；
  // 方向键+准星（拆分控制）没有拾取点，但轻点/长按屏幕任意处作用于中心准星目标。
  function modeOf(g) {
    try { return typeof touchEffectiveMode === 'function' ? touchEffectiveMode(g) : 'joystickTap'; } catch (e) { return 'joystickTap'; }
  }
  function tapPickOf(g) { const m = modeOf(g); return m === 'joystickTap' || m === 'dpadTap'; }
  function pickAtCrosshair(g) { const m = modeOf(g); return m === 'dpadAim'; }

  // 读阈值：localStorage['opusmc-touch-ring'].holdMs / tapMs，没有则用默认值
  function readCfg() {
    try {
      const raw = localStorage.getItem(CFG_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s && typeof s === 'object') {
          if (typeof s.holdMs === 'number' && s.holdMs > 0) cfg.holdMs = s.holdMs;
          if (typeof s.tapMs === 'number' && s.tapMs > 0) cfg.tapMs = s.tapMs;
          if (typeof s.movePx === 'number' && s.movePx > 0) cfg.movePx = s.movePx;
        }
      }
    } catch (e) { }
    return cfg;
  }
  readCfg();

  function saveCfg() {
    try {
      let o = {};
      try { const s = JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); if (s && typeof s === 'object') o = s; } catch (e) { }
      o.holdMs = cfg.holdMs; o.tapMs = cfg.tapMs; o.movePx = cfg.movePx;
      localStorage.setItem(CFG_KEY, JSON.stringify(o));
    } catch (e) { }
  }

  // ---- 屏幕拾取射线 -----------------------------------------------------------------------
  // 相机与 render.js 的 setCamera 一致：view = rotX(-pitch) · rotY(-yaw) · translate(-pos)，
  // 投影是 M4.perspective(fov, aspect, near, far)。于是相机空间 → 世界空间：
  //   d_world = Ry(yaw) · Rx(pitch) · d_cam，d_cam = (ndcX·aspect·tan(fov/2), ndcY·tan(fov/2), -1)
  // 自检：对 NDC(0,0) 必须与 game.lookDir() = [-sin(yaw)cos(pitch), sin(pitch), -cos(yaw)cos(pitch)] 一致。
  const VARIANTS = [{ sp: 1, sy: 1 }, { sp: -1, sy: 1 }, { sp: 1, sy: -1 }, { sp: -1, sy: -1 }];
  let fix = { sp: 1, sy: 1 };
  let calibrated = null;

  function ray(g, ndcX, ndcY) {
    const p = g.player;
    const cw = g.renderer && g.renderer.canvas;
    const aspect = cw && cw.width && cw.height ? cw.width / cw.height : ((g.ui && g.ui.w && g.ui.h) ? g.ui.w / g.ui.h : 1);
    const fovDeg = (typeof g.curFov === 'number' && g.curFov > 0) ? g.curFov : ((g.settings && g.settings.fov) || 70);
    const t = Math.tan(fovDeg * Math.PI / 360);
    const x = ndcX * aspect * t, y = ndcY * t, z = -1;
    const pitch = p.pitch || 0;
    const yaw = (typeof g.viewYaw === 'function') ? g.viewYaw() : (p.yaw || 0);
    const cp = Math.cos(pitch), sp = Math.sin(pitch) * fix.sp;
    const cy = Math.cos(yaw), sy = Math.sin(yaw) * fix.sy;
    const y1 = cp * y - sp * z, z1 = sp * y + cp * z;           // Rx(pitch)
    const dx = cy * x + sy * z1, dy = y1, dz = -sy * x + cy * z1; // Ry(yaw)
    const l = Math.hypot(dx, dy, dz) || 1;
    return { origin: eyeOf(g), dir: [dx / l, dy / l, dz / l] };
  }

  function eyeOf(g) {
    const p = g.player;
    const eyeH = (typeof p.eye === 'function') ? p.eye() : 1.62;
    return [p.pos[0], p.pos[1] + eyeH, p.pos[2]];
  }

  // GUI 像素（ui.w × ui.h）→ NDC
  function ndcOf(g, pk) {
    const ui = g.ui, w = (ui && ui.w) || 1, h = (ui && ui.h) || 1;
    return [pk.x / w * 2 - 1, 1 - pk.y / h * 2];
  }

  // 自检：NDC(0,0) 的方向与 lookDir() 的最大分量误差
  function selfCheck(g) {
    try {
      const r = ray(g, 0, 0), d = g.lookDir();
      return Math.max(Math.abs(r.dir[0] - d[0]), Math.abs(r.dir[1] - d[1]), Math.abs(r.dir[2] - d[2]));
    } catch (e) { return Infinity; }
  }

  // 符号自检：哪个变体与 lookDir() 对得上就用哪个（正常情况下就是第一个）
  function calibrate(g) {
    if (calibrated === g) return;
    calibrated = g;
    try {
      const d = g.lookDir();
      let best = VARIANTS[0], bestErr = Infinity;
      for (const v of VARIANTS) {
        fix = v;
        const r = ray(g, 0, 0);
        const e = Math.max(Math.abs(r.dir[0] - d[0]), Math.abs(r.dir[1] - d[1]), Math.abs(r.dir[2] - d[2]));
        if (e < bestErr) { bestErr = e; best = v; }
      }
      fix = best;
      if (bestErr > 1e-6 && typeof console !== 'undefined') console.warn('[NeteaseTouch] 拾取射线自检未通过', bestErr);
    } catch (e) { fix = { sp: 1, sy: 1 }; }
  }

  // 按下时记下拾取点：屏幕坐标 + 冻结的世界方向（长按后转视角仍指向原方块）
  function makePick(g, x, y, t) {
    calibrate(g);
    const n = ndcOf(g, { x, y }), r = ray(g, n[0], n[1]);
    return { x, y, t, dir: r.dir };
  }

  // 松手那一刻重新拾取一次：点在生物上就攻击
  function pickEntity(g, pk) {
    try {
      if (!pk || !pk.dir) return null;
      const o = eyeOf(g);
      const blk = g.raycast(o, pk.dir, g.reach(), false);
      const ent = g.rayEntity(o, pk.dir, g.mode === 'creative' ? 5 : 3);
      return ent && (!blk || ent.t < blk.t) ? ent.e : null;
    } catch (e) { return null; }
  }

  // 拾取点是否仍然有效：没有手指 / 屏幕被关掉 / 非 play 状态 → 一律回落原实现
  function validPick(g) {
    if (!tapPickOf(g)) { if (g.touchPick) g.touchPick = null; return null; }
    const pk = g.touchPick;
    if (!pk || !pk.dir) return null;
    if (g.state !== 'play' || (g.ui && g.ui.screen)) return null;
    const p = g.player;
    if (!p || p.deathTime > 0 || g.mode === 'spectator') return null;
    if (pk.untilTick !== undefined) { // 轻点：再多活一 tick，让这一下作用在点到的方块上
      if (g.tickCount > pk.untilTick) { if (g.touchPick === pk) g.touchPick = null; return null; }
      return pk;
    }
    const tc = g.ui && g.ui.touch;
    if (!tc || !tc.t) return null;
    for (const s of tc.t.values()) {
      if (s && s.kind === 'look' && s.pick === pk) return (s.ntMoved && !s.ntHold) ? null : pk; // 纯转视角：不拾取
    }
    if (g.touchPick === pk) g.touchPick = null; // 手指没了（end 事件没到）
    return null;
  }

  // ---- 长按 ---------------------------------------------------------------------------------
  function startHold(tc, s) {
    const g = tc.g, p = g.player;
    s.ntHold = true; s.holding = true;
    s.ntHadProg = false; s.ntRingDone = false;
    const held = p.inv && p.inv.held;
    const use = typeof touchHoldUse === 'function' && !!touchHoldUse(held);
    s.holdBtn = use ? 2 : 0;
    if (use) { g.mouseBtn[2] = true; g.useCd = 0; }
    else {
      g.mouseBtn[0] = true; g.mouseClicked0 = true; g.attackCd = Math.min(g.attackCd, 0);
      if (!g.target && !g.targetEntity) p.swing();
    }
    if (navigator.vibrate) try { navigator.vibrate(10); } catch (e) { }
  }

  // 长按期间：键保持按住；点到生物则持续攻击（方块挖掘靠 mouseBtn[0] 自己累积）
  function keepHold(tc, s) {
    const g = tc.g;
    if (!g || !g.mouseBtn) return;
    if (s.holdBtn === 2) g.mouseBtn[2] = true;
    else {
      g.mouseBtn[0] = true;
      if (g.targetEntity) g.mouseClicked0 = true; // 每次点击打一下，冷却由 attackCd 决定
    }
  }

  function holdTick(tc, now) {
    const g = tc.g;
    if (!g || !tc.playing() || g.mode === 'spectator' || !g.player) return;
    const m = modeOf(g);
    if (m === 'joystickAim') return; // 准星模式：只有攻击/交互按钮，长按屏幕不挖
    const t = typeof now === 'number' ? now : performance.now();
    for (const s of tc.t.values()) {
      if (!s || s.kind !== 'look') continue;
      if (s.ntHold) { keepHold(tc, s); continue; }
      if (s.ntMoved) continue; // 明显拖动过：只转视角，不算长按
      const t0 = s.ntT0 || (s.ntT0 = s.t0);
      if (t - t0 >= cfg.holdMs) startHold(tc, s);
    }
  }

  // ---- 安装 ---------------------------------------------------------------------------------
  let installed = false;
  let drawInstalled = false;

  // ---- 触点反馈（网易版原版）：短按 = 白色小圆点；长按 = 白色 2px 细圆环 + 环内浅蓝白半透明圆盘 ----
  // 画在 UI.prototype.drawChat 之后（与 touchring.js 同一层），坐标是 GUI 像素。
  function drawTouch(ui) {
    const g = ui && ui.game;
    if (!g || g.state !== 'play' || ui.screen) return;
    if (!tapPickOf(g)) return;
    const tc = ui.touch, c = ui.ctx;
    if (!tc || !tc.t || !c) return;
    const H = ui.h || 0;
    if (!(H > 0)) return;
    const R = H * 0.07, dot = H * 0.012; // 圆环直径 = ui.h * 0.14；小圆点半径 = ui.h * 0.012
    for (const s of tc.t.values()) {
      if (!s || s.kind !== 'look' || !s.pick) continue;
      const x = s.pick.x, y = s.pick.y;
      if (s.ntHold) {
        // 挖掘进度：方块裂纹之外再给一个圆盘；挖完（进度回到 0）就消失，下一块重新开始
        const b = g.breaking, prog = b && typeof b.progress === 'number' ? Math.max(0, Math.min(1, b.progress)) : 0;
        if (prog > 0) { s.ntHadProg = true; s.ntRingDone = false; }
        else if (s.ntHadProg) { s.ntHadProg = false; s.ntRingDone = true; }
        if (s.ntRingDone) continue;
        c.save();
        c.lineWidth = 2; c.strokeStyle = '#FFFFFF';
        c.beginPath(); c.arc(x, y, R, 0, Math.PI * 2); c.stroke();
        if (prog > 0) {
          c.fillStyle = 'rgba(200,225,255,0.55)';
          c.beginPath(); c.arc(x, y, Math.max(0.5, (R - 1) * prog), 0, Math.PI * 2); c.fill();
        }
        c.restore();
      } else if (!s.ntMoved) {
        // 短按：只在触点画一个白色小圆点，松手即消失
        c.save();
        c.fillStyle = '#FFFFFF';
        c.beginPath(); c.arc(x, y, Math.max(0.5, dot), 0, Math.PI * 2); c.fill();
        c.restore();
      }
    }
  }

  function installDraw() {
    if (drawInstalled) return true;
    if (typeof UI === 'undefined' || !UI.prototype) return false;
    const _drawChat = UI.prototype.drawChat;
    UI.prototype.drawChat = function () {
      const r = _drawChat.apply(this, arguments);
      try { drawTouch(this); } catch (e) { }
      return r;
    };
    drawInstalled = true;
    return true;
  }

  function install() {
    if (installed) return true;
    if (typeof Game === 'undefined' || typeof TouchControls === 'undefined') return false;
    let ok = false;
    try {
      // 1) updateTarget：有有效拾取点时用拾取射线覆盖目标，否则调用原实现
      const _ut = Game.prototype.updateTarget;
      Game.prototype.updateTarget = function () {
        const r = _ut.call(this);
        try {
          const pk = validPick(this);
          if (pk) {
            const o = eyeOf(this), d = pk.dir;
            this.target = this.raycast(o, d, this.reach(), false);
            const ent = this.rayEntity(o, d, this.mode === 'creative' ? 5 : 3);
            this.targetEntity = ent && (!this.target || ent.t < this.target.t) ? ent.e : null;
            this.targetPart = this.targetEntity ? ent.part : null;
          }
        } catch (e) { }
        return r;
      };

      const P = TouchControls.prototype;

      // 2) startPlay：落在世界画面上只记录拾取点，不触发任何点击
      const _startPlay = P.startPlay;
      P.startPlay = function (s) {
        const r = _startPlay.apply(this, arguments);
        try {
          if (s && s.kind === 'look' && (!this.on || this.on())) {
            s.ntT0 = performance.now(); s.ntHold = false; s.ntMoved = false;
            if (tapPickOf(this.g)) {
              s.pick = makePick(this.g, s.x, s.y, s.ntT0);
              this.g.touchPick = s.pick;
            } else { s.pick = null; if (this.g.touchPick) this.g.touchPick = null; }
          }
        } catch (e) { }
        return r;
      };

      // 3) movePlay：记录是否明显拖动；视角照常转，拾取点（世界方向）保持按下时不变
      const _movePlay = P.movePlay;
      P.movePlay = function (s, dx, dy) {
        try {
          if (s && s.kind === 'look') {
            const cx = typeof s.cx === 'number' ? s.cx : 0, cy = typeof s.cy === 'number' ? s.cy : 0;
            const sx = typeof s.sx === 'number' ? s.sx : 0, sy = typeof s.sy === 'number' ? s.sy : 0;
            if (Math.hypot(cx - sx, cy - sy) >= cfg.movePx) s.ntMoved = true;
          }
        } catch (e) { }
        return _movePlay.apply(this, arguments);
      };

      // 4) update：让原实现的 300ms 长按分支失效（holding 占位），长按改由 holdTick 判定
      const _update = P.update;
      P.update = function (now) {
        const blocked = [];
        try {
          for (const s of this.t.values()) if (s && s.kind === 'look' && !s.ntHold) { blocked.push(s); s.holding = s.holding || 'none'; }
        } catch (e) { }
        const r = _update.apply(this, arguments);
        try { for (const s of blocked) if (s.holding === 'none') s.holding = false; } catch (e) { }
        try { holdTick(this, now); } catch (e) { }
        return r;
      };

      // 5) endPlay：look 手指自己处理（轻点 / 松开长按），其余按钮调用原实现
      const _endPlay = P.endPlay;
      P.endPlay = function (s, cancel) {
        let handled = false;
        try {
          if (s && s.kind === 'look') {
            handled = true;
            const g = this.g, t = performance.now(), t0 = s.ntT0 || s.t0;
            const m = modeOf(g);
            if (s.ntHold) { try { g.mouseBtn[s.holdBtn] = false; } catch (e) { } }
            else if (!cancel && !s.ntMoved && t - t0 < cfg.tapMs && this.playing() && g.mode !== 'spectator') {
              if (m === 'joystickTap' || m === 'dpadTap') {
                // 点按拾取：点在生物上（或当前目标就是生物）→ 能交互就交互（上船/村民/展示框…），
                // 交互不成立再攻击一次；没有点中生物则使用 / 放置一次
                const ent = pickEntity(g, s.pick) || g.targetEntity;
                if (ent && g.touchTapEntity && g.touchTapEntity(ent)) { /* 实体交互已处理 */ }
                else if (typeof this.click === 'function') this.click(ent ? 0 : 2);
                // 拾取点再多活一 tick：这一下作用在点到的方块上，而不是准星上
                if (s.pick && g.touchPick === s.pick) s.pick.untilTick = g.tickCount + 1;
              } else if (m === 'dpadAim') {
                // 拆分控制：轻点屏幕任意处，作用于中心准星对准的生物（能交互先交互）或方块/空气（使用）
                const ent = g.targetEntity;
                if (ent && g.touchTapEntity && g.touchTapEntity(ent)) { /* 实体交互已处理 */ }
                else if (typeof this.click === 'function') this.click(ent ? 0 : 2);
              }
            }
            if (s.pick && g.touchPick === s.pick && s.pick.untilTick === undefined) g.touchPick = null;
            s.pick = null; s.ntHold = false; s.ntMoved = false; s.holding = false;
          }
        } catch (e) { handled = false; }
        if (handled) return;
        return _endPlay.apply(this, arguments);
      };

      // 6) reset：清掉拾取点
      const _reset = P.reset;
      P.reset = function () {
        const r = _reset.apply(this, arguments);
        try { if (this.g && this.g.touchPick) this.g.touchPick = null; } catch (e) { }
        return r;
      };

      installed = true; ok = true;
    } catch (e) { }
    try { installDraw(); } catch (e) { }
    return ok;
  }

  const api = {
    install,
    pick: { ray, ndc: ndcOf, selfCheck, entity: pickEntity },
    get cfg() { return cfg; },
    set(k, v) { if (k in cfg) { cfg[k] = v; saveCfg(); } },
  };
  try { window.NeteaseTouch = api; } catch (e) { }
  // 触点圆环由本文件自己画：把旧的 touchring.js 的圈关掉（只改内存里的开关，不写 localStorage）
  try { if (window.TouchRing && window.TouchRing.cfg) window.TouchRing.cfg.on = false; } catch (e) { }
  try { install(); } catch (e) { }
  try { installDraw(); } catch (e) { }
  // 页面脚本分批加载：Game / TouchControls 可能晚到，window load 时再装一次
  try { window.addEventListener('load', function () { try { install(); installDraw(); } catch (e) { } }); } catch (e) { }
  // （mobile.js / touchring.js 在 load 之前已经包装过 TouchControls.prototype；本页面的包装必须装在它们**之后**，
  //   才能处在最外层、拿到最终结果，所以再延迟一个宏任务重装一次 —— install() 里对已装好的包装做了标记，
  //   这里用 force 重新包装一次，保证 startPlay / endPlay / update 一定经过本层）
  const reinstall = function () {
    try {
      if (typeof Game === 'undefined' || typeof TouchControls === 'undefined') return;
      installed = false; drawInstalled = false;
      install(); installDraw();
    } catch (e) { }
  };
  try { setTimeout(reinstall, 0); } catch (e) { }
  try { window.addEventListener('load', function () { setTimeout(reinstall, 0); }); } catch (e) { }
})();
