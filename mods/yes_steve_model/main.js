'use strict';
/* =========================================================================
 * YSM Lite —— 轻量版 Yes Steve Model（Bedrock 模型 + 动画 → 本引擎）
 *
 * 不做自定义渲染器，而是把 Bedrock 几何/动画喂进引擎已有的 drawModel
 * （parts + poses）。这样走路摆动、手持物、护甲、披风、物品栏预览、
 * 第一人称手臂、联机玩家全部免费复用。
 *
 * 接线点：
 *   Skins.modelOf / texOf / armOf   换模型、换贴图、换手臂
 *   Game.prototype.playerPose       自己 + 联机玩家的动画叠加
 *   NetPlayer.prototype.pose
 * ========================================================================= */
(function () {
  const api = window.MCMod;
  if (!api) { console.warn('[ysm] 没有 MCMod，跳过加载'); return; }
  const root = window;

  // 重载时先拆掉上一份接线
  if (root.__ysm_lite && root.__ysm_lite.destroy) { try { root.__ysm_lite.destroy(); } catch (e) { } }

  const LS_KEY = 'ysm_lite.cfg';
  const cfg = Object.assign(
    { active: true, model: '', skin: '', others: true, mode: 'override', speed: 1, exp: 0,
      disclaimerRead: false, keys: {}, extra: null, hideExtra: false, debugWatch: false, libs: null,
      previewScale: null,
      // 官方 ConfigScreen 的 10 个开关（disable_*，默认全 false）+ 音量
      disableSelf: false, disableOther: false, rouletteMsg: true, disableSelfHands: false,
      disablePlayerRender: false, disableProjectile: false, disableVehicle: false,
      disableFpAnim: false, disableLoadState: false, compatRenderer: false, volume: 100 },
    (function () { try { return JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch (e) { return {}; } })()
  );
  const saveCfg = () => { try { localStorage.setItem(LS_KEY, JSON.stringify(cfg)); } catch (e) { } };

  // 玩家六主骨：强制作根，pivot 用绝对值，引擎的 playerPose / drawArmor / heldAttach 才对齐
  const HUMAN = ['head', 'body', 'rightArm', 'leftArm', 'rightLeg', 'leftLeg', 'rarm', 'larm', 'rleg', 'lleg'];
  const NAME_MAP = {
    rightArm: 'rarm', leftArm: 'larm', rightLeg: 'rleg', leftLeg: 'lleg',
    RightArm: 'rarm', LeftArm: 'larm', RightLeg: 'rleg', LeftLeg: 'lleg',
    armR: 'rarm', armL: 'larm', legR: 'rleg', legL: 'lleg',
    // 头部：引擎的 playerPose 用 head（抬头/低头），不映射的话头不跟准星转
    Head: 'head', head: 'head',
  };
  // 躯干：引擎的 playerPose / drawArmor 用 body。不同模型叫法不一（Body / UpperBody / UpBody），
  // 取「有盒子且盒子最多」的那个当 body，避免重名。
  const TORSO_NAMES = ['UpperBody', 'UpBody', 'Body', 'AllBody', 'Torso'];

  // 表情叠层：YSM 靠 animation controller 的 parallel5 + v.exp 只显示一套表情骨。
  // 本引擎没有 bone scale，也没有那套 controller，所以在 poses 上按 part 名前缀
  // 直接设 hidden。子部件（cube 自带 rotation 拆出的 Name#n）也要一起处理。
  const EXPR_BONES = [
    'Expression_1', 'Expression_2', 'Expression_3', 'Expression_4',
    'Expression_5', 'Expression_6', 'Expression_7',
    'FoxEye', 'FoxEyeHold',
    'Mouth_chill', 'Mouth_surprise', 'Mouth_smile', 'Mouth_smile2',
  ];

  // Geckolib 装配/GUI/第二形态总根：官方自定义渲染器用 Root/MRoot/GuiRoot 做
  // 「整个人」变换（elytra_fly / swim 的 Root=[90,0,0] + p=[0,10,20]）。
  // 本引擎 drawMob 已经替玩家做了 M4.rotX + translate，再叠一次会把整棵
  // 装饰子树翻出去（真机录屏里的「穿模/身体散架/空中飘块」）。
  const ASSEMBLY_RE = /^(Root|MRoot|GuiRoot|Backgrounds?\d*|gui\d*|white_curtain|curtain|molang\d*|Molang\d*|wb|FOX|AllBody2|AllHead2|RightArm2|LeftArm2|RightLeg2|LeftLeg2)$/;

  /* ---------------------------- 小工具 ---------------------------- */
  const nowSec = () => performance.now() / 1000;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

  function getGame() { try { return api.game(); } catch (e) { return null; } }

  /* -------------------- C3：对外事件 API -------------------- */
  // 官方有 Forge 事件总线；这里给模组/脚本一个轻量等价：
  //   __ysm_lite.on('modelChange'|'beforeRender'|'query'|'keyframe'|'sync'|'sessionStart'|'sessionEnd', fn)
  // 订阅不抛错（一个监听者炸了不影响渲染），也支持 api.emit 转发到 Mods 总线。
  const listeners = {};
  function on(ev, fn) {
    if (!ev || typeof fn !== 'function') return () => { };
    (listeners[ev] || (listeners[ev] = [])).push(fn);
    return () => off(ev, fn);
  }
  function off(ev, fn) {
    const a = listeners[ev];
    if (!a) return;
    const i = a.indexOf(fn);
    if (i >= 0) a.splice(i, 1);
  }
  function emit(ev, data) {
    const a = listeners[ev];
    if (a) for (const fn of a.slice()) { try { fn(data); } catch (e) { } }
    try { if (api.emit) api.emit('ysm:' + ev, data); } catch (e) { }
  }
  // 自定义 Molang 函数（registerFunction）：让脚本能调用模组注入的函数
  function registerFunction(name, fn) {
    return root.Molang && root.Molang.register ? root.Molang.register(name, fn) : false;
  }

  /* -------------------- C1：per-entity 模型信息 -------------------- */
  // 官方用 Capability/NBT 给每个 Player 挂 ModelInfo；这里用 WeakMap 等价实现，
  // 让不同实体（联机玩家）能各自选模型 / 禁用 / 保留漫游变量，而不是全服共用 cfg.model。
  const entityInfo = new WeakMap();
  function infoOf(e) {
    let i = entityInfo.get(e);
    if (!i) { i = { modelId: '', enabled: true, roaming: {} }; entityInfo.set(e, i); }
    return i;
  }

  /**
   * 注册模型，并给带「逐面 UV」的部件补一次带 post 的 makeModelPart。
   * 引擎 api.model() 不传 post，Bedrock 1.12 的逐面 UV 盒会全部取贴图 (0,0)，
   * 20 多个官方模型因此整体发青/发灰。这里用 lib/geometry.js 的 faceUVPost
   * 在顶点上传前把六面 UV 覆盖成贴图里真正的窗口。
   */
  // 空骨（主骨/标记骨）没有盒子 → 引擎 makeModelPart 会静默失败，
  // drawModel 里 part.mesh.vao 直接崩。塞一个尺寸 0 的退化盒，顶点全重合、
  // 光栅化不出像素，等于「什么都不画但 mesh 存在」。
  const GHOST_BOX = [0, 0, 0, 0, 0, 0, 0, 0, 0, false, null];

  function ensureMeshes(parts, tw, th) {
    for (const p of parts) {
      if (!p.boxes) p.boxes = [];
      if (!p.boxes.length) p.boxes.push(GHOST_BOX.slice());
    }
  }

  function registerModel(name, parts, tw, th) {
    ensureMeshes(parts, tw, th);
    api.model(name, parts, tw, th);
    const g = getGame();
    const r = g && g.renderer;
    if (!r || typeof r.makeModelPart !== 'function') return;
    for (const p of parts) {
      if (!p.boxes || !p.boxes.some((b) => b[10])) continue;
      const post = YSMGeo.faceUVPost(p.boxes, tw, th);
      if (!post) continue;
      try { p.mesh = r.makeModelPart(p.boxes, tw, th, post); } catch (e) { }
    }
  }

  // 空骨骼（没有盒子的）没有任何 mesh，drawModel 会崩；折叠进子骨。
  // 折叠时必须把空骨自带的旋转也带走（裙摆 Left/Right/Front/BackClothe 就有 ±7.5° 的 rotZ，
  // 尾巴 Tail/Tail2 有 ±32.5/127.5° 的 rotX），只累加 pivot 会让裙摆张角、尾巴朝向全错。
  // 折叠链的矩阵是 parentM * T(pivot) * R，R 用引擎的 Z→Y→X 约定累积。
  const ROT = (rx, ry, rz) => {
    const ca = Math.cos(rx), sa = Math.sin(rx), cb = Math.cos(ry), sb = Math.sin(ry), cc = Math.cos(rz), sc = Math.sin(rz);
    return [
      cb * cc, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa,
      cb * sc, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa,
      -sb, cb * sa, cb * ca,
    ];
  };
  const m3mul = (A, B) => {
    const r = new Array(9);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    }
    return r;
  };
  const m3v = (A, v) => [
    A[0] * v[0] + A[1] * v[1] + A[2] * v[2],
    A[3] * v[0] + A[4] * v[1] + A[5] * v[2],
    A[6] * v[0] + A[7] * v[1] + A[8] * v[2],
  ];
  // Z→Y→X 顺序的欧拉分解（与 ROT 互逆）
  const m3euler = (m) => [
    Math.atan2(m[7], m[8]),
    Math.asin(Math.max(-1, Math.min(1, -m[6]))),
    Math.atan2(m[3], m[0]),
  ];
  const IDENT3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

  // 引擎的玩家姿态/盔甲/手持只认这六个名字。它们即使自己没盒子也必须在模型里，
  // 否则 playerPose 驱动的是不存在的骨（走路不摆臂、盔甲不显示）。
  const SIX = ['head', 'body', 'rarm', 'larm', 'rleg', 'lleg'];

  function compactParts(parts) {
    const byName = new Map();
    for (const p of parts) byName.set(p.name, p);
    // 只把**有效尺寸**的盒算数。官方包里有骨只挂 1 个零尺寸盒当占位
    //（18_wedding 的 `dress` 就是 w=0），如果拿 `boxes.length` 判定，
    // 它会先被 keep 收下、随后又因为过滤掉零尺寸盒而 continue 掉，
    // 子骨 dress2 (18 个实体盒，婚纱下摆) 的 parent 就悬空 → 掉到脚下。
    const validBoxes = (p) => (p.boxes || []).filter((b) => b[5] > 0 && b[6] > 0 && b[7] > 0);
    const hasBox = (p) => validBoxes(p).length > 0;

    // 保留集：有盒子的骨 + 它们到根的整条祖先链 + 六个主骨
    const keep = new Set();
    const addChain = (p) => {
      let cur = p, guard = 0;
      while (cur && guard++ < 64) {
        if (keep.has(cur.name)) break;
        keep.add(cur.name);
        cur = cur.parent ? byName.get(cur.parent) : null;
      }
    };
    for (const p of parts) if (hasBox(p)) addChain(p);
    for (const n of SIX) if (byName.has(n)) keep.add(n);

    const out = [];
    for (const p of parts) {
      if (!keep.has(p.name)) continue;
      if (!hasBox(p)) {
        // 空骨（主骨或中间的标记骨）：保留节点本身，盒为空。
        // 引擎 drawModel 要求每个 part 都有 mesh —— 由 installConverted 补一个
        // 尺寸 0 的占位盒（见 PLACEHOLDER）。
        const np = {
          name: p.name, pivot: [p.pivot[0], p.pivot[1], p.pivot[2]],
          pivotAbs: p.pivotAbs || p.pivot,
          rotX: p.rotX || 0, rotY: p.rotY || 0, rotZ: p.rotZ || 0,
          boxes: [], ghost: true,
        };
        if (p.parent && keep.has(p.parent)) np.parent = p.parent;
        out.push(np);
        continue;
      }
      if (!hasBox(p)) continue;
      let pivot = [p.pivot[0], p.pivot[1], p.pivot[2]];
      let acc = p.rotX || p.rotY || p.rotZ ? ROT(p.rotX || 0, p.rotY || 0, p.rotZ || 0) : IDENT3.slice();
      let par = p.parent, guard = 0;
      while (par && byName.has(par) && !keep.has(par) && guard++ < 64) {
        const q = byName.get(par);
        const rq = q.rotX || q.rotY || q.rotZ ? ROT(q.rotX || 0, q.rotY || 0, q.rotZ || 0) : null;
        if (rq) { pivot = m3v(rq, pivot); acc = m3mul(rq, acc); }
        pivot = [pivot[0] + q.pivot[0], pivot[1] + q.pivot[1], pivot[2] + q.pivot[2]];
        par = q.parent;
      }
      // 祖先停在「被保留的骨」上即可 —— 空的主骨/标记骨现在也保留，
      // 不能再要求祖先「有盒子」，否则子骨会被抬成根、偏离原位。
      if (!par || !byName.has(par) || !keep.has(par)) par = null;
      const boxes = validBoxes(p);
      if (!boxes.length) continue;
      const e = m3euler(acc);
      const np = {
        name: p.name, pivot, pivotAbs: p.pivotAbs || pivot,
        rotX: e[0], rotY: e[1], rotZ: e[2], boxes,
      };
      if (par) np.parent = par;
      out.push(np);
    }
    return out;
  }

  /* ---------------------------- 模型 ----------------------------
   * modelOrder = 全部可用模型目录名（启动只扫目录，不建 VAO）
   * models     = 已加载的模型对象（按需懒加载，切到哪个才建哪个）
   * catalog    = models/catalog.json 的中文名 / 贴图变体清单
   * loading    = 正在异步加载的 Promise，防重复
   * 27 个官方模型里有 4000+ 盒的，全部启动加载会建数万个 VAO，必须懒加载。
   * ---------------------------------------------------------------- */
  /* ---------------- 界面缩略图 ----------------
   * 引擎的 playerPreview 要 FBO 回读 + WebGL 上下文，在部分设备/软件渲染下
   * 会返回空白画布（headless SwiftShader 实测 gl.getError=37442）。
   * 界面卡片和贴图格因此改用两张「不需要 GL」的图：
   *   1) models/_thumbs/<名字>.png —— tools/preview.js 离线软渲染的缩略图
   *   2) 贴图变体本身 —— 直接 drawImage，能看出用户的皮肤长什么样
   * 加载失败的都返回 null，绘制侧负责回退到文字。 */
  const thumbCache = {};
  function thumbOf(id) {
    if (Object.prototype.hasOwnProperty.call(thumbCache, id)) return thumbCache[id];
    let im = null;
    try {
      const url = api.assets.url('models/_thumbs/' + id + '.png');
      im = api.loadImage ? api.loadImage(url) : null;
      if (!im) {
        im = (typeof Image !== 'undefined') ? new Image() : null;
        if (im) im.src = url;
        else im = null;
      }
    } catch (e) { im = null; }
    thumbCache[id] = im;
    return im;
  }
  const varTexCache = {};
  function varTexOf(file) {
    if (!file) return null;
    if (Object.prototype.hasOwnProperty.call(varTexCache, file)) return varTexCache[file];
    let im = null;
    try {
      const m = cur();
      let url = '';
      if (m && Array.isArray(m.textures)) {
        const hit = m.textures.find((t) => t.file === file && t.url);
        if (hit) url = hit.url;
      }
      if (!url) url = api.assets.url('models/' + (m ? m.name : '') + '/' + file.replace(/^.*\//, ''));
      im = (typeof Image !== 'undefined') ? new Image() : null;
      if (im) im.src = url; else im = null;
    } catch (e) { im = null; }
    varTexCache[file] = im;
    return im;
  }
  const models = {};
  let modelOrder = [];
  let catalog = {};
  const loading = {};

  // 所有模型共用同一套「真」注册名：mesh 只在 MODEL / MODEL:arm /
  // MODEL:arm_left 上建一次，publish() 再把每个可能被缓存过的 ysm:<名字>
  // 别名都指过去。这样引擎里任何缓存旧名字的路径（物品栏预览 pv、
  // shader pack 的 entRec、披风 hook）都不会再取到旧模型的部件。
  // 也就不可能出现「切模型后旧模型仍在、多个模型重叠」。
  const MODEL = 'ysm:player';
  /* modelOf() 现在返回 'ysm:<当前模型名>'（让 playerPreview 的缓存 key 随模型变化），
   * 所以 drawModel 里的 args[0] 不再恒等于 MODEL。统一用这个判断。 */
  const isPlayerModel = (n) => n === MODEL || n === 'ysm:' + cfg.model;
  // 模组署名与版本。加载器 api.mod 只透出 id/name/version/dir/permissions，
  // 没有 author 字段，所以作者写死在这里（与 mod.json 的 author 保持一致）。
  const MOD_AUTHOR = 'LingYin';
  const MOD_VERSION = (api.mod && api.mod.version) || '0.0.2';
  const MOD_TITLE = 'YSM Lite v' + MOD_VERSION + ' · ' + MOD_AUTHOR;
  const TEX = 'ysm:player:tex';
  let texGen = 0;   // 异步贴图 onload 的序号，防旧图覆盖新图
  // 运行时加载器：把官方原始 YSM 包（带 ysm.json）直接丢进 models/ 也能用，
  // 不需要 node 预处理。sourceType[name] = 'raw' | 'converted' | ''
  let sourceType = {};
  let rawCache = {};        // name → YSMImport.convert 的内存结果（不落盘）
  let loadErrors = {};      // name → 最近一次加载失败原因（/ysm errors 显示）
  let retried = {};         // name → 是否已在本次会话自动重转过（防死循环）
  let libDirs = {};         // name → 外部模型库里这个包的绝对路径（文件夹包）
  let libZips = {};         // name → 外部模型库里 .ysm / .zip 原版压缩包的绝对路径

  const findPart = (parts, name) => parts.find((p) => p.name === name) || null;

  /* ---- 外部模型库 ----------------------------------------------------------
   * 用户可以把任意数量的原版 YSM 包放在任意目录（/sdcard/.../YSM模型 等），
   * 用 /ysm lib add <路径> 挂载。启动时对每个库只调一次 ext.list 列目录名，
   * 不打开任何 ysm.json —— 几千个包也不卡启动；只有真正选中某个模型时
   * 才用 YSMImport.libIO 走 WebCat ext.readFile('root', 绝对路径) 转换。
   * 这样「转换/兼容层」直接吃原版格式，无需把包复制进模组目录。 */
  function extIO() {
    try { return (typeof Mods !== 'undefined' && Mods.wc && Mods.wc.ext) || ((window.lynative||window.webcat) && (window.lynative||window.webcat).ext) || null; }
    catch (e) { return null; }
  }
  function libs() {
    if (cfg.libs === null || cfg.libs === undefined) {
      // 官方 AssetPaths.customModelsRoot() = <dataRoot>/custom，用户来源只读。
      // 默认挂三条常见路径：FCL 原版 custom/、WebCatX 的 config/.../custom/、
      // 以及用户本地汇集的 YSM模型/（官方 builtin 分层目录）。不存在的只多花
      // 一次 ext.list，不会报错。用户可用 /ysm lib add|del 覆盖。
      cfg.libs = [
        '/storage/emulated/0/FCL/.minecraft/versions/1.21.1-Fabric/config/yes_steve_model/custom',
        '/storage/emulated/0/minecraft/config/yes_steve_model/custom',
        '/storage/emulated/0/minecraft/YSM模型',
        // 老路径（2026-11-15 前引擎在 minecraft_js/ 下）保留一位，用户升级后
        // 库没搬也不至于丢掉；不存在时只多花一次 ext.list。
        '/storage/emulated/0/minecraft_js/config/yes_steve_model/custom',
        '/storage/emulated/0/minecraft_js/YSM模型',
      ];
    }
    return Array.isArray(cfg.libs) ? cfg.libs : [];
  }
  const libEntries = (r) => {
    const items = (r && (r.items || r.list || r)) || [];
    return items.map((it) => {
      if (typeof it === 'string') return { name: it, isDir: true };
      const name = (it && it.name) || '';
      const isDir = it ? (it.isDir !== false) : false;   // 缺省当目录（有些桥接不返回该字段）
      return { name, isDir };
    }).filter((e) => e.name && e.name !== '.' && e.name !== '..');
  };
  // 官方 ModelSourceDiscovery.isRawDirectory() = 目录里有 ysm.json 或 main.json；
  // model.geo.json 是我们离线转换产物的标记，只为兼容模组自带 models/ 而保留。
  const isPkgMarker = (n) => n === 'ysm.json' || n === 'main.json' || n === 'model.geo.json';
  const SKIP_FILE = /\.(zip|ysm|7z|mxc|json|png|txt|ogg|jpg|jpeg|webp|avif|molang|md|yml|yaml)$/i;
  // 官方 FILE_EXTENSIONS = {.mxc, .ysm, .zip, .7z}。.ysm 是改后缀的 zip；
  // .7z 交给 WebCat ext.unzip 试（桥接不支持就记进 /ysm errors）；
  // .mxc 是官方自有的编译容器（带 magic + chunk），不是 zip，引擎解不开，
  // 因此只登记为「已知格式」而不当压缩包，选中时给出明确提示。
  const ZIP_FILE = /\.(ysm|zip|7z)$/i;
  const MXC_FILE = /\.mxc$/i;

  /* ── .ysm 的两种形态（实测）──────────────────────────────────────────
   * 旧的假设是「.ysm 就是改后缀的 zip」，但那只对老包成立。
   * 新版 YSM 导出的是 **YSGP 容器**，文件头是：
   *     ï»¿YSGP\r\n\r\n
   *     ---------- [ Metadata ] ----------
   *     ---------- [ Tips ] --------------
   *     ---------- [ Export ] ------------
   *     ---------- [ Source SHA-256 ] ----
   *     ---------- [ Codec Version ] -----
   *     <format> 9
   *     <crypto> 3          ← 加密版本
   *     然后才是二进制负载
   * 它**不是 zip**（ext.unzip 一定会失败），但也**不需要抓密钥**：
   * 密码就明文存在文件最后 64 字节里（password 56 + CityHash 校验 8）。
   * 解密算法见 lib/ysmdecrypt.js（移植自官方 Apache-2.0 开源实现）。
   * 这里只负责读文件头判类型，真正的解密在 importYsgp() 里。 */
  const YSGP_MAGIC = 'YSGP';

  /** 读文件头，判断一个 .ysm 到底是 zip 还是 YSGP 加密容器。
   *  返回 'zip' | 'ysgp' | 'unknown' */
  async function sniffYsmKind(absPath) {
    try {
      const ext = extIO();
      if (!ext || !ext.readFile) return 'unknown';
      // 只读前面一小段就够判断；桥接不支持 range 就整读（.ysm 一般几 MB，可以接受）
      const r = await ext.readFile('root', absPath, 'base64');
      if (!r || r.ok === false) return 'unknown';
      const b64 = typeof r === 'string' ? r : r.content;
      if (!b64 || typeof b64 !== 'string') return 'unknown';
      const head = atob(b64.slice(0, 4096));
      // zip: "PK\x03\x04" / "PK\x05\x06"
      if (head.charCodeAt(0) === 0x50 && head.charCodeAt(1) === 0x4B) return 'zip';
      // 裸 "YSGP" + u32be(version)：raw v1/v2（AES 加密的多文件容器）
      if (head.charCodeAt(0) === 0x59 && head.charCodeAt(1) === 0x53 &&
          head.charCodeAt(2) === 0x47 && head.charCodeAt(3) === 0x50) {
        const ver = ((head.charCodeAt(4) << 24) | (head.charCodeAt(5) << 16) |
          (head.charCodeAt(6) << 8) | head.charCodeAt(7)) >>> 0;
        if (ver === 1 || ver === 2) return 'raw';
      }
      // YSGP：可能带 UTF-8 BOM，也可能裸着。
      // 注意：base64→atob 得到的是 latin1 字节串，BOM（EF BB BF）是 **3 个字符**，
      // 所以 YSGP 出现在下标 3 而不是 0/1（之前写成 0/1，实测漏判，
      // 加密包被当成 unknown 又丢给 unzip，最后还是「解压失败」）。
      const idx = head.indexOf(YSGP_MAGIC);
      if (idx >= 0 && idx <= 4) return 'ysgp';
      return 'unknown';
    } catch (e) { return 'unknown'; }
  }

  /** 从 YSGP 头部文本里抠出 <crypto> / <format> 这类值（纯文本段，能读） */
  function ysgpInfo(headerText) {
    const g = (k) => {
      const m = new RegExp('<' + k + '>\\s*([^\\r\\n]+)').exec(headerText || '');
      return m ? m[1].trim() : '';
    };
    return { crypto: g('crypto'), format: g('format'), name: g('name') };
  }

  /** 扫描所有已挂载库，找出「含 ysm.json / model.geo.json」的原版包目录，
   *  以及 .ysm / .zip 原版压缩包（社区最常见的分发形式，.ysm 就是改后缀的 zip）。
   *  策略（兼顾官方分层布局与「几千个包平铺」）：
   *   - 广度优先下钻，深度上限 6、list 总次数上限 512，避免无限递归；
   *   - 某层含 ysm.json / model.geo.json → 当前目录就是一个包，不再下钻；
   *   - 某层子目录 ≥ 8 且不是资源目录 → 判定为「包仓库」，直接整层登记，
   *     不再逐个 list 确认（几千个包也只花一次跨进程调用）；
   *   - 压缩包只登记路径，不解压、不读内容；选中时才 ext.unzip 懒解压；
   *   - 选中时才真正 readFile 转换，读不到就记进 /ysm errors。
   *  返回 [name, absPath, isZip] 列表；与模组 models/ 已有目录撞名直接跳过。 */
  async function scanLibs(avoid) {
    const ext = extIO(), out = [];
    if (!ext || !ext.list) return out;
    let listings = 0;
    for (let li = 0; li < libs().length; li++) {
      const rootDir = String(libs()[li]).replace(/\/+$/, '');
      const queue = [{ dir: rootDir, depth: 0 }];
      while (queue.length && listings < 512) {
        const { dir, depth } = queue.shift();
        let entries = [];
        try { entries = libEntries(await ext.list('root', dir)); } catch (e) { continue; }
        listings++;
        const names = entries.map((e) => e.name);
        if (names.some(isPkgMarker)) {
          out.push([dir.split('/').pop() || ('lib' + li), dir, false]);
          continue;                       // 是包，别再往里钻
        }
        // 原版压缩包：去掉扩展名当模型名。哪怕桥接误把文件报成 isDir，
        // 下面 dirs 也会用 ZIP_FILE 再挡一次，绝不会拿 zip 路径去下钻。
        for (const e of entries) {
          if (!ZIP_FILE.test(e.name)) continue;
          const nm = e.name.replace(ZIP_FILE, '');
          out.push([nm || e.name, dir + '/' + e.name, true]);
        }
        const dirs = entries.filter((e) => e.isDir && !ZIP_FILE.test(e.name) && !MXC_FILE.test(e.name) && !SKIP_FILE.test(e.name));
        // 包仓库启发式：一层里有很多子目录 → 整层当包登记，不再逐个确认。
        // 不限 depth，因为「几千个包」最常见的摆法就是直接平铺在库根。
        // 判据放宽到「子目录 ≥ 8 且没有资源类目录名」，避免把 assets/
        // textures/ 这类公共目录误当成一堆包。
        const hasResourceDir = dirs.some((e) => /^(assets|textures|models|animations|lang|sounds|sounds|controller|avatar)$/i.test(e.name));
        if (dirs.length >= 8 && !hasResourceDir) {
          for (const e of dirs) out.push([e.name, dir + '/' + e.name, false]);
          continue;
        }
        if (depth < 6) for (const e of dirs) queue.push({ dir: dir + '/' + e.name, depth: depth + 1 });
      }
    }
    // 与模组 models/ 里已转换好的包同名 → 直接跳过（已有更完整的版本，
    // 不然界面里会出现 27 个官方包 × 2 的重复条目）。库内部重名才加 @序号。
    const reserved = new Set(avoid || []);
    const used = new Set(), res = [];
    for (const [n, abs, isZip] of out) {
      if (reserved.has(n)) continue;
      let key = n, k = 2;
      while (used.has(key)) key = n + '@' + (k++);
      used.add(key);
      res.push([key, abs, !!isZip]);
    }
    return res;
  }

  /** 模型声明的贴图尺寸（geometry description 里的 texture_width/height）。
   *  loadModelTex 用它判断要不要把贴图缩放到声明尺寸。 */
  function texSizeOf(m) {
    if (!m) return null;
    const tw = m.tw | 0, th = m.th | 0;
    if (tw > 0 && th > 0) return { tw, th };
    return null;
  }

  /** 每个模型目录里扫到的 png 文件名（scanModels 时填）。
   *  社区模型的贴图命名五花八门：芙洛伦 是 luo.png / normal.png，
   *  不是 <模型名>.png —— 只按固定名字找会一张都命中不了，
   *  结果模型套着上一个模型的贴图，整个 UV 全是错的。 */
  const modelPngs = {};
  /** models/ 目录里直接放的压缩包：名字 → 绝对路径。选中时才解压。 */
  const pendingLocalZips = {};
  const dirAbsOf = (rel) => {
    const base = (api.mod && api.mod.dir) || '/sdcard/minecraft/mcmods/ysm_lite';
    return base + '/' + String(rel).replace(/^\/+/, '');
  };

  /** 贴图候选：当前选中的变体 → 主贴图 → 目录里实际存在的 png → 通用兜底 */
  function texRels(name) {
    const base = 'models/' + name;
    const rels = [];
    if (cfg.skin) rels.push(base + '/' + cfg.skin);
    // ⚠ 不能硬拼 .png：贴图可能是 .webp / .jpg，
    // 拼出来的路径不存在 → 贴图加载失败 → 模型没皮（雪风就是这种情况）
    for (const ext of ['.png', '.webp', '.jpg', '.jpeg']) {
      rels.push(base + '/' + name + ext, base + '/texture' + ext, base + '/default' + ext);
    }
    // 目录里实际存在的 png（按名字排序，保证每次一致；名字不像贴图的也收，
    // 反正 loadModelTex 会按顺序试，加载失败的自动跳过）
    const found = modelPngs[name];
    if (found && found.length) {
      for (const f of found) {
        const rel = base + '/' + f;
        if (rels.indexOf(rel) < 0) rels.push(rel);
      }
    }
    return rels;
  }
  function setSkin(file) {
    cfg.skin = file || ''; saveCfg();
    const m = cur();
    if (!m) return;
    // 所有模型共用 TEX 这一个贴图槽；切模型 / 切变体都用 texGen 序号，
    // 保证迟到的旧 onload 不会把新模型的贴图覆盖回去。
    loadModelTex(m);
  }
  /** 循环切到下一个贴图变体，返回变体对象或 null */
  function nextSkin() {
    const meta = catalog[cfg.model];
    const vs = meta && meta.variants;
    if (!vs || vs.length < 2) return null;
    const i = vs.findIndex((v) => v.file === (cfg.skin || vs[0].file));
    const v = vs[(i + 1) % vs.length];
    setSkin(v.file);
    return v;
  }

  /** 统一贴图槽：所有模型 / 所有变体都写进 TEX。
   *  texGen 序号保证「切模型/切变体后迟到的旧 onload」不会把新图覆盖回去。 */
  /** 现场扫一次模型目录，记下所有 .png（只扫一次，结果缓存在 modelPngs）。
   *  很多社区包的贴图不叫 <模型名>.png（芙洛伦是 luo.png），
   *  不扫目录就永远找不到，模型会套着上一个模型的贴图 → UV 全错。 */
  async function scanModelPngsOnce(name) {
    if (modelPngs[name]) return modelPngs[name];
    const out = [];
    try {
      const r = await api.fs.list('models/' + name);
      const items = (r && (r.items || r.list || r)) || [];
      const pngs = [];
      for (const it of items) {
        const fn = it && (it.name || (typeof it === 'string' ? it : ''));
        if (!fn || it && it.isDir) continue;
        // 贴图不止 png：官方包会给 .webp（雪风就是），只认 png 会一张都找不到
        if (!/\.(png|webp|jpe?g|avif)$/i.test(fn)) continue;
        pngs.push(String(fn));
      }
      // 主贴图优先：名字里带 main/texture/skin/normal 的排前面，
      // 其余按字母序，保证每次结果一致
      const rank = (f) => {
        const l = f.toLowerCase();
        if (l === (name + '.png').toLowerCase()) return 0;
        if (l.replace(/\.(webp|jpe?g|avif)$/,'.png') === (name + '.png').toLowerCase()) return 1;
        if (l === 'texture.png' || l === 'texture.webp') return 2;
        if (/main|skin|body/.test(l)) return 3;
        if (/normal/.test(l)) return 4;
        return 9;
      };
      pngs.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
      out.push(...pngs);
    } catch (e) { }
    modelPngs[name] = out;
    return out;
  }

  function loadModelTex(m) {
    const g = getGame();
    if (!g || !g.renderer || !m) return;
    const gen = ++texGen;
    // 先扫目录（异步）再拼候选；没有缓存时这一步能救回 luo.png 这种命名
    scanModelPngsOnce(m.name).then(() => { if (gen === texGen) doLoadTex(m, gen); })
      .catch(() => { if (gen === texGen) doLoadTex(m, gen); });
  }

  function doLoadTex(m, gen) {
    const g = getGame();
    if (!g || !g.renderer || !m) return;
    let urls;
    if (m.textures && m.textures.length) {
      // 运行时原始包：贴图是内存里的 data URL（或 file URL）
      const pick = m.textures.find((v) => v.file === cfg.skin) || m.textures[0];
      urls = [pick.url].concat(m.textures.filter((v) => v !== pick).map((v) => v.url)).filter(Boolean);
    } else {
      // 已转换包：先试选中的变体，再试 <name>.png，最后 texture.png
      urls = texRels(m.name).map((rel) => {
        try { return api.assets.url(rel); } catch (e) { return ''; }
      }).filter(Boolean);
    }
    const commit = (im) => {
      if (gen !== texGen) return;              // 旧回调，直接丢
      try {
        const r = getGame().renderer;
        // ── 贴图尺寸校正 ───────────────────────────────────────────────
        // 几何模型用 description.texture_width/height 归一化 UV，但社区包的
        // 实际 png 常常比声明小一半：芙洛伦 声明 256x256、贴图只有 128x128，
        // UV 最大到 234（按 256 算的）。直接拿 128 的图去采 256 的 UV，
        // 每个面都会偏到隔壁 → 整个人是碎彩条（用户实测）。
        // 这里把贴图按「最近邻」缩放到几何声明的尺寸，UV 就正好对上。
        const need = texSizeOf(m);   // 几何声明尺寸 { tw, th }
        let src = im;
        if (need && im && im.width && im.height && im.width >= 1 && im.height >= 1 &&
            (im.width !== need.tw || im.height !== need.th)) {
          /* 两种情况要分开处理，否则模型会「糊成像素块」或「撕裂」：
           *
           * ① 贴图比声明**小**（芙洛伦：声明 256、实图 128）
           *    UV 是按 256 算的，直接用 128 的图采样会整体偏到隔壁 →
           *    每个人是碎彩条。必须把图**放大**到声明尺寸。
           *
           * ② 贴图比声明**大**（叶瞬光：声明 256、实图 1024）
           *    UV 仍然按 256 算（实测最大 198），所以逻辑上缩放能对上；
           *    但 1024→256 会把细线条全丢掉，人物变成「像素模型」。
           *    所以这种情况**保留原图**，改用实际尺寸重算 UV（见下方 needUV 分支）。
           */
          const bigger = im.width > need.tw || im.height > need.th;
          if (!bigger) {
            try {
              const cv = document.createElement('canvas');
              cv.width = need.tw; cv.height = need.th;
              const cx = cv.getContext('2d');
              cx.imageSmoothingEnabled = false;   // 像素画必须最近邻，否则糊
              cx.drawImage(im, 0, 0, need.tw, need.th);
              src = cv;
              console.log('[ysm] 贴图放大 ' + im.width + 'x' + im.height +
                ' → ' + need.tw + 'x' + need.th + '（' + m.name + '）');
            } catch (e) { src = im; }
          } else {
            // 保留高清原图，把 UV 的除数换成实际尺寸
            try {
              /* UV 是按声明尺寸算的（uv 值域 0..need.tw）。
               * 原图更大时，同一个 uv 应该落到原图的对应像素：
               *   u_norm = uv / need.tw  （不变）
               * 而 faceUVPost 的实现是 u = uv / tw_param，所以只要把
               * tw_param 换回 need.tw 即可（uv 数值不用动），
               * 但网格是按 im.width 建的 —— 纹理坐标是 0..1 的归一化值，
               * 与纹素尺寸无关。所以这里的正确做法是：
               * 用 need.tw 重新生成 post，但把 mesh 建在原图尺寸上。 */
              for (const p2 of (m.parts || [])) {
                if (!p2.boxes || !p2.boxes.some((b) => b[10])) continue;
                const post = YSMGeo.faceUVPost(p2.boxes, need.tw, need.th);
                if (post) p2.mesh = r.makeModelPart(p2.boxes, im.width, im.height, post);
              }
              console.log('[ysm] 贴图保留原尺寸 ' + im.width + 'x' + im.height +
                '，UV 按实际尺寸重算（' + m.name + '）');
            } catch (e) { src = im; }
          }
        }
        const t = r.tex2D(src, false);
        r.entityTex[TEX] = t;
        // 任何缓存了旧 texName 的绘制路径也要拿到当前贴图
        for (const n of modelOrder) r.entityTex['ysm:' + n] = t;
        // 当前模型必须无条件有一份：texOf() 返回 'ysm:<cfg.model>'，
        // 漏了的话 entBegin 找不到贴图，整个模型不画。
        if (cfg.model) r.entityTex['ysm:' + cfg.model] = t;
        if (r.pv) r.pv = null;                 // 物品栏预览缓存失效
      } catch (e) { console.error('[ysm] 贴图注册失败', e); }
    };
    const tryAt = (i) => {
      if (i >= urls.length) { console.warn('[ysm] 贴图加载失败：' + m.name); return; }
      const im = new Image();
      im.onload = () => commit(im);
      im.onerror = () => { if (gen === texGen) tryAt(i + 1); };
      try { im.src = urls[i]; } catch (e) { if (gen === texGen) tryAt(i + 1); }
    };
    tryAt(0);
  }

  /** 把「当前模型」发布到 MODEL 及所有历史 ysm:* 别名上。
   *  引擎里任何缓存过旧模型名的路径（物品栏预览、shader pack 记录、
   *  WebGL 上下文恢复、披风 hook）都会取到同一份当前部件，
   *  不会再出现「旧模型还在 → 多个模型重叠」。 */
  function publish(m) {
    const g = getGame(), r = g && g.renderer;
    if (!r || !m) return;
    /* 兜底：如果 registerModel 没把模型挂到 r.models[MODEL]（贴图/网格还没就绪、
     * 或者 renderer 刚换过），直接用刚注册的 m.parts 建一份，别整个 return。
     * 以前这里 `if (!mdl) return` 会让所有别名一个都不注册，
     * 而 modelOf() 现在返回 'ysm:<cfg.model>'，drawModel 拿到空模型 →
     * 预览一个部件都不画（截图里 uni=- bind=- draw=- 全空）。 */
    let mdl = r.models[MODEL];
    if (!mdl) {
      mdl = { parts: m.parts };
      r.models[MODEL] = mdl;
    }
    const arm = r.models[MODEL + ':arm'], armL = r.models[MODEL + ':arm_left'];
    const tex = r.entityTex[TEX];
    const keys = new Set([MODEL]);
    for (const n of modelOrder) keys.add('ysm:' + n);
    for (const n of Object.keys(models)) keys.add('ysm:' + n);
    /* 当前模型必须无条件包含：modelOf()/texOf() 现在返回 'ysm:<cfg.model>'，
     * 而这个别名此前只靠 modelOrder 兜。解密后刚 push 进 modelOrder 的条目、
     * 或从配置里读出来但还没进扫描结果的模型，都可能漏掉 → drawModel 拿到
     * 一个 r.models 里不存在的名字 → mdl.parts 为空 → 一个部件都不画
     * （用户实测：截图显示 uni=- bind=- draw=- 全是空）。 */
    if (cfg.model) keys.add('ysm:' + cfg.model);
    for (const k of keys) {
      r.models[k] = mdl;
      if (arm) r.models[k + ':arm'] = arm; else delete r.models[k + ':arm'];
      if (armL) r.models[k + ':arm_left'] = armL; else delete r.models[k + ':arm_left'];
      if (tex) r.entityTex[k] = tex;
    }
    if (r.pv) r.pv = null;
  }

  /* ---------------- A7：官方 files.projectiles / vehicles 换模 ----------------
   * 官方 YSM 包会为三叉戟、船、矿车单独画一套几何和贴图（ysm.json 的
   * files.projectiles / files.vehicles）。运行时转换已把 geo + texUrl 放进
   * metaExtra.projModels / vehModels；这里注册成独立模型名 + 独立贴图名，
   * 再在 install() 里 wrap Renderer.prototype.drawModel 按 name 拦截替换。
   *
   * 为什么拦截 drawModel 而不是预先覆盖 r.models['eq_trident']：
   * js/equip.js:13 initEquipModels 的 guard 只看 eq_shield，每次画装备都会
   * 重建 eq_trident；载具的 initVehicleModels 同理。预置模型会被覆盖掉。
   * 名字固定，切模型时重建即可。单机本地有效；联机 spawn 只支持 player/item
   * （js/net.js:196），投射物/载具的联机渲染钩子不存在，不做。 */
  const A7_MAP = {
    eq_trident:    { id: 'trident',  src: 'projModels', decl: 'minecraft:trident' },
    vh_boat:       { id: 'boat',     src: 'vehModels',  decl: 'minecraft:boat' },
    vh_chest_boat: { id: 'boat',     src: 'vehModels',  decl: 'minecraft:boat' },
    vh_raft:       { id: 'boat',     src: 'vehModels',  decl: 'minecraft:boat' },
    vh_chest_raft: { id: 'boat',     src: 'vehModels',  decl: 'minecraft:boat' },
    vh_minecart:   { id: 'minecart', src: 'vehModels',  decl: 'minecraft:minecart' },
    // 官方 ProjectileEntityMixin / AbstractArrowEntityMixin 覆盖的其余投掷物
    eq_arrow:      { id: 'arrow',    src: 'projModels', decl: 'minecraft:arrow' },
    eq_snowball:   { id: 'snowball', src: 'projModels', decl: 'minecraft:snowball' },
    eq_egg:        { id: 'egg',      src: 'projModels', decl: 'minecraft:egg' },
    eq_ender_pearl:{ id: 'ender_pearl', src: 'projModels', decl: 'minecraft:ender_pearl' },
    eq_fishing:    { id: 'fishing',  src: 'projModels', decl: 'minecraft:fishing_bobber' },
  };
  const A7_MODEL = { trident: 'ysma7_trident', boat: 'ysma7_boat', minecart: 'ysma7_minecart' };
  const A7_TEX = { trident: 'ysma7_trident_tex', boat: 'ysma7_boat_tex', minecart: 'ysma7_minecart_tex' };
  let a7ready = {};
  let a7gen = 0;

  function registerA7(m) {
    const g = getGame(), r = g && g.renderer;
    a7ready = {};
    const gen = ++a7gen;
    if (!r) return;
    // 清掉上一个模型留下的自定义模型/贴图：切到没有 A7 声明的模型时不残留
    for (const id in A7_MODEL) {
      delete r.models[A7_MODEL[id]];
      delete r.entityTex[A7_TEX[id]];
    }
    const mx = m && m.metaExtra;
    if (!mx) return;
    const seen = new Set();
    for (const k in A7_MAP) {
      const a = A7_MAP[k];
      // 只有实现了模型的 id 才注册（A7_MODEL 里没有的 = 该模型包里没带，跳过）
      if (!A7_MODEL[a.id]) continue;
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      const decl = mx[a.src] && mx[a.src][a.decl];
      if (!decl || !decl.geo) continue;
      try {
        const conv = YSMGeo.toParts(decl.geo, {});
        if (conv && conv.parts && conv.parts.length) {
          registerModel(A7_MODEL[a.id], compactParts(conv.parts), conv.tw, conv.th);
          (a7ready[a.id] || (a7ready[a.id] = {})).model = true;
        }
      } catch (e) { console.warn('[ysm] A7 几何转换失败: ' + a.id, e); }
      const url = decl.texUrl, texName = A7_TEX[a.id];
      if (!url) continue;
      try {
        const im = new Image();
        im.onload = () => {
          if (gen !== a7gen) return;   // 迟到的旧回调
          try {
            r.entityTex[texName] = r.tex2D(im, false);
            (a7ready[a.id] || (a7ready[a.id] = {})).tex = true;
          } catch (e) { }
        };
        im.onerror = () => { };
        im.src = url;
      } catch (e) { }
    }
  }

  /** 把某个模型「激活」成当前外观：只在统一的 MODEL 名上建 VAO，
   *  再发布到所有历史别名，最后加载它自己的贴图。
   *  切模型 = 重新 activate 一次，旧模型的部件再也不会被任何路径引用。 */
  function activate(m) {
    if (!m) return;
    const g = getGame(), r = g && g.renderer;
    if (!r) return;
    registerModel(MODEL, m.parts, m.tw, m.th);
    if (m.armParts) registerModel(MODEL + ':arm', m.armParts, m.armTw || m.tw, m.armTh || m.th);
    else delete r.models[MODEL + ':arm'];
    if (m.armLeftParts) registerModel(MODEL + ':arm_left', m.armLeftParts, m.armTw || m.tw, m.armTh || m.th);
    else delete r.models[MODEL + ':arm_left'];
    publish(m);
    loadModelTex(m);
    registerA7(m);
    // shader pack 的实体阴影记录存的是上一帧的 {vao,m,tex} 快照，
    // 不是模型名，publish() 覆盖不到。切模型时清掉，避免下一帧阴影图里
    // 还画着旧模型的 VAO（表现为「旧模型残影 / 多个模型重叠」）。
    if (r.fx) { r.fx.entRec = null; r.fx.entShadowOn = false; }
    r.shRec = null; r.shRecOnly = false;
  }

  /** 解析 FP 手臂动画（官方 fp.arm.animation.json），失败返回 null。 */
  function safeLoadClips(json) {
    try {
      const c = YSMAnim.load(json);
      return c && Object.keys(c).length ? c : null;
    } catch (e) { return null; }
  }

  /** 第一人称手臂的 poses：只有显隐（人形手/狐形手二选一），没有姿态。
   *  官方 drawHand 传 poses=null，导致 fox1/fox2 与 main1/main2 同时画出来
   *  （手臂粗一圈 + 两根细长条）。这里按 fp_arm 的 scale 求值结果决定 hidden，
   *  再沿 FP 手臂自己的骨骼树级联到后代（引擎 pose.hidden 不级联）。
   *  `v.roaming.a` 是官方「兽形形态」开关，玩家默认 0 → 人形手。 */
  function fpPoses(m, out, tree) {
    out = out || {};
    tree = tree || (m && (m.armParts || null));
    if (!tree || !tree.length) return out;
    const clips = m && m.fpClips;
    if (!clips) return out;
    const len = tree.length;
    if (len && !m.__fpKids) {
      const kids = {};
      for (const q of tree) { if (q.parent) (kids[q.parent] || (kids[q.parent] = [])).push(q.name); }
      m.__fpKids = kids;
    }
    // Clip.bones[bn] 存的是编译后的 {rot,pos,scl} 通道对象，不是原始 scale 字符串，
    // 所以直接 sample 求值（官方 fp_arm 的 parallel0 只有 scale 通道，没有关键帧）。
    const ctx = { v: { roaming: { a: 0 }, exp: 0, foxeye: 0 }, q: { anim_time: 0 } };
    const hidden = new Set();
    for (const k in clips) {
      const c = clips[k];
      if (!c || !c.bones) continue;
      let smp = null;
      try { smp = c.sample(0, ctx); } catch (e) { smp = null; }
      if (!smp) continue;
      for (const bn in smp) {
        const b = smp[bn];
        if (!b || !b.s) continue;
        const mn = Math.min(Math.abs(b.s[0] || 0), Math.abs(b.s[1] || 0), Math.abs(b.s[2] || 0));
        if (mn < 0.25) hidden.add(bn);
      }
    }
    if (!hidden.size) return out;
    // 沿 FP 手臂树级联到后代
    const stack = Array.from(hidden);
    while (stack.length) {
      const n = stack.pop();
      for (const c of (m.__fpKids[n] || [])) if (!hidden.has(c)) { hidden.add(c); stack.push(c); }
    }
    for (const q of tree) {
      const key = q.name.split('#')[0];
      if (hidden.has(q.name) || hidden.has(key)) out[q.name] = { hidden: true };
      else if (out[q.name] && out[q.name].hidden) delete out[q.name].hidden;
    }
    return out;
  }

  /** 把转换结果（geo/anim/textures）注册成模型，不读本地文件。
   *  converted 包和 raw 运行时包共用：converted 仍走 loadModel 的文件路径，
   *  raw 走这里（geo/anim/textures 已在内存）。 */
  function installConverted(name, geo, animJson, textures, extra) {
    const nameMap = Object.assign({}, NAME_MAP);
    // 挑躯干骨：YSM 的躯干链是 AllBody(全身) → UpBody(上半身) → UpperBody(躯干)，
    // 躯干旋转（呼吸/前倾）施加在最深的 UpperBody 上，所以按 TORSO_NAMES 顺序
    // 取第一个存在的，而不是「盒子最多的」——很多模型躯干骨自身就是 0 盒。
    (function pickTorso() {
      const list = (geo['minecraft:geometry'] || [])[0] || {};
      const bones = list.bones || [];
      const byName = new Map(bones.map((x) => [x.name, x]));
      const cubeCount = (b) => (b.cubes || []).reduce((a, c) => a + ((c.size && c.size[0] > 0 && c.size[1] > 0 && c.size[2] > 0) ? 1 : 0), 0);
      // 沿父链向上找第一个「自身有盒子」的骨。
      // 为什么要往上找：YSM 的躯干链是 MUpperBody(挂布料) → UpperBody(挂躯干本体)，
      // 07_jk / 11_salesperson / 20_survivor 的 UpperBody 本体是空壳，
      // 布料 cloth/RightClothe/LeftClothe/FrontClothe/BackClothe 全挂在父骨 MUpperBody 上。
      // 如果只认 UpperBody，这 20 个盒就不在 body 子树里，不跟着身体摆动。
      // 选到 MUpperBody 之后 UpperBody 成为它的子骨，躯干动画照样生效。
      // 子树盒数（含所有后代）
      const kidsOf = new Map();
      for (const b of bones) {
        if (!b.parent) continue;
        if (!kidsOf.has(b.parent)) kidsOf.set(b.parent, []);
        kidsOf.get(b.parent).push(b);
      }
      const subCount = (b) => {
        let n = 0;
        const st = [b], seen = new Set();
        while (st.length) {
          const cur = st.pop();
          if (!cur || seen.has(cur.name)) continue;
          seen.add(cur.name);
          n += (cur.cubes || []).length;
          for (const k of kidsOf.get(cur.name) || []) st.push(k);
        }
        return n;
      };
      // 躯干骨自身 0 盒时往上找：每层只要「父的子树盒数比当前多 5% 以上」就继续上。
      // 这样能找到 MUpperBody 这种自己没盒子、但挂着 cloth(20) 的装配骨 ——
      // 衣摆/围裙挂在那儿，不选它就不跟身体摆动。
      // 到 UpBody 时子树盒数不再增长（它的子骨只有 MUpperBody），自然停下。
      const upToAssembly = (b) => {
        let cur = b, curN = subCount(b), guard = 0;
        while (cur && guard++ < 8) {
          const par = cur.parent ? byName.get(cur.parent) : null;
          if (!par) break;
          const pn = subCount(par);
          if (pn <= curN * 1.05) break;
          cur = par; curN = pn;
        }
        return cur;
      };
      for (const n of TORSO_NAMES) {
        const b = byName.get(n);
        if (!b) continue;
        const pick = cubeCount(b) > 0 ? b : (upToAssembly(b) || b);
        if (!nameMap[pick.name]) nameMap[pick.name] = 'body';
        return;
      }
    })();

    // 不能 flatten。以前把映射到六主骨的真实骨（Head/UpperBody/RightArm…）提升为根骨，
    // 是为了让 rarm 的 pivot 变成绝对坐标（引擎 heldAttach 的老公式用 Math.abs(pivot[0])）。
    // 但那样会切断官方模型的中轴装配链：
    //   body ← MUpperBody ← UpBody ← MUpBody ← AllBody ← MAllbody ← Root ← MRoot ← GuiRoot
    // 官方把姿态写在 MAllbody / AllBody / UpBody / Arm / DownBody 这些零盒装配骨上
    //（fly 的 MAllbody=[26,0,0] 前倾、AllBody=clamp(ground_speed*1.5,0,30)），
    // 一旦躯干被提成根骨，这些骨就变成躯干的**后代**，旋转只能带动挂在它们下面的
    // 子部件、带不动躯干本身 → 飞行/游泳/潜行的整体姿态全部失效（实测 fly 四帧全是站姿）。
    // 现在保持真实父链，绝对坐标由 pivotAbs 提供（ysmHold / gatherArmParts 都读它）。
    const conv = YSMGeo.toParts(geo, { nameMap });
    if (!conv || !conv.parts || !conv.parts.length) throw new Error('几何体是空的');

    const bedToPart = {};
    for (const bed of conv.bones.keys()) bedToPart[bed] = nameMap[bed] || bed;

    const parts = compactParts(conv.parts);
    if (!parts.length) throw new Error('所有骨骼都是空的');

    for (const p of parts) {
      if (p.rotX || p.rotY || p.rotZ) {
        p.bind = [p.rotX || 0, p.rotY || 0, p.rotZ || 0];
        p.rotX = 0; p.rotY = 0; p.rotZ = 0;
      }
    }

    // 手持挂点（与 js/equip.js:635 heldAttach 配合）：官方 YSM 模型把「手」标成
    // RightHandLocator / RightHand（0 盒挂点骨，y≈16），而引擎默认把手持物品挂在
    // 上臂 rarm（y≈29），两者差十几像素；vanilla 模型上臂 pivot 与手正好差 10px，
    // 所以原公式 -(pivot-5)/16 只对 vanilla 成立。这里把「手 − 上臂」的相对平移
    // 写进 part，引擎读到后先把 am 平移到手部再画物品，dx 传 null 走后半段变换。
    // 没有手部挂点的模型（vanilla 风格）不写，引擎继续用原来的 vanilla 公式。
    const handOf = (cands) => {
      for (const nm of cands) {
        const q = conv.parts.find((x) => x.name === nm);
        if (q && q.pivotAbs) return q.pivotAbs;
      }
      return null;
    };
    const hR = handOf(['RightHandLocator', 'RightHand', 'RightItem']);
    const hL = handOf(['LeftHandLocator', 'LeftHand', 'LeftItem']);
    const pR = findPart(parts, 'rarm'), pL = findPart(parts, 'larm');
    // 右手 -1 / 左手 +1 补偿 drawHeldItem 里 (left ? -1 : 1)/16 的固定项；
    // +10y 把上臂 pivot 对齐到 vanilla 手臂（盒从 pivot 往下 10 像素到手）。
    if (hR && pR) {
      const a = pR.pivotAbs || pR.pivot;
      pR.ysmHold = [hR[0] - 1 - a[0], hR[1] + 10 - a[1], hR[2] - a[2]];
    }
    if (hL && pL) {
      const a = pL.pivotAbs || pL.pivot;
      pL.ysmHold = [hL[0] + 1 - a[0], hL[1] + 10 - a[1], hL[2] - a[2]];
    }

    // 统一模型名：mesh 只建在 MODEL / MODEL:arm / MODEL:arm_left 上，
    // 再由 publish() 发布到所有历史别名。切模型时只换 MODEL 指向的部件，
    // 不存在「旧名字指向旧模型」的可能。
    const modelName = MODEL;
    const texName = TEX;
    // 收集某个骨**整棵子树**里的全部盒子。
    // 注意不能只收 root 自身 + `Name#n`（cube 自带 rotation 拆出来的子部件）：
    // 官方包里大量模型的主骨本体是空壳，真盒子挂在下级同义骨上，例如
    // 14_momo 的 `RightArm`(0 盒) → `RightArm_Default`(3 盒)。
    const kidsOf = new Map();
    for (const p of parts) {
      if (!p.parent) continue;
      if (!kidsOf.has(p.parent)) kidsOf.set(p.parent, []);
      kidsOf.get(p.parent).push(p);
    }
    // 第一人称手臂不能把整条 rarm 子树里的**道具**也带进来：
    // 08_sta 的枪 (Gun3..Gun7/ak，297 盒)、18_wedding 的剑捧花 (Star*/Sword，160 盒)、
    // 21_saint 的 MagicStick/Cross、05_magical 的法杖，都会糊满整个屏幕。
    // 官方用 `model.arm` 单独做第一人称手臂，这里没有那个文件，所以按两条规则裁：
    //   ① 盒子的**世界位置**必须落在手臂附近（相对 rarm pivot ±14px），道具通常更远；
    //   ② 名字命中道具关键词的整枝跳过（枪/剑/花/星/棒/盾/翅/杖/弓/袋/…）。
    const PROP_RE = /gun|qiang|dao|jian|sword|blade|bow|star|flower|magic|cross|stick|sangui|mag|light|acgo|insurance|griff?|grip|bolt|sheathe?|sheath|locator|band|wing|dun|dunpai|mdun|fazhang|mofazhang|xian|shengyin|spear|rightspear|rightsword|rightitem|kuojian|34mm|74m|t1-?|xuanzhuan|shengyin/i;
    const ARM_R = 14;
    // kids / re 可注入：A5 用官方 arm.json 的独立几何时传它自己的子树映射，
    // 并关掉道具过滤（官方 FP 手臂文件里没有枪/剑，全是手臂部件）。
    const gatherArmParts = (root, tag, kids, re, radius) => {
      kids = kids || kidsOf;
      re = re === undefined ? PROP_RE : re;   // 显式传 null = 关闭道具过滤
      radius = radius === undefined ? ARM_R : radius;
      if (!root) return null;
      const rp = root.pivotAbs || root.pivot || [0, 0, 0];
      const out = [];
      const seens = new Set();
      const walk = (cur, okBranch) => {
        if (!cur || seens.has(cur.name)) return;
        seens.add(cur.name);
        const base = cur.name.split('#')[0];
        const isProp = re ? re.test(base) : false;
        const keepBranch = okBranch && !isProp;
        for (const b of cur.boxes || []) {
          if (!(b[5] > 0 && b[6] > 0 && b[7] > 0)) continue;
          if (!keepBranch) continue;
          // b[2..4] 是相对**当前 part pivot** 的盒子起点；
          // 用 pivotAbs 把它换到世界坐标，再判断是否靠近 rarm 根。
          const cp = cur.pivotAbs || cur.pivot || [0, 0, 0];
          const wx = cp[0] + b[2], wy = cp[1] + b[3], wz = cp[2] + b[4];
          if (radius > 0 && (Math.abs(wx - rp[0]) > radius || Math.abs(wy - rp[1]) > radius * 2 || Math.abs(wz - rp[2]) > radius)) continue;
          const nb = b.slice();
          nb[11] = wx; nb[12] = wy; nb[13] = wz;  // 暂存世界坐标，下面换算
          out.push(nb);
        }
        for (const k of kids.get(cur.name) || []) walk(k, keepBranch);
      };
      walk(root, true);
      if (!out.length) return null;
      // 所有盒子都搬成「相对 rarm 根 pivot」的局部坐标，单部件 arm 用。
      for (const b of out) {
        b[2] = b[11] - rp[0]; b[3] = b[12] - rp[1]; b[4] = b[13] - rp[2];
        b.length = 11;
      }
      // 源骨（rarm/larm）常带静态 rotZ（Bedrock 里 −13°~−28°）；主模型把它
      // 搬到 pose 上走 zx 分支，但 drawHand 传的 poses 是 null、只认 part 上的
      // 静态旋转，所以这里要把 bind 写回单部件，否则第一人称手臂竖直不倾斜。
      const bd = root.bind || [0, 0, 0];
      return [{ name: tag, pivot: [0, 0, 0], rotX: bd[0], rotY: bd[1], rotZ: bd[2], boxes: out }];
    };
    /* 官方第一人称手臂保留骨骼树，不能压平成单部件。
     * 原因：`ysm.json` 的 `files.player.animation.fp_arm`（如 01_taisho_maid 的
     * animations/fp.arm.animation.json）只有一个 parallel0，靠 scale 在
     * 人形手（main1/main2）与狐形手（fox1/fox2）之间二选一：
     *   main1/main2 scale = !v.roaming.a   fox1/fox2 scale = v.roaming.a
     * 压平成一个 part 后两套手会同时画出来（手臂莫名粗一圈 + 两根细长条）。
     * 保留树 → 可以按骨名分别 hidden。
     * 坐标系：把 rarm/larm 的 pivotAbs 平移到原点（drawHand 的矩阵以「手根」为原点）。 */
    const buildArmTree = (root, tag, km) => {
      if (!root) return null;
      const rp = root.pivotAbs || root.pivot || [0, 0, 0];
      const subs = [], seen = new Set();
      const walk = (cur) => {
        if (!cur || seen.has(cur.name)) return;
        seen.add(cur.name);
        subs.push(cur);
        for (const k of (km || kidsOf).get(cur.name) || []) walk(k);
      };
      walk(root);
      const inTree = new Set(subs.map((q) => q.name));
      const hasBox = new Set(subs.filter((q) => (q.boxes || []).some((b) => b[5] > 0 && b[6] > 0 && b[7] > 0)).map((q) => q.name));
      // 只保留有盒骨 + 它们的祖先链（空骨留给 ensureMeshes 补退化盒，
      // 引擎 drawModel 要求每个 part 都有 mesh.n）
      const keep = new Set(hasBox);
      for (const q of subs) {
        if (!hasBox.has(q.name)) continue;
        let cur = q.parent, g = 0;
        while (cur && inTree.has(cur) && g++ < 64) { keep.add(cur); cur = (subs.find((z) => z.name === cur) || {}).parent; }
      }
      const out = [];
      for (const q of subs) {
        if (!keep.has(q.name)) continue;
        const parent = q.parent && inTree.has(q.parent) && keep.has(q.parent) ? q.parent : undefined;
        const bs = (q.boxes || []).filter((b) => b[5] > 0 && b[6] > 0 && b[7] > 0).map((b) => b.slice());
        const abs = q.pivotAbs || q.pivot || [0, 0, 0];
        out.push({
          name: q.name,
          parent,
          // 根骨把自身 pivotAbs 搬到原点，其余保持「相对父」的偏移
          pivot: parent ? (q.pivot || [0, 0, 0]).slice()
            : [abs[0] - rp[0], abs[1] - rp[1], abs[2] - rp[2]],
          rotX: q.rotX || 0, rotY: q.rotY || 0, rotZ: q.rotZ || 0,
          boxes: bs,
        });
      }
      return out.length ? out : null;
    };

    // 官方 models/arm.json 的手是「整条手臂从肩到手腕」的模型，手部最低点各模型不同
    // （实测 27 个包从 -0.29 到 -0.96 格）；引擎 drawHand 的矩阵是按 vanilla 小臂盒
    // （最低点 -0.625 格）摆的。这里算出把 YSM 手部对齐到 vanilla 手部的根偏移，
    // 否则手会悬在画面上方或垂到屏幕外。
    const alignArmRoot = (tree) => {
      if (!tree || !tree.length) return tree;
      const D = Math.PI / 180;
      const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      const mul = (A, B) => {
        const r = new Array(16).fill(0);
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
          let t = 0;
          for (let k = 0; k < 4; k++) t += A[i + k * 4] * B[k + j * 4];
          r[i + j * 4] = t;
        }
        return r;
      };
      const Tr = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
      const RX = (a) => [1, 0, 0, 0, 0, Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1];
      const RY = (a) => [Math.cos(a), 0, -Math.sin(a), 0, 0, 1, 0, 0, Math.sin(a), 0, Math.cos(a), 0, 0, 0, 0, 1];
      const RZ = (a) => [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      const mats = {};
      let lo = Infinity;
      for (const q of tree) {
        let m = mul(Tr(q.pivot[0] / 16, q.pivot[1] / 16, q.pivot[2] / 16), RZ(q.rotZ || 0));
        m = mul(m, RY(q.rotY || 0)); m = mul(m, RX(q.rotX || 0));
        mats[q.name] = q.parent && mats[q.parent] ? mul(mats[q.parent], m) : m;
      }
      // 对齐基准是「手部盒中心的 y」，不是整体最低点：vanilla M.arm 的盒是
      // [-2,-10,-2, 4,12,4]，手部盒中心在 -4px；而 YSM 的 RightHand 盒往往只有
      // 1x1x1，拿最低点（-10px）去对齐会让整条手臂下移过多（实测偏差 4.4px）。
      let n = 0, sum = 0;
      for (const q of tree) {
        if (!/Hand/i.test(q.name)) continue;
        const m = mats[q.name];
        for (const b of q.boxes) {
          const y = m[1] * ((b[2] + b[5] / 2) / 16) + m[5] * ((b[3] + b[6] / 2) / 16)
            + m[9] * ((b[4] + b[7] / 2) / 16) + m[13];
          sum += y; n++;
        }
      }
      if (!n) {
        // 没有名为 *Hand* 的盒时退回全局最低点
        for (const q of tree) {
          const m = mats[q.name];
          for (const b of q.boxes) {
            for (const cx of [b[2], b[2] + b[5]]) for (const cy of [b[3], b[3] + b[6]]) for (const cz of [b[4], b[4] + b[7]]) {
              const y = m[1] * (cx / 16) + m[5] * (cy / 16) + m[9] * (cz / 16) + m[13];
              if (y < lo) lo = y;
            }
          }
        }
        if (!isFinite(lo)) return tree;
        sum = lo; n = 1;
      }
      // vanilla M.arm 手部盒中心 = -4/16 格
      const VANILLA_HAND = -4 / 16;
      const dy = VANILLA_HAND - sum / n;
      const root = tree.find((q) => !q.parent);
      if (root) root.pivot = [root.pivot[0], root.pivot[1] + dy * 16, root.pivot[2]];
      return tree;
    };

    const arm = findPart(parts, 'rarm'), armL = findPart(parts, 'larm');
    let armParts = alignArmRoot(buildArmTree(arm, 'arm')), armLeftParts = alignArmRoot(buildArmTree(armL, 'arm_left'));
    let armTw = conv.tw, armTh = conv.th;
    // A5：官方 `model.arm` 是专门为第一人称做的**独立**手臂几何
    //（01_taisho_maid/models/arm.json，rarm/larm 各自成根，pivot 是绝对坐标，
    //  盒子换算成「相对 rarm 根」后 y≈-14~1，正好落在 drawHand 的镜头前）。
    // 比从主模型 rarm 子树裁剪更精确；tw/th 用它自己的（官方与主模型共用皮肤贴图）。
    // 关掉道具过滤和半径限制（官方 FP 文件里没有枪/剑，全是手臂部件）。
    const armGeo = extra && extra.metaExtra && extra.metaExtra.armGeo;
    if (armGeo) {
      try {
        const ac = YSMGeo.toParts(armGeo, { nameMap });
        if (ac && ac.parts && ac.parts.length) {
          const akids = new Map();
          for (const p of ac.parts) {
            if (!p.parent) continue;
            if (!akids.has(p.parent)) akids.set(p.parent, []);
            akids.get(p.parent).push(p);
          }
          const aR = alignArmRoot(buildArmTree(findPart(ac.parts, 'rarm'), 'arm', akids));
          const aL = alignArmRoot(buildArmTree(findPart(ac.parts, 'larm'), 'arm_left', akids));
          if (aR && aL) { armParts = aR; armLeftParts = aL; armTw = ac.tw; armTh = ac.th; }
        }
      } catch (e) { /* 官方 arm 几何坏了就回退到裁剪主模型 */ }
    }
    const clips = animJson ? YSMAnim.load(animJson) : {};
    // 官方动画控制器 / 轮盘 / FP 手臂引用的 clip 常不在 main.animation.json 里，
    // 而在 extra/carryon/tac/tlm 等其它动画文件中。extraAnims 是原始 clip 定义，
    // 合进 clips（不覆盖 main 已有的），控制器 setState/playOnce 才找得到。
    if (extra && extra.extraAnims) {
      const more = YSMAnim.load({ animations: extra.extraAnims });
      for (const k in more) if (!clips[k]) clips[k] = more[k];
    }
    // 别名：官方 27 个模型里动作名并不统一（glide 27/27 全都没有、
    // riptide 缺 22 个、swing_offhand 缺 21 个），所以每个都按优先级链找。
    if (!clips.attack) clips.attack = clips.swing_hand || clips.swing_offhand || clips.attacked;
    if (!clips.use) clips.use = clips.use_mainhand;
    if (!clips.use_off) clips.use_off = clips.use_offhand;
    if (!clips.ride) clips.ride = clips.ride_pig || clips.boat || clips.sit;
    if (!clips.glide) clips.glide = clips.elytra_fly || clips.fly;
    if (!clips.climb) clips.climb = clips.climbing || clips.ladder_up;
    if (!clips.swim) clips.swim = clips.swim_stand;
    if (!clips.sneak) clips.sneak = clips.sneaking;
    if (!clips.sit) clips.sit = clips.ride_pig || clips.ride;

    const partNames = new Set(parts.map((p) => p.name));
    const mapBone = (bed) => bedToPart[bed] || nameMap[bed] || bed;
    // parent 链 → 子表：引擎 pose.hidden 不级联，隐藏一组骨要收整棵子树
    const childrenOf = {};
    for (const p of parts) {
      if (!p.parent) continue;
      (childrenOf[p.parent] || (childrenOf[p.parent] = [])).push(p.name);
    }
    // 官方默认隐藏（Mask / GUI 背景 / pre_parallel6 的 ak 枪…）在加载时算一次，
    // 不再靠动画层逐帧用 scale 阈值裁定（那会随 fade 一闪一闪）。
    const defaultHidden = computeDefaultHidden(clips, mapBone, partNames, childrenOf);
    // 物品栏 3D 预览的缩放（引擎正交框按 vanilla 2 格高定，官方模型普遍更高）
    const preview = computePreviewScale(parts, defaultHidden);

    const m = {
      name, modelName, texName, tw: conv.tw, th: conv.th,
      parts, clips, partNames,
      hasArm: !!armParts, hasArmL: !!armLeftParts,
      armParts, armLeftParts, armTw, armTh,
      textures: textures && textures.length ? textures : null,
      // 官方 ysm.json 的元数据 / 署名 / 授权 / 提示（运行时 raw 包才有，
      // 离线已转换包从 catalog.json 里取，见 loadModel 的补挂）
      meta: (extra && extra.meta) || null,
      // 官方以前丢弃的资源：functions/*.molang 脚本、动画控制器状态机、
      // 其它动画文件里的 clip、FP 手臂动画、projectiles/vehicles 声明
      scripts: (extra && extra.scripts) || null,
      controllers: (extra && extra.controllers) || null,
      extraAnims: (extra && extra.extraAnims) || null,
      metaExtra: (extra && extra.metaExtra) || null,
      mapBone, childrenOf, defaultHidden, previewScale: preview.scale, previewDy: preview.dy,
      // 官方 files.player.animation.fp_arm（第一人称手臂独立动画集）。
      // 目前官方 27 包里只有 5 个声明了它，且都只有一个 parallel0：
      //   main1/main2 scale = !v.roaming.a   fox1/fox2 scale = v.roaming.a
      // 即「人形手 / 狐形手」二选一，没有姿态关键帧。
      fpClips: (extra && extra.metaExtra && extra.metaExtra.armAnim)
        ? safeLoadClips(extra.metaExtra.armAnim) : null,
    };
    models[name] = m;
    return m;
  }

  /** 已转换的包：读 model.geo.json / animation.json / <name>.png，然后走统一注册 */
  async function loadModel(name) {
    const base = 'models/' + name;
    const geo = await api.mod.readJSON(base + '/model.geo.json');
    if (!geo) throw new Error('读不到 ' + base + '/model.geo.json');
    const animJson = await api.mod.readJSON(base + '/animation.json');
    // 离线转换器把这些资源落到 extra.json（子代理 0bfcb096 补的产物）；
    // 老版本没有这个文件就退化为空，界面/控制器层都做了空值容错。
    let extra = null;
    try { extra = await api.mod.readJSON(base + '/extra.json'); } catch (e) { }
    // textures = null：贴图是落盘文件，activate() 里走 texRels(name) 加载
    return installConverted(name, geo, animJson, null, extra);
  }

  /** 把 .ysm / .zip 原版包解压到缓存目录，返回含 ysm.json 的那一层绝对路径。
   *  只在用户真正选中这个模型时调用一次，结果记在 zipRootCache 里复用。
   *  ext.unzip 是 WebCat 桥接（js/mods.js:1731 的 ModBrowserScreen.importZip
   *  用的就是同一个签名）；解压后的目录用 ext.list/readFile 按绝对路径读。 */
  const ZIP_CACHE = ((api.mod && api.mod.dir) || '/sdcard/minecraft/mcmods/ysm_lite') + '/_zipcache';
  let zipRootCache = {};     // name → 解压后含 ysm.json 的目录
  /* ── .ysm（YSGP 容器）→ models/<名字>/ 标准模型文件夹 ─────────────────
   * 算法全部移植自 YesSteveModel/YesSteveModel-Native（Apache-2.0）：
   *   lib/ysmdecrypt.js  解密（ChaCha20 + Deobfuscator + dirty-zstd 还原）
   *   lib/ysmbinary.js   解析官方二进制模型
   *   lib/vendor/fzstd.js 纯 JS zstd 解压（浏览器 DecompressionStream 不支持 zstd）
   *
   * 密钥不需要抓：就明文存在文件最后 64 字节里（password 56 + 校验 8）。
   */
  async function importYsgp(name, absZip, ext) {
    const V3 = root.YSMV3, BIN = root.YSMBin, FZ = root.fzstd;
    if (!V3 || !BIN || !FZ) throw new Error('解密模块没加载（lib/ysmdecrypt.js / lib/ysmbinary.js / lib/fzstd.js）');

    // 读整个 .ysm
    // 注意：ext.readFile 返回的是 { ok, content } 对象（见 lib/import.js 的 libIO），
    // base64 在 **content** 里。之前按 data||base64||content 取，真机上拿到的是
    // 别的东西（长度不对），后面就炸在 undefined.length。
    const rr = await ext.readFile('root', absZip, 'base64');
    if (!rr || rr.ok === false) throw new Error('读不到文件：' + absZip);
    const b64 = typeof rr === 'string' ? rr : rr.content;
    if (!b64 || typeof b64 !== 'string') throw new Error('文件内容为空：' + absZip);
    const bin = base64ToBytes(b64);
    if (bin.length < 1024) throw new Error('文件太小，可能读取失败（' + bin.length + ' 字节）');

    const info = V3.headerInfo(bin);
    api.log('[ysm] 解密 ' + name + '（format ' + info.format + ' / crypto ' + info.crypto + '，' + bin.length + ' 字节）');

    // 解密 → 标准 zstd → 明文
    const { zstd, hashOk } = V3.decryptToZstd(bin);
    if (!hashOk) console.warn('[ysm] ' + name + ' 的容器校验不匹配（仍尝试解析）');
    api.log('[ysm] zstd 流 ' + (zstd && zstd.length) + ' 字节，开始解压');
    const plain = FZ.decompress(zstd);
    if (!plain || typeof plain.length !== 'number') {
      throw new Error('zstd 解压没有返回数据（fzstd 版本不兼容？）');
    }
    api.log('[ysm] 明文 ' + plain.length + ' 字节，开始解析');

    // 解析官方二进制
    const model = BIN.parseModel(plain);
    api.log('[ysm] 版本 ' + model.version + '，几何 ' + Object.keys(model.geos).length +
      '，动画组 ' + Object.keys(model.anims).length + '，贴图 ' + Object.keys(model.textures).length);
    const geo = model.geos[1];
    if (!geo) throw new Error('包里没有主模型几何（只有：' + Object.keys(model.geos).join(',') + '）');

    // 转 Bedrock
    const geoJson = BIN.geoToBedrock(geo, name);
    const animJson = BIN.animToBedrock(model.anims[1] || []);
    const extraJson = model.anims[3] ? BIN.animToBedrock(model.anims[3]) : null;

    // 贴图：取主贴图
    // ⚠ model.textures[name] 是 LegacyTexture = { uv: LegacyImage, pbr: {...} }，
    // 真正的像素在 **tex.uv** 里（{bytes,width,height}）。
    // 之前写成 tex.bytes / tex.width，全是 undefined → 写 PNG 时炸在 Buffer/atob 上。
    const texSet = model.textures['texture'] || Object.values(model.textures)[0];
    if (!texSet) throw new Error('包里没有贴图');
    const tex = texSet.uv || texSet;
    if (!tex || !tex.bytes || !tex.bytes.length) {
      throw new Error('贴图数据为空（字段：' + Object.keys(texSet).join(',') + '）');
    }

    // 写到 models/<name>/
    // ⚠ 模组 API 的写文件接口是 **api.fs**，不是 api.mod：
    //   api.fs.writeText(rel, text)  →  内部 ext.writeFile('root', abs, text, 'utf8')
    //   api.fs.mkdir(rel)
    // 之前写 api.mod.writeFile（不存在）→ 直接抛错，所以日志停在「贴图 2」之后。
    const dirRel = 'models/' + name;
    const fsApi = api.fs || (api.mod && api.mod.fs);
    if (!fsApi || !fsApi.writeText) throw new Error('模组没有写文件权限（api.fs.writeText 不可用）');
    try { if (fsApi.mkdir) await fsApi.mkdir(dirRel); } catch (e) { }

    const wr1 = await fsApi.writeText(dirRel + '/main.geo.json', JSON.stringify(geoJson));
    if (writeBlocked(wr1)) throw new Error('模型目录被 NativeGuard 保护，无法写入。请在新版本打开原生接口后重试。');
    await fsApi.writeText(dirRel + '/main.animation.json', JSON.stringify(animJson));
    if (extraJson) await fsApi.writeText(dirRel + '/extra.animation.json', JSON.stringify(extraJson));

    // PNG 是二进制：ext.writeFile 只认文本，这里用 base64 走桥接（如果支持）
    /* 贴图写入：
     *   encoding 1 = 裸 RGBA → 要自己编码成 PNG
     *   encoding 2/3/4/5 = PNG/JPEG/WebP/AVIF → **已经是编码好的图，原样写**
     * 写错的话引擎解不出图（v26 的贴图是 WebP，按 RGBA 处理会得到 11KB 的垃圾）。 */
    const enc = tex.encoding || 1;
    let pngBytes, texExt = '.png';
    if (enc === 1) {
      pngBytes = encodePNG(tex.bytes, tex.width, tex.height);
    } else {
      pngBytes = tex.bytes;
      texExt = (enc === 3 ? '.jpg' : enc === 4 ? '.webp' : enc === 5 ? '.avif' : '.png');
    }
    const pngB64 = bytesToBase64(pngBytes);
    api.log('[ysm] 贴图 ' + tex.width + 'x' + tex.height + ' encoding=' + enc + ' → ' + pngBytes.length + ' 字节');
    if (ext && ext.writeFile) {
      const rr2 = await ext.writeFile('root', dirAbsOf(dirRel + '/' + name + texExt), pngB64, 'base64');
      if (rr2 && rr2.ok === false) throw new Error('PNG 写入失败：' + (rr2.error || ''));
    } else if (fsApi.writeText) {
      await fsApi.writeText(dirRel + '/' + name + texExt, pngB64);
    }

    // 生成官方规范的 ysm.json，让加载链路走标准路径
    const animDecl = { main: 'main.animation.json' };
    if (extraJson) animDecl.extra = 'extra.animation.json';
    // 元数据优先取 model.meta（textures 之后的 info 段），
    // 几何里的 extraInfo 通常是 null，别再指望它
    const ex = geo.properties.extraInfo || {};
    const md = model.meta || {};
    const authors = (md.authors && md.authors.length)
      ? md.authors.map((a) => ({ name: a.name || '', role: a.role || '', contact: a.contact || {}, comment: a.comment || '' }))
      : (ex.authors || []).map((a) => ({ name: a }));
    const ysm = {
      spec: 2,
      metadata: {
        name: md.name || ex.name || name,
        tips: md.tips || ex.tips || ('由 .ysm 解密转换（legacy v3, format ' + model.version + '）'),
        license: { type: (md.license && md.license.type) || ex.license || '由原作者声明' },
        authors,
        links: md.links || {},
      },
      properties: { preview_animation: 'gui', disable_preview_rotation: true, free: !!(md.free || ex.free) },
      files: {
        player: {
          model: { main: 'main.geo.json' },
          animation: animDecl,
          texture: [name + texExt],
        },
      },
    };
    await fsApi.writeText(dirRel + '/ysm.json', JSON.stringify(ysm, null, 1));

    api.log('[ysm] 已转换：' + name + '（骨骼 ' + geoJson['minecraft:geometry'][0].bones.length +
      '，动画 ' + Object.keys(animJson.animations).length +
      '，贴图 ' + tex.width + 'x' + tex.height + '）');

    /* ── 转换后的收尾 ───────────────────────────────────────────────
     * 1) 把新目录加进 modelOrder（不重新全盘扫描，立刻能用）
     * 2) 清掉原 .ysm（固定行为：留着会在列表里出现同名条目，
     *    而且每次点都会重新解密一遍）
     * 3) 自动切到新模型（用户点 .ysm 的意图就是想用它）
     */
    if (modelOrder.indexOf(name) < 0) modelOrder.push(name);
    sourceType[name] = 'raw';
    invalidateCatalog();

    // 删原包（固定行为：转换成功即清理，避免列表里同名重复、每次点都重解一遍）
    try {
      if (api.fs && api.fs.delete) await api.fs.delete('models/' + name + '.ysm');
      else if (ext && ext.delete) await ext.delete('root', absZip);
      delete pendingLocalZips[name];
      api.log('[ysm] 已删除源文件 ' + name + '.ysm');
    } catch (e) { console.warn('[ysm] 删除源包失败（不影响使用）', e); }

    // 自动应用：清掉一切可能指向已删源 .ysm 的缓存/状态，
    // 然后让 selectModel 从 models/<name>/ 文件夹重新读。
    // 不清的话 loadRawModel 会拿旧的 pendingLocalZips 再解一次已删的源包，
    // 失败被 selectModel 吞掉 → 用户看到的就是「解密好了但没应用上」。
    delete pendingLocalZips[name];
    delete zipRootCache[name];
    delete rawCache[name];
    delete loading[name];
    delete models[name];
    try {
      const ok = await selectModel(name);
      if (ok) api.chat('YSM Lite：' + name + ' 已转换并应用', '#7CFC98');
      else api.chat('YSM Lite：' + name + ' 已转换，但应用失败，点一下模型试试', '#FFAA00');
    } catch (e) {
      console.warn('[ysm] 自动应用失败', e);
    }

    zipRootCache[name] = dirAbsOf(dirRel);
    return zipRootCache[name];
  }

  /* RGBA 原始像素 → PNG（带 zlib 压缩）。
   * 引擎的 tex2D 只吃 Image/Canvas，所以要落盘成真正的 PNG，
   * 直接写 1MB 的裸 RGBA 会被当成坏图。 */
  function encodePNG(rgba, w, h) {
    const crcTable = (() => {
      const t = new Int32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c;
      }
      return t;
    })();
    const crc32 = (buf) => {
      let c = 0xFFFFFFFF;
      for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
      return (c ^ 0xFFFFFFFF) >>> 0;
    };
    const be32 = (v) => new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
    const chunk = (type, data) => {
      const td = new Uint8Array(4 + data.length);
      for (let i = 0; i < 4; i++) td[i] = type.charCodeAt(i);
      td.set(data, 4);
      const out = new Uint8Array(4 + td.length + 4);
      out.set(be32(data.length), 0);
      out.set(td, 4);
      out.set(be32(crc32(td)), 4 + td.length);
      return out;
    };
    // 每行前加 filter=0
    const raw = new Uint8Array((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) {
      raw[y * (w * 4 + 1)] = 0;
      raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
    }
    // zlib 容器：0x78 0x9C + deflate(stored) + adler32
    const adler = (() => {
      let a = 1, b = 0;
      for (let i = 0; i < raw.length; i++) { a = (a + raw[i]) % 65521; b = (b + a) % 65521; }
      return ((b << 16) | a) >>> 0;
    })();
    const maxBlock = 65535;
    const nBlocks = Math.ceil(raw.length / maxBlock) || 1;
    const defl = new Uint8Array(2 + nBlocks * 5 + raw.length + 4);
    let p = 0;
    defl[p++] = 0x78; defl[p++] = 0x9C;
    for (let i = 0; i < nBlocks; i++) {
      const off = i * maxBlock;
      const len = Math.min(maxBlock, raw.length - off);
      defl[p++] = (i === nBlocks - 1) ? 1 : 0;   // BFINAL + stored
      defl[p++] = len & 255; defl[p++] = (len >> 8) & 255;
      defl[p++] = (~len) & 255; defl[p++] = ((~len) >> 8) & 255;
      defl.set(raw.subarray(off, off + len), p); p += len;
    }
    defl[p++] = (adler >>> 24) & 255; defl[p++] = (adler >>> 16) & 255;
    defl[p++] = (adler >>> 8) & 255; defl[p++] = adler & 255;

    const ihdr = new Uint8Array(13);
    ihdr.set(be32(w), 0); ihdr.set(be32(h), 4);
    ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
    const sig = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const parts = [sig, chunk('IHDR', ihdr), chunk('IDAT', defl.subarray(0, p)), chunk('IEND', new Uint8Array(0))];
    const total = parts.reduce((n, x) => n + x.length, 0);
    const png = new Uint8Array(total);
    let o = 0;
    for (const x of parts) { png.set(x, o); o += x.length; }
    return png;
  }

  /** 去掉 JSON 里的 // 行注释（YSM 的 json 是 JSONC）。
   *  只删「不在字符串里」的 // 之后内容，避免把 "http://..." 这种也删了。 */
  function stripJsonComments(txt) {
    let out = '';
    let inStr = false, esc = false;
    for (let i = 0; i < txt.length; i++) {
      const c = txt[i], n = txt[i + 1];
      if (inStr) {
        out += c;
        if (esc) { esc = false; }
        else if (c === '\\') { esc = true; }
        else if (c === '"') { inStr = false; }
        continue;
      }
      if (c === '"') { inStr = true; out += c; continue; }
      if (c === '/' && n === '/') {
        while (i < txt.length && txt[i] !== '\n') i++;
        out += '\n';
        continue;
      }
      if (c === '/' && n === '*') {
        i += 2;
        while (i < txt.length && !(txt[i] === '*' && txt[i + 1] === '/')) i++;
        i++;
        continue;
      }
      out += c;
    }
    // 去掉注释后可能出现尾逗号，一并清理
    return out.replace(/,(\s*[}\]])/g, '$1');
  }

  /* base64 ↔ 字节 */
  function base64ToBytes(b64) {
    const s = String(b64).replace(/^data:[^,]*,/, '');
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToBase64(bytes) {
    const CH = 0x8000;
    let s = '';
    for (let i = 0; i < bytes.length; i += CH) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(s);
  }

  /* ── raw v1/v2 → models/<名字>/ 标准模型文件夹 ──────────────────────
   * raw 是「AES 加密的多文件容器」，解出来**直接就是 ysm 文件夹包**
   * （alice.png / main.json / arm.json / main.animation.json …），
   * 不需要 ysmbinary 那套二进制解析，落盘后走现有的 import.js 即可。
   */
  async function importRaw(name, absZip, ext) {
    const R = root.YSMRaw;
    if (!R) throw new Error('raw 解密模块没加载（lib/ysmraw.js）');

    const rr = await ext.readFile('root', absZip, 'base64');
    if (!rr || rr.ok === false) throw new Error('读不到文件：' + absZip);
    const b64 = typeof rr === 'string' ? rr : rr.content;
    if (!b64 || typeof b64 !== 'string') throw new Error('文件内容为空：' + absZip);
    const bin = base64ToBytes(b64);

    api.log('[ysm] raw v' + ((bin[4] << 24 | bin[5] << 16 | bin[6] << 8 | bin[7]) >>> 0) +
      ' 解密 ' + name + '（' + bin.length + ' 字节）');

    const res = await R.decryptRaw(bin);
    if (!res.md5Ok) console.warn('[ysm] ' + name + ' 的 MD5 校验不匹配（仍尝试使用）');
    if (!res.files.length) throw new Error('解出来是空的');

    const dirRel = 'models/' + name;
    const fsApi = api.fs || (api.mod && api.mod.fs);
    if (!fsApi || !fsApi.writeText) throw new Error('模组没有写文件权限');
    try {
      if (fsApi.mkdir) {
        const mr = await fsApi.mkdir(dirRel);
        api.log('[ysm] mkdir ' + dirRel + ' → ' + JSON.stringify(mr));
      }
    } catch (e) { api.log('[ysm] mkdir 失败：' + (e && e.message)); }

    let wrote = 0;
    for (const f of res.files) {
      // 只取文件名部分，防路径穿越
      const base = String(f.name).replace(/\\/g, '/').split('/').pop();
      if (!base) continue;
      if (/\.(png|jpg|jpeg|webp)$/i.test(base)) {
        // 图片：走 base64 二进制写入
        await writeBytes(dirRel + '/' + base, f.bytes);
      } else {
        // 文本（json 等）。用 TextDecoder 正确解 UTF-8（手写 fromCharCode 会把
        // 中文变成乱码，JSON 里带中文名的会解析失败）。
        let txt;
        try {
          txt = (typeof TextDecoder !== 'undefined')
            ? new TextDecoder('utf-8').decode(f.bytes)
            : (() => { let t = ''; for (let i = 0; i < f.bytes.length; i++) t += String.fromCharCode(f.bytes[i]); return t; })();
        } catch (e) { txt = ''; }
        // YSM 的 json 允许 // 注释（官方用 JSONC 解析），标准 JSON.parse 不认，
        // 落盘前去掉行注释（注意别误伤字符串里的 //，这里只处理行首/空白后的 //）
        if (/\.json$/i.test(base)) txt = stripJsonComments(txt);
        const wr = await fsApi.writeText(dirRel + '/' + base, txt);
        if (writeBlocked(wr)) throw new Error('模型目录被 NativeGuard 保护，无法写入。请在新版本打开原生接口后重试。');
        if (wr && wr.ok === false) throw new Error('写 ' + base + ' 失败：' + (wr.error || ''));
      }
      wrote++;
    }

    api.log('[ysm] raw 已展开 ' + wrote + ' 个文件到 ' + dirRel);

    // 落盘后走标准转换链（ysm.json 缺失就补一份最小声明）
    if (res.files.every((f) => !/ysm\.json$/i.test(f.name))) {
      const hasMain = res.files.some((f) => /^main\.json$/i.test(f.name));
      const hasArm = res.files.some((f) => /^arm\.json$/i.test(f.name));
      const png = res.files.find((f) => /\.png$/i.test(f.name));
      const ysm = {
        spec: 2,
        metadata: { name: name, tips: '由 raw v' + res.version + ' 解密展开', license: { type: '由原作者声明' }, authors: [] },
        properties: { preview_animation: 'gui', disable_preview_rotation: true, free: true },
        files: { player: {
          model: Object.assign({ main: hasMain ? 'main.json' : 'models/main.json' },
            hasArm ? { arm: 'arm.json' } : {}),
          animation: { main: 'main.animation.json' },
          texture: png ? [png.name.replace(/\\/g, '/').split('/').pop()] : [],
        } },
      };
      const wr = await fsApi.writeText(dirRel + '/ysm.json', JSON.stringify(ysm, null, 1));
      if (writeBlocked(wr)) throw new Error('模型目录被 NativeGuard 保护，无法写入。请在新版本打开原生接口后重试。');
      if (wr && wr.ok === false) throw new Error('写 ysm.json 失败：' + (wr.error || ''));
    }

    if (modelOrder.indexOf(name) < 0) modelOrder.push(name);
    sourceType[name] = 'raw';
    /* ⚠ 关键：清掉 scanModels 时登记的 .ysm 路径。
     * 否则 loadRawModel 会看到 pendingLocalZips[name] 还指向源 .ysm，
     * 又去解压一次（源文件已删）→ 加载失败 → 但 selectModel 返回 false 不抛错，
     * 表现为「解密好了、删好了，但就是没应用上」，重载模组才正常。 */
    delete pendingLocalZips[name];
    // 模型数据已经在 models/<name>/ 里了，用文件夹 IO 重新读
    delete rawCache[name];
    delete loading[name];
    delete models[name];
    invalidateCatalog();
    try {
      const ok = await selectModel(name);
      if (ok) api.chat('YSM Lite：' + name + ' 已解密并应用', '#7CFC98');
      else api.chat('YSM Lite：' + name + ' 已解密，但应用失败，点一下模型试试', '#FFAA00');
    } catch (e) {
      console.warn('[ysm] raw 自动应用失败', e);
      api.chat('YSM Lite：' + name + ' 应用失败：' + (e && e.message || e), '#FF5555');
    }

    zipRootCache[name] = dirAbsOf(dirRel);
    return zipRootCache[name];
  }

  async function unpackZip(name, absZip) {
    if (zipRootCache[name]) return zipRootCache[name];
    const ext = extIO();
    if (!ext || !ext.unzip) throw new Error('没有 ext.unzip，打不开原版压缩包');

    // 先判类型：.ysm 可能是 zip，也可能是 YSGP 容器。
    // YSGP 走 lib/ysmdecrypt.js 现场解密（算法来自官方 Apache-2.0 开源实现），
    // 解出明文后转成 models/ 下的标准模型文件夹。
    const kind = await sniffYsmKind(absZip);
    if (kind === 'ysgp') {
      return await importYsgp(name, absZip, ext);
    }
    if (kind === 'raw') {
      return await importRaw(name, absZip, ext);
    }
    const safe = String(name).replace(/[^A-Za-z0-9._-]/g, '_');
    const dest = ZIP_CACHE + '/' + safe;
    try { if (ext.mkdir) ext.mkdir('root', dest); } catch (e) { }
    const r = await ext.unzip('root', absZip, dest);
    if (r && r.ok === false) throw new Error('解压失败：' + (r.error || absZip));
    // 找包根所在层：包里可能套一层同名目录，也可能直接平铺。
    // 官方 raw 边界是 ysm.json 或 main.json，两种都算。
    const findMarker = async (dir, depth) => {
      if (depth > 4) return null;
      let it = [];
      try { it = libEntries(await ext.list('root', dir)); } catch (e) { return null; }
      if (it.some((e) => isPkgMarker(e.name))) return dir;
      for (const e of it) {
        if (!e.isDir) continue;
        const got = await findMarker(dir + '/' + e.name, depth + 1);
        if (got) return got;
      }
      return null;
    };
    const found = await findMarker(dest, 0) || dest;
    zipRootCache[name] = found;
    return found;
  }

  /** 运行时原始包（带 ysm.json）：YSMImport 转换 → 内存缓存 → 统一注册。
   *  转换结果缓存进 rawCache，reinstall/reload 复用，不必重复解析。
   *  外部库里的文件夹包走 libIO(ext, abs)；.ysm/.zip 压缩包先懒解压再走同样的链。 */
  async function loadRawModel(name) {
    let c = rawCache[name];
    if (!c) {
      if (typeof YSMImport === 'undefined' || !YSMImport.convert) throw new Error('lib/import.js 没加载');
      // 外部模型库：用绝对路径 IO 直读原版包，不用复制到模组目录
      let abs = libDirs[name];
      // 外部库里的压缩包，或者 models/ 里直接放的 .ysm/.zip
      const zipPath = libZips[name] || pendingLocalZips[name];
      if (zipPath) abs = await unpackZip(name, zipPath);
      let io = null;
      if (abs) {
        const ext = extIO();
        if (!ext || !ext.readFile || !YSMImport.libIO) throw new Error('没有 WebCat ext，读不了外部模型库');
        io = YSMImport.libIO(ext, abs);
      }
      c = await YSMImport.convert(api, name, io ? { io } : undefined);
      if (!c) throw new Error('运行时转换返回空');
      rawCache[name] = c;
      // 中文名 / 贴图变体清单也要补进 catalog（设置界面、/ysm skin 用）
      if (c.meta) { catalog[name] = c.meta; invalidateCatalog(); }
    }
    // 把运行时转换产出的 extra 资源透传给统一注册
    return installConverted(name, c.geo, c.anim, c.textures, c);
  }

  /** 启动只扫目录名（不解析几何、不建 VAO），顺带读 catalog.json 的中文名。
   *  每个目录用 YSMImport.detect 判类型：
   *    'raw'       官方原始包（带 ysm.json）→ 游戏内运行时转换
   *    'converted' 已转换包（带 model.geo.json）→ 直接读三个文件
   *    ''          既不是模型也不是原始包 → 跳过 */
  async function scanModels() {
    let candidates = [];
    try {
      const r = await api.fs.list('models');
      const items = (r && (r.items || r.list || r)) || [];
      for (const it of items) {
        const n = it && (it.name || (typeof it === 'string' ? it : ''));
        if (!n || n === '.' || n === '..') continue;
        const nm = String(n);
        // models/ 里直接放的 .ysm / .zip 也要收。
        // 用户最常见的做法就是把下载的 .ysm 直接丢进 models/，
        // 以前这里 `isDir === false` 就 continue，压缩包被完全忽略，
        // 界面里根本看不到 —— 于是以为「不支持 .ysm」。
        if (it && it.isDir === false) {
          if (ZIP_FILE.test(nm)) {
            const key = nm.replace(ZIP_FILE, '');
            if (key) { pendingLocalZips[key] = dirAbsOf('models') + '/' + nm; candidates.push(key); }
          }
          continue;
        }
        // ⚠ 不要按名字里的 "." 过滤目录！
        // 原来这里 `if (nm.indexOf('.') >= 0) continue` 是想挡 mod.json 这类文件，
        // 但文件分支上面已经 continue 过了；它实际误伤了名字带点的模型目录，
        // 例如「2.4YSM版叶瞬光-1」——解密成功却永远不出现在列表里。
        if (nm === '_thumbs') continue;      // 界面缩略图目录，不是模型
        candidates.push(nm);
      }
    } catch (e) { }
    try { catalog = (await api.mod.readJSON('models/catalog.json')) || {}; } catch (e) { catalog = {}; }
    // 目录扫描失败时用 catalog 的第一个条目兜底（示例模型已移除）
    if (!candidates.length) candidates = Object.keys(catalog).slice(0, 1);
    invalidateCatalog();

    const canDetect = typeof YSMImport !== 'undefined' && YSMImport.detect;
    // 并行探测：真实 WebCat 桥接下列目录是跨进程调用，串行 29 个会拖慢启动
    const pairs = await Promise.all(candidates.map(async (n) => {
      // models/ 里直接放的压缩包：它是个文件、不是目录，detect() 一定失败。
      // 直接标成 raw（选中时走 unpackZip → 运行时转换）。
      if (pendingLocalZips[n]) return [n, 'raw'];
      let t = 'converted';
      if (canDetect) {
        try { t = (await YSMImport.detect(api, n)) || ''; } catch (e) { t = 'converted'; }
      }
      return [n, t];
    }));
    const types = {}, dirs = [];
    for (const [n, t] of pairs) { types[n] = t; if (t) dirs.push(n); }
    // 外部模型库：只列目录名（每个库一次 ext.list），不逐个探测文件内容。
    // 几千个包也只花一两次跨进程调用，选中时才真正转换。
    libDirs = {}; libZips = {};
    try {
      const libPairs = await scanLibs(dirs);
      for (const [n, abs, isZip] of libPairs) {
        types[n] = 'raw';       // 原版包 → 选中时走 libIO 运行时转换
        if (isZip) libZips[n] = abs; else libDirs[n] = abs;
        dirs.push(n);
      }
    } catch (e) { console.warn('[ysm] 扫描外部模型库失败', e); }
    sourceType = types;
    return dirs;
  }

  /** 按需加载一个模型；重复调用返回同一个 Promise。
   *  raw 包走运行时转换，converted 走文件读取；失败原因记进 loadErrors。 */
  /** 判断一个已加载的模型是否「明显异常」，是的话清缓存重转一次。 */
  function looksBroken(m) {
    if (!m || !m.parts || !m.parts.length) return true;
    // ① 一个部件都没有可见网格
    const meshed = m.parts.filter((p) => p.mesh).length;
    if (!meshed) return true;
    // ② 默认隐藏把几乎所有部件都藏了（高塔恶魂踩过：395/395）
    if (m.defaultHidden && m.defaultHidden.size &&
        m.defaultHidden.size >= m.parts.length * 0.9) return true;
    // ③ 声明了贴图尺寸但一张贴图都没掉出来
    if (!m.textures && m.tw > 0 && !texRels(m.name).length) return true;
    return false;
  }

  function ensureModel(name) {
    if (models[name]) return Promise.resolve(models[name]);
    if (loading[name]) return loading[name];
    const run = () => (sourceType[name] === 'raw' ? loadRawModel(name) : loadModel(name));
    loading[name] = Promise.resolve(run()).then(async (m) => {
      /* 自愈：模型转换/加载出来了，但结果明显是坏的（没网格、全被隐藏、
       * 贴图一张没找到）→ 清掉所有缓存，强制重新转换一次。
       * 这样贴图/UV 逻辑修好后，玩家不需要手动删目录或重装模型。 */
      if (looksBroken(m) && !retried[name]) {
        retried[name] = true;
        api.log('[ysm] ' + name + ' 首次转换结果异常，自动重新转换…');
        delete models[name]; delete loading[name];
        delete rawCache[name]; delete zipRootCache[name];
        try {
          const m2 = await run();
          if (m2 && m2.parts && m2.parts.length) m = m2;
        } catch (e) { console.warn('[ysm] ' + name + ' 自动重转失败', e); }
        delete retried[name];
      }
      delete loading[name];
      delete loadErrors[name];
      return m;
    }, (e) => {
      delete loading[name];
      const msg = (e && e.message) || String(e);
      loadErrors[name] = msg;
      console.error('[ysm] 模型 ' + name + ' 加载失败：', msg);
      throw e;
    });
    return loading[name];
  }

  async function selectModel(name) {
    if (!modelOrder.includes(name)) return false;
    try {
      const m = await ensureModel(name);
      cfg.model = name;
      cfg.skin = '';            // 换模型时回到默认贴图
      saveCfg();
      states = new WeakMap();   // 动画集变了，清掉旧 runtime
      // 关键：把统一模型名上的部件换成新模型的，并发布到所有旧别名。
      // 旧模型的 VAO 不再被任何名字引用 → 不会再有第二个模型被画出来。
      activate(m);
      emit('modelChange', { model: name, parts: m.parts.length });
      api.log('已切换模型：' + name + '（' + m.parts.length + ' 部件）');
      return true;
    } catch (e) {
      safeChat('模型 ' + name + ' 加载失败：' + ((e && e.message) || e), '#FF5555');
      return false;
    }
  }

  async function prepareModels() {
    modelOrder = await scanModels();
    if (!cfg.model || !modelOrder.includes(cfg.model)) cfg.model = modelOrder[0] || '';
    if (!cfg.model) { safeChat('YSM Lite：没找到可用模型', '#FF5555'); return; }
    // 只加载当前选中的这一个；其余模型等 /ysm use 或设置界面里点选时再加载
    await ensureModel(cfg.model);
    activate(cur());
  }

  const cur = () => (cfg.model && models[cfg.model]) || null;

  /* ---------------------------- 每实体的动画状态 ---------------------------- */
  let states = new WeakMap();
  // 命令触发的「播放一次」：WeakMap 不能遍历，所以用递增序号，每个实体各消费一次
  let playCmd = null, playSeq = 0;
  let overrideState = '';      // /ysm state 强制主状态；空 = 自动按实体状态选

  /* -------------------- 官方 extra 资源的运行时接线 -------------------- */
  // 把 A2（functions/*.molang 物理/行为脚本）、A3（动画控制器状态机）、
  // A6（timeline 触发的音效/粒子）真正接进每个实体的动画帧循环。
  // 全部 per-entity 放在 st 里，WeakMap 天然隔离，切模型时一起重建。

  // 官方 .molang 行为脚本按事件分组编译：player_init / player_update 每帧跑，
  // player_ctrl_use / sync 由动作回调或命令触发。src 可能是数组（同事件多脚本）。
  function buildScripts(m) {
    const out = {};
    const list = (m && m.scripts) || [];
    for (const s of list) {
      if (!s || !s.event || !s.src || !root.Molang || !root.Molang.program) continue;
      const srcs = Array.isArray(s.src) ? s.src : [s.src];
      for (const src of srcs) {
        try {
          const p = root.Molang.program(String(src));
          (out[s.event] || (out[s.event] = [])).push(p);
        } catch (e) { }
      }
    }
    return out;
  }

  // 控制器状态机：官方包用 player.post_main 做随机待机（idle1/idle2…）。
  // 每帧把选中的 animations 作为低优先级叠加层，切状态时淡出旧层。
  function buildController(m) {
    if (!root.YSMController || !m || !m.controllers) return null;
    let parsed;
    try { parsed = root.YSMController.parse(m.controllers); } catch (e) { return null; }
    if (!parsed || !parsed.machines || !Object.keys(parsed.machines).length) return null;
    try { return new root.YSMController.Machine(parsed, 'player.post_main'); }
    catch (e) { return null; }
  }

  // timeline 的 sound_effects / particle_effects 与 Molang 动作函数
  // （ysm.play_sound / ysm.particle / ctrl.set_animation）落到这两个回调。
  // 音效优先走模组自带 ogg（api.playSound 会拼 mod.dir），找不到就让引擎静默忽略。
  function makeActions(st) {
    const act = {};
    act.playSound = (id) => {
      if (!id) return 0;
      try {
        if (api.playSound) api.playSound('models/' + st.model + '/sounds/' + String(id).replace(/^minecraft:/, '') + '.ogg', 1);
      } catch (e) { }
      emit('keyframe', { entity: st.entity, kind: 'sound', id: id });
      return 0;
    };
    act.particle = (id) => {
      emit('keyframe', { entity: st.entity, kind: 'particle', id: id });
      return 0;
    };
    act.absParticle = act.particle;
    act.sync = () => { emit('sync', { entity: st.entity }); return 0; };
    act.defer = (fn) => { try { if (typeof fn === 'function') fn(); } catch (e) { } return 0; };
    act.setAnimation = (name) => { if (st.rt && name && st.rt.clip(name)) st.rt.playOnce(name, { fade: 0.12 }); return 0; };
    act.use = act.setAnimation;
    act.emote = act.setAnimation;
    return act;
  }

  function getState(e, m) {
    let st = states.get(e);
    if (!st || (m && st.model !== m.name)) {
      const fresh = !st;
      st = st || { prevSwing: 0, prevUse: 0, last: 0, lastState: '', playSeq: 0 };
      st.entity = e;
      // 换模型：动画集变了，重建 runtime
      st.rt = new YSMAnim.Runtime(m ? m.clips : {}, {});
      st.model = m ? m.name : ''; st.lastState = ''; st.prevSwing = 0; st.prevUse = 0;
      st.frameHooked = false; st.ctrlAnims = [];   // 新 runtime 要重新挂 onFrame
      if (fresh) st.playSeq = playSeq;   // 新实体不补播旧命令
      // A2/A3/A6：只在模型切换 / 实体首次出现时构建一次
      st.scripts = buildScripts(m);
      st.controller = buildController(m);
      st.rt.actions = makeActions(st);
      if (st.scripts.player_init) {
        const c = { v: st.rt.vars, t: st.rt.vars, q: st.rt.q, ysm: st.rt.ysm,
                    ctrl: st.rt.ctrl, actions: st.rt.actions, args: [], __phys: st.rt.phys, dt: 0 };
        for (const p of st.scripts.player_init) try { p.run(c); } catch (err) { }
      }
      // 官方表情/眼球层是常驻叠加层（animation controller 里一直开着），
      // 不导入它们时 Expression_1..7 与 4 套 Mouth 会全部叠在脸上 →「常驻生气脸」。
      // 常驻动画层：YSM 的「默认显隐 / 眼球跟随 / 眨眼 / 表情」全在这些层里。
      // 不能写死名字 —— 表情层是 parallel5 或 pre_parallel2，默认隐藏层是
      // pre_parallel6（20_survivor 用它把枪 ak 的 397 个盒 scale 设 0）。
      // 所以：所有 pre_parallel* + parallel1/5 都挂上，其余 parallel* 不动
      // （那些是轮盘动画用的，由 /ysm play 触发）。
      for (const ln of Object.keys(m ? m.clips : {})) {
        if (/^pre_parallel\d+$/.test(ln) || ln === 'parallel1' || ln === 'parallel5') {
          st.rt.addLayer(ln, { w: 1, fade: 0.12, kind: 'expr' });
        }
      }
      if (fresh) states.set(e, st);
    }
    return st;
  }

  /**
   * 表情叠层显隐：引擎的 pose.hidden 只跳过该部件自己，不会级联到子部件，
   * 而 YSM 的 parallel5 是靠「父骨 scale=0」把整组（含 Name#n 拆分子部件）
   * 一起缩没的。所以这里按 part 名前缀显式裁定谁可见。
   *   exp=0：只留 Mouth_smile2（官方默认微笑），其余表情/狐眼全隐藏
   *   exp=N：显示 Expression_N（及其 #n 子部件）
   */
  // 只在「模型真的有一整套表情」时才做表情组显隐。
  // 17_mini 只有一个 Expression_3、20_survivor 只有一个 Mouth_smile2 ——
  // 那些是模型唯一的嘴，按组隐藏会把脸抹平。
  function exprBonesOf(m) {
    if (m._exprSet) return m._exprSet;
    const set = new Set();
    for (const n of m.partNames) {
      const base = String(n).split('#')[0];
      if (EXPR_BONES.indexOf(base) >= 0) set.add(base);
    }
    // 「成组」= Expression_N 至少 3 个，或 Mouth_* 至少 2 个
    const nExp = [...set].filter((n) => /^Expression_\d+$/.test(n)).length;
    const nMouth = [...set].filter((n) => /^Mouth_/.test(n)).length;
    m._exprSet = (nExp >= 3 || nMouth >= 2) ? set : null;
    return m._exprSet;
  }

  /** 一个组：组名本身 + `#n` 拆分子部件 + parent 链上的所有后代 */
  function groupDescendants(m, root) {
    const out = new Set();
    const walk = (n) => {
      if (out.has(n)) return;
      out.add(n);
      for (const pn of m.partNames) if (pn !== n && pn.indexOf(n + '#') === 0) walk(pn);
      for (const c of (m.childrenOf[n] || [])) walk(c);
    };
    walk(root);
    return out;
  }

  function applyExpr(m, poses, q) {
    const set = exprBonesOf(m);
    if (!set) return;
    const exp = clamp(cfg.exp | 0, 0, 7);
    // 饥饿（food<=6）时官方 idle 会换成 chill 嘴型 + 压低眉毛，这里跟着换嘴
    const hungry = q && Number(q['ysm.food_level']) <= 6;
    const show = exp === 0 ? (hungry ? 'Mouth_chill' : 'Mouth_smile2') : 'Expression_' + exp;
    // 官方 parallel5 用 scale=0 隐藏「整组」表情骨；引擎 pose.hidden 不级联
    // 子部件，所以每个组都要把组名 + #n + 整棵 parent 子树全部收进来。
    const hide = new Set();
    for (const g of set) for (const n of groupDescendants(m, g)) hide.add(n);
    // 少数模型（13_matured 的 Head_E_T_* 表情碎片）不叫 Expression_*，
    // 也一并收进来。绝不能用宽泛的 Eye/Brow/Eyelid 正则：眼球骨由
    // parallel1（视线）与 pre_parallel3（眨眼）驱动，必须始终显示，
    // 隐藏它会让整张脸没有眼睛（比斜视更糟）。
    for (const n of m.partNames) {
      if (/^Head_E_/i.test(n)) hide.add(n);
    }
    for (const n of hide) {
      if (!m.partNames.has(n)) continue;
      (poses[n] || (poses[n] = {})).hidden = true;
    }
    // 只解隐当前表情组（含后代），其余组保持 hidden
    for (const n of groupDescendants(m, show)) {
      if (!m.partNames.has(n)) continue;
      const p = poses[n] || (poses[n] = {});
      delete p.hidden;
      p.zx = true;
    }
  }

  /** 官方动画是「绝对值写入」，不是相对 vanilla 增量：清掉引擎自己算的姿态，
   *  只留下 markZx 稍后补的 bind 静态旋转。add 模式保留 vanilla 作兼容逃生。 */
  function stripVanilla(poses) {
    if (!poses) return;
    for (const n in poses) {
      const p = poses[n];
      if (!p || typeof p !== 'object') continue;
      delete p.rx; delete p.ry; delete p.rz; delete p.t;
      delete p.__ysmZx;
    }
  }

  /** 官方默认隐藏（Mask 面具 / GUI 背景板 / 20_survivor 的 ak 枪…）每帧强制隐藏。
   *  引擎 pose.hidden 不级联子部件，所以整个子树都要收进来；且必须放在
   *  st.rt.apply 之后，避免它的 delete p.hidden 把标记抹掉。 */
  function applyDefaultHidden(m, poses) {
    if (!m || !m.defaultHidden || !poses) return;
    for (const n of m.defaultHidden) {
      const p = poses[n] || (poses[n] = {});
      p.hidden = true;
    }
  }

  /** 采样常驻层：找出 scale 恒 0 的「官方默认隐藏」骨 + 整棵后代子树。
   *  表情/眨眼骨排除（由 applyExpr 按 v.exp / 环回时间裁定）。 */
  function computeDefaultHidden(clips, mapBone, partNames, childrenOf) {
    const zero = {};
    const ctx = { v: { exp: 0, foxeye: 0 }, t: { exp: 0, foxeye: 0 }, q: {},
                  ysm: {}, ctrl: {}, actions: {}, args: [], __phys: {}, dt: 0 };
    const times = [0, 0.1, 0.5, 1.0, 2.0, 4.0];
    for (const nm in clips) {
      if (!/^pre_parallel\d+$/.test(nm) && nm !== 'parallel1' && nm !== 'parallel5') continue;
      const clip = clips[nm];
      if (!clip || typeof clip.sample !== 'function') continue;
      for (const t of times) {
        let smp;
        try { smp = clip.sample(t, ctx); } catch (err) { continue; }
        if (!smp) continue;
        for (const bn in smp) {
          if (/Expression|Mouth|FoxEye|Eye|Brow|Eyelid/i.test(bn)) continue;
          const s = smp[bn] && smp[bn].s;
          if (!s) continue;
          const mn = Math.min(Math.abs(s[0] || 0), Math.abs(s[1] || 0), Math.abs(s[2] || 0));
          const key = mapBone(bn);
          if (!(key in zero)) zero[key] = true;
          zero[key] = zero[key] && mn < 0.25;
        }
      }
    }
    /* ⚠ 不能把「有子节点」的骨骼当成隐藏起点。
     * 官方有些模型（高塔恶魂）会在 pre_parallel 里把 Root 的 scale 设成 0，
     * 那是给「变形/换形态」用的中间态，不是要隐藏整只模型。
     * 一旦 walk(Root) 就会把整棵骨骼树（本例 395/395）全标成 hidden，
     * 结果一个部件都不画 → 预览一片黑（用户截图实测 uni=- bind=- draw=-）。
     * 规则：只把叶子骨骼（没有子节点）当作隐藏起点，祖先一律跳过。 */
    const hasChild = (n) => {
      if ((childrenOf[n] || []).length) return true;
      for (const pn of partNames) if (pn !== n && pn.indexOf(n + '#') === 0) return true;
      return false;
    };
    const out = new Set();
    const walk = (n) => {
      if (out.has(n)) return;
      out.add(n);
      for (const pn of partNames) if (pn !== n && pn.indexOf(n + '#') === 0) walk(pn);
      for (const c of (childrenOf[n] || [])) walk(c);
    };
    for (const k in zero) {
      if (!zero[k]) continue;
      if (hasChild(k)) continue;      // 祖先骨骼不当作隐藏起点
      walk(k);
    }
    for (const n of [...out]) if (!partNames.has(n)) out.delete(n);
    return out;
  }

  /**
   * 官方 AnimatableEntity.java:551-577 的视线规范化：
   *   netHeadYaw = wrapDegrees(lerpHeadRot - lerpBodyRot) → 取负 + clamp ±85
   *   headPitch  = -rawHeadPitch
   * 本引擎 Player 的 headYaw 从未赋值（js/entity.js:257 初始化 0 后只给 Mob 更新），
   * 视线在 yaw/pitch；NetPlayer 的 headYaw 已是「相对身体」弧度（js/net.js:113）。
   * 旧写法 (headYaw - bodyYaw) 恒等于 -bodyYaw，随世界朝向漂移 → 眼球持续斜视。
   */
  /**
   * 物品栏 3D 预览的缩放系数。
   * 引擎 `js/core/main.js:playerPreview` 的正交框 y=[-0.05,1.95]（高 2.0 格）是按 vanilla
   * 2 格高玩家定的，而 YSM 官方模型普遍更高（实测 01_taisho_maid 3.00 格、18_wedding 3.79 格，
   * vanilla 2_steve 只有 2.04 格）→ 预览里的酒狐顶天立地。这里按「有效高度」算一个缩放，
   * 让缩放后落在框内留白。有效高度取盒顶的 90 分位，避开狐耳/呆毛/婚纱这类少数极端装饰
   * （05_magical 的魔法帽有 10.2 格，用最大高度会把人缩成一小点）。
   * 纯数值，不碰 GL，离线桩也能跑。
   */
  function computePreviewScale(parts, defaultHidden) {
    // 与 js/render/render.js:drawModel 同一条矩阵链：父矩阵 → translate(pivot/16) → 静态旋转
    const mats = new Map();
    const apply = (m, v) => [                      // M4 列主序 4x4 × vec3
      m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12],
      m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13],
      m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14],
    ];
    const mu = (a, b) => {                          // 列主序 a*b
      const r = new Array(16);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
        r[j * 4 + i] = a[i] * b[j * 4] + a[4 + i] * b[j * 4 + 1] + a[8 + i] * b[j * 4 + 2] + a[12 + i] * b[j * 4 + 3];
      }
      return r;
    };
    const T = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
    const RX = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]; };
    const RY = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]; };
    const RZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; };
    const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

    const tops = [], bottoms = [];
    // parts 是父先于子的顺序（引擎 drawModel 依赖它），直接顺序遍历就能拿到父矩阵
    for (const p of parts) {
      let m = mats.get(p.parent) || I;
      m = mu(m, T(p.pivot[0] / 16, p.pivot[1] / 16, p.pivot[2] / 16));
      // 静态旋转：installConverted 已经把 p.rotX/Y/Z 搬进 p.bind 并清零
      // （见 main.js 里「搬进 bind 清零 rotX/Y/Z」那段），所以这里必须读 bind。
      const bx = p.bind ? p.bind[0] : (p.rotX || 0);
      const by = p.bind ? p.bind[1] : (p.rotY || 0);
      const bz = p.bind ? p.bind[2] : (p.rotZ || 0);
      // 引擎无 zx 标记时按 Y→X→Z
      if (by) m = mu(m, RY(by));
      if (bx) m = mu(m, RX(bx));
      if (bz) m = mu(m, RZ(bz));
      mats.set(p.name, m);
      if (defaultHidden && defaultHidden.has(p.name)) continue;
      let hi = -Infinity, loY = Infinity;
      for (const b of (p.boxes || [])) {
        const bw = b[5], bh = b[6], bd = b[7], inf = b[8] || 0;
        if (!(bw > 0 && bh > 0 && bd > 0)) continue;
        const bx = b[2], by = b[3], bz = b[4];
        // 只取盒子顶面四个角就够（求最高点）
        for (const c of [[bx - inf, by + bh + inf, bz - inf], [bx + bw + inf, by + bh + inf, bz - inf],
                         [bx - inf, by + bh + inf, bz + bd + inf], [bx + bw + inf, by + bh + inf, bz + bd + inf],
                         [bx - inf, by - inf, bz - inf], [bx + bw + inf, by - inf, bz + bd + inf]]) {
          const w = apply(m, [c[0] / 16, c[1] / 16, c[2] / 16]);
          if (w[1] > hi) hi = w[1];
          if (w[1] < loY) loY = w[1];
        }
      }
      if (hi > -Infinity) { tops.push(hi); if (loY < Infinity) bottoms.push(loY); }
    }
    if (!tops.length) return { scale: 1, dy: 0, realH: 2 };
    tops.sort((a, b) => a - b);
    const hi = tops[Math.min(tops.length - 1, Math.floor(tops.length * 0.9))];  // 90 分位高，滤掉少数极端装饰
    const lo = bottoms.length ? bottoms.sort((a, b) => a - b)[0] : 0;
    // 引擎 playerPreview 里已有 M4.scale(m, 0.9375)，所以实际高度 = (hi-lo)*0.9375*s。
    // 目标：实际高度 1.65 格（正交框 2.0 格，上下各留 ~0.15 格），夹到 [0.45,1]。
    const ENGINE = 0.9375;
    const h = Math.max(0.4, hi - lo);
    /* 下限别卡太死：恶魂/高达这类官方模型能到 5~8 格高，
     * 原来 clamp 到 0.45 时实际高度 = h*0.9375*0.45，5.76 格 → 2.43 格，
     * 仍然超过正交框 2.1 格，模型整个顶出画面 → 预览一片黑（用户实测高塔恶魂）。
     * 下限降到 0.12，足够容纳 12 格高的极端模型。 */
    /* 下限必须很松。官方模型的骨骼可以带大幅位移 —— 高塔恶魂按父子链算出来
     * 实际占 27.7 格高，原来 clamp 到 0.45 时高度 = 27.7*0.9375*0.45 ≈ 11.7 格，
     * 而正交框只有 2.1 格，模型整个落在画面外 → 预览一片黑。
     * 用户调试条实测：fb=ok prog=1 model=1 tex=1 err=0，什么都没画出来。
     * 0.03 足够容纳 ~58 格的极端模型。 */
    const scale = clamp(1.65 / (ENGINE * h), 0.03, 1);
    /* dy 是垂直居中偏移。原来夹在 [-0.5,0.5]，对 27 格高的模型远远不够，
     * 被夹住后模型仍被推出画面。按缩放后的实际高度放宽范围。 */
    const realH = h * ENGINE * scale;
    const dyRaw = 0.95 - ((hi + lo) / 2) * ENGINE * scale;
    const dy = clamp(dyRaw, -Math.max(0.5, realH), Math.max(0.5, realH));
    return { scale, dy, realH };
  }

  function headLook(game, e) {
    const R = 180 / Math.PI;
    const wrap = (d) => ((d + 180) % 360 + 360) % 360 - 180;
    let rel;
    if (e && e.netPitch !== undefined && typeof e.headYaw === 'number') {
      rel = wrap(e.headYaw * R);                   // 联机玩家：headYaw 已是相对身体
    } else {
      const yaw = (e && e.yaw) || 0, body = (e && e.bodyYaw) || 0;
      rel = wrap((yaw - body) * R);               // 本机：对照 game.js:3736 headY=p.yaw-playerBodyYaw
    }
    return { yaw: -clamp(rel, -85, 85), pitch: -((e && e.pitch) || 0) * R };
  }

  /**
   * 玩家这一帧的移动输入。引擎只在 Game.tick 里临时算一次 input 传给 Player.tick，
   * 不挂到实体上；这里用 game.keys（键位表）+ 触屏状态现推一份，取不到就给 0。
   * 第三方玩家（NetPlayer）没有本地输入，靠速度近似方向即可。
   */
  function inputOf(game, e) {
    if (!game || e !== game.player || game.ui && game.ui.screen) return { fwd: 0, strafe: 0 };
    let fwd = 0, strafe = 0;
    try {
      if (typeof game.readInput === 'function') {
        const raw = game.readInput();
        fwd = raw.fwd || 0; strafe = raw.strafe || 0;
      }
    } catch (err) { }
    if (!fwd && !strafe) {
      // readInput 不可用时退回速度方向（至少让头发/裙摆顺着位移动）
      const vx = (e.vel && e.vel[0]) || 0, vz = (e.vel && e.vel[2]) || 0;
      if (Math.hypot(vx, vz) > 0.02) { fwd = 1; }
    }
    return { fwd, strafe };
  }

  function buildQuery(game, e) {
    const vx = e.vel ? (e.vel[0] || 0) : 0, vz = e.vel ? (e.vel[2] || 0) : 0;
    const vy = e.vel ? (e.vel[1] || 0) : 0;
    const hs = Math.hypot(vx, vz);
    const amt = clamp(e.limbAmt || 0, 0, 1);
    const riding = !!(game && game.player && game.player.vehicle) || !!e.riding || !!e.vehicleRef;
    // C2：官方动画里出现过的 query.*，之前全缺（求值为 0 会让物理弹簧/条件分支走错）。
    // e.* 字段名对照 js/entity.js（health/maxHealth/food/xp/effects/age/vel）。
    let held = null, off = null, helmet = null, elytra = null, armorVal = 0;
    try {
      const inv = e.inv;
      if (inv && inv.slots) {
        held = inv.slots[inv.sel];
        off = inv.slots[40];
        helmet = inv.slots[39];
        elytra = inv.slots[38];
        for (let i = 36; i <= 39; i++) {
          const s = inv.slots[i];
          if (s && s.id) armorVal += 1;   // 有护甲槽就算一层，够用于条件分支
        }
      }
    } catch (err) { }
    const look = headLook(game, e);
    const q = {
      walk: amt,
      modified_move_speed: hs,
      ground_speed: hs * 20,
      is_moving: hs > 0.02 ? 1 : 0,
      is_sneaking: e.sneaking ? 1 : 0,
      is_sneaking_or_crouching: e.sneaking ? 1 : 0,
      is_sprinting: e.sprinting ? 1 : 0,
      is_swimming: (e.pose === 'swim' || e.swimming) ? 1 : 0,
      is_flying: e.flying ? 1 : 0,
      is_gliding: e.gliding ? 1 : 0,
      is_riding: riding ? 1 : 0,
      is_on_ground: e.onGround ? 1 : 0,
      is_in_water: e.inWater ? 1 : 0,
      is_attacking: (e.swingT || 0) > 0 ? 1 : 0,
      is_using_item: e.usingItem ? 1 : 0,
      head_x_rotation: look.yaw,
      head_y_rotation: look.pitch,
      body_y_rotation: (e.bodyYaw || 0) * 180 / Math.PI,
      limb_swing: amt,
      attack_time: 1 - clamp((e.swingT || 0) / 6, 0, 1),
      // YSM 官方模型用的是 ysm.* 命名空间（见 lib/molang.js 的 ident）
      'ysm.food_level': typeof e.food === 'number' ? e.food : 20,
      'ysm.has_mainhand': held && held.id ? 1 : 0,
      'ysm.has_offhand': off && off.id ? 1 : 0,
      'ysm.head_pitch': look.pitch,
      'ysm.head_yaw': look.yaw,
      'ysm.has_helmet': helmet && helmet.id ? 1 : 0,
      'ysm.has_elytra': elytra && elytra.id ? 1 : 0,
      'ysm.armor_value': armorVal,
      'ysm.texture_name': 0,
      time_stamp: (e.age || 0) / 20,
    };
    // C2：官方动画扫出来的 query.* 补充字段（缺省 0，避免 Molang 求值为 0 时误判）
    q.health = typeof e.health === 'number' ? e.health : 20;
    q.max_health = typeof e.maxHealth === 'number' ? e.maxHealth : 20;
    q.is_jumping = (!e.onGround && vy > 0) ? 1 : 0;
    q.life_time = (e.age || 0) / 20;
    q.position = 0;
    q.position_delta = Math.hypot(vx, vy, vz);
    q.vertical_speed = vy;
    q.yaw_speed = 0;
    q.xp = typeof e.xp === 'number' ? e.xp : 0;
    q.xp_level = game && typeof game.xpLevel === 'function' ? game.xpLevel() : 0;
    q.is_eating = (e.useT || 0) > 0 && (e.usingItem || e.useHand) ? 1 : 0;
    q.all_animations_finished = 0;
    // 官方 27 个内置包里还有这些 query/ysm 变量在使用，之前全缺（求值 0 会让
    // 头发/裙摆/瞳孔的物理与分支走错）。能在引擎里安全拿到的都补上：
    //   ysm.input_vertical / input_horizontal —— 玩家移动输入（头发/裙摆顺着位移甩）
    //   ysm.ground_speed2 —— 官方 vs ground_speed 的另一种刻度（/20 不乘 20）
    //   ysm.elytra_rot_z —— 鞘翅翻滚（引擎 glideFlip 时给 180）
    //   ysm.is_close_eyes —— 眨眼状态（由 parallel3 驱动，这里给 0）
    //   query.eye_target_y_rotation —— 眼球目标偏航（没有目标实体时等于视线偏航）
    //   query.cardinal_facing_2d —— 0..3 的朝向（南/西/北/东）
    const inp = inputOf(game, e);
    q['ysm.input_vertical'] = inp.fwd;
    q['ysm.input_horizontal'] = inp.strafe;
    q['ysm.ground_speed2'] = hs;
    q['ysm.elytra_rot_z'] = e.glideFlip && e.gliding ? 180 : 0;
    q['ysm.is_close_eyes'] = 0;
    q['ysm.rendering_in_inventory'] = 0;
    q['ysm.fps'] = game && typeof game.fps === 'number' ? game.fps : 60;
    q.eye_target_y_rotation = look.yaw;
    const by = ((e.bodyYaw || 0) * 180 / Math.PI) % 360;
    q.cardinal_facing_2d = ((Math.round(((-by % 360) + 360) % 360 / 90)) % 4);
    emit('query', { entity: e, q: q });
    return q;
  }

  function stateCandidates(q) {
    if (q.is_riding) return ['ride', 'sit', 'idle'];
    if (q.is_gliding) return ['glide', 'fly', 'idle'];
    if (q.is_swimming) return ['swim', 'walk', 'idle'];
    if (q.is_flying) return ['fly', 'idle'];
    if (q.is_sneaking) return ['sneak', 'walk', 'idle'];
    if (q.walk > 0.12) return [q.is_sprinting ? 'run' : 'walk', 'walk', 'idle'];
    return ['idle'];
  }

  function pickState(m, q) {
    if (overrideState) return m.clips[overrideState] ? overrideState : '';
    for (const c of stateCandidates(q)) if (m.clips[c]) return c;
    return '';
  }

  /** 引擎默认按 Y→X→Z 施加 pose 旋转；Bedrock 需要 Z→Y→X，靠 pose.zx 切过去 */
  function markZx(m, poses) {
    if (!poses || !m) return poses;
    const ps = m.parts;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      const q = poses[p.name] || (poses[p.name] = {});
      // 同一帧里 playerPose 可能被调多次（世界 + 物品栏预览 + 阴影），
      // 幂等标记避免 bind 静态旋转被重复累加。
      if (q.__ysmZx) continue;
      q.__ysmZx = true;
      if (p.bind) { q.rx = (q.rx || 0) + p.bind[0]; q.ry = (q.ry || 0) + p.bind[1]; q.rz = (q.rz || 0) + p.bind[2]; }
      q.zx = true;
    }
    return poses;
  }

  /** 在引擎算好的 poses 上叠加/覆盖 YSM 动画 */
  /**
   * 官方 Molang 的 ysm.bone_rot('骨名') / ysm.bone_pivot_abs('骨名') 读「上一帧
   * 该骨骼的实际旋转/轴心」，用来做头发、尾巴的二级物理。这里把 poses 里已经
   * 定下来的每根骨的旋转换成度数、轴心取部件 pivotAbs，塞进 rt.bones，
   * 下一帧 Molang 就能读到（第一次调用读到的是初始 0，和官方一致）。
   */
  function fillBones(st, m, poses) {
    const b = st.rt.bones || (st.rt.bones = {});
    const byPart = m.partByName || (m.partByName = (() => { const o = {}; for (const p of m.parts) o[p.name] = p; return o; })());
    for (const name in poses) {
      const p = poses[name];
      if (!p || p.hidden) continue;
      const base = name.indexOf('#') > 0 ? name.slice(0, name.indexOf('#')) : name;
      const part = byPart[base];
      const px = part ? (part.pivotAbs || part.pivot) : null;
      b[name] = {
        rot: [(p.rx || 0) * 180 / Math.PI, (p.ry || 0) * 180 / Math.PI, (p.rz || 0) * 180 / Math.PI],
        pivot: px ? [px[0], px[1], px[2]] : [0, 0, 0],
      };
    }
  }

  function applyAnim(game, e, poses, a) {
    if (!cfg.active || !poses) return poses;
    // C1：被单独禁用的实体不叠加动画（外观已退回 vanilla）
    if (e && !infoOf(e).enabled) return poses;
    const m = cur();
    if (!m || !m.parts.length) return poses;
    if (!cfg.others && game && e !== game.player) return poses;
    if (cfg.mode === 'override') stripVanilla(poses);
    markZx(m, poses);

    const st = getState(e, m);
    const t = nowSec();
    const dt = st.last ? clamp(t - st.last, 0, 0.1) : 0;
    st.last = t;
    const q = buildQuery(game, e);
    if (dt <= 0) {
      // 同一帧的第二次调用（物品栏预览、阴影、披风）：不推进动画，
      // 但表情显隐 / zx 标记必须重放，否则这帧拿到的 poses 会把所有
      // Expression_* 再叠回脸上（忽隐忽现）。
      applyExpr(m, poses, q);
      applyDefaultHidden(m, poses);
      return poses;
    }
    const want = pickState(m, q);
    if (want && want !== st.lastState) { st.rt.setState(want); st.lastState = want; }

    // 表情层用 v.exp / v.foxeye 控制；/ysm exp 改的就是它
    st.rt.setVar('exp', cfg.exp | 0);

    // /ysm play <动画>：命令到达后每个实体各播放一次
    if (playCmd && st.playSeq !== playSeq) {
      st.playSeq = playSeq;
      if (m.clips[playCmd.name]) st.rt.playOnce(playCmd.name, { fade: playCmd.fade, speed: cfg.speed });
    }

    // 挥击 / 使用物品 → 一次性动画（官方模型叫 swing_hand、use_mainhand 等，加载时已加别名）
    const sw = e.swingT || 0;
    if (sw > 0 && st.prevSwing <= 0 && m.clips.attack) st.rt.playOnce('attack', { fade: 0.06, speed: cfg.speed });
    st.prevSwing = sw;
    const us = e.useT || 0;
    if (us > 0 && st.prevUse <= 0) {
      const off = e.useHand === 'off';
      const un = off ? 'use_off' : 'use';
      if (m.clips[un] || (!off && m.clips.use_off)) st.rt.playOnce(m.clips[un] ? un : 'use_off', { fade: 0.08, speed: cfg.speed });
    }
    st.prevUse = us;

    // A3：官方动画控制器状态机（player.post_main 随机待机）+ A2 .molang 每帧脚本。
    // 挂在 Runtime.onFrame 上，与动画表达式共用同一 ctx（弹簧状态/变量/动作回调一致）。
    // 必须在 update() 之前挂好：onFrame 会在本帧 update 内被调用。
    if (!st.frameHooked) {
      st.frameHooked = true;
      st.rt.onFrame = (ctx, rt) => {
        // 官方 player_update / move 等：物理弹簧、眨眼、碰墙抬手
        if (st.scripts.player_update) for (const p of st.scripts.player_update) try { p.run(ctx); } catch (e) { }
        if (!st.controller) return;
        const c = st.controller;
        // ctrl.* 是控制器条件常用的变量：idle=站立、playing_extra_animation=轮盘播放中。
        // 必须用每帧传入的 ctx.q，不能捕获挂载那帧的 q（否则拿到的是陈旧查询）。
        const cq = ctx.q || {};
        ctx.ctrl.idle = (cq.is_moving ? 0 : 1);
        ctx.ctrl.playing_extra_animation = playCmd ? 1 : 0;
        ctx.ctrl.elytra_fly = cq.is_gliding ? 1 : 0;
        const r = c.update(ctx.dt || 0, ctx);
        if (!r || !r.animations) return;
        const want = r.animations.slice();
        const same = want.length === st.ctrlAnims.length && want.every((n, i) => n === st.ctrlAnims[i]);
        if (same && !r.changed) return;
        // 旧控制器层淡出，新层的 animations 逐个挂上（kind:'ctrl' 不自动结束）
        for (const L of rt.layers) if (L.kind === 'ctrl') rt.removeLayer(L);
        st.ctrlAnims = want;
        for (const n of want) {
          const clip = rt.clip(n);
          if (clip) rt.addLayer(n, { w: 1, fade: r.blend || 0.2, kind: 'ctrl', speed: cfg.speed });
        }
      };
    }

    // 上一帧的骨骼实际姿态先喂给 Molang（官方 ysm.bone_rot / ysm.bone_pivot_abs 用）
    if (st.lastPoses) fillBones(st, m, st.lastPoses);
    const raw = st.rt.update(dt * cfg.speed, q);
    if (!raw) return poses;

    const anim = {};
    for (const k in raw) {
      if (ASSEMBLY_RE.test(k)) continue;
      const bn = m.mapBone(k), o = raw[k];
      anim[bn] = o;
      // Bedrock 里一个骨若含多个带 rotation 的 cube，geometry.js 会拆成
      // Name#0、Name#1 … 子部件，父名 Name 本身变成无盒（被 compactParts 丢掉）。
      // 动画层仍然按 Name 驱动，所以把结果扇出到每个真实存在的子部件，
      // 否则 parallel5 对 Expression_N / Mouth 的位移与 scale 全部落空。
      for (const pn of m.partNames) {
        if (pn !== bn && pn.indexOf(bn + '#') === 0) anim[pn] = o;
      }
    }

    // C3：渲染前把本帧信息交给外部监听者
    emit('beforeRender', { entity: e, poses: poses, model: m.name, q: q });

    // 官方 AnimationProcessor 是「绝对值写入」（已含模型初始旋转），不是相对
    // vanilla 增量。override 已 strip 掉 vanilla，poses 里只剩 bind 静态旋转，
    // 累加动画绝对值即 bind + 官方最终姿态；add 模式保留 vanilla 供兼容逃生。
    st.rt.apply(poses, anim);
    // 表情叠层最后裁定：整组隐藏 + 只解隐当前 show 组（含后代）
    applyExpr(m, poses, q);
    applyDefaultHidden(m, poses);
    st.lastPoses = poses;
    return poses;
  }

  /* ---------------------------- 接管 ---------------------------- */
  const undo = [];
  function wrap(obj, key, fn) {
    if (!obj || typeof obj[key] !== 'function') return;
    const old = obj[key];
    obj[key] = function () { return fn.call(this, old, arguments); };
    undo.push(() => { obj[key] = old; });
  }

  const usable = () => !!(cfg.active && cfg.model && models[cfg.model]);
  const CLS = api.classes || {};

  // 官方 renderCustomText：每行 10px，交替底色 0xc0505050 / 0xc0506050，
  // 名字画在 x=5，结果画在 screenWidth/2，白色。
  function drawDebugOverlay(ui) {
    if (!cfg.debugWatch) return;
    const g = getGame();
    const p = g && g.player;
    const rows = p ? (root.__ysm_lite.debugLines(p) || []) : [];
    if (!rows.length) return;
    const c = ui.ctx, W = ui.w;
    if (typeof Font === 'undefined' || !Font.draw) return;
    let y = 5;
    for (const [name, result] of rows) {
      const alt = ((y - 5) % 20) === 0;
      c.fillStyle = alt ? 'rgba(80,80,80,0.75)' : 'rgba(80,96,80,0.75)';
      c.fillRect(2, y - 1, W - 4, 10);
      Font.draw(c, String(name), 5, y, '#FFFFFF', false);
      Font.draw(c, String(result), Math.floor(W / 2), y, '#FFFFFF', false);
      y += 10;
      if (y > ui.h - 12) break;
    }
  }

  /* ── 生物模型（官方 LivingRendererMixin 的等价）──────────────────────
   * 官方能让任何生物套模型（僵尸、村民、马…）。引擎这边：
   *   - 玩家走 Renderer.prototype.drawModel（模型名替换）
   *   - 生物走 Game.prototype.drawVMob → e.drawVM → EM 系统
   * 两条路完全不同，所以这里单独 wrap drawVMob：
   *   当 cfg.mobModel 开启且该生物在 cfg.mobTypes 里时，
   *   用它自己的位置/朝向，画 YSM 当前模型。
   *
   * 说明：生物没有骨骼动画绑定（它们不是玩家，没有 limbSwing 那套），
   * 所以这里画的是「静态姿态 + 轻微摆动」，不接 YSM 的 walk/idle 状态机。
   * 这样至少外观是对的，动画留空 —— 总比原版方块好看。
   */
  const MOB_ORIG = '__ysmOrigDrawVMob';

  function installMobModel() {
    // M4 / angDelta 是引擎的顶层 const，模组在 (0,eval) 全局作用域里能读到；
    // 拿不到就说明环境不对，直接跳过（不要让它把启动带崩）。
    const M4 = (typeof window !== 'undefined' && window.M4) ||
      (function () { try { return eval('typeof M4 !== "undefined" ? M4 : null'); } catch (e) { return null; } })();
    const angDelta = (function () { try { return eval('typeof angDelta !== "undefined" ? angDelta : null'); } catch (e) { return null; } })();
    if (!M4) { console.warn('[ysm] 拿不到 M4，生物模型跳过'); return; }
    const G = CLS.Game;
    if (!G || !G.prototype || !G.prototype.drawVMob) { console.warn('[ysm] 拿不到 drawVMob，生物模型跳过'); return; }
    const proto = G.prototype;
    if (proto[MOB_ORIG]) return;
    proto[MOB_ORIG] = proto.drawVMob;

    proto.drawVMob = function (e, ip, a, env, l) {
      // 不满足条件就原样交给引擎
      const on = cfg.mobModel && cur();
      if (!on || !e || e === this.player) return proto[MOB_ORIG].call(this, e, ip, a, env, l);

      // 类型过滤：cfg.mobTypes 为空 = 全部
      const list = cfg.mobTypes || [];
      if (list.length && list.indexOf(e.type) < 0) {
        return proto[MOB_ORIG].call(this, e, ip, a, env, l);
      }
      try {
        const r = this.renderer;
        const m = M4.create();
        M4.translate(m, ip[0], ip[1], ip[2]);
        let by = e.bodyYaw;
        if (e.prevBodyYaw !== undefined) by = e.prevBodyYaw + angDelta(e.bodyYaw, e.prevBodyYaw) * a;
        M4.rotY(m, by);
        if (e.deathTime > 0) M4.rotZ(m, Math.min(1, Math.sqrt((e.deathTime + a) / 20)) * Math.PI / 2);
        // 生物普遍比玩家小/大，用它的碰撞箱高度对齐到模型的 1.8 格基准
        const sc = Math.max(0.35, Math.min(2.5, (e.h || 1.8) / 1.8));
        M4.scale(m, sc, sc, sc);
        const lt = [l[0], l[1]];
        if (e.fire > 0) lt[1] = 1;
        const overlay = e.hurtTime > 0 ? [1, 0, 0, 0.4] : null;
        // 静态姿态：所有骨骼回零，再给一点呼吸/走路摆动
        const poses = {};
        const md = cur();
        if (md && md.parts) {
          const sw = (e.limbSwing || 0) * 0.6;
          for (const p2 of md.parts) {
            const nm = p2.name;
            if (!nm) continue;
            if (/^(rleg|lleg|RightLeg|LeftLeg|rarm|larm|RightArm|LeftArm)$/i.test(nm)) {
              poses[nm] = { rx: Math.sin(sw) * 0.5 };
            }
          }
        }
        r.drawModel(MODEL, TEX, m, poses, lt, env, { overlay });
        return;
      } catch (err) {
        console.warn('[ysm] 生物模型绘制失败，回退原版', err);
        return proto[MOB_ORIG].call(this, e, ip, a, env, l);
      }
    };
    api.log('[ysm] 生物模型支持已启用');
  }

  /* ── 碰撞箱适配 ──────────────────────────────────────────────────────
   * 官方 LivingEntityMixin / EntityMixin 会改实体尺寸来适配高模型
   * （酒狐 3.0 格、18_wedding 3.79 格）。引擎默认玩家是 1.8 格，
   * 高模型会明显穿进天花板/方块里，矮模型（2_steve 2.04）又留空。
   *
   * 做法：把模型的「有效高度」换算成碰撞箱高度，写回 player.h。
   *   - 只在玩家身上动（不动其他实体，避免影响 AI/刷怪）
   *   - 姿态变化（蹲/游/滑铲）时引擎会自己改 h，所以这里只在站姿生效
   *   - 上限 3.2 格：再高就该蹲着走了，不能让人卡在 1 格洞里出不来
   */
  const COLLIDE_KEY = '__ysmOrigH';
  let collideScale = 0;          // 默认 0 = 完全不碰碰撞箱（用户要求）；1 = 按模型高度缩放

  /** 模型的有效高度（格），取 90 分位避开呆毛/婚纱这种极端装饰 */
  function modelHeight(m) {
    if (!m || !m.parts || !m.parts.length) return 0;
    const tops = [];
    for (const p of m.parts) {
      if (!p.boxes || !p.boxes.length) continue;
      if (m.defaultHidden && m.defaultHidden[p.name]) continue;
      for (const b of p.boxes) {
        // box: [x,y,z,w,h,d]（1/16 格，y 是中心）
        const top = (p.pivot[1] + b[1] + b[4] / 2) / 16;
        if (isFinite(top)) tops.push(top);
      }
    }
    if (!tops.length) return 0;
    tops.sort((a, b) => a - b);
    // 用 85 分位而不是最大：婚纱、魔法帽这类极端装饰会把最大高度拉到 10 格以上，
    // 用它算碰撞箱会让人卡在方块里。样本少时退化成中位数更稳。
    const n = tops.length;
    if (n < 8) return tops[Math.floor(n * 0.5)];
    return tops[Math.floor(n * 0.85)];
  }

  function installCollision() {
    const E = CLS.Entity;
    if (!E || !E.prototype || !E.prototype.box) { console.warn('[ysm] 拿不到 Entity，碰撞箱适配跳过'); return; }
    const proto = E.prototype;
    if (proto[COLLIDE_KEY]) return;
    /* 默认不改碰撞箱（用户要求）：直接不挂 hook。
     * 之前无条件包了 Entity.prototype.box，即使 collideScale=0 也每帧多一次调用，
     * 而且 h 一旦被改过就再也回不去，玩家会觉得「人卡在方块里 / 挤不过门」。
     * 只有用户在配置里明确打开（collideAdapt=true）才挂钩。 */
    if (collideScale !== 1) { api.log('[ysm] 碰撞箱适配未启用（默认保持原版碰撞）'); return; }
    proto[COLLIDE_KEY] = true;

    // 记住引擎给的原始高度，避免我们反复叠加
    const origBox = proto.box;
    proto.box = function () {
      try {
        const g = this.game;
        if (g && this === g.player && collideScale > 0) {
          const m = cur();
          if (m) {
            const hh = modelHeight(m);
            if (hh > 0.5) {
              // 按比例缩放，但不小于 1.2、不大于 3.2
              const target = Math.max(1.2, Math.min(3.2, hh * collideScale));
              // 只改站姿；蹲/游由引擎自己控制（它会先调 fits() 检查能否起身）
              if (this.h > 1.7) this.h = target;
            }
          }
        }
      } catch (e) { }
      return origBox.call(this);
    };
    api.log('[ysm] 碰撞箱适配已启用');
  }

  function install() {
    try { installCollision(); } catch (e) { console.error('[ysm] 碰撞箱 hook 失败', e); }
    try { installMobModel(); } catch (e) { console.error('[ysm] 生物模型 hook 失败', e); }
    // Skins 是顶层 const（js/skins.js:9），不挂 window。
    // 模组脚本由 runMod 用 (0,eval) 在全局作用域执行，作用域链末端就是脚本全局词法环境，
    // 所以 typeof Skins 能直接探到它（不会抛 ReferenceError）。
    const S = (typeof Skins !== 'undefined') ? Skins : null;

    if (S) {
      wrap(S, 'modelOf', function (old, args) {
        // C1：per-entity 禁用 → 该实体退回 vanilla 外观（官方 DisableSelfModel 的等价）
        const ent = args && args[1];
        if (ent && !infoOf(ent).enabled) return old.apply(this, args);
        if (usable()) {
          /* 返回「带模型名」的别名，而不是恒定的 'ysm:player'。
           * playerPreview 的缓存 key = gear + Skins.texOf() + Skins.modelOf()，
           * 如果这里恒定返回 'ysm:player'，换模型时 key 不变，
           * playerPreview 直接把上一张画布返回 → 预览永远是旧模型/空白
           * （用户实测：换到高塔恶魂后预览一片黑，重载才恢复）。
           * publish() 已给每个模型注册了 'ysm:<name>' 别名，指到同一份 parts。 */
          return 'ysm:' + cfg.model;
        }
        return old.apply(this, args);
      });
      wrap(S, 'texOf', function (old, args) {
        const ent = args && args[1];
        if (ent && !infoOf(ent).enabled) return old.apply(this, args);
        /* 同 modelOf：返回随模型变化的贴图别名。
         * doLoadTex / publish 已经给每个模型注册了 r.entityTex['ysm:<name>']。 */
        if (usable()) return 'ysm:' + cfg.model;
        return old.apply(this, args);
      });
      wrap(S, 'armOf', function (old, args) {
        const m = cfg.active && cur();
        if (m && m.hasArm && m.armParts && (args[1] ? (m.hasArmL && m.armLeftParts) : true))
          return m.modelName + (args[1] && m.hasArmL && m.armLeftParts ? ':arm_left' : ':arm');
        return old.apply(this, args);
      });
      skinOk = true;
    }

    const GP = CLS.Game && CLS.Game.prototype;
    if (GP) {
      wrap(GP, 'playerPose', function (old, args) {
        const P = old.apply(this, args);
        try { applyAnim(this, this.player, P, args[0]); } catch (err) { console.error('[ysm] pose', err); }
        return P;
      });
    }

    // 官方 DebugAnimationScreen.getGuiOverlay()：Alt+B 打开后 HUD 左上角逐行显示
    // 「名字 / 结果」。挂在 UI.prototype.draw 的末尾（HUD 与界面都画完之后），
    // 只 patch draw 而不改引擎文件。
    const UIP = CLS.UI && CLS.UI.prototype;
    if (UIP) {
      wrap(UIP, 'draw', function (old, args) {
        const r = old.apply(this, args);
        try { drawDebugOverlay(this); } catch (err) { console.error('[ysm] debug hud', err); }
        return r;
      });
    }

    const NP = CLS.NetPlayer && CLS.NetPlayer.prototype;
    if (NP) {
      wrap(NP, 'pose', function (old, args) {
        const P = old.apply(this, args);
        try { applyAnim(this.game, this, P, args[0]); } catch (err) { console.error('[ysm] netpose', err); }
        return P;
      });
    }

    // A7：单机三叉戟 / 船 / 矿车换用官方几何 + 贴图。
    // Renderer 是顶层 class（不在 api.classes 里），按全局词法名取；
    // 拦截按「被引擎使用的原模型名」替换，避开 initEquipModels 的覆盖。
    const RP = (typeof Renderer !== 'undefined') ? Renderer.prototype
      : (CLS.Renderer && CLS.Renderer.prototype);
    if (RP) {
      wrap(RP, 'drawModel', function (old, args) {
        if (!cfg.active) return old.apply(this, args);
        // ⑦ 物品栏 3D 预览（js/main.js:184 playerPreview 传 {inv:true}）完全
        // 不走 playerPose，applyAnim/markZx 从不执行 → 静态 bind 旋转丢失、
        // pose.zx 缺失、Mask/表情等默认隐藏骨冒出。这里补同一套姿态注入。
        const opts = args[6];
        if (opts && opts.inv && isPlayerModel(args[0])) {
          const poses = args[3] || (args[3] = {});
          const mm = cur();
          if (mm) {
            markZx(mm, poses);
            const g = getGame();
            const q = (g && g.player) ? buildQuery(g, g.player) : {};
            applyExpr(mm, poses, q);
            applyDefaultHidden(mm, poses);
            // 缩小到引擎正交框里：playerPreview 的框 y=[-0.05,1.95]（高 2 格）是按
            // vanilla 玩家定的，官方模型普遍更高（酒狐 3.0 格）会顶天立地。矩阵是池化的
            // 同一个对象，Capes/drawArmor/drawWings 复用 → 一起缩，比例保持一致。
            // 只动 YSM 当前模型 + 预览这一次调用，vanilla 皮肤零影响。
            const mtx = args[2];
            const sc = cfg.previewScale != null ? cfg.previewScale : (mm.previewScale || 1);
            if (mtx && sc > 0 && sc < 1) {
              mtx[0] *= sc; mtx[1] *= sc; mtx[2] *= sc;
              mtx[4] *= sc; mtx[5] *= sc; mtx[6] *= sc;
              mtx[8] *= sc; mtx[9] *= sc; mtx[10] *= sc;
              // 缩小后脚仍贴在框底，抬到正交框中心（m[12..14] 是世界平移列）
              if (mm.previewDy) mtx[13] += mm.previewDy;
            }
          }
        }
        // ⑤ 第一人称手臂：官方 fp_arm 用 scale 在「人形手 / 狐形手」之间二选一，
        // 引擎 drawHand 传 poses=null → 两套手同时画出来。这里补上显隐。
        // 引擎 drawHand 传的 poses 是 null（`r.drawModel(armOf, texOf, m, null, lt, env2, {vp: proj})`），
        // 所以判据用 args[3] 为 null/undefined，不能看 opts（opts 恒为 {vp}）。
        const isFpArm = args[0] === MODEL + ':arm' || args[0] === MODEL + ':arm_left'
          || args[0] === 'ysm:' + cfg.model + ':arm' || args[0] === 'ysm:' + cfg.model + ':arm_left';
        if (isFpArm && (args[3] === null || args[3] === undefined)) {
          const mm = cur();
          if (mm && mm.fpClips) {
            const poses = (args[3] = {});
            fpPoses(mm, poses, /:arm_left$/.test(args[0]) ? mm.armLeftParts : mm.armParts);
          }
        }
        const a = A7_MAP[args[0]];
        if (!a || !A7_MODEL[a.id] || !a7ready[a.id] || !a7ready[a.id].model) return old.apply(this, args);
        const aa = Array.prototype.slice.call(args);
        aa[0] = A7_MODEL[a.id];
        if (a7ready[a.id].tex) aa[1] = A7_TEX[a.id];  // 没注册成功就继续用原贴图
        return old.apply(this, aa);
      });
    }

    installPauseButtons();
    installKeyHooks();
  }
  let skinOk = false;

  /* ------------------------- 暂停菜单 / 按键 -------------------------
   * 官方用 PauseScreenMixin 在 init() TAIL 注入三个按钮（Android 才有）：
   *   皮肤界面 138x30 @ (w/2-69, h-35)、🔧 50x30 @ (w/2-120, h-35)、😄 50x30 @ (w/2+69, h-35)
   * 本引擎的 PauseScreen（js/screens.js:631）在 layout() 里建 widgets，
   * 所以包一层 layout，在它跑完之后追加。按钮位置按官方比例换算到引擎坐标。
   * ---------------------------------------------------------------- */
  function installPauseButtons() {
    /* PauseScreen 不在 api.classes 里（引擎只暴露了 Game/World/UI 等 12 个），
     * 它由 Mods.exposeAll() 挂到 window 上。所以要从 window 取，
     * 直接写 `typeof PauseScreen` 在模组作用域里拿不到（之前就是这个原因，
     * 整个 installPauseButtons 静默 return，暂停菜单永远没有按钮）。 */
    const PSC = (CLS.PauseScreen) ||
      (typeof window !== 'undefined' && window.PauseScreen) ||
      (typeof PauseScreen !== 'undefined' ? PauseScreen : null);
    const PS = PSC && PSC.prototype;
    if (!PS) { console.warn('[ysm] 找不到 PauseScreen，暂停菜单按钮未安装'); return; }
    if (PS.__ysmPause) return;
    api.log('[ysm] 暂停菜单按钮已安装');
    PS.__ysmPause = true;
    wrap(PS, 'layout', function (old, args) {
      old.apply(this, args);
      try {
        const g = this.game || getGame();
        const u = g && g.ui;
        if (!u) return;
        /* 固定在屏幕底部（用户要的是最早那种「贴在下方」的布局）。
         * 之前为了躲「保存并退出」做了一套菜单高度探测 + 上下避让，
         * 结果在某些分辨率下算出的位置落到菜单里或屏幕外，按钮整个看不见。 */
        const bh = 22;
        const by = Math.max(0, u.h - bh - 6);
        // 尺寸也收小：原来 138x30 / 50x30 比引擎自己的暂停按钮（204x20）还高，视觉上很挤。
        const w1 = 104, w2 = 40;
        const button = (label, x, w, tip, onClick) => ({ x, y: by, w, h: bh, label, tip, onClick });
        // 一排三个，总宽 104+8+40+8+40 = 200，与暂停菜单同宽居中
        const totalW = w1 + w2 * 2 + 16;
        const bx0 = Math.round(u.w / 2 - totalW / 2);
        this.widgets.push(button('皮肤界面', bx0, w1,
          ['打开 YSM 模型选择界面（Y 键）'],
          () => { Sound.init(); Sound.click(); const s = openSkinScreen(g); if (s) u.open(s); }));
        this.widgets.push(button('🔧', bx0 + w1 + 8, w2,
          ['额外玩家渲染配置（F 键）'],
          () => { Sound.init(); Sound.click(); if (screensReady()) u.open(new ScreensAPI.ExtraPlayerScreen(g, this)); }));
        this.widgets.push(button('😄', bx0 + w1 + 8 + w2 + 8, w2,
          ['动画轮盘 / 按键绑定（Z 键）'],
          () => { Sound.init(); Sound.click(); if (screensReady()) u.open(new ScreensAPI.KeybindsScreen(g, this)); }));
      } catch (e) { console.error('[ysm] 暂停菜单按钮', e); }
    });
  }

  // 官方按键（B 调试 / Y 模型界面 / Z 轮盘 / F 额外渲染 / 0..3 额外动画）。
  // 引擎的按键绑定表（js/controls.js）是固定的，模组不往里塞，直接挂 keydown 自己处理：
  // 只在游戏里、没有别的界面打开时响应，且不抢输入框的键。
  // 官方默认键位（client/input/*Key.java）：
  //   Alt+Y 玩家模型 / Alt+B 动画调试 / Alt+P 额外渲染配置 / Z 轮盘 / Alt+L 锁定轮盘
  //   extra0..7 默认 GLFW_KEY_UNKNOWN（未绑定），由玩家自己设
  const DEFAULT_KEYS = { openModel: 'Alt+KeyY', openDebug: 'Alt+KeyB', openExtra: 'Alt+KeyP',
    roulette: 'KeyZ', lockRoulette: 'Alt+KeyL' };
  for (let i = 0; i < 8; i++) DEFAULT_KEYS['extra' + i] = '';
  /** 'Alt+KeyY' → { alt:true, code:'KeyY' }；空串表示未绑定。 */
  function parseKey(str) {
    const parts = String(str || '').split('+').filter(Boolean);
    const out = { alt: false, code: '' };
    for (const p of parts) {
      const q = p.toLowerCase();
      if (q === 'alt') out.alt = true;
      else out.code = p;
    }
    return out;
  }
  function ysmKey(name) {
    const k = cfg.keys && cfg.keys[name];
    return k !== undefined ? k : DEFAULT_KEYS[name];
  }
  function onYsmKey(e) {
    const g = getGame();
    if (!g || !g.ui) return;
    if (document.activeElement === g.ui.input) return;
    if (e.ctrlKey || e.metaKey) return;   // Alt 是官方默认修饰键，不能整块挡掉
    const ui = g.ui;
    // 有界面打开时：只让「打开模型界面」在暂停菜单里生效，其它键交给界面自己
    const inMenu = !!ui.screen;
    let hit = null;
    for (const name of Object.keys(DEFAULT_KEYS)) {
      const k = parseKey(ysmKey(name));
      if (k.code && k.code === e.code && k.alt === !!e.altKey) { hit = name; break; }
    }
    if (!hit) return;
    if (!cfg.active) return;
    if (inMenu && !(hit === 'openModel' && ui.screen && ui.screen instanceof (CLS.PauseScreen || Object))) return;
    if (g.state !== 'play' && g.state !== 'edit') return;
    if (!screensReady()) return;
    const S = ScreensAPI;
    Sound.init(); Sound.click();
    if (hit === 'openModel') { const s = openSkinScreen(g); if (s) ui.open(s); }
    else if (hit === 'openExtra') ui.open(new S.ExtraPlayerScreen(g, ui.screen || null));
    else if (hit === 'roulette') ui.open(new S.AnimationRouletteScreen(g, ui.screen || null));
    else if (hit === 'lockRoulette') {
      cfg.rouletteLock = !cfg.rouletteLock; saveCfg();
      ui.message('YSM Lite：轮盘' + (cfg.rouletteLock ? '锁定' : '解锁'), '#AAAAAA');
    }
    else if (hit === 'openDebug') {
      // 官方 Alt+B：动画调试模式（HUD 覆盖层），不是键位页
      cfg.debugWatch = !cfg.debugWatch; saveCfg();
      if (ui && ui.message) ui.message(cfg.debugWatch ? '§6§l[§aYSM§6§l] §r动画调试模式启用' : '§6§l[§aYSM§6§l] §r动画调试模式关闭');
      else safeChat(cfg.debugWatch ? '动画调试模式启用' : '动画调试模式关闭', '#AAAAAA');
    }
    else {
      // 额外动画 0..3：播一次当前模型里对应的 extra swing（没有就提示）
      const idx = +hit.slice(5);

      const m = cur();
      const name = m && (m.clips['extra' + idx] ? 'extra' + idx : null);
      if (name) {
        playCmd = { name, fade: 0.14, speed: cfg.speed }; playSeq++;
        // 官方 gui.yes_steve_model.config.print_animation_roulette_msg
        if (cfg.rouletteMsg) ui.message('YSM Lite：播放轮盘动画 ' + idx, '#AAAAAA');
      }
      else ui.message('YSM Lite：当前模型没有额外动画 ' + (idx + 1), '#FFAA00');
    }
    e.preventDefault();
    e.stopPropagation();
  }
  function installKeyHooks() {
    if (installKeyHooks.done) return;
    installKeyHooks.done = true;
    window.addEventListener('keydown', onYsmKey, true);
    undo.push(() => { window.removeEventListener('keydown', onYsmKey, true); installKeyHooks.done = false; });
  }

  /* ---------------------------- 命令 ----------------------------
   * 两条入口：
   *   简写   /ysm use <名字> / skin / exp <0..7> / play <动画> / state <名字> …
   *   官方式 /ysm model set <名字> [贴图] / model reload / model errors /
   *          play <动画> / molang execute <表达式> / ping
   * 真实引擎回调是 {game,args,raw,player}；离线测试桩直接传数组。
   * ---------------------------------------------------------------- */
  function cmd(x) {
    const a = Array.isArray(x) ? x : ((x && x.args) || []);
    const raw = (!Array.isArray(x) && x && x.raw) || '/' + a.join(' ');
    let sub = String(a[0] || '').toLowerCase();
    // 官方二级命令：model xxx → xxx
    if (sub === 'model') { a.shift(); sub = String(a[0] || '').toLowerCase(); }
    if (sub === 'molang' && String(a[1] || '').toLowerCase() === 'execute') a.splice(1, 1);

    const say = (t, c) => safeChat(t, c || '#AAAAAA');
    const curM = () => cur();
    const help = () => {
      say(MOD_TITLE, '#FFD700');
      say('YSM Lite 命令（简写 / 官方式都收）', '#FFD700');
      say('  reload | model reload   重新扫描模型目录', '#DDDDDD');
      say('  list | model errors     列出模型 / 状态', '#DDDDDD');
      say('  use <名字> | model set <名字> [贴图]', '#DDDDDD');
      say('  skin | model set … 贴图变体', '#DDDDDD');
      say('  play <动画> | state <状态> | stop', '#DDDDDD');
      say('  exp <0..7> 切换表情（0=默认微笑）', '#DDDDDD');
      say('  preview [auto|off|0.3..1.5]  物品栏 3D 预览大小', '#DDDDDD');
      say('  molang execute <表达式> | ping | help', '#DDDDDD');
      say('  on | off | others', '#DDDDDD');
      say('  lib [add|del] <路径> | libs   外部原版模型库（不用复制进模组）', '#DDDDDD');
      say('  mob [on|off|all|add|del|clear]  生物也套模型', '#DDDDDD');
      say('    /ysm mob add zombie   → 只给僵尸套（可加多个）', '#888888');
      say('    /ysm mob all          → 所有生物都套', '#888888');
      say('  默认挂 FCL/WebCatX 的 config/yes_steve_model/custom/ 与 YSM模型/', '#888888');
      say('  支持文件夹包(ysm.json 或 main.json) / .ysm / .zip / .7z，选中才解压转换', '#888888');
      say('  模型放 models/<名字>/：ysm.json=原始包(运行时导入)，model.geo.json=已转换', '#888888');
    };

    if (sub === 'info' || sub === 'version') {
      say(MOD_TITLE, '#FFD700');
      say('  模型 ' + (cfg.model || '(未选)') + '  变体 ' + (cfg.skin || '默认') +
        '  模式 ' + cfg.mode + '  速度 ' + cfg.speed, '#DDDDDD');
      const libN = Object.keys(libDirs).length + Object.keys(libZips).length;
      say('  已注册 ' + modelOrder.length + ' 个模型 · 外部库 ' + libN + ' 个包', '#DDDDDD');
      say('  官方参考：YesSteveModel dev/1.20（LingYin 的轻量 JS 单机版）', '#888888');
      return;
    }
    if (sub === 'reload') {
      say('YSM Lite：重新扫描…', '#FFAA00');
      // 热重载：清掉运行时转换缓存、解压缓存与错误表，当前模型重新解析（原始包改动立即生效）
      rawCache = {}; loadErrors = {}; zipRootCache = {}; states = new WeakMap();
      const old = cfg.model;
      delete models[old]; delete loading[old];
      scanModels().then(async (dirs) => {
        modelOrder = dirs;
        if (!cfg.model || !modelOrder.includes(cfg.model)) cfg.model = modelOrder[0] || '';
        try { if (cfg.model) { await ensureModel(cfg.model); activate(cur()); } } catch (e) { }
        say('YSM Lite：发现 ' + dirs.length + ' 个模型（原始包 ' +
          dirs.filter((n) => sourceType[n] === 'raw').length + ' 个），当前 ' + (cfg.model || '（无）'), '#55FF55');
      });
      return;
    }
    if (sub === 'libs' || sub === 'lib') {
      const op = String(a[1] || '').toLowerCase();
      const val = a.slice(2).join(' ').trim();
      const ls = libs();
      const libAll = () => Object.keys(libDirs).length + Object.keys(libZips).length;
      const libIn = (rootAbs) => Object.values(libDirs).filter((d) => d.indexOf(rootAbs) === 0).length +
        Object.values(libZips).filter((d) => d.indexOf(rootAbs) === 0).length;
      const refresh = (msg, color) => {
        say(msg, color || '#55FF55');
        // 立即重扫，让新挂载的库这局就能用（只列目录名，不读包内容）
        rawCache = {}; loadErrors = {}; zipRootCache = {};
        scanModels().then((d) => {
          modelOrder = d;
          if (!cfg.model || !modelOrder.includes(cfg.model)) cfg.model = modelOrder[0] || '';
          say('YSM Lite：现在共 ' + d.length + ' 个模型（外部库 ' + libAll() + ' 个）', '#888888');
        });
      };
      if (op === 'add' || op === '挂载') {
        if (!val) { say('用法：/ysm lib add <绝对路径>', '#FF5555'); return; }
        if (ls.indexOf(val) < 0) { ls.push(val); cfg.libs = ls; saveCfg(); }
        refresh('已挂载模型库：' + val);
        return;
      }
      if (op === 'del' || op === 'remove' || op === '卸载') {
        const i = val ? ls.indexOf(val) : ls.length - 1;
        if (i < 0) { say('没有挂载这个库：' + (val || '（空）'), '#FF5555'); return; }
        ls.splice(i, 1); cfg.libs = ls; saveCfg();
        refresh('已卸载模型库：' + (val || '最后一个'));
        return;
      }
      if (!op || op === 'list') {
        say('YSM Lite 外部模型库（' + ls.length + ' 个）', '#FFD700');
        if (!ls.length) say('  没挂载。/ysm lib add <路径> 挂载任意数量的原版 YSM 包', '#888888');
        for (let i = 0; i < ls.length; i++) say('  [' + i + '] ' + ls[i] + ' → ' + libIn(ls[i]) + ' 个包', '#DDDDDD');
        say('  合计 ' + libAll() + ' 个包（文件夹 ' + Object.keys(libDirs).length +
          ' / .ysm·.zip·.7z ' + Object.keys(libZips).length + '；选中时才转换，不卡启动）', '#888888');
        say('  /ysm lib del <路径> 卸载；/ysm reload 重新扫描', '#888888');
        return;
      }
      say('用法：/ysm libs | /ysm lib add <路径> | /ysm lib del <路径>', '#FF5555');
      return;
    }
    if (sub === 'errors') {
      const ks = Object.keys(loadErrors);
      say('YSM Lite 加载错误：' + (ks.length ? ks.length + ' 项' : '无'), ks.length ? '#FF5555' : '#55FF55');
      for (const k of ks) say('  ' + k + '：' + loadErrors[k], '#FF8888');
      const raws = modelOrder.filter((n) => sourceType[n] === 'raw');
      say('来源：原始包 ' + raws.length + ' 个 / 已转换 ' + (modelOrder.length - raws.length) + ' 个', '#888888');
      return;
    }
    if (sub === 'list') {
      const raws = modelOrder.filter((n) => sourceType[n] === 'raw');
      say('YSM Lite：' + modelOrder.length + ' 个模型（原始包 ' + raws.length +
        ' / 已转换 ' + (modelOrder.length - raws.length) + '；已加载：' + Object.keys(models).join('、') + '）');
      say('当前 ' + (cfg.model || '（无）') + '｜' + (sourceType[cfg.model] === 'raw' ? '运行时导入' : '已转换') +
        '｜' + (cfg.active ? '已开启' : '已关闭') +
        '｜其他玩家' + (cfg.others ? '替换' : '不替换') + '｜' + (cfg.mode === 'add' ? '叠加' : '覆盖') +
        '｜表情 ' + (cfg.exp | 0));
      say('动画 clip：' + Object.keys(curM() ? curM().clips : {}).join(' '), '#888888');
      say('/ysm errors 看加载失败原因；/ysm use <名字> 切换', '#888888');
      return;
    }
    if (sub === 'use' || sub === 'set') {
      const n = a[1], tex = a[2];
      if (!n || !modelOrder.includes(n)) { say('没有这个模型：' + (n || '（空）'), '#FF5555'); return; }
      selectModel(n).then((ok) => {
        if (!ok) return;
        if (tex) setSkin(String(tex).indexOf('__') >= 0 || /\.png$/i.test(tex) ? tex : n + '__' + tex + '.png');
        say('YSM Lite：换成 ' + n + (tex ? ' / ' + tex : ''), '#55FF55');
      });
      return;
    }
    if (sub === 'skin') {
      const v = nextSkin();
      if (v) say('YSM Lite：贴图 → ' + v.label, '#55FF55');
      else say('这个模型没有多套贴图');
      return;
    }
    if (sub === 'exp') {
      const n = parseInt(a[1], 10);
      if (isNaN(n) || n < 0 || n > 7) { say('表情编号要 0..7（0=默认微笑）', '#FF5555'); return; }
      cfg.exp = n; saveCfg(); states = new WeakMap();
      say('YSM Lite：表情 → ' + n + (n === 0 ? '（默认微笑）' : '（Expression_' + n + '）'), '#55FF55');
      return;
    }
    if (sub === 'preview') {
      // 物品栏 3D 预览的缩放：不填 = 按模型自动，0 = 关掉缩放，其余 0.3..1.5
      const raw = a[1];
      if (raw === undefined) {
        const m = cur();
        const auto = (m && m.previewScale) || 1;
        say('YSM Lite：预览缩放 = ' + (cfg.previewScale == null ? '自动 ' + auto.toFixed(2) : cfg.previewScale.toFixed(2)) +
          '（/ysm preview auto|off|<0.3..1.5>）', '#AAAAAA');
        return;
      }
      if (raw === 'auto') { cfg.previewScale = null; saveCfg(); say('YSM Lite：预览缩放 → 自动', '#55FF55'); return; }
      if (raw === 'off') { cfg.previewScale = 1; saveCfg(); say('YSM Lite：预览缩放已关闭', '#55FF55'); return; }
      const v = parseFloat(raw);
      if (isNaN(v) || v < 0.3 || v > 1.5) { say('缩放要 0.3..1.5（或 auto / off）', '#FF5555'); return; }
      cfg.previewScale = v; saveCfg();
      say('YSM Lite：预览缩放 → ' + v.toFixed(2), '#55FF55');
      return;
    }
    if (sub === 'play') {
      const n = a[1];
      if (!n) { say('用法：/ysm play <动画名>（/ysm list 可看 clip 列表）', '#FF5555'); return; }
      const m = curM();
      if (!m || !m.clips[n]) { say('没有这个动画 clip：' + n, '#FF5555'); return; }
      playCmd = { name: n, fade: 0.08 }; playSeq++;
      say('YSM Lite：播放 ' + n, '#55FF55');
      return;
    }
    if (sub === 'state') {
      const n = String(a[1] || '').toLowerCase();
      if (!n || n === 'auto' || n === 'stop') { overrideState = ''; states = new WeakMap(); say('YSM Lite：恢复自动状态机', '#55FF55'); return; }
      const m = curM();
      if (!m || !m.clips[n]) { say('没有这个状态 clip：' + n, '#FF5555'); return; }
      overrideState = n; states = new WeakMap();
      say('YSM Lite：强制状态 → ' + n, '#55FF55');
      return;
    }
    if (sub === 'stop') {
      playCmd = null; overrideState = ''; states = new WeakMap();
      say('YSM Lite：停止一次性动画并恢复自动状态', '#55FF55');
      return;
    }
    if (sub === 'molang') {
      const expr = a.slice(1).join(' ') || (raw.indexOf('molang') >= 0 ? raw.slice(raw.indexOf('molang') + 6).trim() : '');
      if (!expr) { say('用法：/ysm molang execute <表达式>', '#FF5555'); return; }
      try {
        const f = window.Molang && window.Molang.compile(expr);
        const g = getGame();
        const q = g && g.player ? buildQuery(g, g.player) : {};
        const ctx = { v: { exp: cfg.exp | 0, foxeye: 0 }, q };
        say('Molang：' + expr + ' = ' + (f ? f(ctx) : '(编译失败)'), f ? '#55FF55' : '#FF5555');
      } catch (e) { say('Molang 出错：' + ((e && e.message) || e), '#FF5555'); }
      return;
    }
    if (sub === 'ping') { say('YSM Lite pong · ' + modelOrder.length + ' 模型 · ' + (cfg.model || '无'), '#55FF55'); return; }
    if (sub === 'off') { cfg.active = false; saveCfg(); say('YSM Lite：已关闭'); return; }
    if (sub === 'on') { cfg.active = true; saveCfg(); say('YSM Lite：已开启', '#55FF55'); return; }
    if (sub === 'others') { cfg.others = !cfg.others; saveCfg(); say('YSM Lite：其他玩家' + (cfg.others ? '也替换' : '不替换'), '#AAAAAA'); return; }
    /* ── 生物模型 ──────────────────────────────────────────────────
     * /ysm mob              查看状态
     * /ysm mob on|off       总开关
     * /ysm mob all          所有生物都套
     * /ysm mob add <类型>    给指定生物套（zombie/villager/pig…）
     * /ysm mob del <类型>
     * /ysm mob clear        清空列表（= 全部） */
    if (sub === 'mob') {
      const op = String(a[1] || '').toLowerCase();
      const list = () => (cfg.mobTypes || (cfg.mobTypes = []));
      if (!op) {
        say('生物模型：' + (cfg.mobModel ? '开' : '关') +
          '｜范围：' + (list().length ? list().join(', ') : '全部生物'), '#55FF55');
        say('  /ysm mob on|off  ／ all  ／ add <类型>  ／ del <类型>  ／ clear', '#888888');
        return;
      }
      if (op === 'on' || op === 'off') {
        cfg.mobModel = (op === 'on'); saveCfg();
        say('生物模型已' + (cfg.mobModel ? '开启' : '关闭'), '#55FF55');
        return;
      }
      if (op === 'all') { cfg.mobTypes = []; cfg.mobModel = true; saveCfg(); say('所有生物都会套模型', '#55FF55'); return; }
      if (op === 'clear') { cfg.mobTypes = []; saveCfg(); say('范围已清空（= 全部生物）', '#55FF55'); return; }
      const t = String(a[2] || '').toLowerCase();
      if (!t) { say('用法：/ysm mob add <类型>，例如 /ysm mob add zombie', '#FFAA00'); return; }
      if (op === 'add') {
        if (list().indexOf(t) < 0) list().push(t);
        cfg.mobModel = true; saveCfg();
        say('已加入：' + t + '｜当前：' + list().join(', '), '#55FF55');
        return;
      }
      if (op === 'del') {
        const i = list().indexOf(t);
        if (i >= 0) list().splice(i, 1);
        saveCfg();
        say('已移除：' + t + '｜当前：' + (list().length ? list().join(', ') : '全部'), '#55FF55');
        return;
      }
      say('未知子命令：' + op, '#FF5555');
      return;
    }
    if (sub === 'auth' || sub === 'export' || sub === 'export-all' || sub === 'gen-preview' || sub === 'disable') {
      say('YSM Lite 是单机轻量版，没有服务端的授权 / 导出 / 权限系统：模型直接放 models/ 目录即可', '#FFAA00');
      return;
    }
    help();
  }

  /* ---------------------------- 设置界面 ---------------------------- */
  // 界面栈照官方 YesSteveModel 的 GUI 源码复刻（坐标/配色都取自 Java 源码），
  // 实现在 lib/screens.js：协议页 / 模型选择器 / 配置页 / 按键绑定 / 额外渲染配置。
  // 这里只负责把模组的内部接口绑给它们。
  let ScreensReady = false;

  // 界面用的 catalog：把运行时转换得到的 meta / metaExtra（tips、authors、
  // license、link、extraAnimations …）合并到 catalog.json 的中文名条目上。
  // 离线包从 extra.json 补挂，见 loadModel；做缓存避免每帧重复合并。
  let _catView = null, _catViewKey = '';
  function mergedCatalog() {
    const key = Object.keys(catalog).length + ':' + Object.keys(models).length;
    if (_catView && _catViewKey === key) return _catView;
    const out = {};
    for (const k in catalog) out[k] = Object.assign({}, catalog[k]);
    for (const k in models) {
      // 只放 {name}，别预先写 label：运行时转换的模型（catalog.json 里没有条目）
      // 的中文名来自 m.meta.label，若这里占了 label 位，下面 base[f]===undefined
      // 的判据会把中文名丢掉，界面就退化成显示目录名。
      const m = models[k], base = out[k] || (out[k] = { name: k });
      if (m.meta) for (const f in m.meta) if (base[f] === undefined) base[f] = m.meta[f];
      if (m.metaExtra) {
        const mx = m.metaExtra;
        if (base.tips === undefined) base.tips = mx.tips;
        if (base.authors === undefined) base.authors = mx.authors;
        if (base.license === undefined) base.license = mx.license;
        if (base.link === undefined) base.link = mx.link;
        if (base.extraAnimations === undefined) base.extraAnimations = mx.extraAnimations;
      }
    }
    _catView = out; _catViewKey = key;
    return out;
  }
  function invalidateCatalog() { _catView = null; _catViewKey = ''; }

  /* ── 下载页的写文件 / 下载后处理（独立函数，uiContext 和 __ysm_lite 共用）──
   * 为什么单独提出来：界面拿到的是 uiContext() 返回的对象，
   * 而 __ysm_lite 是另一个对象。之前只加在后者上，界面里 ctxRef.fsWrite
   * 永远是 undefined → 用户看到「模组没有写文件权限」。 */
  async function writeBytes(rel, bytes) {
    const b64 = bytesToBase64(bytes);
    const ext = extIO();
    /* ⚠ 必须写真正的二进制，不能写 base64 文本：
     * 之前为了绕 NativeGuard 改成 writeText(rel, b64)，结果下载下来的
     * .ysm 文件里存的是 "WVNHUAAA..." 这种 base64 字符串，解码后才是 YSGP ——
     * 于是模组看到的不是有效模型，用户以为「下载了但用不了」。
     * 新版本原生接口已放开，优先走 ext.writeFile(..., 'base64')。 */
    if (ext && ext.writeFile) {
      const r = await ext.writeFile('root', dirAbsOf(rel), b64, 'base64');
      if (r && r.ok === false) {
        if (writeBlocked(r)) throw new Error('模型目录被 NativeGuard 保护，无法写入。请在新版本打开原生接口后重试。');
        throw new Error('写入失败：' + (r.error || ''));
      }
      return rel;
    }
    // 兜底：仍写 base64 文本（旧环境），但至少不假装成功
    const fsApi = api.fs || (api.mod && api.mod.fs);
    if (!fsApi || !fsApi.writeText) throw new Error('模组没有写文件接口');
    const r2 = await fsApi.writeText(rel, b64);
    if (r2 && r2.ok === false) throw new Error('写入失败：' + (r2.error || ''));
    return rel;
  }

  /** 判断一次写入结果是否被 NativeGuard 拦截（当前版本会拦 /sdcard/minecraft/） */
  function writeBlocked(r) {
    return !!(r && (r.blocked === true ||
      (typeof r.error === 'string' && r.error.indexOf('EACCES_PROTECTED') >= 0)));
  }

  async function afterDownload(name, rel) {
    // 登记成本地压缩包，选中时走 unpackZip → importYsgp
    pendingLocalZips[name] = dirAbsOf(rel);
    if (modelOrder.indexOf(name) < 0) modelOrder.push(name);
    sourceType[name] = 'raw';
    invalidateCatalog();
    await selectModel(name);
    return true;
  }

  function uiContext() {
    return {
      MenuScreen: CLS.MenuScreen,
      /* 下载页用（必须放在这里：界面拿到的是本函数返回的对象，
       * 放在 root.__ysm_lite 上界面是拿不到的 → 「模组没有写文件权限」）。 */
      fsWrite: (rel, bytes) => writeBytes(rel, bytes),
      onDownloaded: (name, rel) => afterDownload(name, rel),
      setCollideScale: (v) => { collideScale = v; saveCfg(); },
      onMobModelToggle: (v) => { cfg.mobModel = !!v; saveCfg(); },
      /* 收藏（官方 star）：存在 cfg.stars 里，{ 模型名: 1 } */
      stars: () => (cfg.stars || (cfg.stars = {})),
      toggleStar(id) {
        if (!cfg.stars) cfg.stars = {};
        if (cfg.stars[id]) delete cfg.stars[id]; else cfg.stars[id] = 1;
        saveCfg();
      },
      cfg: () => cfg,
      saveCfg,
      resetCfg() {
        cfg.active = true; cfg.others = true; cfg.mode = 'override'; cfg.speed = 1;
        cfg.previewScale = null;
        cfg.exp = 0; cfg.skin = ''; cfg.hideExtra = false; cfg.debugWatch = false; cfg.extra = null;
        cfg.mobModel = false; cfg.mobTypes = []; cfg.collideScale = 0;
        cfg.disableSelf = false; cfg.disableOther = false; cfg.rouletteMsg = true;
        cfg.disableSelfHands = false; cfg.disablePlayerRender = false;
        cfg.disableProjectile = false; cfg.disableVehicle = false;
        cfg.disableFpAnim = false; cfg.disableLoadState = false; cfg.compatRenderer = false;
        cfg.volume = 100;
        saveCfg();
      },
      catalog: mergedCatalog,
      list: () => modelOrder.slice(),
      isLoading: (id) => !!loading[id],
      selectModel: (id) => selectModel(id),
      modDir: () => api.mod.dir,
      thumb: (id) => thumbOf(id),
      varTex: (file) => varTexOf(file),
      // 按键：存在 cfg.keys，缺省值见 lib/screens.js 的 YSM_KEYS
      // 贴图变体 / 动画清单 / 直接切变体（供 PlayerTextureScreen 用）
      variants: () => {
        const m = cur();
        if (!m) return [];
        if (Array.isArray(m.textures) && m.textures.length) {
          return m.textures.map((t, i) => ({ file: t.file || '', label: t.label || ('贴图 ' + (i + 1)) }));
        }
        return texRels(m.name).map((f, i) => ({ file: f, label: i === 0 ? '默认' : ('变体 ' + (i + 1)) }));
      },
      debugLines() {
        const g = getGame();
        return g && g.player ? root.__ysm_lite.debugLines(g.player) : [];
      },
      setSkin(file) {
        cfg.skin = file || '';
        saveCfg();
        const m = cur();
        if (m) loadModelTex(m);
      },
      clips: () => Object.keys((cur() && cur().clips) || {}).sort(),
      model: () => cur(),
      playClip(name) {
        if (!name) return;
        playCmd = { name, fade: 0.14, speed: cfg.speed };
        playSeq++;
      },
      keys: () => (cfg.keys || (cfg.keys = {})),
      setKey(k, v) {
        if (!cfg.keys) cfg.keys = {};
        if (v === undefined) delete cfg.keys[k];
        else cfg.keys[k] = v;
        saveCfg();
      },
      resetKeys() { cfg.keys = {}; saveCfg(); },
    };
  }

  // 兼容老引擎 / 没有 screens.js 的环境：退化成命令行提示
  let ScreensAPI = null;
  function screensReady() {
    if (ScreensReady) return true;
    const S = root.YSMScreens;
    if (!S || !S.create || !CLS.MenuScreen) return false;
    try { ScreensAPI = S.create(uiContext()); ScreensReady = true; } catch (e) { console.error('[ysm] 界面绑定失败', e); return false; }
    return true;
  }

  // 打开官方那套「YSM 皮肤界面」：没读过协议先弹协议页
  function openSkinScreen(game) {
    if (!screensReady()) { safeChat('YSM Lite：界面模块没装上（缺 lib/screens.js）', '#FF5555'); return null; }
    const S = ScreensAPI, g = game || getGame();
    if (!g) return null;
    // 同上：如果现在有界面开着（比如从暂停菜单按 Alt+Y），关掉时要回到它，
    // 而不是退到空场景。游玩中没界面时 parent 就是 null（正常返回游戏）。
    const parent = g.ui ? (g.ui.screen || null) : null;
    const next = () => new S.ModelScreen(g, parent);
    return cfg.disclaimerRead ? next() : new S.DisclaimerScreen(g, next);
  }

  // ModMenu 齿轮（api.config）打开的就是模型选择器
  //
  // ⚠ 从「模组列表 → 配置」进来时，parent 必须接住**当前那个 Mods 界面**：
  //   引擎 openConfig() 是 `const s = fn(game, m); ui.open(s)`（mods.js:3110），
  //   它不会把 Mods 界面作为 parent 传进来。如果我们把 parent 写成 null，
  //   玩家点「关闭」→ ui.close() → screen=null，就**退回到游戏但 Mods 界面已经没了**，
  //   而 ModelScreen.pauses=true 的语义又让世界在他打开期间是冻结的 ——
  //   表现就是「退出来后卡在一片风景里，HUD 没了、动不了」（用户实测）。
  //   所以这里显式取 ui.screen（此时正是 Mods 界面）当 parent，
  //   关闭时自然回到模组列表，和从暂停菜单进入时一致。
  function makeConfigScreen() {
    if (!screensReady()) return null;
    const S = ScreensAPI;
    return function ysmConfigScreen(g) {
      const parent = g && g.ui ? (g.ui.screen || null) : null;
      const next = () => new S.ModelScreen(g, parent);
      return cfg.disclaimerRead ? next() : new S.DisclaimerScreen(g, next);
    };
  }

  /* ---------------------------- 启动 ---------------------------- */
  let ready = false;

  /** loadWorld / createWorld / 上下文恢复之后：引擎可能重建了 Renderer，
   *  models / entityTex 变空。只重装「当前」这一个模型即可（统一模型名架构），
   *  不再把所有历史模型都注册回去 —— 那正是旧模型被重新引用的根源。 */
  function reinstall() {
    const g = getGame();
    if (!g || !g.renderer) return;
    const m = cur();
    if (!m) return;
    try {
      activate(m);   // 建 MODEL / :arm / :arm_left + 发布别名 + 重新加载贴图
      api.log('worldLoad：重新注册当前模型 ' + m.name);
    } catch (e) { console.error('[ysm] 重装 ' + m.name + ' 失败', e); }
  }

  /* ── 安全提示：启动早期 game.ui 可能还不存在 ────────────────────────────
   * 引擎的 api.chat 是 `game.ui.message(...)`，ClientModLoader.begin() 阶段
   * game.ui / game.renderer 都还没建，直接调会抛 TypeError，而这个异常
   * 发生在 boot().catch 里 → 没人接 → 整个游戏启动崩溃
   * （crash-2026-11-28_10.54.24：Cannot read properties of undefined (reading 'message')）。
   * 所以这里统一走 safeChat：有 UI 才发聊天，否则退回 console。 */
  function safeChat(msg, color) {
    try {
      const g = typeof game !== 'undefined' ? game : null;
      if (g && g.ui && typeof g.ui.message === 'function') { g.ui.message(msg, color || '#FFFFFF'); return; }
    } catch (e) { }
    try { console.log('[ysm] ' + msg); } catch (e) { }
  }

  /* ── 等引擎就绪再开始 ──────────────────────────────────────────────────
   * boot() 里 prepareModels() → activate() → api.model()，而 api.model 用的是
   * game.renderer.models —— 渲染器没建好就是 undefined。
   * 这里轮询到 renderer（以及它的 models 表）存在为止，最多等 20 秒。 */
  function rendererReady() {
    try {
      const g = typeof game !== 'undefined' ? game : null;
      return !!(g && g.renderer && g.renderer.models);
    } catch (e) { return false; }
  }

  function waitForRenderer(timeoutMs) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const tick = () => {
        if (rendererReady()) return resolve(true);
        if (Date.now() - t0 > (timeoutMs || 20000)) return resolve(false);
        setTimeout(tick, 60);
      };
      tick();
    });
  }

  let booting = false, booted = false;

  async function boot() {
    if (booting) return;
    booting = true;
    try {
      // 关键：等到渲染器建好，否则 api.model / registerTile 都会炸
      const ok = await waitForRenderer(20000);
      if (!ok) {
        console.error('[ysm] 等渲染器超时，跳过本次加载');
        safeChat('YSM Lite：渲染器迟迟没就绪，模组未加载', '#FF5555');
        return;
      }
      await prepareModels();
      // 从 cfg 恢复运行时开关（碰撞箱比例）
      // 只有显式设成 1 才改碰撞箱，默认（undefined/0）一律不动
    collideScale = (cfg.collideScale === 1) ? 1 : 0;
      install();
      if (!skinOk) console.error('[ysm] 拿不到 Skins，接线失败');
      ready = true;
      booted = true;
      api.log('就绪：' + (cfg.model || '（无模型）') + '（共发现 ' + modelOrder.length + ' 个模型）');
    } finally {
      booting = false;
    }
  }

  boot().catch((e) => {
    console.error('[ysm] 启动失败', e);
    // 用 safeChat：即使 ui 没建好也不会再抛第二轮异常把游戏带崩
    safeChat('YSM Lite 启动失败：' + ((e && e.message) || e), '#FF5555');
  });

  // 引擎 finish 阶段（ready 事件）再兜一次：万一第一轮因渲染器未就绪失败，
  // 这里重试。booted 之后不重复执行。
  api.on('ready', () => { if (!booted) boot().catch((e) => console.error('[ysm] ready 重试失败', e)); });

  // 存档载入 / 新建世界后补齐（js/mods.js:460 在 Game.prototype.loadWorld 后 emit 'worldLoad'）
  // C4：worldLoad 视作一次新会话开始；卸载/重载视作会话结束。
  api.on('worldLoad', () => {
    try { reinstall(); } catch (e) { console.error('[ysm] worldLoad', e); }
    emit('sessionStart', { model: cfg.model });
  });
  // WebGL 上下文恢复后引擎会重建贴图，这里也补一次自己的
  api.on('ready', () => { try { reinstall(); } catch (e) { } });
  try {
    api.on('unload', () => emit('sessionEnd', { reason: 'unload' }));
    api.on('reloaded', () => emit('sessionEnd', { reason: 'reloaded' }));
  } catch (e) { }

  api.command('ysm', cmd);
  // 延迟到真正打开时再建界面类：接口来自全局 MenuScreen，boot 早期不一定就绪
  api.config((g) => {
    const F = makeConfigScreen();
    return F ? new F(g || getGame()) : null;
  });

  root.__ysm_lite = {
    cfg, models, ready: () => ready,
    // 署名与版本（mod.json 是唯一来源，这里兜底）
    info: () => ({ name: 'YSM Lite', author: MOD_AUTHOR, version: MOD_VERSION, title: MOD_TITLE }),
    // 界面图源（卡片缩略图 / 贴图变体）—— 诊断与测试用
    thumb: (id) => thumbOf(id), varTex: (file) => varTexOf(file),
    fsWrite: (rel, bytes) => writeBytes(rel, bytes),
    onDownloaded: (name, rel) => afterDownload(name, rel),
    list: () => modelOrder.slice(), catalog: mergedCatalog,
    sourceType: () => Object.assign({}, sourceType),
    libDirs: () => Object.assign({}, libDirs), libZips: () => Object.assign({}, libZips), libs: () => libs().slice(),
    rawCache: () => rawCache, loadErrors: () => Object.assign({}, loadErrors),
    // A7 诊断：当前注册的三叉戟/船/矿车模型与贴图状态
    a7State: () => JSON.parse(JSON.stringify(a7ready)),
    // C3：对外事件 API 与自定义 Molang 函数
    on, off, emit, registerFunction,
    // C1：per-entity 模型信息（官方 ModelInfoCapability 的轻量等价）
    getModelInfo(e) {
      const info = infoOf(e);
      return { modelId: info.modelId || cfg.model, textureId: cfg.skin,
               disabled: !info.enabled, roamingVars: info.roaming };
    },
    // 诊断快照：某个实体当前的动画层 / 控制器状态 / 变量（供测试与排查用）
    animState(e) {
      const st = states.get(e);
      if (!st) return null;
      const rt = st.rt;
      return {
        model: st.model,
        layers: rt.layers.map((L) => ({ clip: L.clip && L.clip.name, kind: L.kind, w: +L.w.toFixed(3) })),
        vars: Object.assign({}, rt.vars),
        state: rt.state,
        controllerState: st.controller ? st.controller.state : null,
        ctrlAnims: st.ctrlAnims.slice(),
        scripts: Object.keys(st.scripts || {}),
        // 诊断用：Molang 的 ysm.bone_rot / bone_pivot_abs 读的就是这张表
        bones: Object.keys(rt.bones || {}).length,
        boneSample: (() => {
          const b = rt.bones || {};
          for (const k in b) {
            if (Math.abs(b[k].rot[0]) + Math.abs(b[k].rot[1]) + Math.abs(b[k].rot[2]) > 0.01) {
              return { name: k, rot: b[k].rot.map((v) => +v.toFixed(2)), pivot: b[k].pivot };
            }
          }
          return null;
        })(),
      };
    },
    // 官方 DebugAnimationScreen.getGuiOverlay() 的 JS 版：HUD 左上角逐行列出
    // 「名字 / 结果」，每行 10px、交替两条底色（0xc0505050 / 0xc0506050）。
    // 官方数据源是 DebugInfo（Molang watch 表达式）与 DEBUG_CONTROLLERS（控制器状态名）；
    // 这里用 animState() 已有的运行时字段，够定位「现在在播什么、变量是什么」。
    debugLines(e) {
      const st = states.get(e);
      if (!st) return [['模型', '未加载']];
      const rt = st.rt, out = [];
      out.push(['模型', String(cfg.model || '-')]);
      out.push(['主状态', String(rt.state || '-')]);
      out.push(['控制器', st.controller ? String(st.controller.state) : '(无)']);
      out.push(['动画层数', String((rt.layers || []).length)]);
      for (const L of (rt.layers || []).slice(0, 6)) {
        out.push(['  层 ' + (L.kind || 'main'), (L.clip && L.clip.name ? L.clip.name : '(空)') + '  w=' + (+L.w).toFixed(2)]);
      }
      const vars = rt.vars || {};
      for (const k of Object.keys(vars).slice(0, 10)) {
        const v = vars[k];
        out.push(['  v.' + k, typeof v === 'number' ? (+v).toFixed(3) : JSON.stringify(v)]);
      }
      out.push(['bones', String(Object.keys(rt.bones || {}).length)]);
      for (const n of (st.ctrlAnims || []).slice(0, 4)) out.push(['  ctrl', String(n)]);
      return out;
    },
    setModelInfo(e, patch) {
      if (!e || !patch) return false;
      const info = infoOf(e);
      if (patch.modelId !== undefined) info.modelId = patch.modelId;
      if (patch.disabled !== undefined) info.enabled = !patch.disabled;
      if (patch.roamingVars) Object.assign(info.roaming, patch.roamingVars);
      emit('modelChange', { entity: e, patch: patch });
      return true;
    },
    use: (n) => selectModel(n), skin: () => nextSkin(),
    saveCfg, openSkin: (g) => openSkinScreen(g), setKey: (k, v) => { (cfg.keys || (cfg.keys = {}))[k] = v; saveCfg(); },
    reload: () => { undo.splice(0).reverse().forEach((f) => { try { f(); } catch (e) { } }); return boot(); },
    destroy: () => { undo.splice(0).reverse().forEach((f) => { try { f(); } catch (e) { } }); ready = false; },
  };
})();
