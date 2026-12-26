'use strict';
// ---------------------------------------------------------------------------
// 网易版式触控：长按任意位置 = 挖掘 / 攻击 / 交互。
//   · 长按阈值可调（默认 280ms，比原来 300ms 略跟手），按下即在按点显示一个大小固定的白圈；
//   · 圈内用「反转色」（difference 合成）画一个圆，挖掘进度越高圆越大，挖完即消失；
//   · 只读外挂：包装 TouchControls.prototype.update / startPlay / endPlay 与 UI.prototype.drawChat，
//     不改原实现；任何异常都吞掉，绝不影响原有触控与玩法。
// ---------------------------------------------------------------------------
const TouchRing = (() => {
  const CFG_KEY = 'opusmc-touch-ring';
  const DEF = { on: true, holdMs: 280, radius: 13, stroke: 1.5, tapMs: 350 };
  let cfg = Object.assign({}, DEF);
  try { const s = JSON.parse(localStorage.getItem(CFG_KEY) || 'null'); if (s && typeof s === 'object') cfg = Object.assign({}, DEF, s); } catch (e) { }
  const save = () => { try { localStorage.setItem(CFG_KEY, JSON.stringify(cfg)); } catch (e) { } };
  const clampN = (v, a, b) => Math.max(a, Math.min(b, v));

  // 当前按住的那根手指（只有一根画圈）
  let cur = null;          // { x, y, t0, holding, done, fade }
  let installed = false;

  function touchOf(tc) {
    try { for (const s of tc.t.values()) if (s && s.kind === 'look' && !s.moved) return s; } catch (e) { }
    return null;
  }

  function install() {
    if (installed || typeof TouchControls === 'undefined' || typeof UI === 'undefined') return false;
    installed = true;

    // ---- 长按计时：把原实现的 300ms 阈值换成可配的 holdMs ----
    const _update = TouchControls.prototype.update;
    TouchControls.prototype.update = function (now) {
      try {
        const shift = 300 - cfg.holdMs;
        if (cfg.on && shift) for (const s of this.t.values()) if (s && s.kind === 'look' && !s.holding && !s.__tr) { s.t0 -= shift; s.__tr = true; }
      } catch (e) { }
      const r = _update.apply(this, arguments);
      try {
        if (!cfg.on) { cur = null; return r; }
        const s = touchOf(this);
        if (!s) { if (cur && !cur.holding) cur = null; else if (cur && cur.done) cur = null; return r; }
        if (!cur || cur.id !== s) cur = { id: s, x: s.x0, y: s.y0, t0: s.t0, holding: false, done: false, fade: 1 };
        if (s.holding && !cur.holding) { cur.holding = true; if (navigator.vibrate) try { navigator.vibrate(8); } catch (e) { } }
      } catch (e) { }
      return r;
    };

    // ---- 松手：圈消失 ----
    const _endPlay = TouchControls.prototype.endPlay;
    TouchControls.prototype.endPlay = function (s, cancel) {
      const r = _endPlay.apply(this, arguments);
      try { if (cur && (!s || s.kind === 'look')) cur = null; } catch (e) { }
      return r;
    };
    const _onEnd = TouchControls.prototype.onEnd;
    TouchControls.prototype.onEnd = function (e, cancel) {
      const r = _onEnd.apply(this, arguments);
      try { if (!e.touches || !e.touches.length) cur = null; } catch (e) { }
      return r;
    };

    // ---- 画圈：跟在聊天层之后画 ----
    const _drawChat = UI.prototype.drawChat;
    UI.prototype.drawChat = function () {
      const r = _drawChat.apply(this, arguments);
      try { if (cfg.on) draw(this); } catch (e) { }
      return r;
    };
    return true;
  }

  function progress(g) {
    try {
      const b = g && g.breaking;
      if (b && typeof b.progress === 'number' && b.progress > 0) return clampN(b.progress, 0, 1);
    } catch (e) { }
    return 0;
  }

  function draw(ui) {
    if (!cur || !cur.holding) return;
    const g = ui.game;
    if (!g || g.state !== 'play' || g.ui.screen) { cur = null; return; }
    const c = ui.ctx;
    if (!c) return;
    const p = progress(g);
    // 挖完 / 目标换了：圈消失
    if (cur.hadProg && p === 0 && !g.target && !g.targetEntity) { cur = null; return; }
    if (p > 0) cur.hadProg = true;
    const R = cfg.radius, x = cur.x, y = cur.y;
    c.save();
    // 外圈：固定大小的白圈
    c.lineWidth = cfg.stroke;
    c.strokeStyle = 'rgba(255,255,255,0.92)';
    c.beginPath(); c.arc(x, y, R, 0, Math.PI * 2); c.stroke();
    c.strokeStyle = 'rgba(0,0,0,0.35)';
    c.beginPath(); c.arc(x, y, R + cfg.stroke, 0, Math.PI * 2); c.stroke();
    // 内圈：反转色圆，进度越高越大
    if (p > 0) {
      c.globalCompositeOperation = 'difference';
      c.fillStyle = '#FFFFFF';
      c.beginPath(); c.arc(x, y, Math.max(0.5, (R - cfg.stroke) * p), 0, Math.PI * 2); c.fill();
    }
    c.restore();
  }

  return {
    install, get cfg() { return cfg; },
    set(k, v) { cfg[k] = v; save(); },
    get state() { return cur; },
  };
})();
window.TouchRing = TouchRing;
try { TouchRing.install(); } catch (e) { console.warn('TouchRing install failed', e); }
// 页面脚本是分批加载的：UI / TouchControls 晚到时再装一次
try { window.addEventListener('load', () => { try { TouchRing.install(); } catch (e) { } }); } catch (e) { }
