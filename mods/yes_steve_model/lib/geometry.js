'use strict';
/* =========================================================================
 * geometry.js —— Bedrock 几何体 → 引擎 parts
 *
 * 引擎自带的 Mods.geometryToParts 有两个硬伤，做 YSM 模型不够用：
 *   1. 它忽略 bone.parent，把 pivot 当绝对坐标 —— 多级骨骼树直接散架；
 *   2. 它不支持 cube 自己的 rotation / 每骨骼 scale。
 *
 * 这里重写一份：
 *   - 沿 parent 链把 pivot 换成「相对父 pivot 的偏移」，并写回 part.parent，
 *     引擎 drawModel 里 mats[part.parent] 正好支持这种继承；
 *   - 拓扑排序，保证父部件一定排在子部件前面（引擎按数组顺序累乘矩阵）；
 *   - cube 自带 rotation 时，把它拆成一个独立的子部件（pivot = cube.pivot），
 *     靠骨骼树表达，不破坏引擎「一个部件一个矩阵」的模型；
 *   - bone.scale 烘进 cube 的位移/尺寸（引擎部件没有缩放通道）。
 *
 * opts:
 *   flatten   ['head','body',...] 这些骨骼虽然写了 parent 也按「根」处理
 *             （绝对 pivot、不挂父）。玩家模型用它把六根主骨摊平，
 *             这样引擎自带的 playerPose 姿势、drawArmor、heldAttach
 *             和原版 steve 的行为保持一致，装饰骨才走骨骼树。
 *   nameMap   { bedrockBoneName: enginePartName }
 *   mirrorX   true 时整体 x 取反（Bedrock 的右臂在 -x，引擎的 rarm 在 +x）
 *
 * 旋转手性：Bedrock 三个轴的旋转方向都与引擎相反，所以 rotX = -rx，rotY = -ry，rotZ = -rz（度 → 弧度）。
 * ========================================================================= */
(function (root) {
  const D2R = Math.PI / 180;
  const num = (v) => typeof v === 'number' ? v : (parseFloat(v) || 0);
  const vec3 = (v, d) => {
    if (Array.isArray(v)) {
      if (v.length >= 3) return [num(v[0]), num(v[1]), num(v[2])];
      if (v.length === 1) return [num(v[0]), num(v[0]), num(v[0])];
    }
    if (typeof v === 'number') return [v, v, v];
    return d;
  };

  function geoList(json) {
    if (!json || typeof json !== 'object') return [];
    if (Array.isArray(json['minecraft:geometry'])) return json['minecraft:geometry'];
    if (Array.isArray(json.geometry)) return json.geometry;
    if (json.description && json.bones) return [json];
    const out = []; // 1.8 老格式 { "geometry.foo": { ... } }
    for (const k in json) {
      if (k.indexOf('geometry.') !== 0) continue;
      const g = json[k];
      if (g && g.bones) out.push({ description: { identifier: k, texture_width: 64, texture_height: 64 }, bones: g.bones });
    }
    return out;
  }

  /** 取第一个几何体，返回 {bones, tw, th, identifier} */
  function pick(json, index) {
    const list = geoList(json);
    if (!list.length) return null;
    const g = list[index || 0] || list[0];
    const d = g.description || {};
    const tw = d.texture_width || d.texturewidth || g.texturewidth || 64;
    const th = d.texture_height || d.textureheight || g.textureheight || 64;
    return { bones: g.bones || [], tw, th, identifier: d.identifier || 'geometry.unknown' };
  }

  /** uv 可能是 [u,v]（1.8 盒展开），也可能是 1.12 逐面对象：取一个代表值 */
  function uvOf(uv) {
    if (Array.isArray(uv)) return [uv[0] | 0, uv[1] | 0];
    if (uv && typeof uv === 'object') {
      const f = uv.north || uv.south || uv.east || uv.west || uv.up || uv.down;
      const p = f && (Array.isArray(f) ? f : f.uv);
      if (p) return [p[0] | 0, p[1] | 0];
      for (const k in uv) { const a = uv[k]; if (Array.isArray(a)) return [a[0] | 0, a[1] | 0]; }
    }
    return [0, 0];
  }

  /**
   * Bedrock 1.12 逐面 UV（Blockbench 导出）：
   *   uv: { north:{uv:[u,v], uv_size:[w,h]}, south:…, east:…, west:…, up:…, down:… }
   * uv_size 的高/宽为负表示该方向纹理翻转。
   * 返回 { north:[u,v,w,h], … }，挂在 box 的第 11 位，交给渲染器逐面覆盖 UV。
   */
  function faceUVOf(uv) {
    if (!uv || Array.isArray(uv) || typeof uv !== 'object') return null;
    const out = {};
    let any = false;
    for (const k of ['north', 'south', 'east', 'west', 'up', 'down']) {
      const f = uv[k];
      if (!f) continue;
      const p = Array.isArray(f) ? f : f.uv;
      if (!p) continue;
      const s = (Array.isArray(f) ? null : f.uv_size) || [0, 0];
      // 小数不能取整：不少模型的 uv / uv_size 是 0.75、0.625 这种值，
      // 取整会让每个面都采样到同一个像素，整个人变成一地彩色碎片。
      const n = (x) => (typeof x === 'number' && isFinite(x) ? x : 0);
      out[k] = [n(p[0]), n(p[1]), n(s[0]), n(s[1])];
      any = true;
    }
    return any ? out : null;
  }

  /**
   * toParts(json, opts) → { parts, tw, th, identifier, bones: Map, anchor: {name→part} }
   * part = { name, pivot:[x,y,z](像素，父相对), pivotAbs, parent?, rotX/rotY/rotZ(弧度), boxes:[[u,v,x,y,z,w,h,d,inflate,mirror]] }
   */
  function toParts(json, opts) {
    opts = opts || {};
    const geo = pick(json, opts.index);
    if (!geo) return null;
    const mir = opts.mirrorX ? -1 : 1;
    const flatten = new Set(opts.flatten || []);
    const nameMap = opts.nameMap || {};
    const mapName = (n) => nameMap[n] || n;

    const byName = new Map();
    for (const b of geo.bones) if (b && b.name) byName.set(b.name, b);

    const info = (b) => ({
      pivot: vec3(b.pivot, [0, 0, 0]),
      rot: vec3(b.rotation, [0, 0, 0]),
      sc: b.scale === undefined ? [1, 1, 1] : vec3(b.scale, [1, 1, 1]),
    });

    // 父链累计缩放（祖先的 scale 会缩放子骨骼的一切）
    const accScale = new Map();
    function pscaleOf(b) {
      if (accScale.has(b.name)) return accScale.get(b.name);
      let s = [1, 1, 1];
      const p = b.parent && byName.get(b.parent);
      if (p) {
        const pi = info(p), pp = pscaleOf(p);
        s = [pi.sc[0] * pp[0], pi.sc[1] * pp[1], pi.sc[2] * pp[2]];
      }
      accScale.set(b.name, s);
      return s;
    }
    const depthOf = (b) => {
      let d = 0, cur = b, guard = 0;
      while (cur && cur.parent && byName.has(cur.parent) && guard++ < 64) { cur = byName.get(cur.parent); d++; }
      return d;
    };

    const order = Array.from(byName.values()).sort((a, b) => depthOf(a) - depthOf(b));
    const parts = [];
    const emitted = new Map();
    const anchor = {};

    for (const b of order) {
      const inf = info(b), ps = pscaleOf(b);
      const pb = b.parent && byName.get(b.parent);
      const flat = flatten.has(b.name) || !pb;
      const parentPart = flat ? null : emitted.get(b.parent);
      const pp = pb ? info(pb).pivot : [0, 0, 0];
      const absPivot = [inf.pivot[0] * ps[0] * mir, inf.pivot[1] * ps[1], inf.pivot[2] * ps[2]];
      const relPivot = parentPart
        ? [(inf.pivot[0] - pp[0]) * ps[0] * mir, (inf.pivot[1] - pp[1]) * ps[1], (inf.pivot[2] - pp[2]) * ps[2]]
        : absPivot;

      const part = {
        name: mapName(b.name),
        pivot: relPivot,
        pivotAbs: absPivot,
        rotX: -inf.rot[0] * D2R,
        rotY: -inf.rot[1] * D2R,
        rotZ: -inf.rot[2] * D2R,
        boxes: [],
      };
      if (parentPart) part.parent = mapName(b.parent);

      const cs = [ps[0] * inf.sc[0], ps[1] * inf.sc[1], ps[2] * inf.sc[2]];

      // ── 反烘焙检测：极少数包里 cube.origin 已经被上游导出器烘焙过 rotation ──
      // 12_little 的 Left_ear3 / Right_ear3 就是这种：11 个耳朵小块的 origin 沿着
      // 各自的 rotation 散开（包围盒对角线 139.7），按 R⁻¹ 反旋之后收成一团（8.9）。
      // 这种包如果照常旋转一次，就会得到「双重旋转」→ 头顶一堆碎片。
      // 判据（扫过 969 个带旋转骨，只命中 3 个，非病态骨误判 0 个）：
      //   ① 该骨 ≥3 个带 rotation 的 cube
      //   ② origin 包围盒对角线 > 15px
      //   ③ 反旋后对角线 / 反旋前 < 0.4
      // 命中就把 origin 换成反旋后的位置并丢掉 rotation（位置已内含旋转）。
      // 反旋用的 R 是 Rx(rx)·Ry(-ry)·Rz(rz) —— 实测喇叭状散开能收成 8.9，
      // 其它 15 种顺序/符号组合都在 100 以上。
      const rotCubes = (b.cubes || []).filter((c) => c && c.rotation && c.pivot && c.origin);
      if (rotCubes.length >= 3) {
        const Rx = (a) => { const c = Math.cos(a), s2 = Math.sin(a); return [1, 0, 0, 0, c, -s2, 0, s2, c]; };
        const Ry = (a) => { const c = Math.cos(a), s2 = Math.sin(a); return [c, 0, s2, 0, 1, 0, -s2, 0, c]; };
        const Rz = (a) => { const c = Math.cos(a), s2 = Math.sin(a); return [c, -s2, 0, s2, c, 0, 0, 0, 1]; };
        const mm = (A, B) => {
          const r = new Array(9);
          for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
            r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
          }
          return r;
        };
        const lin = (M, v) => [
          M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
          M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
          M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
        ];
        const trans = (M) => [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]];
        const diag = (pts) => {
          let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
          for (const p of pts) for (let i = 0; i < 3; i++) { if (p[i] < mn[i]) mn[i] = p[i]; if (p[i] > mx[i]) mx[i] = p[i]; }
          return Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]);
        };
        const cm = [0, 1, 2].map((i) => rotCubes.reduce((s2, c) => s2 + c.pivot[i], 0) / rotCubes.length);
        const before = diag(rotCubes.map((c) => c.origin));
        // 反旋的支点是 cube.pivot 的均值 cm（导出器就是绕它烘焙的），
        // 但结果必须落回**骨骼 pivot** 周围 —— 直接加回 cm 会把整团
        // 搬到 cm 所在的位置（12_little 的 cm 在 y≈-25，地上去了）。
        const fixed = rotCubes.map((c) => {
          const d = [c.origin[0] - cm[0], c.origin[1] - cm[1], c.origin[2] - cm[2]];
          const R = mm(Rx(c.rotation[0] * D2R), mm(Ry(-c.rotation[1] * D2R), Rz(c.rotation[2] * D2R)));
          const v = lin(trans(R), d);
          return [inf.pivot[0] + v[0], inf.pivot[1] + v[1], inf.pivot[2] + v[2]];
        });
        const ratio = before > 1e-6 ? diag(fixed) / before : 1;
        if (before > 15 && ratio < 0.4) {
          // 写回浅拷贝，不改调用方传进来的原始 JSON 对象
          const patched = new Map();
          rotCubes.forEach((c, i) => patched.set(c, fixed[i]));
          b.cubes = (b.cubes || []).map((c) => {
            const q = patched.get(c);
            if (!q) return c;
            const n = Object.assign({}, c, { origin: q });
            delete n.rotation;
            delete n.pivot;
            return n;
          });
        }
      }

      const cubeParts = [];

      for (const c of (b.cubes || [])) {
        if (!c) continue;
        const origin = vec3(c.origin, [0, 0, 0]);
        const size = vec3(c.size, [0, 0, 0]);
        const inflate = num(c.inflate || 0);
        const mirror = !!c.mirror;
        const uv = uvOf(c.uv);
        const faceUV = faceUVOf(c.uv);
        const rot = c.rotation ? vec3(c.rotation, [0, 0, 0]) : null;

        if (rot && (Math.abs(rot[0]) > 1e-6 || Math.abs(rot[1]) > 1e-6 || Math.abs(rot[2]) > 1e-6)) {
          // ── 官方导出器的两类「占位 / 写坏」cube：不该渲染成 # 子部件 ──
          // ① 零面积 UV 占位：uv_size 有一维恒为 0（13_matured 的
          //    Head_E_T_1_1/1_2、Expression_2/3 共 27 个）。官方拿它表示
          //    「隐藏」，实际没有有效纹理；拆成 # 子部件后画到身体外，
          //    就是那些零星红/橙小点。必须是严格 0：17_mini 的
          //    [1.25,0.25] 这类细条是有效纹理，不能误判。
          // ② cube.pivot 被写成地面以下的离群值（15_kluonoa 的
          //    HairA4..D5 共 18 个，pivot.y=-4.36~-12.07，离盒中心 26~33px）。
          //    下面 cp=vec3(c.pivot, origin) 把它当绝对旋转中心，盒会直接
          //    飞出身体 → 两侧 6 个悬浮灰白方块。
          // 判据只作用于「带 rotation、本来要拆成 # 子部件」的 cube：
          //   · 12_little 的耳朵已被上方反烘焙检测删掉 rotation/pivot，
          //     到不了这里；其它模型的负 y pivot 都在 -0.5 以内（镜像/
          //     相对坐标），pivot.y < -3 不命中。
          const fuv = c.uv;
          let zeroArea = false, faceCount = 0;
          if (fuv && !Array.isArray(fuv) && typeof fuv === 'object') {
            let faces = 0, zero = 0;
            for (const k of ['north', 'south', 'east', 'west', 'up', 'down']) {
              const f = fuv[k]; if (!f) continue;
              const s = Array.isArray(f) ? null : f.uv_size;
              if (!s) continue;
              faces++;
              if (Math.abs(s[0]) < 0.01 || Math.abs(s[1]) < 0.01) zero++;
            }
            faceCount = faces;
            zeroArea = faces > 0 && zero === faces;
          }
          const pv = c.pivot;
          const ctr = [origin[0] + size[0] / 2, origin[1] + size[1] / 2, origin[2] + size[2] / 2];
          const farPivot = pv && pv[1] < -3 &&
            Math.hypot(ctr[0] - pv[0], ctr[1] - pv[1], ctr[2] - pv[2]) > 22;
          // 官方 15_kluonoa 包另有左右对称的 2 个「孤立装饰片」：逐面 UV 只给了 2 面、
          // cube.pivot 离盒中心 > 4px 且离骨 pivot > 9px、y 旋转 > 60°。拆成 # 子部件
          // 后会甩到身体外，形成纯灰白小方块。该组合判据扫过全部 27 个官方模型
          // 只命中这 2 个 cube，不误伤尾巴/头发这类「绕远支点旋转」的合法写法。
          const orphan = faceCount === 2 && pv &&
            Math.hypot(ctr[0] - pv[0], ctr[1] - pv[1], ctr[2] - pv[2]) > 4 &&
            Math.abs(rot[1]) > 60 &&
            Math.hypot(pv[0] - inf.pivot[0], pv[1] - inf.pivot[1], pv[2] - inf.pivot[2]) > 9;
          if (zeroArea || farPivot || orphan) continue;

          // cube 自带旋转：拆成独立子部件，靠骨骼树表达
          // PVFIX=1：官方导出器在镜像/旋转 cube 上偶尔写错 cube.pivot
          //（例：01_taisho_maid 的 LongLeftHair/LongRightHair 第二节 pivot.x 符号互抄），
          // 拆出的 #N 会绕错误的支点甩出去。判据：pivot 离盒中心超过盒对角线时改用盒中心。
          let cp = vec3(c.pivot, origin);
          if (typeof process !== 'undefined' && process.env && process.env.PVFIX === '1') {
            const ctr2 = [origin[0] + size[0] / 2, origin[1] + size[1] / 2, origin[2] + size[2] / 2];
            const dc2 = Math.hypot(cp[0] - ctr2[0], cp[1] - ctr2[1], cp[2] - ctr2[2]);
            const dg2 = Math.hypot(size[0], size[1], size[2]);
            if (dc2 > dg2 && dc2 > 8) cp = ctr2;
          }
          const name = mapName(b.name) + '#' + cubeParts.length;
          cubeParts.push({
            name,
            parent: mapName(b.name),
            pivot: [(cp[0] - inf.pivot[0]) * cs[0] * mir, (cp[1] - inf.pivot[1]) * cs[1], (cp[2] - inf.pivot[2]) * cs[2]],
            pivotAbs: [cp[0] * cs[0] * mir, cp[1] * cs[1], cp[2] * cs[2]],
            rotX: -rot[0] * D2R,
            rotY: -rot[1] * D2R,
            rotZ: -rot[2] * D2R,
            boxes: [[uv[0], uv[1],
              (origin[0] - cp[0]) * cs[0] * mir, (origin[1] - cp[1]) * cs[1], (origin[2] - cp[2]) * cs[2],
              size[0] * cs[0], size[1] * cs[1], size[2] * cs[2], inflate, mirror, faceUV]],
          });
          continue;
        }

        part.boxes.push([uv[0], uv[1],
          (origin[0] - inf.pivot[0]) * cs[0] * mir, (origin[1] - inf.pivot[1]) * cs[1], (origin[2] - inf.pivot[2]) * cs[2],
          size[0] * cs[0], size[1] * cs[1], size[2] * cs[2], inflate, mirror, faceUV]);
      }

      parts.push(part);
      emitted.set(b.name, part);
      anchor[b.name] = part;
      for (const sp of cubeParts) parts.push(sp);
    }

    return { parts, tw: geo.tw, th: geo.th, identifier: geo.identifier, bones: byName, anchor };
  }

  /* ---------------------------------------------------------------------
   * 逐面 UV（Bedrock 1.12 格式）→ 六面各自的四个角 UV
   * 面顺序与 js/render.js boxGeom 的 F 数组一致：
   *   north(-z), south(+z), east(+x), west(-x), up(+y), down(-y)
   * uv_size 的宽/高可为负，表示贴图在该方向翻转。
   * 每个面返回 [BL, BR, TR, TL] 四个角的 [u, v]（与 boxGeom 顶点顺序一致）。
   * ------------------------------------------------------------------- */
  const FACE_ORDER = ['north', 'south', 'east', 'west', 'up', 'down'];
  function faceQuads(f) {
    const out = [];
    for (const k of FACE_ORDER) {
      const p = f && f[k];
      if (!p) { out.push(null); continue; }
      const u0 = p[0], v0 = p[1], u1 = p[0] + p[2], v1 = p[1] + p[3];
      // 几何 BL/BR/TR/TL ↔ 贴图 (u, v+h)/(u+w, v+h)/(u+w, v)/(u, v)
      out.push([[u0, v1], [u1, v1], [u1, v0], [u0, v0]]);
    }
    return out;
  }

  /**
   * 生成引擎 makeModelPart 的 post(data) 回调：上传前逐面覆盖 UV。
   * box 的第 11 位（b[10]）存 faceUVOf() 的结果；没有逐面 UV 的盒保持原样。
   * data 每顶点 8 float（pos3 + uv2 + normal3），每盒 6 面 × 4 顶点 = 24 顶点。
   */
  function faceUVPost(boxes, tw, th) {
    const entries = [];
    for (let i = 0; i < boxes.length; i++) {
      const f = boxes[i][10];
      if (!f) continue;
      entries.push({ i, quads: faceQuads(f), mirror: !!boxes[i][9] });
    }
    if (!entries.length) return null;
    return (data) => {
      for (const e of entries) {
        const order = e.mirror ? [0, 3, 2, 1] : [0, 1, 2, 3];
        for (let face = 0; face < 6; face++) {
          const q = e.quads[face];
          if (!q) continue;
          const base = (e.i * 24 + face * 4) * 8;
          for (let j = 0; j < 4; j++) {
            const uv = q[order[j]], o = base + j * 8;
            data[o + 3] = uv[0] / tw;
            data[o + 4] = uv[1] / th;
          }
        }
      }
    };
  }

  /* ---------------------------------------------------------------------
   * UV 打包器：给「程序化生成」的模型自动分配 UV
   * 每个盒占 2*(d+w) × (d+h)，货架式排进图集。
   * ------------------------------------------------------------------- */
  class Packer {
    constructor(w, h) { this.w = w; this.h = h; this.x = 0; this.y = 0; this.rowH = 0; this.used = 0; }
    alloc(bw, bh) {
      bw = Math.ceil(bw); bh = Math.ceil(bh);
      if (this.x + bw > this.w) { this.x = 0; this.y += this.rowH; this.rowH = 0; }
      if (this.y + bh > this.h) throw new Error('UV 图集放不下了：需要 ' + (this.y + bh) + ' > ' + this.h);
      const r = [this.x, this.y];
      this.x += bw; this.rowH = Math.max(this.rowH, bh);
      this.used = Math.max(this.used, this.y + bh);
      return r;
    }
    box(w, h, d) { return this.alloc(2 * (d + w), d + h); }
  }

  /* 盒面 UV 布局（与 render.js boxGeom 完全一致），画画/采样贴图时用 */
  function boxFaces(u, v, w, h, d) {
    return {
      negZ: [u + d, v + d, w, h],
      posZ: [u + 2 * d + w, v + d, w, h],
      negX: [u + d + w, v + d, d, h],
      posX: [u, v + d, d, h],
      posY: [u + d, v, w, d],
      negY: [u + d + w, v, w, d],
    };
  }

  root.YSMGeo = { toParts, pick, geoList, boxFaces, faceQuads, faceUVPost, Packer, D2R, vec3, num };
})(typeof window !== 'undefined' ? window : globalThis);
