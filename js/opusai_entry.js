'use strict';
// ---------------------------------------------------------------------------
// opusai_entry.js — 手机上的 AI 入口（触控屏没有键盘，按 V 打不开 AI）
//
// 现状（已核对源码）：
//   · controls.js:59 的 `case 'companion'`（AI 伙伴，默认键 V）是**唯一**能直接打开 AI 聊天窗的入口，
//     手机上没有物理键盘 → 触屏玩家根本打不开。
//   · 暂停菜单（screens.js:606-624）里有「鲸鲸」按钮，但要先按暂停键、
//     再在菜单里找，小屏上很容易被忽略；而且「鲸鲸」按钮只有 Companion.shown 为真时才出现。
//   · 快捷栏右侧的「…」按钮（touch.js:315 L.inv）现在打开背包。
//
// 这里只做一件事：在触屏 HUD 上加一个 AI 键，走原版的按钮绘制与命中逻辑，
// 不改动 touch.js / mobile.js / screens.js / companion.js 任何一个字节 —— 全部通过包装实现。
//
// 加的键：
//   · 屏幕顶部左侧的聊天键（L.chat）正下方再加一个「AI」键，与 L.emote（表情）并排，
//     不占用任何原有键位、不改变原有布局比例；
//   · 按下后：游戏内 → 直接打开 AI 聊天窗（CompanionChatScreen）；不在游戏内 → 打开「AI 伙伴」设置页。
//
// 兼容旧 WebView：不使用 ?? / ?. / ||= / Object.hasOwn / .at() / replaceAll。
// ---------------------------------------------------------------------------
(function (root) {
  if (typeof TouchControls === 'undefined') return;

  var patchedLayout = false, patchedStart = false, patchedEnd = false, patchedButton = false, patchedDraw = false;

  // ---- 1. 布局：多算一个 AI 键 ----
  function patchLayout() {
    if (patchedLayout) return;
    patchedLayout = true;
    var lay = TouchControls.prototype.layout;
    TouchControls.prototype.layout = function () {
      var L = lay.call(this), W = L.W || this.ui.w, H = L.H || this.ui.h;
      // 与 L.chat / L.emote 同一列、同样式（官方基岩版方形按钮），放在 emote 下面
      var gap = (L.gp || 2);
      L.ai = { x: L.chat.x, y: L.emote.y + L.emote.h + gap, w: L.chat.w, h: L.chat.h };
      // 小地图的矩形：extras.js 的 startPlay 包装会拦截落在小地图上的手指并标成 button('minimap')，
      // 但 endPlay 的复核用的是 this.L[s.btn] —— layout 里原本没有 L.minimap，复核恒 false，
      // 于是「长按小地图开路标」永远不触发，而且被小地图盖住的聊天键上半截也是死区。
      // 这里补上矩形（只补字段，不改 touch.js / extras.js）。
      try {
        if (typeof Minimap !== 'undefined' && Minimap.on && Minimap.on(this.g)) L.minimap = Minimap.rect(this.ui);
      } catch (e) { }
      // 安全区：chat / emote 已由 mobile.js 移入安全区，ai 跟随它们，不再重复偏移
      // 玩家的布局编辑器如果给了 ai 偏移 / 缩放，照用（与其它键同一套逻辑）
      try {
        var st = this.g.settings, off = (st && st.touchLayout) || {}, o = off.ai;
        if (o && L.ai.x !== undefined) { L.ai.x = Math.max(0, Math.min(W - L.ai.w, L.ai.x + o[0])); L.ai.y = Math.max(0, Math.min(H - L.ai.h, L.ai.y + o[1])); }
        var sc = (st && st.touchScale) || {}, k = sc.ai === undefined ? 1 : Math.max(0.5, Math.min(4, +sc.ai || 1));
        if (k !== 1) {
          var cx = L.ai.x + L.ai.w / 2, cy = L.ai.y + L.ai.h / 2;
          L.ai.w = Math.min(W, Math.round(L.ai.w * k)); L.ai.h = Math.min(H, Math.round(L.ai.h * k));
          L.ai.x = Math.max(0, Math.min(W - L.ai.w, Math.round(cx - L.ai.w / 2)));
          L.ai.y = Math.max(0, Math.min(H - L.ai.h, Math.round(cy - L.ai.h / 2)));
        }
      } catch (e) { }
      return L;
    };
  }

  // ---- 2. 命中：HUD 按钮优先于小地图与摇杆热区 ----
  // 本包装在 extras.js（拦小地图）之外层，所以在这里先判按钮、命中就直接返回，
  // 被小地图盖住的那部分聊天键不再落进小地图的死区。
  function patchStart() {
    if (patchedStart) return;
    patchedStart = true;
    var sp = TouchControls.prototype.startPlay;
    TouchControls.prototype.startPlay = function (s) {
      try {
        var L = this.layout();
        if (L && this.hitL) {
          if (L.ai && this.hitL(L.ai, s.x, s.y, 1)) { s.kind = 'button'; s.btn = 'ai'; return; }
          // 小地图开着时，落在小地图矩形内、但同时属于某个 HUD 按钮的触点归按钮
          if (L.minimap && s.x >= L.minimap.x && s.x < L.minimap.x + L.minimap.w && s.y >= L.minimap.y && s.y < L.minimap.y + L.minimap.h) {
            var ids = ['chat', 'emote', 'pause', 'view', 'report'];
            for (var i = 0; i < ids.length; i++) if (L[ids[i]] && this.hitL(L[ids[i]], s.x, s.y, 1)) { s.kind = 'button'; s.btn = ids[i]; return; }
          }
        }
      } catch (e) { }
      return sp.apply(this, arguments);
    };
  }

  // endPlay 里 `case 'button'` 用 `this.hitL(this.L[s.btn], s.x, s.y)` 复核命中，
  // 所以 AI 键必须在 endPlay 的 button 分支里也能触发 —— 这里直接包 endPlay，
  // 不依赖 touch.js 里那条 switch 的写法。
  function patchEnd() {
    if (patchedEnd) return;
    patchedEnd = true;
    var ep = TouchControls.prototype.endPlay;
    TouchControls.prototype.endPlay = function (s, cancel) {
      try {
        if (s && s.kind === 'button' && s.btn === 'ai' && !cancel) {
          var L = this.L || this.layout();
          if (L && L.ai && this.hitL && this.hitL(L.ai, s.x, s.y)) { openAI(this.g); return; }
        }
      } catch (e) { }
      return ep.apply(this, arguments);
    };
  }

  // ---- 3. 按下后做什么 ----
  function openAI(g) {
    try {
      if (typeof Companion === 'undefined') { g.ui.message('AI 组件没有加载', '#FF8080'); return; }
      // 游戏内：直接进聊天窗；不在游戏内：进「AI 伙伴」设置页（里面能配 API、开关）
      if (g.state === 'play' && typeof CompanionChatScreen !== 'undefined' && Companion.shown) {
        g.ui.hideInput && g.ui.hideInput();
        g.ui.open(new CompanionChatScreen(g));
        return;
      }
      if (typeof CompanionScreen !== 'undefined') { g.ui.open(new CompanionScreen(g, null)); return; }
    } catch (e) {
      try { g.ui.message('打开 AI 失败：' + (e && e.message || e), '#FF8080'); } catch (e2) { }
    }
  }

  function patchButton() {
    if (patchedButton) return;
    patchedButton = true;
    var bt = TouchControls.prototype.button;
    TouchControls.prototype.button = function (id) {
      if (id === 'ai') { openAI(this.g); return; }
      return bt.apply(this, arguments);
    };
  }

  // ---- 4. 画：与其它玻璃键同一套外观 ----
  function patchDraw() {
    if (patchedDraw) return;
    patchedDraw = true;
    var dr = TouchControls.prototype.draw;
    TouchControls.prototype.draw = function (ui) {
      var r = dr.call(this, ui);
      try {
        if (!this.on() || this.g.state !== 'play' || ui.screen || !this.L || !this.L.ai) return r;
        var c = ui.ctx;
        // 官方基岩版按钮底框 + 像素 AI 字样（ui/touch/ai.png，程序绘制，不是 AI 生图）
        var on = false;
        try { for (var s of this.t.values()) if (s && s.kind === 'button' && s.btn === 'ai') on = true; } catch (e2) { }
        c.save();
        c.globalAlpha = this.g.settings.touchOpacity === undefined ? 0.7 : this.g.settings.touchOpacity;
        if (typeof this.btn === 'function') this.btn(c, this.L.ai, 'ai', on);
        else if (typeof this.btnRaw === 'function') this.btnRaw(c, this.L.ai.x, this.L.ai.y, this.L.ai.w, this.L.ai.h, 'ai', on);
        c.restore();
      } catch (e) { }
      return r;
    };
  }

  function install() {
    patchLayout(); patchStart(); patchEnd(); patchButton(); patchDraw();
  }
  install();
  // touch.js / mobile.js 在本文件之前加载，但 Game 可能晚到：load 时再装一次
  try { root.addEventListener('load', install); } catch (e) { }
  try { root.addEventListener('DOMContentLoaded', install); } catch (e) { }
  try { root.OpusAIEntry = { install: install, open: openAI }; } catch (e) { }
})(typeof window !== 'undefined' ? window : globalThis);
