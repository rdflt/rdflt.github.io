'use strict';
/* =============================================================================
 * YSM Lite 内置桥 —— 让 Yes Steve Model 的 Bedrock 模型/动画直接跑在 OpusMC 里
 *
 * YSM 包本身不是 OpusMC 的数据模组：它需要一套 MCMod 接口（读模型文件、
 * 读 JSON、注册 parts、替换 Skins.modelOf、给 PauseScreen 加模型按钮）。
 * 这个文件提供最小但完整的桥；模型资源在 mods/yes_steve_model/，脚本按
 * mod.json 的顺序加载，最后执行 main.js。
 *
 * 资源路径只用相对 URL：网页版从站点根读，APK 从 assets 读，
 * 单文件版没有 mods/ 目录时会自动跳过（不会把游戏带崩）。
 * ========================================================================= */
(function () {
  const MOD = 'mods/yes_steve_model';
  const hasAndroid = !!(window.OPUSMC_ANDROID || window.AndroidBridge);
  const log = (...a) => { try { console.log('[YSM内置]', ...a); } catch (e) { } };
  const fetchText = async (url) => {
    const r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(url + ' HTTP ' + r.status);
    return await r.text();
  };
  const fetchJSON = async (url) => JSON.parse(await fetchText(url));
  const abs = (rel) => (MOD + '/' + String(rel || '').replace(/^\/+/, '')).replace(/\/+/g, '/');
  const imgUrl = (rel) => abs(rel);

  // ---- 虚拟文件系统：静态目录清单 + 运行期写入缓存 ----
  let manifestP = null;
  const writeCache = new Map();     // rel -> text
  const textCache = new Map();
  const jsonCache = new Map();
  function manifest() {
    if (!manifestP) manifestP = fetchJSON(abs('fs.json')).then((m) => m && m.tree ? m : { tree: {} }).catch(() => ({ tree: {} }));
    return manifestP;
  }
  const norm = (rel) => String(rel || '').replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
  const dirOf = (rel) => { const p = norm(rel); const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
  const nameOf = (rel) => { const p = norm(rel); const i = p.lastIndexOf('/'); return i < 0 ? p : p.slice(i + 1); };

  async function fsList(rel) {
    const p = norm(rel);
    const m = await manifest();
    const rows = (m.tree && m.tree[p]) || [];
    return {
      items: rows.map((x) => ({ name: x[0], isDir: !!x[1] })).filter((x) => x.name && x.name !== '.' && x.name !== '..'),
    };
  }
  async function readText(rel) {
    const p = norm(rel);
    if (writeCache.has(p)) return writeCache.get(p);
    if (textCache.has(p)) return textCache.get(p);
    const t = await fetchText(abs(p));
    textCache.set(p, t);
    return t;
  }
  async function readJSON(rel) {
    const p = norm(rel);
    if (jsonCache.has(p)) return jsonCache.get(p);
    const j = await fetchJSON(abs(p));
    jsonCache.set(p, j);
    return j;
  }
  async function writeText(rel, text) {
    const p = norm(rel);
    writeCache.set(p, String(text == null ? '' : text));
    textCache.delete(p); jsonCache.delete(p);
    return { ok: true };
  }
  async function deletePath(rel) {
    const p = norm(rel);
    writeCache.delete(p); textCache.delete(p); jsonCache.delete(p);
    return { ok: true };
  }

  // ---- 事件 ----
  const events = Object.create(null);
  function on(ev, fn) {
    if (!ev || typeof fn !== 'function') return () => { };
    (events[ev] || (events[ev] = [])).push(fn);
    return () => { const a = events[ev]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } };
  }
  function emit(ev, data) {
    const a = events[ev];
    if (a) for (const fn of a.slice()) { try { fn(data); } catch (e) { console.warn('[YSM内置] 事件 ' + ev, e); } }
  }

  // ---- 命令 ----
  const commands = Object.create(null);
  function command(name, fn) { if (name && typeof fn === 'function') commands[String(name).toLowerCase()] = fn; }
  function hookCommands() {
    if (typeof runCommand !== 'function' || runCommand.__ysmHook) return;
    const old = runCommand;
    function ysmRunCommand(g, text) {
      try {
        const s = String(text || '').trim();
        const m = /^\/([a-z0-9_]+)(?:\s+([\s\S]*))?$/i.exec(s);
        if (m && commands[m[1].toLowerCase()]) {
          const args = (m[2] || '').trim() ? (m[2] || '').trim().split(/\s+/) : [];
          commands[m[1].toLowerCase()]({ game: g, args, raw: s, player: g && g.player });
          return;
        }
      } catch (e) { console.warn('[YSM内置] 命令', e); }
      return old(g, text);
    }
    ysmRunCommand.__ysmHook = true;
    // 函数声明是全局词法绑定；换掉后 ChatScreen 的 runCommand 也会走这里
    runCommand = ysmRunCommand;
  }

  // ---- 资源/模型 ----
  function model(name, parts, tw, th) {
    const g = window.game;
    const r = g && g.renderer;
    if (!r) throw new Error('renderer 还没有创建');
    if (!r.models) r.models = {};
    if (!Array.isArray(parts)) throw new Error('model parts 不是数组');
    // 关键：YSM 切换模型时会用同一个 MODEL 名重新注册。以前这里遇到已存在的
    // 名字直接 return，结果后续模型一直沿用第一次的几何，只是换了贴图——
    // 表现就是「除了最先加载的那套，其他模型全都错」。必须覆盖。
    if (r.models[name]) delete r.models[name];
    // 空骨给一个退化盒；YSM 自己也会补，但这里兜底，避免 packParts 读 boxes 崩
    for (const p of parts) {
      if (!p.boxes) p.boxes = [];
      if (!p.boxes.length) p.boxes.push([0, 0, 0, 0, 0, 0, 0, 0, 0, false, null]);
    }
    try {
      if (typeof r.packParts === 'function') r.packParts(parts, tw || 64, th || 64);
      else for (const p of parts) p.mesh = r.makeModelPart(p.boxes, tw || 64, th || 64);
    } catch (e) {
      console.warn('[YSM内置] packParts 失败，改用单部件 mesh', e);
      for (const p of parts) { try { if (!p.mesh) p.mesh = r.makeModelPart(p.boxes, tw || 64, th || 64); } catch (x) { } }
    }
    r.models[name] = { parts };
  }

  // 全局 class 是「全局词法绑定」，不是 window 属性；YSM 用 window.PauseScreen 兜底，
  // 这里显式搬到 window 上，同时 api.classes 用真实引用。
  const CLS = {
    Game: typeof Game !== 'undefined' ? Game : window.Game,
    Entity: typeof Entity !== 'undefined' ? Entity : window.Entity,
    NetPlayer: typeof NetPlayer !== 'undefined' ? NetPlayer : window.NetPlayer,
    UI: typeof UI !== 'undefined' ? UI : window.UI,
    MenuScreen: typeof MenuScreen !== 'undefined' ? MenuScreen : window.MenuScreen,
    PauseScreen: typeof PauseScreen !== 'undefined' ? PauseScreen : window.PauseScreen,
    Renderer: typeof Renderer !== 'undefined' ? Renderer : window.Renderer,
    World: typeof World !== 'undefined' ? World : window.World,
    Player: typeof Player !== 'undefined' ? Player : window.Player,
    M4: typeof M4 !== 'undefined' ? M4 : window.M4,
    AngDelta: typeof angDelta !== 'undefined' ? angDelta : window.angDelta,
  };
  for (const k of Object.keys(CLS)) {
    try { if (CLS[k] && window[k] === undefined) window[k] = CLS[k]; } catch (e) { }
  }

  const api = {
    mod: {
      id: 'yes_steve_model', name: 'Yes Steve Model［是，史蒂夫模型］', version: '1.0.1',
      author: 'LingYin,Xiaomo', dir: MOD, permissions: ['files'],
      readJSON, readText, read: readText,
    },
    fs: {
      list: fsList, readText, read: readText,
      writeText, mkdir: async () => ({ ok: true }), delete: deletePath,
    },
    assets: {
      url: imgUrl,
      data: async (rel) => imgUrl(rel),   // 同一源静态文件；decodeTex 直接当 Image.src 用
      loadImage: (url) => { const im = new Image(); im.src = url; return im; },
    },
    game: () => window.game,
    classes: CLS,
    model,
    chat: (msg, color) => { try { if (window.game && window.game.ui) window.game.ui.message(msg, color || '#FFFFFF'); } catch (e) { } },
    log: (...a) => log(...a),
    on, emit, command,
    config: (fn) => { api._config = fn; },
    loadImage: (url) => { const im = new Image(); im.src = url; return im; },
    playSound: (rel, vol) => {
      try { const a = new Audio(abs(rel)); a.volume = Math.max(0, Math.min(1, +(vol == null ? 1 : vol))); a.play().catch(() => { }); } catch (e) { }
    },
    github: {},
  };
  window.MCMod = api;

  // ---- 加载 YSM 脚本 ----
  const scriptCache = new Map();
  function loadScript(src) {
    if (scriptCache.has(src)) return scriptCache.get(src);
    const p = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = false;
      s.onload = () => resolve(src);
      s.onerror = () => reject(new Error('加载失败：' + src));
      document.head.appendChild(s);
    });
    scriptCache.set(src, p);
    return p;
  }

  let started = false;
  async function start() {
    if (started) return; started = true;
    try {
      if (!hasAndroid && !window.OPUSMC_ANDROID) {
        // 单文件版/没有 mods 目录：静默跳过（否则每个页面都报 404）
        const head = await fetch(abs('mod.json'), { method: 'HEAD', cache: 'no-store' });
        if (!head.ok) { log('没有内置资源，跳过'); return; }
      }
      const spec = await fetchJSON(abs('mod.json'));
      // 内置皮肤模组默认关闭：OpusMC 自己的皮肤选择优先。只在第一次升级到这个
      // 版本时强制关一次（之后玩家在「皮肤和装饰」里点的开关会照常保存）。
      try {
        const KEY = 'ysm_lite.cfg', MARK = 'opusmc:ysm:autooff:v1';
        if (localStorage.getItem(MARK) !== '1') {
          let cfg = {};
          try { cfg = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { cfg = {}; }
          cfg.active = false;
          localStorage.setItem(KEY, JSON.stringify(cfg));
          localStorage.setItem(MARK, '1');
        }
      } catch (e) { }
      // 先挂命令/暂停菜单的钩子，再按 YSM 的顺序加载
      hookCommands();
      const scripts = (spec.scripts || []).slice();
      if (!scripts.includes('main.js')) scripts.push('main.js');
      for (const rel of scripts) {
        const src = abs(rel);
        log('加载 ' + rel);
        await loadScript(src);
      }
      log('脚本加载完成');
      // 等 renderer 建好后再通知 ready（YSM 自己也会轮询）
      const t0 = Date.now();
      const tick = () => {
        if (window.game && window.game.renderer && window.game.renderer.models) {
          emit('ready', { game: window.game });
          log('ready');
          return;
        }
        if (Date.now() - t0 > 30000) { log('等待 renderer 超时'); return; }
        setTimeout(tick, 200);
      };
      tick();
      // 世界载入后通知 YSM 重新注册当前模型
      try {
        if (typeof Game !== 'undefined' && Game.prototype && !Game.prototype.__ysmLoadHook) {
          const old = Game.prototype.loadWorld;
          if (typeof old === 'function') {
            Game.prototype.loadWorld = function (...a) {
              const r = old.apply(this, a);
              setTimeout(() => emit('worldLoad', { game: this }), 0);
              return r;
            };
            Game.prototype.__ysmLoadHook = true;
          }
        }
      } catch (e) { }
      window.addEventListener('beforeunload', () => emit('unload', { reason: 'unload' }));
    } catch (e) {
      console.warn('[YSM内置] 启动失败', e);
      try { if (window.game && window.game.ui) window.game.ui.message('YSM 内置模型加载失败：' + ((e && e.message) || e), '#FF5555'); } catch (x) { }
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
