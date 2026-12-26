'use strict';
/* =========================================================================
 * molang.js —— YSM-Lite 的 Molang 极简求值器 + 语句程序（program）
 *
 * 【原有能力，完全保留】
 *   compile / context / tokenize / parse 四个导出与全部表达式行为不变：
 *   数字 / 字符串、变量 (variable.x / v.x / v.x.y)、查询 (query.x / q.x)
 *   + - * / %  一元 -   ?:   &&  ||  !  ==  !=  <  <=  >  >=
 *   math.sin/cos/... 括号、逗号。三角函数仍是「角度制」。
 *
 * 【新增能力】
 *   program(src)  → { run(ctx), reset(), state }，编译官方 .molang 「语句程序」：
 *     分号序列 / { ... } 块 / 赋值（v.x、v.x.y、t.x、variable.x、query.x、args[i]）
 *     / return expr; / 表达式语句 / 三元语句（cond ? {..} : {..}，可省略 else 分支）
 *     解析失败不抛给调用方，返回空程序并 console.warn 一次。
 *   bindState(stateObj) → 给「表达式求值」挂全局弹簧状态。
 *
 * 【弹簧状态如何挂到表达式求值（采用方案）】
 *   弹簧状态一律存在 ctx.__phys（一个普通对象，key → 状态）里：
 *     - program 实例自带 state.phys；run(ctx) 在 ctx.__phys 缺省时令其指向 state.phys。
 *     - compile(expr) 得到的 f(ctx) 里，若 ctx.__phys 存在就用它，否则回退到
 *       Molang.bindState(obj) 设置的全局对象，再否则给该 ctx 建一个。
 *   调用方两种用法：
 *     (a) 共享同一对象：把 p.state.phys 同时挂到 run 的 ctx 和 compile 的 ctx：
 *         const p = Molang.program(src);
 *         const ctx = { v, t, q, args, ctrl, actions, ysm, __phys: p.state.phys };
 *         p.run(ctx);  Molang.compile('ysm.second_order(...)')(ctx);   // 同一份弹簧状态
 *     (b) 一次性绑定：Molang.bindState(p.state.phys)，之后所有 compile 的 f(ctx)
 *         （ctx 不带 __phys 时）自动用这份状态；Molang.bindState(null) 解除。
 *   每个 program 实例默认用自己的 state.phys，互不串；只有显式传同一个 __phys 才共享。
 *
 * 未实现的函数（query.position 等）继续按「返回 0 + 首次 console.warn」处理。
 * ========================================================================= */
(function (root) {
  const CACHE = new Map();
  const MAX_CACHE = 4096;

  // 供 callSpecial / bindState 使用（必须在任何求值发生前初始化）
  const UNHANDLED = {};
  const SPECIAL = new Set([
    'ysm.second_order', 'ysm.first_order', 'ysm.play_sound', 'ysm.particle',
    'ysm.bone_rot', 'ysm.bone_pivot_abs',
    'ysm.abs_particle', 'ysm.sync', 'ysm.defer',
    'ctrl.set_animation', 'ctrl.use', 'ctrl.emote',
    'ctrl.idle', 'ctrl.playing_extra_animation',
  ]);
  let BOUND_PHYS = null;

  // ---------------- 词法 ----------------
  // token: { t: 'num'|'str'|'id'|'op', v }
  const isDigit = (c) => c >= '0' && c <= '9';
  const isIdentStart = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '.' || c === '$';
  const isIdent = (c) => isIdentStart(c) || isDigit(c);

  function tokenize(src) {
    const out = [];
    let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
      // 数字：1 1.5 .5 1e-3
      if (isDigit(c) || (c === '.' && isDigit(src[i + 1]))) {
        let j = i;
        while (j < n && isDigit(src[j])) j++;
        if (src[j] === '.') { j++; while (j < n && isDigit(src[j])) j++; }
        if (src[j] === 'e' || src[j] === 'E') {
          let k = j + 1;
          if (src[k] === '+' || src[k] === '-') k++;
          if (isDigit(src[k])) { k++; while (k < n && isDigit(src[k])) k++; j = k; }
        }
        out.push({ t: 'num', v: parseFloat(src.slice(i, j)) });
        i = j;
        continue;
      }
      // 字符串
      if (c === '"' || c === "'") {
        const q = c;
        let j = i + 1, s = '';
        while (j < n && src[j] !== q) { s += src[j]; j++; }
        out.push({ t: 'str', v: s });
        i = j + 1;
        continue;
      }
      // 标识符：query.anim_time / variable.foo / math.sin
      if (isIdentStart(c)) {
        let j = i;
        while (j < n && isIdent(src[j])) j++;
        let name = src.slice(i, j);
        // ysm.bone_rot('AllBody').x / ysm.bone_pivot_abs('SwordLocater').y：
        // 官方包用「函数结果取分量」的写法（27 包共 274 处，全是头发物理）。
        // 表达式求值器只吐数字，这里在词法阶段就把
        //   func ( 'Bone' ) . x
        // 合并成一个标识符 func#Bone#x，交给 ident 直接求值。
        if (/^ysm\.bone_(rot|pivot_abs)$/i.test(name)) {
          let k = j;
          while (k < n && (src[k] === ' ' || src[k] === '\t')) k++;
          if (src[k] === '(') {
            k++;
            while (k < n && (src[k] === ' ' || src[k] === '\t')) k++;
            const q0 = src[k];
            if (q0 === '"' || q0 === "'") {
              let m2 = k + 1, bone = '';
              while (m2 < n && src[m2] !== q0) { bone += src[m2]; m2++; }
              m2++;
              while (m2 < n && (src[m2] === ' ' || src[m2] === '\t')) m2++;
              if (src[m2] === ')') {
                m2++;
                while (m2 < n && (src[m2] === ' ' || src[m2] === '\t')) m2++;
                if (src[m2] === '.') {
                  const comp = src[m2 + 1];
                  if (comp && /[A-Za-z]/.test(comp)) {
                    out.push({ t: 'id', v: name + '#' + bone + '#' + comp });
                    i = m2 + 2;
                    continue;
                  }
                }
              }
            }
          }
        }
        out.push({ t: 'id', v: name });
        i = j;
        continue;
      }
      // 运算符 / 括号
      const two = src.slice(i, i + 2);
      if (two === '&&' || two === '||' || two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '??') {
        out.push({ t: 'op', v: two }); i += 2; continue;
      }
      if ('+-*/%<>!?:(),[]=;'.indexOf(c) >= 0) { out.push({ t: 'op', v: c }); i++; continue; }
      // 别的字符（-> 之类）：整个表达式判为不支持
      throw new Error('molang: unsupported char ' + c);
    }
    return out;
  }

  // ---------------- 语法 ----------------
  // 优先级：?: < || < && < 比较 < +- < */% < 一元 < 后缀
  function parse(src) {
    const ts = tokenize(src);
    let p = 0;
    const peek = () => ts[p];
    const eat = (v) => { const t = ts[p]; if (t && t.t === 'op' && t.v === v) { p++; return true; } return false; };

    function ternary() {
      const c = or();
      if (eat('?')) {
        // 官方包里存在大量「缺 else 分支」的写法（q.is_sneaking?3、
        // (ysm.head_yaw>0?-ysm.head_yaw) 之类，27 个内置包共 528 处）。
        // YSM 自己的求值器把它们当「条件不成立时取 0」，这里照做：
        // 先按完整三元的文法试解析 then 分支，没有 ':' 就回退成 or() + else=0。
        const mark = p;
        let a = null, hasElse = false, b = null;
        try {
          a = ternary();
          hasElse = eat(':');
        } catch (err) { hasElse = false; }
        if (!hasElse) { p = mark; a = or(); b = { k: 'n', v: 0 }; }
        else b = ternary();
        return { k: '?:', c, a, b };
      }
      return c;
    }
    function or() {
      let a = and();
      for (;;) {
        if (eat('||') || eat('??')) { const b = and(); a = { k: 'or', a, b }; } else break;
      }
      return a;
    }
    function and() {
      let a = cmp();
      while (eat('&&')) { const b = cmp(); a = { k: 'and', a, b }; }
      return a;
    }
    function cmp() {
      let a = add();
      for (;;) {
        const t = peek();
        if (t && t.t === 'op' && ('< > == != <= >='.split(' ')).indexOf(t.v) >= 0) { p++; const b = add(); a = { k: t.v, a, b }; }
        else break;
      }
      return a;
    }
    function add() {
      let a = mul();
      for (;;) {
        const t = peek();
        if (t && t.t === 'op' && (t.v === '+' || t.v === '-')) { p++; const b = mul(); a = { k: t.v, a, b }; } else break;
      }
      return a;
    }
    function mul() {
      let a = unary();
      for (;;) {
        const t = peek();
        if (t && t.t === 'op' && (t.v === '*' || t.v === '/' || t.v === '%')) { p++; const b = unary(); a = { k: t.v, a, b }; } else break;
      }
      return a;
    }
    function unary() {
      if (eat('-')) return { k: 'neg', a: unary() };
      if (eat('!')) return { k: 'not', a: unary() };
      if (eat('+')) return unary();
      return prim();
    }
    function prim() {
      const t = peek();
      if (!t) throw new Error('molang: unexpected end');
      if (t.t === 'num') { p++; return { k: 'n', v: t.v }; }
      if (t.t === 'str') { p++; return { k: 's', v: t.v }; }
      if (t.t === 'id') {
        p++;
        if (eat('(')) { // 函数调用
          const args = [];
          if (!eat(')')) {
            for (;;) { args.push(ternary()); if (eat(',')) continue; eat(')'); break; }
          }
          return { k: 'call', name: t.v.toLowerCase(), args };
        }
        return { k: 'id', name: t.v };
      }
      if (eat('(')) { const e = ternary(); eat(')'); return e; }
      throw new Error('molang: unexpected token ' + t.v);
    }

    // 赋值表达式：官方在 rotation 里直接写 "v.s=24"、"v.f=1/3" 这种（YSM 的
    // 求值器把它当「赋值并返回右值」）。放在最外层，右结合，等价于语句里的赋值。
    function assignExpr() {
      const left = ternary();
      if (eat('=')) {
        const t = lvalueOf(left);
        if (!t) return left;             // 不是合法左值就当比较用，不报错
        return { k: 'assign', t, e: assignExpr() };
      }
      return left;
    }
    const ast = assignExpr();
    // 官方也把「多条语句」直接塞进 rotation（"(v.qh==1?(0))+(v.jump?(0));"、
    // "v.bv=0;v.by=0;"），YSM 的求值器按顺序执行、取最后一个值。
    let list = null;
    while (eat(';')) {
      if (p >= ts.length) break;          // 末尾分号：正常结束
      const nx = assignExpr();
      (list || (list = [ast])).push(nx);
    }
    if (p < ts.length) throw new Error('molang: trailing tokens');
    if (list) return { k: 'seq', list };
    return ast;
  }

  // ---------------- 求值 ----------------
  // ctx: { v: 变量表, q: 查询表 }
  // Bedrock 的三角函数吃的是「度」，不是弧度
  const D = Math.PI / 180, R = 180 / Math.PI;
  const MATH = {
    sin: (a) => Math.sin(a * D), cos: (a) => Math.cos(a * D), tan: (a) => Math.tan(a * D),
    asin: (a) => Math.asin(a) * R, acos: (a) => Math.acos(a) * R, atan: (a) => Math.atan(a) * R,
    atan2: (a, b) => Math.atan2(a, b) * R,
    abs: Math.abs, floor: Math.floor, ceil: Math.ceil, round: Math.round,
    sqrt: Math.sqrt, exp: Math.exp, ln: Math.log, pow: Math.pow, sign: Math.sign,
    min: Math.min, max: Math.max, mod: (a, b) => a % b,
    clamp: (a, b, c) => Math.min(Math.max(a, b), c),
    lerp: (a, b, t) => a + (b - a) * t,
    hermite: (a, b, t) => { const s = t * t * (3 - 2 * t); return a + (b - a) * s; },
    random: (a, b) => (a === undefined ? Math.random() : b === undefined ? Math.random() * a : a + Math.random() * (b - a)),
    // degrees/radians：Bedrock 里常见
    degrees: (a) => a * 180 / Math.PI, radians: (a) => a * Math.PI / 180,
    // ---- 官方 .molang 常用补充（program / compile 共用；三角函数仍为角度制） ----
    random_integer: (a, b) => {
      if (a === undefined) return Math.floor(Math.random() * 2);
      const lo = Math.ceil(num(a));
      const hi = b === undefined ? Math.floor(num(a)) : Math.floor(num(b));
      const low = Math.min(lo, hi), high = Math.max(lo, hi);
      return low + Math.floor(Math.random() * (high - low + 1));
    },
    trunc: (a) => Math.trunc(num(a)),
    die_roll: (n, sides) => {
      const N = Math.min(1000, Math.max(0, Math.floor(num(n))));
      const S = Math.max(1, Math.floor(num(sides) || 6));
      let sum = 0;
      for (let i = 0; i < N; i++) sum += 1 + Math.floor(Math.random() * S);
      return sum;
    },
    // 实现不了也不抛错：这里给出 t*t*(3-2t) 的平滑权重（参数个数不定也兼容）
    hermite_blend: (t) => { const x = num(t); return x * x * (3 - 2 * x); },
  };

  function ev(n, ctx) {
    switch (n.k) {
      case 'n': return n.v;
      case 's': return n.v;
      case 'neg': return -ev(n.a, ctx);
      case 'not': return ev(n.a, ctx) ? 0 : 1;
      // 改动：允许省略 else 分支（b 为 null 时按 0）；原有节点 a/b 齐全，行为不变
      case '?:': return ev(n.c, ctx) ? (n.a ? ev(n.a, ctx) : 0) : (n.b ? ev(n.b, ctx) : 0);
      case 'or': return (ev(n.a, ctx) || ev(n.b, ctx)) ? 1 : 0;
      case 'and': return (ev(n.a, ctx) && ev(n.b, ctx)) ? 1 : 0;
      case '+': return num(ev(n.a, ctx)) + num(ev(n.b, ctx));
      case '-': return num(ev(n.a, ctx)) - num(ev(n.b, ctx));
      case '*': return num(ev(n.a, ctx)) * num(ev(n.b, ctx));
      case '/': { const d = num(ev(n.b, ctx)); return d === 0 ? 0 : num(ev(n.a, ctx)) / d; }
      case '%': { const d = num(ev(n.b, ctx)); return d === 0 ? 0 : num(ev(n.a, ctx)) % d; }
      case '<': return ev(n.a, ctx) < ev(n.b, ctx) ? 1 : 0;
      case '<=': return ev(n.a, ctx) <= ev(n.b, ctx) ? 1 : 0;
      case '>': return ev(n.a, ctx) > ev(n.b, ctx) ? 1 : 0;
      case '>=': return ev(n.a, ctx) >= ev(n.b, ctx) ? 1 : 0;
      case '==': return ev(n.a, ctx) == ev(n.b, ctx) ? 1 : 0;
      case '!=': return ev(n.a, ctx) != ev(n.b, ctx) ? 1 : 0;
      case 'id': return ident(n.name, ctx);
      case 'call': {
        const a = n.args.map((x) => ev(x, ctx));
        // 只有特殊函数才进入新逻辑：普通 math.* 调用完全沿用原路径，
        // 保证 compile(...)() 无 ctx 调用纯函数等既有行为一字不变。
        if (SPECIAL.has(n.name)) {
          const sp = callSpecial(n.name, a, ctx);
          if (sp !== UNHANDLED) return sp;
        }
        // 模组通过 Molang.register('name', fn) 注册的自定义函数（C3 事件 API）。
        // 放在 math.* 之前，允许覆盖同名内置函数；未注册时走原路径。
        const cf = FUNCS[n.name];
        if (cf) return callAction(cf, a);
        const f = MATH[n.name.replace(/^math\./, '')];
        if (f) return f.apply(null, a);
        // 未实现的函数不能抛异常 —— 官方包里大量动画用了 query.position / query.rotation
        // 这类查询，抛一次就会让整个渲染循环崩掉。这里退化成 0（与 Molang 的宽容语义一致），
        // 但会在第一次碰到时打一条警告，方便排查。
        if (!WARNED[n.name]) {
          WARNED[n.name] = true;
          if (typeof console !== 'undefined' && console.warn) console.warn('molang: 未实现的函数 ' + n.name + ' → 按 0 处理');
        }
        return 0;
      }
      // ---- 以下节点只有 program() 的语句 AST 会产生；compile() 的表达式 AST 不含它们 ----
      case 'seq':
      case 'block': {
        let v = 0;
        const list = n.list || [];
        for (let i = 0; i < list.length; i++) v = ev(list[i], ctx);
        return v;
      }
      case 'assign': {
        const v = ev(n.e, ctx);
        setLValue(ctx, n.t, v);
        return v;
      }
      case 'return': throw new ReturnSignal(n.e ? ev(n.e, ctx) : 0);
      case 'index': {
        const idx = num(ev(n.i, ctx));
        const o = n.o;
        if (o && o.k === 'id') {
          const nm = String(o.name).toLowerCase();
          if (nm === 'args') { const a = ctx.args || []; return num(a[idx] ?? 0); }
          if (nm === 't' || nm === 'temp') { const t = ctx.t || {}; return num(t[idx] ?? 0); }
          if (nm === 'v' || nm === 'variable') { const v = ctx.v || {}; return num(v[idx] ?? 0); }
          if (nm === 'q' || nm === 'query') { const q = ctx.q || {}; return num(q[idx] ?? 0); }
        }
        const base = ev(o, ctx);
        if (base && typeof base === 'object') return num(base[idx] ?? 0);
        return 0;
      }
    }
    return 0;
  }
  const WARNED = {};
  // 模组自定义的 Molang 函数表（Molang.register('foo', fn) / unregister）。
  // 只存函数引用，不依赖 window，便于离线 vm 里也能测。
  const FUNCS = {};
  function register(name, fn) {
    if (!name || typeof fn !== 'function') return false;
    FUNCS[String(name)] = fn;
    return true;
  }
  function unregister(name) { if (name) delete FUNCS[String(name)]; }
  function registered() { return Object.keys(FUNCS); }
  const num = (v) => typeof v === 'number' ? v : (typeof v === 'string' ? parseFloat(v) || 0 : (v ? 1 : 0));

  // 路径读取：先查完整 key（保持旧行为），再按点号查嵌套字段
  function readPath(obj, path) {
    if (!obj || typeof obj !== 'object') return undefined;
    if (path in obj) return obj[path];
    if (path.indexOf('.') < 0) return undefined;
    let cur = obj;
    const parts = path.split('.');
    for (let i = 0; i < parts.length; i++) {
      if (!cur || typeof cur !== 'object' || !(parts[i] in cur)) return undefined;
      cur = cur[parts[i]];
    }
    return cur;
  }
  const getPath = (obj, path) => num(readPath(obj, path) ?? 0);

  function ident(name, ctx) {
    const s = name.toLowerCase();
    // ysm.bone_rot#Bone#x / ysm.bone_pivot_abs#Bone#y（词法阶段由 func('Bone').x 合并而来）
    if (name.indexOf('#') > 0) {
      const seg = name.split('#');
      if (seg.length === 3) {
        const f = seg[0].toLowerCase(), bone = seg[1], comp = seg[2].toLowerCase();
        const bi = { x: 0, y: 1, z: 2 }[comp];
        if (bi !== undefined) {
          const fn = SPECIAL_BONE[f];
          if (fn) {
            const v = fn(bone, ctx);
            if (v && typeof v === 'object') return num(v[bi]) || 0;
            return num(v) || 0;
          }
        }
      }
      return 0;
    }
    // variable. 前缀
    if (s.startsWith('variable.')) return getPath(ctx.v, name.slice(9));
    if (s === 'variable') return 0;
    if (s.startsWith('v.')) return getPath(ctx.v, name.slice(2));
    if (s.startsWith('query.') || s.startsWith('q.')) {
      const key = name.replace(/^(query|q)\./i, '');
      return getPath(ctx.q, key);
    }
    // YSM 命名空间：优先 ctx.ysm（新增），再回退到原有的 ctx.q 查找（旧行为）
    if (s.startsWith('ysm.')) {
      const full = s, key = name.slice(4);
      const y = ctx.ysm;
      if (y && typeof y === 'object') {
        const v = readPath(y, key);
        if (v !== undefined) return num(v);
        const kk = key.toLowerCase();
        if (kk in y) return num(y[kk]);
      }
      if (ctx.q && full in ctx.q) return num(ctx.q[full]);
      if (ctx.q && key in ctx.q) return num(ctx.q[key]);
      return 0;
    }
    // ctrl. 命名空间（新增）：状态常量作为缺省字段
    if (s.startsWith('ctrl.')) {
      const key = name.slice(5);
      const c = ctx.ctrl || {};
      if (key in c) return num(c[key]);
      switch (key.toLowerCase()) {
        case 'state_continue': return num(c.state_continue ?? 2);
        case 'state_stop': return num(c.state_stop ?? 3);
        case 'state_pause': return num(c.state_pause ?? 4);
        case 'idle': case 'playing_extra_animation': return 0;
        default: return 0;
      }
    }
    // t. / temp. 命名空间（新增）
    if (s.startsWith('temp.')) return getPath(ctx.t, name.slice(5));
    if (s.startsWith('t.')) return getPath(ctx.t, name.slice(2));
    if (s === 't' || s === 'temp') return 0;
    if (s === 'args') return 0;
    if (s === 'this' || s === 'math.pi') return Math.PI;
    // 裸标识符：当成变量名（Bedrock 里 v.foo 和 foo 都常见）
    if (s in ctx.q) return num(ctx.q[s]);
    return getPath(ctx.v, name);
  }

  // ---------------- 赋值左值 / 路径写入 ----------------
  function lvalueOf(node) {
    if (!node) return null;
    if (node.k === 'id') {
      const name = node.name, low = name.toLowerCase();
      const pres = [['variable.', 'v'], ['temp.', 't'], ['v.', 'v'], ['t.', 't'],
                    ['query.', 'q'], ['q.', 'q'], ['ysm.', 'ysm'], ['ctrl.', 'ctrl']];
      for (let i = 0; i < pres.length; i++) {
        if (low.startsWith(pres[i][0])) {
          return { base: pres[i][1], path: name.slice(pres[i][0].length).split('.').filter((x) => x.length) };
        }
      }
      return { base: 'v', path: name.split('.').filter((x) => x.length) };
    }
    if (node.k === 'index') return { kind: 'index', o: node.o, i: node.i };
    return null;
  }
  function setPath(obj, path, val) {
    if (!path || !path.length) return;
    let cur = obj;
    for (let i = 0; i < path.length - 1; i++) {
      const k = path[i];
      if (cur[k] == null || typeof cur[k] !== 'object') cur[k] = {};
      cur = cur[k];
    }
    cur[path[path.length - 1]] = val;
  }
  function setLValue(ctx, t, val) {
    if (!t) return;
    if (t.kind === 'index') {
      const idx = num(ev(t.i, ctx));
      const o = t.o;
      if (o && o.k === 'id') {
        const nm = String(o.name).toLowerCase();
        const base = nm === 'args' ? (ctx.args || []) :
                     (nm === 't' || nm === 'temp') ? (ctx.t || {}) :
                     (nm === 'v' || nm === 'variable') ? (ctx.v || {}) :
                     (nm === 'q' || nm === 'query') ? (ctx.q || {}) : null;
        if (base) { base[idx] = val; return; }
      }
      const b = ev(o, ctx);
      if (b && typeof b === 'object') b[idx] = val;
      return;
    }
    let obj;
    switch (t.base) {
      case 't': obj = ctx.t || (ctx.t = {}); break;
      case 'q': obj = ctx.q || (ctx.q = {}); break;
      case 'ysm': obj = ctx.ysm || (ctx.ysm = {}); break;
      case 'ctrl': obj = ctx.ctrl || (ctx.ctrl = {}); break;
      default: obj = ctx.v || (ctx.v = {});
    }
    setPath(obj, t.path, val);
  }

  // ---------------- 有状态弹簧 / 动作回调 ----------------
  function finite(v, dflt) {
    const x = typeof v === 'number' ? v : (typeof v === 'string' ? parseFloat(v) : NaN);
    return isFinite(x) ? x : dflt;
  }
  function physOf(ctx) {
    if (!ctx || typeof ctx !== 'object') return BOUND_PHYS || {};
    if (!ctx.__phys || typeof ctx.__phys !== 'object') ctx.__phys = BOUND_PHYS || {};
    return ctx.__phys;
  }
  /** 标准二阶动力学（Ryan Juckett SecondOrderDynamics），数值稳定版：
   *  - f 兜底 [0.01, 60] Hz，z 兜底 [0.05, 4]，r 兜底 [-4, 4]
   *  - dt clamp 到 [1/240, 1/20]，默认 1/60，并分子步（<=1/120）积分
   *  - k2 用 Juckett 的 k2_stable 钳制，y/yd 非有限时重置为稳态
   *  - 参数变化时按 f/z/r 重算 k1 = z/(πf), k2 = 1/(2πf)^2, k3 = r·z/(2πf)
   */
  function secondOrder(phys, key, target, f, z, r, dtRaw) {
    key = String(key == null ? 'default' : key);
    const K = 'so:' + key;
    target = finite(target, 0);
    let fq = Math.min(Math.max(finite(f, 1), 0.01), 60);
    let zz = Math.min(Math.max(finite(z, 1), 0.05), 4);
    let rr = Math.min(Math.max(finite(r, 0), -4), 4);
    let dt = Math.min(Math.max(finite(dtRaw, 1 / 60), 1 / 240), 1 / 20);

    let s = phys[K];
    const sig = fq + '/' + zz + '/' + rr;
    if (!s || typeof s !== 'object') {
      s = { xp: target, y: target, yd: 0, k1: 0, k2: 0, k3: 0, T: '' };
      phys[K] = s;
    }
    if (s.T !== sig) {
      const w = 2 * Math.PI * fq;
      s.k1 = zz / (Math.PI * fq);
      s.k2 = 1 / (w * w);
      s.k3 = rr * zz / w;
      s.T = sig;
    }
    if (!isFinite(s.y)) s.y = target;
    if (!isFinite(s.yd)) s.yd = 0;
    if (!isFinite(s.xp)) s.xp = target;

    // 稳定化版本的输入速度估计（钳制 target 突变造成的巨大冲击）
    let xv = (target - s.xp) / dt;
    xv = Math.min(Math.max(xv, -1e6), 1e6);
    s.xp = target;

    const steps = Math.min(8, Math.max(1, Math.ceil(dt / (1 / 120))));
    const h = dt / steps;
    const k2s = Math.max(s.k2, Math.max(h * h / 2 + h * s.k1 / 2, h * s.k1));
    for (let i = 0; i < steps; i++) {
      s.y += h * s.yd;
      s.yd += h * (target + s.k3 * xv - s.y - s.k1 * s.yd) / k2s;
      if (!isFinite(s.y) || Math.abs(s.y) > 1e9) { s.y = target; s.yd = 0; }
      if (!isFinite(s.yd) || Math.abs(s.yd) > 1e12) s.yd = 0;
    }
    return finite(s.y, target);
  }
  /** 一阶指数平滑：y += (target - y) * (1 - exp(-dt*k))，k = ln2 / halfLife */
  function firstOrder(phys, key, target, halfLife, dtRaw) {
    key = String(key == null ? 'default' : key);
    const K = 'fo:' + key;
    target = finite(target, 0);
    let dt = Math.min(Math.max(finite(dtRaw, 1 / 60), 1 / 240), 1 / 20);
    let hl = finite(halfLife, 0.5);
    if (hl <= 0) hl = 1e-4;
    hl = Math.min(hl, 1e6);
    const k = Math.LN2 / hl;
    let s = phys[K];
    if (!s || typeof s !== 'object') { s = { y: target }; phys[K] = s; }
    if (!isFinite(s.y)) s.y = target;
    s.y += (target - s.y) * (1 - Math.exp(-dt * k));
    if (!isFinite(s.y)) s.y = target;
    return s.y;
  }
  function callAction(fn, a) {
    if (typeof fn !== 'function') return 0;
    try { return num(fn.apply(null, a)); } catch (e) { return 0; }
  }
  // ysm.bone_rot('Bone') → 该骨骼本帧的旋转（度，[x,y,z]）
  // ysm.bone_pivot_abs('Bone') → 该骨骼本帧的绝对轴心（像素，[x,y,z]）
  // 官方包用它做头发/尾巴的二级物理：读上一帧骨骼的实际角度再喂给弹簧。
  function boneOf(ctx, bone) {
    const b = ctx && ctx.bones;
    if (!b) return null;
    const v = b[bone];
    return v === undefined ? null : v;
  }
  const SPECIAL_BONE = {
    'ysm.bone_rot': (bone, ctx) => { const v = boneOf(ctx, bone); return v && v.rot ? v.rot : [0, 0, 0]; },
    'ysm.bone_pivot_abs': (bone, ctx) => { const v = boneOf(ctx, bone); return v && v.pivot ? v.pivot : [0, 0, 0]; },
  };

  function callSpecial(name, a, ctx) {
    const act = (ctx && ctx.actions) || {};
    const dt = ctx ? ctx.dt : undefined;
    switch (name) {
      case 'ysm.second_order': return num(secondOrder(physOf(ctx), a[0], a[1], a[2], a[3], a[4], dt));
      case 'ysm.first_order': return num(firstOrder(physOf(ctx), a[0], a[1], a[2], dt));
      case 'ysm.play_sound': return callAction(act.playSound, a);
      case 'ysm.particle': case 'ysm.abs_particle': return callAction(act.particle || act.absParticle || act.abs_particle, a);
      case 'ysm.sync': return callAction(act.sync, a);
      case 'ysm.defer': return callAction(act.defer, a);
      case 'ctrl.set_animation': return callAction(act.setAnimation, a);
      case 'ctrl.use': return callAction(act.use, a);
      case 'ctrl.emote': return callAction(act.emote, a);
      case 'ctrl.idle': case 'ctrl.playing_extra_animation': return 0;
      case 'ysm.bone_rot': case 'ysm.bone_pivot_abs': return 0; // 分量形式见 ident 的 func#Bone#comp
    }
    return UNHANDLED;
  }

  // ---------------- program：语句程序 ----------------
  // 独立词法（比 tokenize 多支持 = ; { }，以及 // 和 /* */ 注释），
  // 绝不改动上面的 tokenize / parse，保证 compile 的表达式行为一字不变。
  function tokenizeProgram(src) {
    const out = [];
    let i = 0;
    const n = src.length;
    while (i < n) {
      const c = src[i];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { i += 2; while (i + 1 < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
      if (isDigit(c) || (c === '.' && isDigit(src[i + 1]))) {
        let j = i;
        while (j < n && isDigit(src[j])) j++;
        if (src[j] === '.') { j++; while (j < n && isDigit(src[j])) j++; }
        if (src[j] === 'e' || src[j] === 'E') {
          let k = j + 1;
          if (src[k] === '+' || src[k] === '-') k++;
          if (isDigit(src[k])) { k++; while (k < n && isDigit(src[k])) k++; j = k; }
        }
        out.push({ t: 'num', v: parseFloat(src.slice(i, j)) });
        i = j;
        continue;
      }
      if (c === '"' || c === "'") {
        const q = c;
        let j = i + 1, s = '';
        while (j < n && src[j] !== q) { s += src[j]; j++; }
        out.push({ t: 'str', v: s });
        i = j + 1;
        continue;
      }
      if (isIdentStart(c)) {
        let j = i;
        while (j < n && isIdent(src[j])) j++;
        out.push({ t: 'id', v: src.slice(i, j) });
        i = j;
        continue;
      }
      const two = src.slice(i, i + 2);
      if (two === '&&' || two === '||' || two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '??') {
        out.push({ t: 'op', v: two }); i += 2; continue;
      }
      if ('+-*/%<>!?:(),[]=;{}'.indexOf(c) >= 0) { out.push({ t: 'op', v: c }); i++; continue; }
      throw new Error('molang: unsupported char ' + c);
    }
    return out;
  }

  function parseProgram(src) {
    const ts = tokenizeProgram(src);
    let p = 0;
    const peek = () => ts[p];
    const isOp = (v) => { const t = ts[p]; return !!(t && t.t === 'op' && t.v === v); };
    const eat = (v) => { if (isOp(v)) { p++; return true; } return false; };
    const isId = (v) => { const t = ts[p]; return !!(t && t.t === 'id' && t.v.toLowerCase() === v); };

    function stmtList(endBrace) {
      const list = [];
      for (;;) {
        while (eat(';')) { /* 空语句 */ }
        if (p >= ts.length) break;
        if (endBrace && isOp('}')) break;
        const before = p;
        const s = stmt();
        if (s) list.push(s);
        if (p === before) { if (endBrace && isOp('}')) break; p++; }
      }
      return list;
    }
    function block() {
      if (!eat('{')) throw new Error('molang: expected {');
      const list = stmtList(true);
      if (!eat('}')) throw new Error('molang: expected }');
      return { k: 'block', list };
    }
    function stmt() {
      if (isOp('{')) return block();
      if (isId('return')) {
        p++;
        let e = { k: 'n', v: 0 };
        if (!isOp(';') && !isOp('}') && p < ts.length) e = assign();
        return { k: 'return', e };
      }
      return assign();
    }
    function assign() {
      const left = ternary();
      if (isOp('=')) {
        p++;
        const t = lvalueOf(left);
        if (!t) throw new Error('molang: bad assignment target');
        return { k: 'assign', t, e: assign() };
      }
      return left;
    }
    function branch() { return isOp('{') ? block() : assign(); }
    function ternary() {
      const c = or();
      if (eat('?')) {
        const a = branch();
        let b = null;
        if (eat(':')) b = branch();     // else 分支可省略（官方 .molang 的二元 if 写法）
        return { k: '?:', c, a, b };
      }
      return c;
    }
    function or() { let a = and(); for (;;) { if (eat('||') || eat('??')) { const b = and(); a = { k: 'or', a, b }; } else break; } return a; }
    function and() { let a = cmp(); while (eat('&&')) { const b = cmp(); a = { k: 'and', a, b }; } return a; }
    function cmp() {
      let a = add();
      for (;;) {
        const t = peek();
        if (t && t.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].indexOf(t.v) >= 0) { p++; const b = add(); a = { k: t.v, a, b }; }
        else break;
      }
      return a;
    }
    function add() { let a = mul(); for (;;) { const t = peek(); if (t && t.t === 'op' && (t.v === '+' || t.v === '-')) { p++; const b = mul(); a = { k: t.v, a, b }; } else break; } return a; }
    function mul() { let a = unary(); for (;;) { const t = peek(); if (t && t.t === 'op' && (t.v === '*' || t.v === '/' || t.v === '%')) { p++; const b = unary(); a = { k: t.v, a, b }; } else break; } return a; }
    function unary() {
      if (eat('-')) return { k: 'neg', a: unary() };
      if (eat('!')) return { k: 'not', a: unary() };
      if (eat('+')) return unary();
      return postfix();
    }
    function postfix() {
      let a = prim();
      while (eat('[')) {
        const idx = assign();
        if (!eat(']')) throw new Error('molang: expected ]');
        a = { k: 'index', o: a, i: idx };
      }
      return a;
    }
    function prim() {
      const t = peek();
      if (!t) throw new Error('molang: unexpected end');
      if (t.t === 'num') { p++; return { k: 'n', v: t.v }; }
      if (t.t === 'str') { p++; return { k: 's', v: t.v }; }
      if (t.t === 'id') {
        p++;
        if (eat('(')) {
          const args = [];
          if (!eat(')')) {
            for (;;) { args.push(assign()); if (eat(',')) continue; eat(')'); break; }
          }
          return { k: 'call', name: t.v.toLowerCase(), args };
        }
        return { k: 'id', name: t.v };
      }
      if (isOp('{')) return block();
      if (eat('(')) { const e = assign(); eat(')'); return e; }
      throw new Error('molang: unexpected token ' + t.v);
    }

    const list = stmtList(false);
    if (p < ts.length) throw new Error('molang: trailing tokens');
    return { k: 'seq', list };
  }

  function ReturnSignal(value) { this.value = value; }
  function clearObj(o) { const ks = Object.keys(o); for (let i = 0; i < ks.length; i++) delete o[ks[i]]; }

  function normalizeCtx(ctx, state) {
    if (!ctx || typeof ctx !== 'object') ctx = {};
    if (!ctx.v || typeof ctx.v !== 'object') ctx.v = state.vars;
    if (!ctx.t || typeof ctx.t !== 'object') ctx.t = state.temp;
    if (!ctx.q || typeof ctx.q !== 'object') ctx.q = {};
    if (!Array.isArray(ctx.args)) ctx.args = state.args;
    if (!ctx.ctrl || typeof ctx.ctrl !== 'object') ctx.ctrl = state.ctrl;
    if (!ctx.actions || typeof ctx.actions !== 'object') ctx.actions = {};
    if (!ctx.ysm || typeof ctx.ysm !== 'object') ctx.ysm = {};
    const c = ctx.ctrl;
    if (c.state_continue === undefined) c.state_continue = 2;
    if (c.state_stop === undefined) c.state_stop = 3;
    if (c.state_pause === undefined) c.state_pause = 4;
    if (c.idle === undefined) c.idle = 0;
    if (c.playing_extra_animation === undefined) c.playing_extra_animation = 0;
    if (!ctx.__phys || typeof ctx.__phys !== 'object') ctx.__phys = state.phys;
    return ctx;
  }

  /** 编译一个语句程序，返回 { run(ctx), reset(), state } */
  function program(src) {
    const state = { phys: {}, vars: {}, temp: {}, args: [], ctrl: {} };
    let ast = null;
    try {
      ast = parseProgram(src === undefined || src === null ? '' : String(src));
    } catch (e) {
      ast = null;
      try {
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('molang: program 解析失败 → 空程序: ' + ((e && e.message) || e));
        }
      } catch (_) { /* 忽略 */ }
    }
    if (!ast) {
      return {
        run: () => ({ value: 0, returned: false }),
        reset() { },
        state: {},
      };
    }
    return {
      state,
      reset() {
        clearObj(state.phys);
        clearObj(state.vars);
        clearObj(state.temp);
        state.args.length = 0;
        const c = state.ctrl;
        c.state_continue = 2; c.state_stop = 3; c.state_pause = 4;
        c.idle = 0; c.playing_extra_animation = 0;
      },
      run(ctx) {
        const c = normalizeCtx(ctx, state);
        let value = 0, returned = false;
        try {
          value = ev(ast, c);
        } catch (e) {
          if (e instanceof ReturnSignal) { value = e.value; returned = true; }
          else value = 0;   // 运行时错误不抛到调用方（与宽容语义一致）
        }
        if (typeof value === 'number' && !isFinite(value)) value = 0;
        return { value, returned };
      },
    };
  }

  /** 把弹簧状态对象绑定到 compile() 的表达式求值（传 null 解除） */
  function bindState(stateObj) {
    BOUND_PHYS = (stateObj && typeof stateObj === 'object') ? stateObj : null;
    return BOUND_PHYS;
  }

  // ---------------- 对外 ----------------
  /** 编译一个表达式，返回 (ctx) => number；表达式为空/非法时返回 null */
  function compile(src) {
    if (src === undefined || src === null) return null;
    if (typeof src === 'number') return () => src;
    const key = String(src);
    if (CACHE.has(key)) return CACHE.get(key);
    let fn = null;
    try {
      const ast = parse(key);
      fn = (ctx) => num(ev(ast, ctx));
      fn.__src = key;
    } catch (e) {
      fn = null;
    }
    if (CACHE.size > MAX_CACHE) CACHE.clear();
    CACHE.set(key, fn);
    return fn;
  }

  /** 生成一个求值上下文（每帧调用一次，别每根骨骼都建） */
  function context(vars, queries) {
    return { v: vars || {}, q: queries || {} };
  }

  root.Molang = { compile, context, tokenize, parse, program, bindState, register, unregister, registered };
})(typeof window !== 'undefined' ? window : globalThis);
