'use strict';
/* =========================================================================
 * animation.js —— Bedrock 动画（animation.json）采样 + 状态机
 *
 * 支持：
 *   - 关键帧：{ "0.0": [x,y,z], "0.5": [...] } 与常量 [x,y,z] 混用
 *   - 每个分量可以是 Molang 字符串，如 "math.sin(query.anim_time * 90) * 3"
 *   - loop: true / "hold_on_last_frame" / false
 *   - bones.<name>.rotation / position / scale
 *   - 多动画层按权重顺序混合（blend_weight 效果）
 *
 * 输出给引擎的 pose 已经转成引擎手性：
 *   rx = -rx，ry = -ry，rz = -rz（度 → 弧度），position.x 取反且 /16
 * ========================================================================= */
(function (root) {
  const D2R = Math.PI / 180;
  const isObj = (v) => v !== null && typeof v === 'object';
  const num = (v) => typeof v === 'number' ? v : (parseFloat(v) || 0);
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const lerp = (a, b, t) => a + (b - a) * t;
  // 官方 EasingType.CATMULLROM：MathUtil.catmullRom(percent, left, begin, end, right)
  // 用 4 邻点做三次 Hermite 插值，让主动作从线性折线变成圆润曲线。
  // 端点（不足 4 点）由调用方退回线性。
  const catmullRom = (t, p0, p1, p2, p3) => {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2 * p1) + (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  };
  // 求第 i 段的插值结果：keys 是 [[t, f1, f2, ...], ...]，mode 在 keys[i][0]
  // 之外另存（见 sampleKeys）。这里 f 是求值器，(t,ctx)=>number。
  const sampleKeys = (keys, i, t, ctx, vals) => {
    const a = keys[i], b = keys[i + 1];
    const u = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0;
    const mode = b.mode || 'linear';   // lerp_mode 挂在「区间终点」的关键帧上
    if (mode !== 'catmullrom') {
      return vals.map((ci) => lerp(val(a[ci], t, ctx), val(b[ci], t, ctx), u));
    }
    // 官方取 left=keys[max(0,i-2)]、right=keys[min(size-1,i+1)]，
    // 端点用边界点补齐而不是越界。
    const left = keys[Math.max(0, i - 1)], right = keys[Math.min(keys.length - 1, i + 2)];
    return vals.map((ci) => catmullRom(u,
      val(left[ci], t, ctx), val(a[ci], t, ctx), val(b[ci], t, ctx), val(right[ci], t, ctx)));
  };
  const isKeyed = (v) => {
    if (!isObj(v) || Array.isArray(v)) return false;
    for (const k in v) if (!isNaN(parseFloat(k))) return true;
    return false;
  };

  /* ---------------- Molang 分量 ---------------- */
  // 所有求值器统一成 (t, ctx) => number，方便关键帧与常量混用
  function prog(v) {
    if (typeof v === 'number') return () => v;
    if (typeof v === 'string') {
      const f = root.Molang && root.Molang.compile(v);
      return f ? ((t, ctx) => f(ctx)) : (() => 0);
    }
    if (Array.isArray(v)) return prog(v[0]);
    return () => 0;
  }
  function val(v, t, ctx) { return v(t, ctx); }

  /* ---------------- 官方 timeline / sound / particle 关键帧 ----------------
   * Geckolib 的 animation 里除 bones 之外还有三种「事件轨」：
   *   timeline:          { "0.0": "v.x=1;" 或 ["a;","b;"] }   → Molang 语句程序
   *   sound_effects:     { "0.0": {"effect":"xxx"} }          → 触发音效
   *   particle_effects:  { "0.0": {"effect":"xxx"} }          → 触发粒子
   * 官方在播放进度越过时间点时执行一次（离散指令），不是插值。
   * 这里只负责「按时间触发」，具体动作交给 ctx.actions（由 main.js 注入）。 */
  function compileScript(v) {
    if (v === undefined || v === null) return null;
    const src = (Array.isArray(v) ? v : [v]).map((x) => String(x == null ? '' : x)).join('\n');
    if (!src.trim() || !(root.Molang && root.Molang.program)) return null;
    try { return root.Molang.program(src); } catch (e) { return null; }
  }
  function collectEvents(def) {
    const out = [];
    const add = (tbl, kind) => {
      if (!isObj(tbl)) return;
      for (const tk in tbl) {
        const t = parseFloat(tk);
        if (isNaN(t)) continue;
        const v = tbl[tk];
        if (kind === 'script') {
          const p = compileScript(v);
          if (p) out.push({ t, kind, prog: p });
        } else {
          const eff = (isObj(v) ? (v.effect || v.sound || v.particle) : v);
          if (eff != null) out.push({ t, kind, effect: String(eff) });
        }
      }
    };
    add(def.timeline, 'script');
    add(def.sound_effects, 'sound');
    add(def.particle_effects, 'particle');
    out.sort((a, b) => a.t - b.t);
    return out;
  }

  /** 单个分量：数字 / Molang 字符串 / 该分量自己的关键帧表 {"0.0": 6, "0.3": 12} */
  function comp(v) {
    if (typeof v === 'number') return () => v;
    if (typeof v === 'string') {
      const f = root.Molang && root.Molang.compile(v);
      return f ? ((t, ctx) => f(ctx)) : (() => 0);
    }
    if (isKeyed(v)) {
      const keys = [];
      for (const k in v) {
        const t = parseFloat(k);
        if (isNaN(t)) continue;
        let raw = v[k];
        let mode = 'linear';
        if (isObj(raw) && !Array.isArray(raw) && (raw.post !== undefined || raw.pre !== undefined)) {
          mode = String(raw.lerp_mode || 'linear').toLowerCase();
          raw = raw.post !== undefined ? raw.post : raw.pre;
        }
        if (Array.isArray(raw)) raw = raw[0];
        const kk = [t, prog(raw)];
        kk.mode = mode;
        keys.push(kk);
      }
      keys.sort((a, b) => a[0] - b[0]);
      if (!keys.length) return () => 0;
      if (keys.length === 1) return (t, ctx) => val(keys[0][1], t, ctx);
      return (t, ctx) => {
        if (t <= keys[0][0]) return val(keys[0][1], t, ctx);
        const last = keys[keys.length - 1];
        if (t >= last[0]) return val(last[1], t, ctx);
        let i = 0;
        while (i < keys.length - 1 && keys[i + 1][0] <= t) i++;
        return sampleKeys(keys, i, t, ctx, [1])[0];
      };
    }
    if (Array.isArray(v)) return comp(v[0]);
    return () => 0;
  }

  /** 把 [x,y,z] / 标量 / 关键帧 统一成「时间 → 三元组」的求值器 */
  function channel(v) {
    if (v === undefined || v === null) return null;
    if (isKeyed(v)) {
      const keys = [];
      for (const k in v) {
        const t = parseFloat(k);
        if (isNaN(t)) continue;
        let raw = v[k];
        let mode = 'linear';
        // 1.8+ 的 keyframe 可以是 { pre, post, lerp_mode }
        if (isObj(raw) && !Array.isArray(raw) && (raw.post !== undefined || raw.pre !== undefined)) {
          mode = String(raw.lerp_mode || 'linear').toLowerCase();
          raw = raw.post !== undefined ? raw.post : raw.pre;
        }
        const arr = Array.isArray(raw) ? raw : [raw, raw, raw];
        const kk = [t, prog(arr[0]), prog(arr[1]), prog(arr[2])];
        kk.mode = mode;
        keys.push(kk);
      }
      keys.sort((a, b) => a[0] - b[0]);
      if (!keys.length) return null;
      if (keys.length === 1) { const k = keys[0]; return (t, ctx) => [val(k[1], t, ctx), val(k[2], t, ctx), val(k[3], t, ctx)]; }
      return (t, ctx) => {
        if (t <= keys[0][0]) { const k = keys[0]; return [val(k[1], t, ctx), val(k[2], t, ctx), val(k[3], t, ctx)]; }
        const last = keys[keys.length - 1];
        if (t >= last[0]) { return [val(last[1], t, ctx), val(last[2], t, ctx), val(last[3], t, ctx)]; }
        let i = 0;
        while (i < keys.length - 1 && keys[i + 1][0] <= t) i++;
        return sampleKeys(keys, i, t, ctx, [1, 2, 3]);
      };
    }
    if (Array.isArray(v)) {
      const px = comp(v[0]), py = comp(v[1]), pz = comp(v[2]);
      return (t, ctx) => [val(px, t, ctx), val(py, t, ctx), val(pz, t, ctx)];
    }
    const p = prog(v);
    return (t, ctx) => { const x = val(p, t, ctx); return [x, x, x]; };
  }

  /* ---------------- 单个动画 ---------------- */
  class Clip {
    constructor(name, def) {
      this.name = name;
      this.def = def || {};
      this.length = num(this.def.animation_length) || 1;
      this.loopMode = this.def.loop === true ? 'loop' : (this.def.loop === 'hold_on_last_frame' ? 'hold' : (this.def.loop === false ? 'hold' : 'loop'));
      this.bones = {};
      const bs = this.def.bones || {};
      for (const bn in bs) {
        const d = bs[bn] || {};
        const rot = channel(d.rotation), pos = channel(d.position), scl = channel(d.scale);
        if (!rot && !pos && !scl) continue;
        this.bones[bn] = { rot, pos, scl };
      }
      this.names = Object.keys(this.bones);
      // 官方 Geckolib 事件轨（timeline / sound_effects / particle_effects）
      this.events = collectEvents(this.def);
    }
    /** 触发 [prev, cur] 之间跨过的离散事件（循环回绕也处理）。
     *  ctx 需带 v / q / ysm / ctrl / actions / dt / __phys。 */
    fireEvents(prev, cur, ctx) {
      if (!this.events.length || !ctx) return 0;
      const len = this.length;
      const wrap = (t) => {
        if (this.loopMode === 'loop' && len > 0) return ((t % len) + len) % len;
        return clamp(t, 0, len);
      };
      const a = wrap(prev), b = wrap(cur);
      const ranges = (b >= a) ? [[a, b]] : [[a, len + 1e-6], [-1e-6, b]];
      let fired = 0;
      for (const [lo, hi] of ranges) {
        for (const ev of this.events) {
          if (ev.t <= lo || ev.t > hi) continue;
          try {
            if (ev.kind === 'script') ev.prog.run(ctx);
            else if (ev.kind === 'sound' && ctx.actions && ctx.actions.playSound) ctx.actions.playSound(ev.effect);
            else if (ev.kind === 'particle' && ctx.actions && ctx.actions.particle) ctx.actions.particle(ev.effect);
          } catch (e) { /* 事件脚本不能打断整帧动画 */ }
          fired++;
        }
      }
      return fired;
    }
    /** t（秒）→ { bone: {r:[..], p:[..], s:[..]} }，角度是 Bedrock 度数、位置是像素 */
    sample(t, ctx) {
      let at = t;
      if (this.loopMode === 'loop') at = this.length > 0 ? t % this.length : 0;
      else at = clamp(t, 0, this.length);
      ctx.q.anim_time = at;
      const out = {};
      for (const bn of this.names) {
        const b = this.bones[bn];
        out[bn] = {
          r: b.rot ? b.rot(at, ctx) : null,
          p: b.pos ? b.pos(at, ctx) : null,
          s: b.scl ? b.scl(at, ctx) : null,
        };
      }
      return out;
    }
  }

  /* ---------------- 运行时（每个实体一个） ---------------- */
  class Runtime {
    constructor(clips, opts) {
      this.clips = clips || {};
      this.states = (opts && opts.states) || {};
      this.reset();
    }
    reset() {
      this.layers = [];
      this.state = '';
      // YSM 官方动画层用 v.exp（0=默认 / 1..7=表情）、v.foxeye、v.roaming.* 等变量。
      // 这些不属于 query，必须常驻在 vars 里，否则 Molang 全求值为 0。
      this.vars = { exp: 0, foxeye: 0 };
      this.time = 0;
      this.q = {};
      this.lerpIn = 0.18;
      // 官方 Molang 需要跨帧保留的运行时状态：
      //   phys    —— ysm.second_order / ysm.first_order 的弹簧积分状态（每个实体独立）
      //   ysm     —— ysm.* 命名空间的本帧值（head_yaw / head_pitch / food_level …）
      //   ctrl    —— 控制器状态机写进来的 ctrl.*（idle / elytra_fly / state_continue …）
      //   actions —— 动作回调（playSound / particle / sync …），由 main.js 注入
      this.phys = {};
      this.ysm = {};
      this.ctrl = {};
      this.actions = {};
      // 每帧钩子：main.js 用它跑官方 .molang 物理脚本与动画控制器状态机。
      // 在「ctx 构造完成、层推进之前」调用，脚本写的 v.*/ctrl.* 当帧即影响采样，
      // 且与动画表达式共享同一份 phys 弹簧状态。签名 (ctx, runtime) => void。
      this.onFrame = null;
    }
    clip(name) { return this.clips[name] || null; }
    /** 设置一个 Molang 变量（v.*），下一帧立即生效 */
    setVar(k, v) { this.vars[k] = v; return this; }
    /** 切主状态动画（把之前的状态层淡出） */
    setState(s, o) {
      const name = this.states[s] || s;
      if (this.state === s) return;
      this.state = s;
      const clip = this.clip(name);
      for (const L of this.layers) if (L.kind === 'state') { L.target = 0; L.fade = (o && o.out) || 0.16; L.dying = true; }
      if (!clip) return;
      this.layers.push({ clip, t: 0, w: 0, target: 1, fade: (o && o.fade) || this.lerpIn, kind: 'state' });
    }
    /** 叠加一次性动画（攻击、挥手、眨眼） */
    playOnce(name, o) {
      const clip = this.clip(name);
      if (!clip) return false;
      o = o || {};
      const L = { clip, t: 0, w: 0, target: o.w == null ? 1 : o.w, fade: o.fade == null ? 0.08 : o.fade, kind: o.kind || 'once', once: true, speed: o.speed || 1 };
      L.fade = Math.max(L.fade, 0.001);
      L.onceT = clip.length;
      this.layers.push(L);
      return true;
    }
    /** 持续叠加层（如待机呼吸），返回句柄 */
    addLayer(name, o) {
      const clip = this.clip(name);
      if (!clip) return null;
      o = o || {};
      const L = { clip, t: 0, w: 0, target: o.w == null ? 1 : o.w, fade: o.fade == null ? 0.2 : o.fade, kind: o.kind || 'addon', speed: o.speed || 1 };
      this.layers.push(L);
      return L;
    }
    removeLayer(L) { if (L) { L.target = 0; L.dying = true; } }

    /**
     * dt 秒；q 是本帧的 query 快照（walk / ground_speed / is_sneaking ...）
     * 返回 { bone: {rx, ry, rz, t:[x,y,z], over:true} }，坐标已转成引擎手性
     */
    update(dt, q) {
      this.time += dt;
      if (q) for (const k in q) this.q[k] = q[k];
      this.q.life_time = this.time;
      this.q.time = this.time;
      if (this.q.walk === undefined) this.q.walk = 0;
      // ysm.* 查询缺上下文时 Molang 会求值成 0，而官方动画里
      // 「ysm.food_level <= 6」是饥饿/生气表情分支，0 会被误判成饥饿。
      // 这里给几个 YSM 变量一个「正常状态」缺省值，任何调用路径都不会误判。
      if (this.q['ysm.food_level'] === undefined) this.q['ysm.food_level'] = 20;
      if (this.q['ysm.has_mainhand'] === undefined) this.q['ysm.has_mainhand'] = 1;
      if (this.q['ysm.has_offhand'] === undefined) this.q['ysm.has_offhand'] = 0;

      // ysm.* 是每帧计算的查询（head_yaw / food_level / has_mainhand …）。
      // 既保留在 q 里的扁平键（旧行为），也镜像到 ctx.ysm 命名空间（新 Molang）。
      for (const k in this.q) {
        if (k.indexOf('ysm.') === 0) this.ysm[k.slice(4)] = this.q[k];
      }
      // 完整的 Molang 上下文：弹簧状态、动作回调、控制器变量、帧时长都要给。
      const ctx = {
        v: this.vars, t: this.vars, q: this.q,
        ysm: this.ysm, ctrl: this.ctrl, actions: this.actions,
        args: [], __phys: this.phys, dt: dt,
      };
      // 官方 functions/*.molang（player_update）与动画控制器状态机在这里跑：
      // 与动画表达式共用 ctx，弹簧/变量/动作回调全部一致。
      if (this.onFrame) { try { this.onFrame(ctx, this); } catch (e) { } }

      for (const L of this.layers) {
        const prevT = L.t;
        L.t += dt * (L.speed || 1);
        // 官方 Geckolib 离散事件轨（timeline / sound / particle）：播放进度
        // 越过时间点的那一帧执行，先于 sample，脚本里设的 v.* 当帧即生效。
        // 新层首帧把区间左端退到 -ε，让 @0.0 的初始化脚本能执行一次。
        if (L.clip.events && L.clip.events.length && L.target > 0) {
          L.clip.fireEvents(L.firedOnce ? prevT : -1e-6, L.t, ctx);
          L.firedOnce = true;
        }
        if (L.target > L.w) L.w = Math.min(L.target, L.w + dt / L.fade);
        else if (L.target < L.w) L.w = Math.max(L.target, L.w - dt / L.fade);
        if (L.once && L.t >= L.onceT && !L.ctrl) { L.target = 0; L.once = false; L.dying = true; }
        if (L.dying && L.w <= 0.002) L.dead = true;
      }
      if (this.layers.some((L) => L.dead)) this.layers = this.layers.filter((L) => !L.dead);

      const acc = {};
      for (const L of this.layers) {
        if (L.w <= 0.002) continue;
        const s = L.clip.sample(L.t, ctx);
        for (const bn in s) {
          const b = s[bn], a = acc[bn] || (acc[bn] = { r: null, p: null, s: null });
          if (b.r) a.r = a.r ? mixV(a.r, b.r, L.w) : mixV([0, 0, 0], b.r, L.w);
          if (b.p) a.p = a.p ? mixV(a.p, b.p, L.w) : mixV([0, 0, 0], b.p, L.w);
          if (b.s) a.s = a.s ? mixV(a.s, b.s, L.w) : mixV([1, 1, 1], b.s, L.w);
        }
      }
      return this.toPose(acc);
    }

    /** Bedrock 手性 → 引擎手性 */
    toPose(acc) {
      const out = {};
      for (const bn in acc) {
        const a = acc[bn], o = {};
        if (a.r) {
          o.rx = -a.r[0] * D2R;
          o.ry = -a.r[1] * D2R;
          o.rz = -a.r[2] * D2R;
        }
        if (a.p) o.t = [-a.p[0] / 16, a.p[1] / 16, a.p[2] / 16];
        if (a.s) {
          o.s = a.s;
          // 显隐不再由动画层逐帧裁定：常驻层 fade 会让 scale 在阈值附近
          // 反复穿越，pose.hidden 一闪一闪。改由 main.js 的 defaultHidden
          // （加载时预计算 + 级联）与 applyExpr（表情组）统一裁定。
        }
        o.over = true;
        out[bn] = o;
      }
      return out;
    }

    /** 把动画姿势叠到一个基础 poses 对象上（原地修改并返回） */
    apply(poses, anim) {
      for (const bn in anim) {
        const a = anim[bn];
        let p = poses[bn];
        if (!p) p = poses[bn] = {};
        if (a.rx !== undefined) p.rx = (p.rx || 0) + a.rx;
        if (a.ry !== undefined) p.ry = (p.ry || 0) + a.ry;
        if (a.rz !== undefined) p.rz = (p.rz || 0) + a.rz;
        if (a.t) {
          const b = p.t || [0, 0, 0];
          p.t = [b[0] + a.t[0], b[1] + a.t[1], b[2] + a.t[2]];
        }
        // 只设不删：applyExpr / defaultHidden 在之后统一裁定显隐，
        // 这里 delete 会把它们刚写好的 hidden 抹掉。
        if (a.hidden) p.hidden = true;
      }
      return poses;
    }
  }

  function mixV(a, b, w) {
    return [lerp(a[0], b[0], w), lerp(a[1], b[1], w), lerp(a[2], b[2], w)];
  }

  /** 从 animation.json 建 clip 表 */
  function load(json) {
    const src = (json && (json.animations || json.animation)) || json || {};
    const clips = {};
    for (const name in src) {
      if (name === 'format_version' || name === 'animations') continue;
      const def = src[name];
      if (!isObj(def)) continue;
      clips[name] = new Clip(name, def);
    }
    return clips;
  }

  root.YSMAnim = { Clip, Runtime, load, D2R };
})(typeof window !== 'undefined' ? window : globalThis);
