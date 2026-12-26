'use strict';
/* =========================================================================
 * YSMImport —— 游戏内「运行时模型加载器」
 *
 * 把 tools/import_ysm.js 的转换逻辑搬进浏览器：官方 YSM 模型包（原封不动
 * 带 ysm.json / models/main.json / animations/*.json / textures/*.png）直接
 * 放进 models/<名字>/，模组在游戏里读 ysm.json → 挑人形主干 → 剔 GUI/FOX/
 * 道具/发光骨 → 抽动画 → 归一化贴图，全程不依赖 node 预处理。
 *
 * 纯浏览器 JS：没有 require / Buffer / zlib / fs，只用 MCMod API：
 *   api.mod.readJSON(rel)  读 JSON（rel 相对模组文件夹）
 *   api.fs.list(rel)       列目录
 *   api.assets.data(rel)   贴图 base64 data URL
 *   api.assets.url(rel)    贴图 file:// URL（data 失败时回退）
 *
 * 导出（挂在 window.YSMImport）：
 *   detect(api, name)                 → 'raw' | 'converted' | ''
 *   convert(api, name, opt)           → { geo, anim, textures, meta } 或 null
 *   CORE / EXTRA                      动画白名单
 * ------------------------------------------------------------------------- */
(function (root) {
  'use strict';

  /* 人形骨名字：用来判断哪棵根树才是玩家本体 */
  const HUM_RE = /^(head|Head|body|Body|UpperBody|UpBody|AllBody|Torso|rarm|larm|rleg|lleg|RightArm|LeftArm|RightLeg|LeftLeg|RightForeArm|LeftForeArm|LeftFoot|RightFoot)$/;
  /* GUI / 背景 / 标记骨 */
  const HIDE_RE = /^(GuiRoot|MRoot|Backgrounds?\d*|gui\d*|curtain|white_curtain|molang\d*|Molang\d*|ysmGlow.*)$/i;
  /* 默认隐藏的可选道具根（YSM 靠 controller 控制显隐，本模组不做那套） */
  const PROP_ROOTS = ['UMBRELLA', 'quansan', 'sanmian2', 'LeftHand5'];
  /* 第二形态根（默认隐藏） */
  const FORM_ROOTS = ['FOX'];

  /* 状态机用的核心动作 */
  const CORE = [
    'idle', 'walk', 'run', 'sneak', 'sneaking', 'swim', 'swim_stand', 'fly', 'elytra_fly',
    'sit', 'boat', 'ride', 'ride_pig', 'climb', 'climbing', 'jump', 'death', 'attacked',
    'use_mainhand', 'use_offhand', 'swing_hand', 'swing_offhand', 'sleep', 'riptide',
  ];
  /* 官方表情 / 额外动画层。不能写死名字：表情层每个模型都不一样 ——
     01_taisho_maid 用 parallel5，03_astronaut 用 pre_parallel2，
     13_matured 用 pre_parallel0。所以按模式挑。 */
  const EXTRA = [
    'parallel5', 'parallel1', 'pre_parallel3',
    'new_idle_1', 'new_idle_2', 'new_idle_3', 'new_idle_4',
    'extra0', 'extra1', 'extra2', 'extra3', 'extra4', 'extra5', 'extra6', 'extra7',
    'parallel0', 'parallel2', 'parallel4', 'parallel6', 'parallel7',
    'gui', 'beg', 'chair', 'broom', 'bookshelf',
  ];
  const EXTRA_RE = /^(pre_)?parallel\d+$|^new_idle_\d+$|^extra\d+$|^gui$|^beg$|^chair$|^broom$|^bookshelf$/;
  const extraOf = (names) => names.filter((n) => EXTRA_RE.test(n));

  const defaults = () => ({ hide: [], extras: false, anims: null, fox: false, glow: false, props: false });
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const isStr = (v) => typeof v === 'string' && v.length > 0;
  /* pf.animation_controllers 可能是字符串、数组，也可能缺失 */
  const strList = (v) => (Array.isArray(v) ? v.filter(isStr) : (isStr(v) ? [v] : []));
  const nz = (v, e) => (v === undefined ? e : v);   // 只把「缺失」补空，false/0/'' 原样保留
  const EMPTY_META_EXTRA = () => ({
    tips: null, authors: null, license: null, link: null,
    previewAnimation: null, disablePreviewRotation: null, free: null,
    extraAnimations: {}, arm: null, fpArm: null, armAnim: null,
    projectiles: {}, vehicles: {},
    armGeo: null, projModels: {}, vehModels: {},
  });

  /* io 可选注入：老版本 / 第三方 io 可能没有 readText。
   * 没有就返回 null（= 读不到），绝不抛，缺 functions/ 只是少几段脚本。 */
  async function readTextIO(io, rel) {
    if (!io || typeof io.readText !== 'function') return null;
    try {
      const t = await io.readText(rel);
      return (t === undefined || t === null) ? null : String(t);
    } catch (e) { return null; }
  }

  /**
   * 把 ysm.json 里 projectiles / vehicles 的声明逐项读成可渲染数据：
   * { id: { geo, texUrl, tw, th, animRel } }。
   * 几何体 minecraft:geometry 可能是数组或单对象 —— 原样保留，主线程自己处理；
   * 这里只借 description 里的贴图宽高给 texUrl 归一化用，缺省 64。
   * texture 声明可能是字符串，也可能是 { uv, specular } 对象 → 取 uv。
   * 全容错：任何声明缺失 / 文件读不到 / 解析失败都只置 null 或跳过，绝不抛。
   */
  async function collectAssetMap(io, pathOf, decls) {
    const out = {};
    if (!decls || typeof decls !== 'object') return out;
    for (const id of Object.keys(decls)) {
      let d = null;
      try { d = decls[id]; } catch (e) { d = null; }
      const decl = (d && typeof d === 'object') ? d : {};
      /* --- 几何：model 声明所指文件的原始 JSON --- */
      const modelRel = isStr(decl.model) ? decl.model : null;
      let geo = null;
      if (modelRel) {
        try {
          const j = await io.readJSON(pathOf(modelRel));
          if (j && typeof j === 'object') geo = j;
        } catch (e) { geo = null; }
      }
      /* --- 贴图宽高：从 geo.description 取，缺省 64 --- */
      let g = geo && geo['minecraft:geometry'];
      if (Array.isArray(g)) g = g[0];
      const desc = (g && g.description) || {};
      const tw = desc.texture_width || 64, th = desc.texture_height || 64;
      /* --- 贴图：字符串直接是路径，对象取 .uv --- */
      const tr = decl.texture;
      const texRel = isStr(tr) ? tr
        : ((tr && typeof tr === 'object' && isStr(tr.uv)) ? tr.uv : null);
      let texUrl = null;
      if (texRel) {
        try { const u = await io.texUrl(pathOf(texRel), tw, th); if (u) texUrl = u; }
        catch (e) { texUrl = null; }
      }
      /* --- 动画：只留相对路径字符串，内容由主线程按需再读 --- */
      const animRel = isStr(decl.animation) ? decl.animation : null;
      out[id] = { geo, texUrl, tw, th, animRel };
    }
    return out;
  }

  /**
   * 收集官方包里以前丢弃的资源，供主线程后续接线。
   * 纯 io 操作、全容错：任何文件不存在 / 读失败都只跳过，不影响主转换。
   * 返回 { scripts, controllers, extraAnims, metaExtra }。
   */
  async function collectExtra(io, pathOf, ysm, pf, all, hasYsm) {
    const mx = EMPTY_META_EXTRA();
    // ── 扁平包（没有 ysm.json）─────────────────────────────────────────────
    // 以前这里直接 return 空值，于是「main.json + arm.json + 根目录 png」这种
    // Java 版导出的极简包：**手臂几何不会被读**（mx.arm 只有 ysm.json 才会填），
    // 动画控制器 / 元数据也全丢。现在改成按惯例文件名去探，能拿到就拿到。
    if (!hasYsm) {
      try {
        // 手臂几何：根目录 arm.json 是最常见的名字
        for (const c of ['arm.json', 'models/arm.json', 'arm.geo.json']) {
          const j = await io.readJSON(pathOf(c)).catch(() => null);
          if (j && j['minecraft:geometry']) { mx.arm = c; break; }
        }
        // 第一人称手臂动画（有些包叫 arm.animation.json）
        for (const c of ['arm.animation.json', 'animations/arm.animation.json']) {
          const j = await io.readJSON(pathOf(c)).catch(() => null);
          if (j && j.animations) { mx.fpArm = c; break; }
        }
        // 控制器（极简包一般没有，有就用）
        for (const c of ['controller.json', 'controllers/controller.json']) {
          const j = await io.readJSON(pathOf(c)).catch(() => null);
          if (j && (j.animation_controllers || j['animation_controllers'])) { mx.controllersFile = c; break; }
        }
        // 关键：把手臂几何的**内容**也读出来。
        // 下面 hasYsm 分支末尾那段 if (isStr(armRel)) 我们走不到（这里要 return），
        // 所以扁平包必须自己读一次，否则 mx.arm 有值但 mx.armGeo 是 null，
        // 第一人称手臂仍然是原版方块手。
        if (isStr(mx.arm)) {
          const j = await io.readJSON(pathOf(mx.arm)).catch(() => null);
          if (j && typeof j === 'object') mx.armGeo = j;
        }
      } catch (e) { }
      return { scripts: [], controllers: {}, extraAnims: {}, metaExtra: mx };
    }

    const ymd = (ysm && ysm.metadata) || {};
    const props = (ysm && ysm.properties) || {};
    const yfiles = (ysm && ysm.files) || {};

    /* --- ysm.json 完整元数据 / properties --- */
    mx.tips = nz(ymd.tips, null);
    mx.authors = nz(ymd.authors, null);
    mx.license = nz(ymd.license, null);
    mx.link = nz(ymd.link, null);
    mx.previewAnimation = nz(props.preview_animation, null);
    mx.disablePreviewRotation = nz(props.disable_preview_rotation, null);
    mx.free = nz(props.free, null);
    mx.extraAnimations = clone(nz(props.extra_animation, {})) || {};
    mx.arm = (pf.model && isStr(pf.model.arm)) ? pf.model.arm : null;
    mx.fpArm = (pf.animation && (isStr(pf.animation.fp_arm) ? pf.animation.fp_arm
      : (isStr(pf.animation.arm) ? pf.animation.arm : null))) || null;
    mx.projectiles = clone(nz(yfiles.projectiles, {})) || {};
    mx.vehicles = clone(nz(yfiles.vehicles, {})) || {};

    /* --- .molang 行为脚本：functions/<脚本名>@<事件名>.molang ---
     * 用数组保留（同一事件可有多个脚本，如 18_wedding 的 player_init 有 2 个），
     * 事件名原样保留（player_init / player_update / player_ctrl_pre_parallel_3 / sync …）。 */
    const scripts = [];
    const fnDir = pathOf('functions');
    for (const fn of await io.names(fnDir)) {
      if (!/\.molang$/i.test(fn)) continue;
      const stem = fn.replace(/\.molang$/i, '');
      const at = stem.lastIndexOf('@');
      if (at < 0) continue;                      // 无 @ → 没有事件名，无法归档，跳过
      const event = stem.slice(at + 1);
      const sname = stem.slice(0, at);
      const src = await readTextIO(io, fnDir + '/' + fn);
      if (src === null) continue;                // 读不到就跳过
      scripts.push({ event, name: sname, src });
    }

    /* --- 动画控制器：pf.animation_controllers（数组或字符串）---
     * 键用声明里的文件路径，值保留官方原始 JSON（主线程自己解析状态机）。 */
    const controllers = {};
    for (const cRel of strList(pf.animation_controllers)) {
      const j = await io.readJSON(pathOf(cRel));
      if (j === null || j === undefined) continue;
      controllers[cRel] = j;
    }

    /* --- 其它动画文件：pf.animation 里除 main 外的全部声明 --- */
    const mainKeys = new Set(Object.keys((all && all.animations) || {}));
    const extraAnims = {};
    let armAnim = null;
    const animDecl = (pf.animation && typeof pf.animation === 'object') ? pf.animation : {};
    for (const key of Object.keys(animDecl)) {
      if (key === 'main') continue;
      const rel = animDecl[key];
      if (!isStr(rel)) continue;
      const j = await io.readJSON(pathOf(rel));
      if (j === null || j === undefined) continue;
      if (rel === mx.fpArm && armAnim === null) armAnim = j;   // 手臂动画原始内容
      const clips = (j && j.animations) || {};
      for (const k of Object.keys(clips)) {
        if (mainKeys.has(k)) continue;            // 冲突以 main 为准，不覆盖
        if (Object.prototype.hasOwnProperty.call(extraAnims, k)) continue;  // 多文件同名：先到先得
        extraAnims[k] = clone(clips[k]);
      }
    }
    mx.armAnim = armAnim;                        // fpArm 文件读不到就保持 null

    /* --- 第一人称手臂几何 / 投射物 / 载具：把声明指向的文件内容也读出来，
     *     主线程接下来要用它们渲染（声明本身在 mx.arm / mx.projectiles / mx.vehicles）。 */
    const armRel = mx.arm;
    if (isStr(armRel)) {
      try {
        const j = await io.readJSON(pathOf(armRel));
        if (j && typeof j === 'object') mx.armGeo = j;   // 读不到 / 不是对象就保持 null
      } catch (e) { mx.armGeo = null; }
    }
    mx.projModels = await collectAssetMap(io, pathOf, yfiles.projectiles);
    mx.vehModels = await collectAssetMap(io, pathOf, yfiles.vehicles);

    return { scripts, controllers, extraAnims, metaExtra: mx };
  }

  /* ---- 文件系统小工具：路径都相对模组文件夹 ---- */
  async function readJSON(api, rel) {
    try { return await api.mod.readJSON(rel); } catch (e) { return null; }
  }
  async function names(api, rel) {
    try {
      const r = await api.fs.list(rel);
      const items = (r && (r.items || r.list || r)) || [];
      return items.map((it) => (it && (it.name || (typeof it === 'string' ? it : '')) || '')).filter(Boolean);
    } catch (e) { return []; }
  }
  /* 读纯文本（.molang 这类非 JSON 资源）。先探查 MCMod API 实际提供了什么：
   * api.mod.readText(rel) / api.fs.readText(rel) / api.mod.read(rel)。
   * 老桥接可能一个都没有 —— 一律返回 null，绝不抛（缺 functions/ 只是跳过）。 */
  async function readTextApi(api, rel) {
    try {
      const mod = api && api.mod, fsx = api && api.fs;
      if (mod && typeof mod.readText === 'function') return await mod.readText(rel);
      if (fsx && typeof fsx.readText === 'function') return await fsx.readText(rel);
      if (mod && typeof mod.read === 'function') return await mod.read(rel);
      return null;
    } catch (e) { return null; }
  }

  /* ---- 贴图：拿 base64 data URL（失败回退 file://），必要时用 canvas 归一化尺寸 ----
   * 17_mini 的 PNG 是 1024×1024 但几何声明 128×128：GL 按声明尺寸归一化 UV
   * 再乘实际尺寸，会放大 8 倍采到装饰细线 / 透明洞 → 一地彩色碎片。
   * 浏览器用原生 Image 解码 + canvas.getImageData 拿 RGBA，再跑与 node 版
   * tools/import_ysm.js:normalizeTexture 完全一致的「块中心不透明采样 +
   * 16 轮最近不透明邻域膨胀」，输出 tw×th 的 PNG（等价于 encodePNG）。 */
  function loadImage(url) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => rej(new Error('图片加载失败'));
      im.src = url;
    });
  }

  /**
   * 把已解码的 big(w×h RGBA) 缩成 tw×th RGBA。
   * 与 node 版 normalizeTexture 逐行等价（纯函数，方便离线回归）：
   * 每 (sx,sy) 块取中心不透明像素(alpha≥100)，透明洞 16 轮邻域膨胀。
   */
  function resampleRGBA(big, w, h, tw, th) {
    const sx = w / tw, sy = h / th;
    const at = (x, y) => {
      const p = (Math.min(h - 1, y) * w + Math.min(w - 1, x)) * 4;
      return [big[p], big[p + 1], big[p + 2], big[p + 3]];
    };
    const small = Array.from({ length: th }, () => new Array(tw).fill(null));
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const p = at(Math.floor((x + 0.5) * sx), Math.floor((y + 0.5) * sy));
      small[y][x] = p[3] >= 100 ? p : null;
    }
    for (let it = 0; it < 16; it++) {
      let miss = 0;
      const snap = small.map((r) => r.slice());
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
        if (small[y][x]) continue;
        miss++;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx >= 0 && nx < tw && ny >= 0 && ny < th && snap[ny][nx]) { small[y][x] = snap[ny][nx]; break; }
        }
      }
      if (!miss) break;
    }
    const out = new Uint8ClampedArray(tw * th * 4);
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const p = small[y][x] || [0, 0, 0, 0], o = (y * tw + x) * 4;
      out[o] = p[0]; out[o + 1] = p[1]; out[o + 2] = p[2]; out[o + 3] = p[3];
    }
    return out;
  }

  /** 把贴图 URL 归一化到几何声明的 tw×th（如 17_mini 的 1024 vs 128）。 */
  async function decodeTex(url, tw, th) {
    try {
      const im = await loadImage(url);
      const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
      /* 只在「贴图比声明尺寸小」时放大。
       * 原来不管方向都重采样到 tw×th：
       *   叶瞬光 声明 256、实图 1024 → 被压成 256，细线条全丢，
       *   人物变成色块（用户实测「像素模型 / 撕裂」）。
       * 大图保留原样，UV 本来就按声明尺寸归一化（0..1），纹理像素密度更高反而更清晰。 */
      const shrink = (w && h) && (w > tw || h > th);
      if (shrink) {
        // 大图不动：直接返回原 url
      } else if ((w && h) && (w !== tw || h !== th) && typeof document !== 'undefined' && document.createElement) {
        // 原生解码：把 Image 画到 w×h canvas 再 getImageData 取 RGBA（等价 decodePNG）
        const src = document.createElement('canvas');
        src.width = w; src.height = h;
        const sc = src.getContext('2d');
        if (sc) {
          sc.drawImage(im, 0, 0);
          const big = sc.getImageData(0, 0, w, h).data;   // file:// 跨域时抛异常 → 回退原图
          const small = resampleRGBA(big, w, h, tw, th);
          const dst = document.createElement('canvas');
          dst.width = tw; dst.height = th;
          const dc = dst.getContext('2d');
          if (dc) {
            const img = dc.createImageData(tw, th);
            img.data.set(small);
            dc.putImageData(img, 0, 0);
            return dst.toDataURL('image/png');
          }
        }
      }
    } catch (e) { /* canvas 不可用 / 跨域：原样使用 */ }
    return url;
  }

  /** 默认 IO：读模组自己的 models/<name>/（api.* 会拼上 mod.dir）。 */
  function apiIO(api) {
    return {
      base: (name) => 'models/' + name,
      readJSON: (rel) => readJSON(api, rel),
      readText: (rel) => readTextApi(api, rel),
      names: (rel) => names(api, rel),
      async texUrl(rel, tw, th) {
        let url;
        try { url = await api.assets.data(rel); } catch (e) { url = null; }
        if (!url) { try { url = api.assets.url(rel); } catch (e) { return ''; } }
        return decodeTex(url, tw, th);
      },
    };
  }

  /** 外部模型库 IO：用 WebCat ext 的 'root' 卷直接读任意绝对路径。
   *  一次挂载几千个包也不怕：启动时只列一次目录名，选中才 readFile。
   *  ext.readFile('root', abs, 'utf8'|'base64') → { ok, content }
   *  ext.list('root', abs)                      → { items:[{name,isDir}] } */
  function libIO(ext, absDir) {
    const join = (rel) => String(absDir).replace(/\/+$/, '') + '/' + String(rel).replace(/^\/+/, '');
    return {
      base: () => '',
      async readJSON(rel) {
        try {
          const r = await ext.readFile('root', join(rel), 'utf8');
          if (!r || r.ok === false) return null;
          const t = r.content !== undefined ? r.content : null;
          return t ? JSON.parse(t) : null;
        } catch (e) { return null; }
      },
      async readText(rel) {
        try {
          const r = await ext.readFile('root', join(rel), 'utf8');
          if (!r || r.ok === false) return null;
          return r.content !== undefined ? r.content : null;
        } catch (e) { return null; }
      },
      async names(rel) {
        try {
          const r = await ext.list('root', join(rel));
          const items = (r && (r.items || r.list || r)) || [];
          return items.map((it) => (it && (it.name || (typeof it === 'string' ? it : '')) || '')).filter(Boolean);
        } catch (e) { return []; }
      },
      async texUrl(rel, tw, th) {
        const abs = join(rel);
        let url = '';
        try {
          const r = await ext.readFile('root', abs, 'base64');
          if (r && r.ok !== false && r.content) url = 'data:image/png;base64,' + r.content;
        } catch (e) { }
        // 兜底不再写死 file://：APK 里页面是 http origin，file: 会被 WebView 拦掉，
        // LY-Native 在本机服务上开了 /_ext/ 路由映射 /sdcard。
        if (!url) {
          const proto = (typeof location !== 'undefined' && location.protocol) || '';
          if (proto === 'http:' || proto === 'https:') {
            url = '/_ext/' + String(abs).replace(/^\/+/, '');
          } else {
            url = 'file://' + abs;
          }
        }
        return decodeTex(url, tw, th);
      },
    };
  }

  /**
   * 判断 models/<name>/ 里放的是哪种包。
   * @returns 'raw'（有 ysm.json）| 'converted'（有 model.geo.json）| ''
   */
  async function detect(api, name, opt) {
    const io = (opt && opt.io) || apiIO(api);
    const fs = await io.names(io.base(name));
    // 官方 ModelSourceDiscovery.isRawDirectory() 判据是 ysm.json 或 main.json
    // （main.json 是旧版 raw 包的入口），不是 model.geo.json —— 后者只是
    // 我们离线转换产物的标记，保留它是为了兼容模组自带的 models/ 目录。
    if (fs.indexOf('ysm.json') >= 0) return 'raw';
    if (fs.indexOf('main.json') >= 0) return 'raw';
    if (fs.indexOf('model.geo.json') >= 0) return 'converted';
    return '';
  }

  /**
   * 把一个官方 YSM 原始包转成内存中的模组格式（不落盘）。
   * @returns { geo, anim, textures:[{file,label,url}], meta, tw, th } | null
   */
  async function convert(api, name, opt) {
    const o = Object.assign(defaults(), opt || {});
    const io = o.io || apiIO(api);          // 外部模型库传入 libIO，默认读 models/
    const base = io.base(name);
    const pathOf = (p) => (base ? base + '/' + p : p);
    let ysm = await io.readJSON(pathOf('ysm.json'));
    const hasYsm = !!ysm;              // 有没有真正的 ysm.json（main.json 兜底包 = false）
    if (!ysm) {
      // 官方 isRawDirectory() 也认 main.json：旧版 / 极简 raw 包没有 ysm.json，
      // 只有 models/main.json（或根目录 main.json）+ animations/ + textures/。
      // 给这类包补一份最小声明，让后面的贴图/动画/中文名扫描照常工作。
      const names = await io.names(base);
      if (names.indexOf('main.json') < 0) throw new Error('读不到 ' + base + '/ysm.json（也没有 main.json）');
      const direct = (await io.readJSON(pathOf('main.json'))) || {};
      ysm = {
        metadata: {},
        files: { player: {
          model: { main: direct['minecraft:geometry'] ? 'main.json' : 'models/main.json' },
          animation: {}, texture: [],
        } },
      };
    }
    const pf = (ysm.files && ysm.files.player) || {};
    const mainRel = (pf.model && pf.model.main) || 'models/main.json';
    const animRel = (pf.animation && pf.animation.main) || null;
    let texList = Array.isArray(pf.texture) ? pf.texture.slice() : [];
    const texPath = (t) => (typeof t === 'string' ? t : (t && (t.uv || t.texture)) || '');

    const geoRaw = await io.readJSON(pathOf(mainRel));
    if (!geoRaw) throw new Error('读不到几何 ' + mainRel);
    let geo = geoRaw['minecraft:geometry'];
    if (Array.isArray(geo)) geo = geo[0];
    if (!geo) throw new Error('几何体格式不认识：' + Object.keys(geoRaw).join(','));
    const desc = geo.description || {};
    const tw = desc.texture_width || 64, th = desc.texture_height || 64;
    const allBones = geo.bones || [];

    /* --- 找「人形主干」：迭代下钻，剔掉与角色并列的大分支 --- */
    const kids = new Map();
    for (const b of allBones) {
      if (!b.parent) continue;
      if (!kids.has(b.parent)) kids.set(b.parent, []);
      kids.get(b.parent).push(b.name);
    }
    const byName = new Map(allBones.map((b) => [b.name, b]));
    const subtreeOf = (rt) => {
      const out = new Set();
      const walk = (n) => {
        if (out.has(n)) return;
        out.add(n);
        for (const k of kids.get(n) || []) walk(k);
      };
      walk(rt);
      return out;
    };
    const cubeCount = (set) => {
      let n = 0;
      for (const nm of set) { const b = byName.get(nm); if (b) n += (b.cubes || []).length; }
      return n;
    };
    const humanHits = (set) => {
      let n = 0;
      for (const nm of set) if (HUM_RE.test(nm)) n++;
      return n;
    };
    const rootCandidates = allBones.filter((b) => !b.parent).map((b) => {
      const set = subtreeOf(b.name);
      return { name: b.name, set, human: humanHits(set), cubes: cubeCount(set) };
    });
    const humanRoots = rootCandidates.filter((r) => r.human > 0)
      .sort((a, b) => b.human - a.human || b.cubes - a.cubes);
    if (!humanRoots.length) throw new Error('找不到人形骨骼树');
    const mainRoot = humanRoots[0];

    let keepRoot = mainRoot.name, hRoot = mainRoot.human, drill = 0;
    while (drill++ < 32) {
      const cs = kids.get(keepRoot) || [];
      if (!cs.length) break;
      let bestBranch = null, branchH = -1, branchScore = -1;
      for (const br of cs) {
        const set = subtreeOf(br);
        const h = humanHits(set), score = h * 100000 + cubeCount(set);
        if (score > branchScore) { branchScore = score; branchH = h; bestBranch = { name: br, set }; }
      }
      if (!bestBranch || branchH < hRoot) break;
      if (branchH > hRoot) hRoot = branchH;
      keepRoot = bestBranch.name;
    }
    const mainSet = subtreeOf(keepRoot);

    const rootChain = new Set();
    let cur = keepRoot;
    while (cur && byName.has(cur)) {
      rootChain.add(cur);
      const b = byName.get(cur);
      cur = b && b.parent;
    }
    const keep = new Set([...rootChain, ...mainSet]);
    if (o.extras) for (const r of rootCandidates) for (const n of r.set) keep.add(n);
    for (const n of Array.from(keep)) {
      if (HIDE_RE.test(n) && !(o.glow && /^ysmGlow/i.test(n))) keep.delete(n);
    }
    const PROPS = o.props ? [] : PROP_ROOTS, FORMS = o.fox ? [] : FORM_ROOTS;
    for (const rt of [...FORMS, ...PROPS]) {
      if (!byName.has(rt)) continue;
      for (const n of subtreeOf(rt)) keep.delete(n);
    }
    for (const n of Array.from(keep)) {
      for (const h of o.hide) if (n === h || n.startsWith(h)) { keep.delete(n); break; }
    }

    const bones = allBones.filter((b) => keep.has(b.name)).map((b) => clone(b));
    const keptNames = new Set(bones.map((b) => b.name));
    for (const b of bones) {
      let p = b.parent;
      while (p && !keptNames.has(p)) { const old = byName.get(p); p = old ? old.parent : null; }
      if (b.parent && p !== b.parent) b.parent = p || undefined;
    }

    const outGeo = {
      format_version: '1.12.0',
      'minecraft:geometry': [{
        description: {
          identifier: 'geometry.ysm_lite.' + name,
          texture_width: tw,
          texture_height: th,
          visible_bounds_width: desc.visible_bounds_width || 4,
          visible_bounds_height: desc.visible_bounds_height || 4,
          visible_bounds_offset: desc.visible_bounds_offset || [0, 1, 0],
        },
        bones,
      }],
    };

    /* --- 贴图：ysm.json 声明的全部变体，第一个作为主贴图 ---
     *
     * 旧实现有两个硬伤，导致「另一张贴图永远加载不出来」：
     *   1. 只扫 textures/ 子目录。而 Java 版 YSM 转出来的极简包
     *      （只有 main.json + arm.json + 根目录若干 png，比如「芙洛伦」的
     *      luo.png / normal.png）根本没有 textures/ 目录 → 一张都找不到。
     *   2. 找到一张就 break / 只取 pngs[0]，第二张贴图永远不会进列表。
     *
     * 现在：根目录和 textures/ 都扫，**所有 png 都收**（按「像主贴图」的程度排序），
     * 于是界面的「贴图/动画」页就能看到多个变体来回切。 */
    if (!texList.length) {
      const norm = (rel) => String(rel).replace(/\\/g, '/');
      const collect = async (dirRel) => {
        // 官方包也可能给 .webp / .jpg（雪风就是 .webp），只认 png 会「没找到贴图」→ 模型没皮
        const list = (await io.names(dirRel ? pathOf(dirRel) : base)).filter((f) => /\.(png|webp|jpe?g|avif)$/i.test(f));
        return list.map((f) => (dirRel ? dirRel + '/' + f : f));
      };
      // 根目录 + textures/ 都收（同一张图两边都有时以后者为准，去重）
      let all = [];
      try { all = all.concat(await collect('')); } catch (e) { }
      try { all = all.concat(await collect('textures')); } catch (e) { }
      all = all.filter((v, i) => all.indexOf(v) === i);

      // 排序：像主贴图的名字优先，其余按字母序（保证每次一致）
      const score = (rel) => {
        const f = norm(rel).split('/').pop().toLowerCase();
        const inTexDir = /^textures\//i.test(norm(rel));
        if (/^(skin|texture|default)\.(png|webp|jpe?g)$/i.test(f)) return f.startsWith('skin') ? 0 : f.startsWith('texture') ? 1 : 2;
        if (/(^|_)main|body|skin/.test(f)) return 3;
        // 「normal.png」在不少转制包里是主皮肤（不是法线图，实测覆盖率更全），
        // 所以不降权；只有带 _n / _normal_map 这类明确后缀才当辅助图排后面。
        if (/_n\.(png|webp)$|_normal_map\.(png|webp)$/i.test(f)) return 8;
        return inTexDir ? 4 : 6;
      };
      all.sort((a, b) => score(a) - score(b) || (a < b ? -1 : a > b ? 1 : 0));
      texList = all;
    }
    const textures = [];
    for (const t of texList) {
      const rel = texPath(t);
      if (!rel) continue;
      const label = String(rel).replace(/\\/g, '/').split('/').pop().replace(/\.(png|webp|jpe?g|avif)$/i, '');
      const file = name + (textures.length ? '__' + label : '') + '.png';
      const url = await io.texUrl(pathOf(rel), tw, th);
      if (!url) continue;
      textures.push({ file, label, url });
    }
    if (!textures.length) console.warn('[ysmimport] ' + name + ' 没找到贴图');

    /* --- 动画：ysm.json 声明优先，其次惯例文件名，最后全扫 animations/ --- */
    const animCandidates = [];
    if (animRel) animCandidates.push(animRel);
    // 扁平包（Java 版导出的极简包）把动画就放在根目录：main.animation.json。
    // 只找 animations/ 的话会一个都命中不了 —— 整个模型变成「站桩不动的模型」
    // （用户实测：芙洛伦 20 个动画全丢，只报 "没找到动画文件"）。
    for (const f of [
      'main.animation.json', 'main.json',
      'animations/main.animation.json', 'animations/main.json', 'animations/主动画.json',
    ]) animCandidates.push(f);
    for (const f of await io.names(pathOf('animations'))) {
      if (/\.json$/i.test(f)) animCandidates.push('animations/' + f);
    }
    // 根目录若还有别的 *.animation.json（多动画文件包），也一并收
    try {
      for (const f of await io.names(base)) {
        if (/\.animation\.json$/i.test(f) && animCandidates.indexOf(f) < 0) animCandidates.push(f);
      }
    } catch (e) { }
    // 评分只按 CORE（24 个真正会用到动作）算命中数；表情层用模式匹配，
    // 因为名字随模型而变（parallel5 / pre_parallel0 / pre_parallel2 …）。
    const baseWant = o.anims || CORE;
    let all = null, bestScore = -1, bestFile = '';
    for (const f of animCandidates) {
      // 候选表里有「惯例文件名」和「全扫 animations/」，前者可能根本不存在。
      // 不吞异常的话，一个不存在的 animations/main.json 会把整个模型转换打断。
      let j = null;
      try { j = await io.readJSON(pathOf(f)); } catch (e) { continue; }
      if (!j || !j.animations) continue;
      const ks = Object.keys(j.animations);
      const hits = baseWant.filter((w) => j.animations[w]).length;
      const extraHits = extraOf(ks).length;
      const score = hits * 1000 + extraHits * 50 + (f === animRel ? 100 : 0) + ks.length;
      if (score > bestScore) { bestScore = score; all = j; bestFile = f; }
    }
    const outAnim = { format_version: '1.8.0', animations: {} };
    if (all) {
      // 要导出的 clip：固定动作 + 按模式命中的表情/额外层
      const keepList = (o.anims || CORE).slice();
      for (const n of extraOf(Object.keys(all.animations))) if (keepList.indexOf(n) < 0) keepList.push(n);
      for (const k of keepList) {
        const c = all.animations[k];
        if (!c) continue;
        const bs = {};
        for (const bn of Object.keys(c.bones || {})) {
          const bv = c.bones[bn], nb = {};
          for (const ch of ['rotation', 'position', 'scale']) if (bv[ch] !== undefined) nb[ch] = bv[ch];
          if (Object.keys(nb).length) bs[bn] = nb;
        }
        if (Object.keys(bs).length) {
          const clip = { animation_length: c.animation_length, loop: c.loop, bones: bs };
          // 官方 Geckolib 离散事件轨：timeline 是 Molang 语句，sound/particle 是
          // {"时间": {"effect": "..."}}。Clip.collectEvents 会读这三个字段，
          // 之前只保留 rotation/position/scale 会把音效与粒子脚本全丢掉。
          for (const ev of ['timeline', 'sound_effects', 'particle_effects']) {
            if (c[ev] !== undefined) clip[ev] = clone(c[ev]);
          }
          outAnim.animations[k] = clip;
        }
      }
    } else console.warn('[ysmimport] ' + name + ' 没找到动画文件');

    /* --- 中文名 --- */
    const meta0 = ysm.metadata || {};
    const zh = (await io.readJSON(pathOf('lang/zh_cn.json'))) || {};
    let disp = meta0.name || '';
    if (!disp) {
      const k = Object.keys(zh).find((x) => /\.name$|name$/i.test(x));
      disp = k ? zh[k] : '';
    }
    const nCubes = bones.reduce((a, b) => a + (b.cubes ? b.cubes.length : 0), 0);

    /* --- 以前丢弃的官方资源：functions/*.molang、动画控制器、其它动画文件、
     *     ysm.json 的完整 metadata / properties、projectiles / vehicles 声明 --- */
    let extra = { scripts: [], controllers: {}, extraAnims: {}, metaExtra: null };
    try { extra = await collectExtra(io, pathOf, ysm, pf, all, hasYsm); }
    catch (e) { console.warn('[ysmimport] ' + name + ' 收集额外资源失败：' + (e && e.message)); }
    const mx = extra.metaExtra || {};

    const meta = {
      name, label: String(disp || name).replace(/§./g, ''),
      variants: textures.map((t) => ({ file: t.file, label: t.label })),
      bones: bones.length, cubes: nCubes, tw, th,
      source: 'runtime',
      /* 元数据 / 署名 / 授权 / 提示：界面卡片与配置页显示 */
      tips: mx.tips, authors: mx.authors, license: mx.license, link: mx.link,
      previewAnimation: mx.previewAnimation,
      disablePreviewRotation: mx.disablePreviewRotation, free: mx.free,
      extraAnimations: mx.extraAnimations || {},
      /* 声明存在性标记（真正内容在 extraAnims / controllers / armAnim） */
      hasArm: !!(mx.arm || mx.fpArm), hasControllers: Object.keys(extra.controllers || {}).length > 0,
      hasProjectiles: Object.keys(mx.projectiles || {}).length > 0,
      hasVehicles: Object.keys(mx.vehicles || {}).length > 0,
    };
    return {
      geo: outGeo, anim: outAnim, textures, meta, tw, th,
      scripts: extra.scripts, controllers: extra.controllers,
      extraAnims: extra.extraAnims, metaExtra: mx,
    };
  }

  root.YSMImport = { detect, convert, resampleRGBA, apiIO, libIO, CORE, EXTRA };
})(typeof window !== 'undefined' ? window : globalThis);
