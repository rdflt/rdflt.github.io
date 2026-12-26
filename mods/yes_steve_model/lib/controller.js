'use strict';
/* =========================================================================
 * controller.js —— 官方 YSM `*.animation_controllers.json` 的 Bedrock 状态机
 *
 * 自包含：不依赖 main.js / YSMAnim / YSMImport / YSMController 之外的任何变量，
 * 只做「能力探测」式地引用 root.Molang（浏览器 window.Molang / node globalThis.Molang）。
 * node 下可直接 (0,eval)(fs.readFileSync(path,'utf8')) 后使用 globalThis.YSMController。
 *
 * 官方结构（已核对 wine_fox / 08_sta / 14_momo / 16_tactics / 19_nine_tailed /
 * 22_elf 等 7 个样本，全部 format_version '1.19.0'）：
 *   { format_version, animation_controllers: {
 *       "player.post_main": {
 *         initial_state?: "default",                 // 可缺省；也可能是中文 state 名
 *         states: {
 *           "default": {
 *             animations: ["new_idle_empty", {"fight1_downbody":"ctrl.idle"}],
 *             transitions: [ { "idle1": "v.next_idle == 1 && ctrl.idle" } ],
 *             on_entry: ["v.foo = 1;"],
 *             on_exit:  ["v.next_idle = 0;"],
 *             blend_transition: 0.2                 // 也有 0.05；可缺省
 *           } } } } }
 *   - transitions 是数组，按声明顺序检查，第一个条件成立者获胜。
 *   - animations 元素可以是字符串，也可以是 {"animName":"条件"} 对象（取键名）。
 *   - on_entry / on_exit 是 Molang 语句字符串数组（赋值、return 等）。
 *   - 有的 controller 带 controller.animation. 前缀，有的 states 是空对象 {}，
 *     有的 transition 目标指向子 controller（找不到同名 state 时应忽略）。
 *
 * 导出（window.YSMController / globalThis.YSMController）：
 *   parse(input)                      → { machines: { name: { initial, states } } }
 *   Machine / create(parsed, name)    每实例独立状态
 *   pickIntent(parsed, eventName, ctx)
 * ------------------------------------------------------------------------- */
(function (root) {
  'use strict';

  // ---------------- 基础工具 ----------------
  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function num(v, dflt) { return (typeof v === 'number' && isFinite(v)) ? v : dflt; }

  /** 每次动态取，不缓存：允许先 eval controller.js、后挂 Molang（或反之）。 */
  function molang() {
    try { return (root && root.Molang && typeof root.Molang === 'object') ? root.Molang : null; }
    catch (e) { return null; }
  }

  /* 同类警告只发一次，避免每帧刷屏（模块级，所有 Machine 共享）。 */
  const WARNED = Object.create(null);
  function warnOnce(key, msg) {
    if (WARNED[key]) return;
    WARNED[key] = 1;
    try {
      if (typeof console !== 'undefined' && console.warn) console.warn('[YSMController] ' + msg);
    } catch (e) { /* 环境没有 console.warn 就静默 */ }
  }

  /** 保证 ctx 具备 q/v/ctrl/t/args，但不替换调用方已有的对象引用。 */
  function ensureCtx(ctx) {
    if (!isObj(ctx)) ctx = {};
    if (!isObj(ctx.q)) ctx.q = {};
    if (!isObj(ctx.v)) ctx.v = {};
    if (!isObj(ctx.ctrl)) ctx.ctrl = {};
    if (!isObj(ctx.t)) ctx.t = {};
    if (!Array.isArray(ctx.args)) ctx.args = [];
    return ctx;
  }

  // ---------------- parse / 归一化 ----------------

  /** animations 项 → 名字数组：字符串直接用；对象取键名（官方 {"anim":"cond"}）。 */
  function animNames(a) {
    const out = [];
    if (!Array.isArray(a)) return out;
    for (const it of a) {
      if (typeof it === 'string') { if (it) out.push(it); }
      else if (isObj(it)) for (const k of Object.keys(it)) if (k) out.push(k);
    }
    return out;
  }

  /** transitions → [{ to, cond }]，保持声明顺序；一个元素多键也按序展开。 */
  function normTransitions(t) {
    let arr = t;
    if (isObj(t)) arr = [t];              // 宽容：有些人写成对象而非数组
    const out = [];
    if (!Array.isArray(arr)) return out;
    for (const el of arr) {
      if (!isObj(el)) continue;
      for (const to of Object.keys(el)) {
        const c = el[to];
        out.push({ to: to, cond: (c === undefined || c === null) ? '' : String(c) });
      }
    }
    return out;
  }

  function scripts(s) {
    if (typeof s === 'string') return s.trim() ? [s] : [];
    if (!Array.isArray(s)) return [];
    return s.filter((x) => typeof x === 'string' && x.trim());
  }

  function normState(name, s) {
    if (!isObj(s)) s = {};
    const b = s.blend_transition;
    return {
      name: name,
      animations: animNames(s.animations),
      transitions: normTransitions(s.transitions),
      on_entry: scripts(s.on_entry),
      on_exit: scripts(s.on_exit),
      blend: (typeof b === 'number' && isFinite(b)) ? b : null,
    };
  }

  function pickInitial(def, states) {
    const ks = Object.keys(states);
    if (!ks.length) return null;
    if (typeof def.initial_state === 'string' && has(states, def.initial_state)) return def.initial_state;
    if (has(states, 'default')) return 'default';
    return ks[0];
  }

  function normMachine(def) {
    if (!isObj(def)) def = {};
    const raw = isObj(def.states) ? def.states : {};
    const states = {};
    for (const k of Object.keys(raw)) states[k] = normState(k, raw[k]);
    return { initial: pickInitial(def, states), states: states };
  }

  /** 判断一个值像不像「controller 定义」（无 animation_controllers 包装时的兜底）。 */
  function looksLikeMachine(v) {
    return isObj(v) && (isObj(v.states) || typeof v.initial_state === 'string');
  }

  /** 把一个「原始 controller 文件内容」里的 animation_controllers.* 收进 machines。 */
  function collectFile(src, machines) {
    if (!isObj(src)) return;
    const ac = src.animation_controllers;
    if (!isObj(ac)) return;
    for (const n of Object.keys(ac)) {
      if (isObj(ac[n])) machines[n] = normMachine(ac[n]);   // 同名 controller 后者覆盖
    }
  }

  /**
   * parse(controllers) → { machines: { "<controllerName>": { initial, states } } }
   *
   * 接受：
   *   - null / undefined / 空对象                    → { machines:{} }，不抛错
   *   - 单个原始 controller 文件 JSON                → 带 animation_controllers 的对象
   *   - 多个文件内容合并 { "<文件名>": <原始JSON> }  → 按 Object.keys 顺序，后者覆盖同名
   *   - 数组 [ <原始JSON>, ... ]
   *   - 直接 { "<controllerName>": {states:...} }   → 无 animation_controllers 包装
   *   - parse() 自身的结果                          → 幂等，浅拷贝 machines
   */
  function parse(controllers) {
    const out = { machines: {} };
    if (!controllers) return out;

    // 幂等：已经是 parse 的结果
    if (isObj(controllers) && isObj(controllers.machines) && !isObj(controllers.animation_controllers)) {
      for (const k of Object.keys(controllers.machines)) out.machines[k] = controllers.machines[k];
      return out;
    }
    if (Array.isArray(controllers)) {
      for (const it of controllers) collectFile(it, out.machines);
      return out;
    }
    if (!isObj(controllers)) return out;

    // 单个原始 controller 文件
    if (isObj(controllers.animation_controllers)) {
      collectFile(controllers, out.machines);
      return out;
    }

    const keys = Object.keys(controllers);
    // 直接就是 { controllerName: machineDef, ... } 映射
    if (keys.length && keys.every((k) => looksLikeMachine(controllers[k]))) {
      for (const n of keys) out.machines[n] = normMachine(controllers[n]);
      return out;
    }
    // 多个 controller 文件内容合并（主线程从 import 拿到后拼的形式）
    for (const k of keys) collectFile(controllers[k], out.machines);
    return out;
  }

  /** Machine / pickIntent 共用：不是 parse 结果就先 parse。 */
  function normalizeParsed(p) {
    if (isObj(p) && isObj(p.machines) && !isObj(p.animation_controllers)) return p;
    return parse(p);
  }

  // ---------------- Molang 求值 / 脚本降级 ----------------

  /* 无 Molang.program 时的简单赋值兜底： ^\s*(v|t|variable|query|q)\.([\w.]+)\s*=\s*(.+);?\s*$
     用非贪婪 (.+?) 让末尾分号被 ;? 吃掉；支持 v.roaming.eye 这类嵌套路径。 */
  const ASSIGN_RE = /^\s*(v|t|variable|query|q)\.([\w.]+)\s*=\s*(.+?)\s*;?\s*$/;
  const BASE = { v: 'v', variable: 'v', t: 't', query: 'q', q: 'q' };

  function setPath(obj, path, val) {
    const parts = String(path).split('.');
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      if (!isObj(o[k])) o[k] = {};
      o = o[k];
    }
    o[parts[parts.length - 1]] = val;
  }

  /** 赋值右侧求值：优先 Molang.compile，其次 Number(rhs)，都不行给 0。 */
  function evalRhs(rhs, ctx, M) {
    if (M && typeof M.compile === 'function') {
      try {
        const fn = M.compile(rhs);
        if (typeof fn === 'function') {
          const n = fn(ctx);
          return (typeof n === 'number' && isFinite(n)) ? n : 0;
        }
      } catch (e) { /* 落到 Number */ }
    }
    const n = Number(rhs);
    return isFinite(n) ? n : 0;
  }

  /**
   * 执行 on_entry / on_exit 语句数组。降级顺序（能力探测，不写死）：
   *   1) typeof Molang.program === 'function' → program(src).run(ctx)（真写回 ctx.v/t/q/...）
   *   2) 否则：正则兜底解析简单赋值，右侧用 compile 求值后写回 ctx
   *   3) 再否则：Molang.compile(src) 试一次（纯表达式 / 函数调用，不保证写回）
   *   4) 都没有 → 忽略，不抛错
   */
  function runScripts(list, ctx) {
    if (!Array.isArray(list) || !list.length) return;
    const M = molang();
    const hasProgram = !!(M && typeof M.program === 'function');
    for (const src of list) {
      if (typeof src !== 'string' || !src.trim()) continue;

      if (hasProgram) {
        try {
          const p = M.program(src);
          if (p && typeof p.run === 'function') { p.run(ctx); continue; }
        } catch (e) {
          warnOnce('program:' + src,
            'Molang.program 执行失败，改用降级路径: ' + ((e && e.message) || e));
        }
      }

      const m = ASSIGN_RE.exec(src);
      if (m) {
        const base = BASE[m[1]];
        if (isObj(ctx[base])) setPath(ctx[base], m[2], evalRhs(m[3], ctx, M));
        continue;
      }

      if (M && typeof M.compile === 'function') {
        try {
          const fn = M.compile(src);
          if (typeof fn === 'function') fn(ctx);
        } catch (e) { /* 忽略 */ }
      }
      // 无 Molang 且非简单赋值 → 忽略
    }
  }

  /** 按声明顺序求值 transitions，返回第一个成立者的目标名；无成立者返回 null。 */
  function evalTransitions(list, ctx) {
    if (!Array.isArray(list) || !list.length) return null;
    const M = molang();
    if (!M || typeof M.compile !== 'function') {
      warnOnce('no-molang',
        'root.Molang 不存在或缺 compile()，所有 transition 条件按 false 处理（每进程仅提示一次）');
      return null;
    }
    for (let i = 0; i < list.length; i++) {
      const tr = list[i];
      if (!tr || typeof tr.to !== 'string') continue;
      let fn = null;
      try { fn = M.compile(tr.cond); } catch (e) { fn = null; }
      if (typeof fn !== 'function') {
        warnOnce('compile:' + tr.cond,
          'transition 条件编译失败（按 false 处理）: ' + tr.cond);
        continue;   // 编译失败按 false，继续检查下一条
      }
      let val = 0;
      try { val = fn(ctx); } catch (e) {
        warnOnce('eval:' + tr.cond,
          'transition 条件求值抛错（按 false 处理）: ' + ((e && e.message) || e));
        val = 0;
      }
      if (val) return tr.to;    // 第一个条件成立者获胜
    }
    return null;
  }

  function blendOf(st) {
    return (st && typeof st.blend === 'number' && isFinite(st.blend)) ? st.blend : null;
  }

  // ---------------- Machine ----------------

  /**
   * 每个实例持有自己的 state / time（不同实体各自随机待机，互不干扰）。
   * 用构造函数 + 原型（而非 class 语法）以兼容较老的 JS 引擎。
   */
  function Machine(parsed, controllerName) {
    const p = normalizeParsed(parsed);
    this.parsed = p;
    const ms = p.machines;
    const names = Object.keys(ms);
    let pick = null;
    if (typeof controllerName === 'string' && controllerName && has(ms, controllerName)) {
      pick = controllerName;
    } else if (names.length) {
      pick = names[0];                 // 指定名不存在 → 用第一个 machine
    }
    this.name = pick;
    this.machine = pick ? ms[pick] : null;
    this.reset();
  }

  /**
   * 回到 initial state，时间清零，并让下一次 update 重新执行 initial 的 on_entry。
   * 注意：变量副作用写在主线程每帧传入、跨帧保留的 ctx.v 里，Machine 不持有 ctx，
   * 所以 reset() 不会（也不该）清空 ctx.v；它清的是「on_entry 已执行过」这个内部标记。
   * 若主线程要彻底清变量，请自行重建 ctx.v。
   */
  Machine.prototype.reset = function () {
    const m = this.machine;
    this._state = m ? m.initial : null;
    this._time = 0;
    this._entryPending = !!(m && this._state && m.states[this._state]);
    return this;
  };

  Object.defineProperty(Machine.prototype, 'state', {
    get: function () { return this._state; }, enumerable: true, configurable: true,
  });
  Object.defineProperty(Machine.prototype, 'time', {
    get: function () { return this._time; }, enumerable: true, configurable: true,
  });

  Machine.prototype._cur = function () {
    const m = this.machine;
    return (m && this._state) ? m.states[this._state] : null;
  };

  /**
   * 每帧推进。返回 { state, animations:[...], blend, changed }。
   * 切换后继续检查新 state 的 transitions（官方文档：空 state 可继续跳转），
   * 由「一帧最多 8 次」环路保护兜底。
   */
  Machine.prototype.update = function (dt, ctx) {
    const m = this.machine;
    const none = { state: this._state == null ? '' : this._state, animations: [], blend: 0.2, changed: false };
    if (!m || !this._state) return none;      // 没有 machine / states 为空：空结果，不抛错

    const c = ensureCtx(ctx);
    const d = num(dt, 0);
    if (d > 0) this._time += d;

    // 进入时执行一次 on_entry（构造 / reset 之后的第一次 update）
    if (this._entryPending) {
      this._entryPending = false;
      const st = this._cur();
      if (st) runScripts(st.on_entry, c);
    }

    let changed = false;
    let blend = 0.2;
    let switches = 0;

    for (;;) {
      const st = this._cur();
      if (!st) break;
      const to = evalTransitions(st.transitions, c);
      if (to === null) break;                       // 没有条件成立

      // 目标不是同名 state → 视作子 controller 引用 / 坏引用：忽略，本帧不再跳转
      if (!has(m.states, to)) {
        warnOnce('missing:' + this.name + ':' + to,
          'transition 目标 "' + to + '" 不在 "' + this.name + '" 的 states 里（可能是子 controller 引用），已忽略');
        break;
      }
      // 环路保护：一帧内最多切换 8 次，超过强制停
      if (switches >= 8) {
        warnOnce('loop:' + this.name,
          '一帧内切换超过 8 次，强制停止（疑似 state 环路），controller=' + this.name);
        break;
      }

      // 旧 state on_exit → 切换 → 新 state on_entry
      runScripts(st.on_exit, c);
      const nb = blendOf(m.states[to]);
      const ob = blendOf(st);
      blend = (nb !== null ? nb : (ob !== null ? ob : 0.2));   // 新 state 优先，其次旧 state，缺省 0.2
      this._state = to;
      this._time = 0;                                            // 新 state 刚开始
      this._entryPending = false;
      runScripts(m.states[to].on_entry, c);
      changed = true;
      switches++;
      // 不 break：继续检查新 state，允许链式跳转
    }

    const fin = this._cur();
    return {
      state: this._state,
      animations: fin ? fin.animations.slice() : [],            // 拷贝
      blend: changed ? blend : (blendOf(fin) !== null ? blendOf(fin) : 0.2),
      changed: changed,
    };
  };

  function create(parsed, name) { return new Machine(parsed, name); }

  // ---------------- 事件名 → controller/state 辅助映射 ----------------

  /**
   * pickIntent(parsed, eventName, ctx)
   * 官方 .molang 脚本事件名（player_ctrl_pre_parallel_3 / player_ctrl_swing /
   * controller.animation.player.parallel_0 等）与 controller 名并不一致，这里给一个
   * 启发式映射，方便主线程挑选要驱动的 machine；主线程完全可以不用。
   *
   * ctx 为预留形参（当前不参与求值，映射是确定性的），永远不会抛错：
   * 无匹配时返回 controller:null 的对象而不是 null。
   */
  function pickIntent(parsed, eventName, ctx) {
    const p = normalizeParsed(parsed);
    const names = Object.keys(p.machines);
    const empty = {
      event: '', token: '', controller: null, state: null,
      animations: [], blend: 0.2, candidates: [],
    };
    if (!names.length || typeof eventName !== 'string' || !eventName.trim()) return empty;

    const ev = eventName.trim().replace(/\.molang\s*$/i, '');
    let norm = ev.replace(/^controller\.animation\./i, '');
    // 官方 Coded controller override 的命名：controller 名里的 '.' 换成 '_ctrl_'
    // 作为事件名（player.post_main → player_ctrl_post_main），这里反向还原。
    norm = norm.replace(/_ctrl_/g, '.');
    // 兜底：形如 player_ctrl_swing 但模型里 controller 就叫 swing 的情况
    if (/^player_ctrl_/i.test(norm)) norm = norm.replace(/^player_ctrl_/i, '');
    const tail = norm.split('.').pop();

    const scored = [];
    for (const n of names) {
      const nn = n.replace(/^controller\.animation\./i, '');
      const ntail = nn.split('.').pop();
      let s = 0;
      if (n === ev || nn === norm) s = 100;
      else if (ntail === tail || nn === tail) s = 80;
      else if (tail && nn.indexOf(tail) >= 0) s = 60;
      else if (norm && norm.indexOf(nn) >= 0) s = 50;
      else if (nn && nn.indexOf(norm) >= 0) s = 40;
      if (s > 0) scored.push({ name: n, score: s });
    }
    scored.sort((a, b) => b.score - a.score);
    const candidates = scored.map((x) => x.name);
    const best = scored.length ? scored[0].name : null;
    if (!best) {
      empty.event = ev; empty.token = tail;
      return empty;
    }
    const mm = p.machines[best];
    const sname = mm.initial;
    const st = sname ? mm.states[sname] : null;
    const b = blendOf(st);
    return {
      event: ev,
      token: tail,
      controller: best,
      state: sname || null,
      animations: st ? st.animations.slice() : [],
      blend: b !== null ? b : 0.2,
      candidates: candidates,
    };
  }

  // ---------------- 对外 ----------------
  root.YSMController = {
    version: '1.0.0',
    parse: parse,
    Machine: Machine,
    create: create,
    pickIntent: pickIntent,
  };
})(typeof window !== 'undefined' ? window : globalThis);
