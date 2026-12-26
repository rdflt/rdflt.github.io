'use strict';
// ---------------------------------------------------------------------------
// Java 模组（.jar）→ 这版游戏能读的数据模组（OpusMC.data）
// 只搬“数据”：方块/物品的模型与贴图、名字、配方；Java 代码（.class / mixins / 机器逻辑）丢弃。
// 转换结果是纯数据脚本，开机时由 localmods.js 注入，和内置模组一样注册。
// ---------------------------------------------------------------------------
const ModConverter = (() => {
  const FACE = ['west', 'east', 'down', 'up', 'north', 'south']; // 游戏的面前后顺序
  const CUBE_TPL = {
    'cube': { down: '#down', up: '#up', north: '#north', south: '#south', west: '#west', east: '#east' },
    'cube_all': { down: '#all', up: '#all', north: '#all', south: '#all', west: '#all', east: '#all' },
    'cube_bottom_top': { down: '#bottom', up: '#top', north: '#side', south: '#side', west: '#side', east: '#side' },
    'cube_column': { down: '#end', up: '#end', north: '#side', south: '#side', west: '#side', east: '#side' },
    'cube_column_horizontal': { down: '#end', up: '#end', north: '#side', south: '#side', west: '#side', east: '#side' },
  };

  function zipEntries(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('不是有效的 zip / jar 文件');
    let n = dv.getUint16(eocd + 10, true), p = dv.getUint32(eocd + 16, true);
    const all = new Map(), td = new TextDecoder('utf-8');
    while (n-- > 0 && dv.getUint32(p, true) === 0x02014b50) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true);
      const elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), lho = dv.getUint32(p + 42, true);
      const name = td.decode(buf.subarray(p + 46, p + 46 + nlen)).replace(/\\/g, '/');
      p += 46 + nlen + elen + clen;
      if (name.endsWith('/')) continue;
      const start = lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true), data = buf.subarray(start, start + csize);
      if (method === 0) all.set(name, async () => data);
      else if (method === 8) all.set(name, () => NBT.inflate(data, 'deflate-raw'));
      else all.set(name, async () => { throw new Error('不支持的压缩方式'); });
    }
    return all;
  }

  const safe = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+/, '').slice(0, 32) || 'mod';

  // 贴图统一缩成 16×16（游戏的图集就是 16×16），base64 存起来
  let cv = null, cx = null;
  function pixCanvas() { if (!cv) { cv = document.createElement('canvas'); cv.width = cv.height = 16; cx = cv.getContext('2d', { willReadFrequently: true }); } return cx; }
  async function shrink16(bytes) {
    let im;
    const blob = new Blob([bytes], { type: 'image/png' });
    if (typeof createImageBitmap === 'function') { try { im = await createImageBitmap(blob); } catch (e) { im = null; } }
    if (!im) im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('贴图坏')); i.src = URL.createObjectURL(blob); }).catch(() => null);
    if (!im) return null;
    const g = pixCanvas(), w = im.width || 16, h = im.height || 16;
    // 整张贴图缩到 16×16：之前只截了左上角 16×16，32/64 像素的模组贴图因此只剩一角，
    // 模型面全糊、大片透明 —— 「模型显示异常 / 大部分看不见」的主要来源
    g.imageSmoothingEnabled = false; g.clearRect(0, 0, 16, 16);
    g.drawImage(im, 0, 0, w, h, 0, 0, 16, 16);
    if (im.close) im.close();
    return { px: g.getImageData(0, 0, 16, 16).data, w, h };
  }
  function b64(u8) { let s = ''; const n = 0x8000; for (let i = 0; i < u8.length; i += n) s += String.fromCharCode.apply(null, u8.subarray(i, i + n)); return btoa(s); }
  // 生物模型蛋的图标：两色蛋形，颜色取自基岩版 spawn_egg 的 base_color / overlay_color
  function eggPixels(base, over) {
    const hex = (v, d) => {
      const m = /^#?([0-9a-f]{6})$/i.exec(String(v || ''));
      if (!m) return d;
      const n = parseInt(m[1], 16); return [n >> 16 & 255, n >> 8 & 255, n & 255];
    };
    const b = hex(base, [190, 190, 190]), o = hex(over, [70, 70, 70]);
    const d = new Uint8ClampedArray(16 * 16 * 4);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      const nx = (x - 7.5) / 5.2, ny = (y - 8) / 6.4;
      if (nx * nx + ny * ny > 1) continue;
      const spot = ((x * 7 + y * 5 + ((x * y) % 5)) % 17) < 3;
      const c = spot ? o : b, i = (y * 16 + x) * 4;
      d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255;
    }
    return d;
  }
  function u8b64(u8) { // 16×16 RGBA → PNG 再 base64（用共享画布编码，一张不到 1 KB）
    const g = pixCanvas(); g.putImageData(new ImageData(new Uint8ClampedArray(u8), 16, 16), 0, 0);
    return cv.toDataURL('image/png').split(',')[1];
  }

  async function convert(file, onStep) {
    const step = (s, p) => { try { onStep && onStep(s, p); } catch (e) { } };
    step('正在读取 jar…', 0);
    const buf = new Uint8Array(await file.arrayBuffer());
    const all = zipEntries(buf);
    const td = new TextDecoder('utf-8');
    const jsonCache = new Map();
    const asJson = async (path) => { if (jsonCache.has(path)) return jsonCache.get(path); try { const j = JSON.parse(td.decode(await all.get(path)())); jsonCache.set(path, j); return j; } catch (e) { return null; } };

    // ---- 命名空间与模组信息 ----
    const sm = all.has('fabric.mod.json') ? await asJson('fabric.mod.json') : null;
    let ns = sm && sm.id ? String(sm.id) : '';
    let modName = sm && (sm.name || sm.id) ? String(sm.name || sm.id) : '';
    let version = sm && sm.version ? String(sm.version) : '';
    if (!ns) {
      let toml = '';
      const tpath = all.has('META-INF/neoforge.mods.toml') ? 'META-INF/neoforge.mods.toml' : all.has('META-INF/mods.toml') ? 'META-INF/mods.toml' : null;
      if (tpath) { try { toml = td.decode(await all.get(tpath)()); } catch (e) { toml = ''; } }
      const m1 = /modId\s*=\s*"([^"]+)"/.exec(toml) || /modId\s*=\s*'([^']+)'/.exec(toml);
      if (m1) ns = m1[1];
      const m2 = /displayName\s*=\s*"([^"]+)"/.exec(toml) || /displayName\s*=\s*'([^']+)'/.exec(toml);
      if (m2 && !modName) modName = m2[1];
    }
    if (!ns) {
      for (const path of all.keys()) { const m = /^assets\/([^/]+)\/textures\//.exec(path); if (m && m[1] !== 'minecraft') { ns = m[1]; break; } }
    }
    if (!ns) throw new Error('这个 jar 里没有 assets/<命名空间>/，不像 Minecraft 模组');
    const modId = safe(ns);
    if (modName) modName = String(modName).split(/\r?\n/)[0].trim();
    if (!modName) modName = ns;

    // 语言文件
    let lang = {};
    for (const f of ['zh_cn.json', 'zh_tw.json', 'en_us.json']) {
      const j = await asJson(`assets/${ns}/lang/${f}`);
      if (j) { lang = j; break; }
    }
    const nameOf = (kind, key) => String(lang[`${kind}.${ns}.${key}`] || key.replace(/_/g, ' '));

    // ---- 模型（jar 内的 assets/<ns>/models/）----
    const models = new Map(), blockstates = new Map(), langFiles = new Set();
    for (const path of all.keys()) {
      const at = path.indexOf(`assets/${ns}/`);
      if (at < 0) continue;
      const rel = path.slice(at + 8 + ns.length);
      if (rel.startsWith('models/') && rel.endsWith('.json')) models.set(rel.slice(7, -5), path);
      else if (rel.startsWith('blockstates/') && rel.endsWith('.json')) blockstates.set(rel.slice(12, -5), path);
      else if (rel.startsWith('lang/')) langFiles.add(path);
    }
    const relName = (name) => String(name || '').replace(new RegExp('^' + ns + ':'), '').replace(/^minecraft:/, '');
    const modelOf = async (name) => { const p = models.get(relName(name)); return p ? asJson(p) : null; };
    const texName = (v) => { let s = String(v || '').replace(/^minecraft:/, ''); const i = s.indexOf('block/'); if (i >= 0) s = s.slice(i + 6); return s.replace(/^block\//, ''); };

    // ---- 贴图：先用后取，只保留真正被用到的 ----
    const jarTex = new Map(); // "block/stone" -> 原始字节
    for (const [path, get] of all) {
      const m = new RegExp(`^assets/${ns}/textures/(block|item)/(.+)\\.png$`).exec(path);
      if (m) jarTex.set(`${m[1]}/${m[2]}`, get);
    }
    const texMap = new Map(); // 引用名 -> 模组贴图名（tN）或 'minecraft:vanilla'
    const texFiles = {}; const usedTex = [];
    const texSize = new Map(); // tN -> [原图宽, 原图高]，UV 要按它换算到 16×16
    async function useTex(ref) {
      if (!ref) return null;
      ref = String(ref);
      if (texMap.has(ref)) return texMap.get(ref);
      let full = ref;
      if (full.indexOf(':') < 0) full = 'minecraft:' + full;
      const nsv = full.slice(0, full.indexOf(':')), rest = full.slice(full.indexOf(':') + 1);
      if (nsv === 'minecraft') {
        const t = texName(rest);
        if (typeof ASSETS === 'undefined' || ASSETS.tiles[t] === undefined) return null;
        texMap.set(ref, 'minecraft:' + t);
        return 'minecraft:' + t;
      }
      if (nsv !== ns) return null;
      const get = jarTex.get(rest) || jarTex.get(rest.replace(/^textures\//, ''));
      if (!get) return null;
      const bytes = await get();
      const im = await shrink16(bytes);
      if (!im) return null;
      const name = 't' + usedTex.length;
      texFiles[name + '.png'] = u8b64(im.px);
      texSize.set(name, [im.w, im.h]);
      usedTex.push(name);
      texMap.set(ref, name);
      return name;
    }

    function chainOf(name, guard = 0) {
      const out = []; let cur = String(name || '').replace(/^minecraft:/, '');
      const seen = new Set();
      while (cur && guard++ < 8 && !seen.has(cur)) {
        seen.add(cur);
        const j = await0Model(cur);
        out.push({ name: cur, json: j });
        cur = j && j.parent ? String(j.parent).replace(/^minecraft:/, '') : '';
      }
      return out;
    }
    // (占位：真正的异步链在下面 resolveModel 里走，这里只是给同步函数名一个壳)
    function await0Model() { return null; }
    async function chain(name) { return chainOf(name); }

    // 模组贴图多大都行，图集只有 16×16：UV 的像素坐标必须按原图尺寸缩放，否则面会采样到错误的像素
    const uv16 = (uv, t) => {
      if (!uv || !t) return uv || null;
      const [w, h] = texSize.get(t) || [16, 16], sx = 16 / w, sy = 16 / h;
      return [uv[0] * sx, uv[1] * sy, uv[2] * sx, uv[3] * sy];
    };

    async function resolveModel(name) {
      const out = []; let cur = relName(name); const seen = new Set();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const j = await modelOf(cur);
        out.push({ name: cur, json: j });
        if (!j) break;
        cur = j.parent ? relName(j.parent) : '';
      }
      if (!out[0].json) return null;
      const texRefs = {};
      for (let i = out.length - 1; i >= 0; i--) { const j = out[i].json; if (j && j.textures) for (const k in j.textures) texRefs[k] = j.textures[k]; }
      const resolveRef = (v, depth = 0) => {
        let s = String(v || '');
        while (s.charAt(0) === '#' && depth++ < 8) {
          const k = s.slice(1);
          if (texRefs[k] === undefined) return null;
          s = String(texRefs[k]);
        }
        return s;
      };
      // 自定义元件模型
      let elements = null;
      for (const c of out) if (c.json && c.json.elements && c.json.elements.length) { elements = c.json.elements; break; }
      if (elements) {
        const els = [];
        for (const e of elements) {
          const faces = {};
          for (const f in e.faces || {}) {
            const fd = e.faces[f] || {};
            const fn = f === 'top' ? 'up' : f === 'bottom' ? 'down' : f;
            if (!FACE.includes(fn)) continue;
            const t = await useTex(resolveRef(fd.texture));
            if (!t) continue;
            faces[fn] = { texture: t, uv: uv16(fd.uv, t), cullface: fd.cullface || null };
          }
          if (!Object.keys(faces).length) continue;
          const el = { from: e.from, to: e.to, faces };
          if (e.rotation) el.rotation = { origin: e.rotation.origin || [8, 8, 8], axis: e.rotation.axis || 'y', angle: e.rotation.angle || 0, rescale: !!e.rescale || !!e.rotation.rescale };
          els.push(el);
        }
        if (!els.length) return null;
        return { elements: els, refs: texRefs };
      }
      // 模板模型
      const base = out[out.length - 1].name.replace(/^block\//, '');
      const tpl = CUBE_TPL[base];
      if (!tpl) return null;
      const faces = {};
      for (const d in tpl) { const t = await useTex(resolveRef(tpl[d])); if (!t) return null; faces[d] = t; }
      return { cube: faces };
    }

    // ---- 方块 ----
    const blocks = {};
    const recipes = [];
    let skippedBlocks = 0;
    const bsNames = [...blockstates.keys()];
    step('正在转换方块…', 0);
    for (let i = 0; i < bsNames.length; i++) {
      const name = bsNames[i];
      if (i % 10 === 0) step(`正在转换方块… ${i}/${bsNames.length}`, 0);
      if (typeof BID !== 'undefined' && BID[name] !== undefined) { skippedBlocks++; continue; } // 原版已有：不覆盖
      const st = await asJson(blockstates.get(name));
      if (!st) { skippedBlocks++; continue; }
      let modelName = null;
      if (st.variants) { for (const k in st.variants) { const v = st.variants[k]; const e = Array.isArray(v) ? v[0] : v; if (e && e.model) { modelName = e.model; break; } } }
      else if (st.multipart) {
        // 栅栏/墙/台阶这类 multipart 方块以前直接拿方块名当模型名，找不到就整块跳过；取第一个 apply 模型
        for (const part of st.multipart) {
          const a = part && part.apply, e = Array.isArray(a) ? a[0] : a;
          if (e && e.model) { modelName = e.model; break; }
        }
      }
      if (!modelName) { skippedBlocks++; continue; }
      const rm = await resolveModel(modelName);
      if (!rm) { skippedBlocks++; continue; }
      const key = modId + '_' + name.replace(/[^a-z0-9_]/g, '_');
      const b = { name: nameOf('block', name), hardness: 1.5 };
      if (rm.cube) { b.shape = 'cube'; b.textures = { up: rm.cube.up, down: rm.cube.down, north: rm.cube.north, south: rm.cube.south, west: rm.cube.west, east: rm.cube.east }; }
      else { b.shape = 'model'; b.model = { elements: rm.elements }; b.texture = rm.elements[0].faces[Object.keys(rm.elements[0].faces)[0]].texture; }
      blocks[key] = b;
    }

    // ---- 物品（没有对应方块的 item 模型）----
    const items = {};
    let skippedItems = 0;
    step('正在转换物品…', 0);
    const itemModels = [...models.keys()].filter((n) => n.startsWith('item/')).map((n) => n.slice(5));
    for (let i = 0; i < itemModels.length; i++) {
      const name = itemModels[i];
      if (i % 10 === 0) step(`正在转换物品… ${i}/${itemModels.length}`, 0);
      if (typeof BID !== 'undefined' && BID[name] !== undefined) { skippedItems++; continue; }
      if (typeof ITEM_KEY !== 'undefined' && ITEM_KEY[name] !== undefined) { skippedItems++; continue; }
      const mi = await asJson(models.get('item/' + name));
      if (!mi || !mi.textures || !mi.textures.layer0) { skippedItems++; continue; }
      const t = await useTex(mi.textures.layer0);
      if (!t) { skippedItems++; continue; }
      items[modId + '_' + name.replace(/[^a-z0-9_]/g, '_')] = { name: nameOf('item', name), texture: t, stack: 64 };
    }

    // ---- 配方 ----
    step('正在转换配方…', 0);
    const recipeFiles = [...all.keys()].filter((p) => p.startsWith(`data/${ns}/recipes/`) && p.endsWith('.json'));
    const mapId = (v) => {
      if (typeof v !== 'string') return null;
      if (v.charAt(0) === '#') { const t = v.slice(1).replace(/^minecraft:/, ''); return '#' + t; }
      const full = v.indexOf(':') < 0 ? 'minecraft:' + v : v;
      const n0 = full.slice(0, full.indexOf(':')), nm = full.slice(full.indexOf(':') + 1);
      if (n0 === 'minecraft') { const n = nm.replace(/^item\//, '').replace(/^block\//, ''); return (typeof BID !== 'undefined' && BID[n] !== undefined) || (typeof ITEM_KEY !== 'undefined' && ITEM_KEY[n] !== undefined) ? n : null; }
      if (n0 !== ns) return null;
      const key = modId + '_' + nm.replace(/[^a-z0-9_]/g, '_');
      return blocks[key] || items[key] ? key : null;
    };
    const ing = (v) => {
      if (Array.isArray(v)) { const list = v.map(ing).filter((x) => x !== null); return list.length ? list : null; }
      if (v && typeof v === 'object') {
        if (v.item) return mapId(v.item);
        if (v.tag) return mapId('#' + v.tag);
        return null;
      }
      return mapId(v);
    };
    for (const path of recipeFiles) {
      const j = await asJson(path);
      if (!j || !j.type) continue;
      const type = String(j.type).replace(/^minecraft:/, '');
      const resRaw = typeof j.result === 'string' ? j.result : (j.result && (j.result.item || j.result.id));
      const res = resRaw ? mapId(resRaw) : null;
      if (!res) continue;
      const count = (j.result && (j.result.count || 1)) || 1;
      let r = null;
      if (type === 'crafting_shaped' && Array.isArray(j.pattern) && j.key) {
        const keys = {}; let ok = true;
        for (const c in j.key) { const v = ing(j.key[c]); if (v === null) { ok = false; break; } keys[c] = v; }
        if (ok) r = { type: 'shaped', pattern: j.pattern, key: keys, result: res, count };
      } else if (type === 'crafting_shapeless' && Array.isArray(j.ingredients)) {
        const list = j.ingredients.map(ing).filter((x) => x !== null);
        if (list.length === j.ingredients.length) r = { type: 'shapeless', ingredients: list, result: res, count };
      } else if (['smelting', 'blasting', 'smoking', 'campfire_cooking'].includes(type)) {
        const input = ing(j.ingredient);
        if (input !== null && !Array.isArray(input)) r = { type: type === 'smelting' ? 'smelting' : type, input, result: res, xp: j.experience || 0.1, time: j.cookingtime || 200 };
      } else if (type === 'stonecutting') {
        const input = ing(j.ingredient);
        if (input !== null && !Array.isArray(input)) r = { type: 'stonecutting', input, result: res, count };
      }
      if (r) recipes.push(r);
    }

    // ---- 编号：本地模组统一从 6200（方块）/ 40000（物品）往后排，避开内置模组 ----
    const usedB = new Set((typeof BLOCK_DATA !== 'undefined' ? BLOCK_DATA : []).map((b) => b.id));
    const usedI = new Set((typeof ITEM_DATA !== 'undefined' ? ITEM_DATA : []).map((b) => b.id));
    const last = (typeof LocalMods !== 'undefined' ? LocalMods.list() : []).map((m) => LocalMods.get(m.id)).filter(Boolean);
    for (const m of last) { if (m.ids) { for (const k in m.ids.blocks || {}) usedB.add(m.ids.blocks[k]); for (const k in m.ids.items || {}) usedI.add(m.ids.items[k]); } }
    const idsB = {}, idsI = {};
    let nb = 6200, ni = 40000;
    for (const k in blocks) { while (usedB.has(nb)) nb++; idsB[k] = nb; usedB.add(nb); }
    for (const k in items) { while (usedI.has(ni)) ni++; idsI[k] = ni; usedI.add(ni); }

    if (!Object.keys(blocks).length && !Object.keys(items).length) throw new Error('这个 jar 里没有能转换的方块或物品（只支持普通方块/物品的模型与贴图）');

    // ---- 生成数据脚本 ----
    const def = { blocks, items, recipes };
    const prelude = {
      ids: { blocks: idsB, items: idsI },
      textures: usedTex,
      name: modName,
      version,
    };
    const js = 'OpusMC._prelude(' + JSON.stringify(modId) + ', ' + JSON.stringify(prelude) + ');\n' +
      'OpusMC.data(' + JSON.stringify(modId) + ', ' + JSON.stringify(def) + ');\n';
    const tex = texFiles;
    let bytes = js.length;
    for (const k in tex) bytes += tex[k].length;
    const spec = {
      id: modId, name: modName, version, data: js, tex, ids: prelude.ids,
      blocks: Object.keys(blocks).length, items: Object.keys(items).length,
      recipes: recipes.length, skipped: skippedBlocks + skippedItems, bytes, at: Date.now(),
    };
    return spec;
  }

  // -------------------------------------------------------------------------
  // 基岩版附加包（.mcaddon / .mcpack / zip）：行为包 JSON + 资源包贴图
  // 支持普通方块、物品、配方；脚本 API / 实体 / 自定义几何体不转
  // -------------------------------------------------------------------------
  function bePath(p) { return String(p).replace(/\\/g, '/').replace(/^\.?\//, '').toLowerCase(); }
  function beName(id) { const n = String(id).split(':').pop(); return n.replace(/[^a-z0-9_]/g, '_'); }
  function beNs(id) { return String(id).indexOf(':') >= 0 ? String(id).split(':')[0] : 'bedrock'; }

  async function convertBedrock(file, onStep) {
    const step = (s) => { try { onStep && onStep(s, 0); } catch (e) { } };
    step('正在读取附加包…');
    const buf = new Uint8Array(await file.arrayBuffer());
    const root = zipEntries(buf);
    const entries = new Map();
    async function addAll(map, depth) {
      for (const [n, get] of map) {
        if (depth < 4 && /\.(mcpack|mcaddon|zip)$/i.test(n)) {
          try { const sub = zipEntries(await get()); await addAll(sub, depth + 1); } catch (e) { }
        } else if (!entries.has(n)) entries.set(n, get);
      }
    }
    await addAll(root, 0);
    const td = new TextDecoder('utf-8');
    const jsonCache = new Map();
    const asJson = async (name) => {
      if (jsonCache.has(name)) return jsonCache.get(name);
      try { const j = JSON.parse(td.decode(await entries.get(name)())); jsonCache.set(name, j); return j; } catch (e) { return null; }
    };
    const names = [...entries.keys()];
    const byEnd = (re) => names.filter((n) => re.test(n));
    const pngNames = byEnd(/\.png$/i);
    const findByPath = (p) => {
      const q = bePath(p).replace(/\.png$/, '');
      return pngNames.find((n) => bePath(n).replace(/\.png$/, '') === q) ||
        pngNames.find((n) => bePath(n).replace(/\.png$/, '').endsWith('/' + q.split('/').slice(-2).join('/'))) ||
        pngNames.find((n) => bePath(n).replace(/\.png$/, '').split('/').pop() === q.split('/').pop());
    };

    // 资源包的两张纹理索引
    const terrain = {}, itemTex = {};
    for (const n of names) {
      if (/terrain_texture\.json$/i.test(n)) {
        const j = await asJson(n);
        if (j && j.texture_data) for (const k in j.texture_data) terrain[k] = j.texture_data[k].textures || j.texture_data[k];
      }
      if (/item_texture\.json$/i.test(n)) {
        const j = await asJson(n);
        if (j && j.texture_data) for (const k in j.texture_data) itemTex[k] = j.texture_data[k].textures || j.texture_data[k];
      }
    }

    // 语言
    const lang = {};
    for (const n of names) {
      if (/texts\/(zh_cn|zh_tw|en_us)\.lang$/i.test(n)) {
        try {
          const txt = td.decode(await entries.get(n)());
          for (const line of txt.split(/\r?\n/)) {
            const i = line.indexOf('=');
            if (i > 0) lang[line.slice(0, i).trim()] = line.slice(i + 1).trim();
          }
        } catch (e) { }
        break;
      }
    }
    const dnOf = (def) => { const c = def.components || {}, d = c['minecraft:display_name']; if (!d) return ''; return typeof d === 'string' ? d : (d.value || ''); };
    const nameFor = (id, kind) => {
      const forms = [`tile.${id}.name`, `item.${id}.name`, `tile.${id}`, `item.${id}`, `tile.${id.replace(':', '.')}.name`, `item.${id.replace(':', '.')}.name`];
      for (const f of forms) if (lang[f]) return lang[f];
      return beName(id).replace(/_/g, ' ');
    };

    // 模组名与命名空间
    let modName = '', ns = '';
    for (const n of names) if (/manifest\.json$/i.test(n)) { const m = await asJson(n); if (m) { modName = (m.header && m.header.name) || modName; } }
    const blockFiles = byEnd(/(^|\/)(blocks|items)\/.+\.json$/i);
    const blockDefs = [], itemDefs = [];
    for (const n of blockFiles) {
      const j = await asJson(n);
      if (!j) continue;
      if (j['minecraft:block'] && j['minecraft:block'].description && j['minecraft:block'].description.identifier) blockDefs.push({ n, j: j['minecraft:block'] });
      else if (j['minecraft:item'] && j['minecraft:item'].description && j['minecraft:item'].description.identifier) itemDefs.push({ n, j: j['minecraft:item'] });
    }
    for (const b of blockDefs) { ns = beNs(b.j.description.identifier); break; }
    for (const it of itemDefs) { if (!ns) ns = beNs(it.j.description.identifier); }
    // 只有实体模型的包（生物附加包）也要能进：拿实体的命名空间当模组名
    if (!ns) for (const n of names) {
      if (!/(^|\/)entity\/[^/]+\.json$/i.test(n)) continue;
      const j = await asJson(n), desc = j && j['minecraft:client_entity'] && j['minecraft:client_entity'].description;
      if (desc && desc.identifier && !/^minecraft:/.test(desc.identifier)) { ns = beNs(desc.identifier); break; }
    }
    if (!ns) throw new Error('这个附加包里没有找到方块、物品或实体的 identifier（不像基岩版附加包）');
    const modId = safe(ns);
    if (modName) modName = String(modName).split(/\r?\n/)[0].trim();
    if (!modName) modName = ns;

    // 贴图：只留用到的，16×16 base64
    const texMap = new Map(), texFiles = {}, usedTex = [];
    const texSize = new Map(); // tN -> [原图宽, 原图高]
    async function useTex(ref, kind) {
      let key = ref;
      let path = null;
      if (typeof ref === 'string') {
        const map = kind === 'item' ? itemTex : terrain;
        if (map[ref]) path = map[ref];
        else if (/\.png$/i.test(ref) || ref.indexOf('/') >= 0) path = ref;
        else if (map[key]) path = map[key];
      }
      if (!path && key) path = key;
      if (texMap.has(path || key)) return texMap.get(path || key);
      const pn = path ? findByPath(path) : null;
      if (!pn) return null;
      if (texMap.has(pn)) return texMap.get(pn);
      try {
        const bytes = await entries.get(pn)();
        const im = await shrink16(bytes);
        if (!im) return null;
        const name = 't' + usedTex.length;
        texFiles[name + '.png'] = u8b64(im.px);
        texSize.set(name, [im.w, im.h]);
        usedTex.push(name);
        texMap.set(pn, name); texMap.set(path || key, name);
        return name;
      } catch (e) { return null; }
    }

    // ---- 基岩版模型（geometry）：方块与实体共用同一套 cube/uv 数据 ----
    // 之前基岩方块一律按整块 cube 画、实体完全丢弃，凡是带自定义 geometry 的模组模型都会“显示异常/看不见”。
    const geoByName = new Map();
    for (const n of names) {
      if (!/\.geo\.json$/i.test(n)) continue;
      const j = await asJson(n);
      const arr = j && j['minecraft:geometry'];
      if (!Array.isArray(arr)) continue;
      for (const g of arr) {
        const id = g && g.description && g.description.identifier;
        if (id) geoByName.set(id, g);
      }
    }
    // 一张面在 16×16 图集里的 uv：基岩 uv 是原贴图上的像素
    const beFace = (u, tw, th) => {
      if (!u || !Array.isArray(u.uv)) return null;
      const x = u.uv[0], y = u.uv[1], w = (u.uv_size && u.uv_size[0]) || 0, h = (u.uv_size && u.uv_size[1]) || 0;
      return [x / tw * 16, y / th * 16, (x + w) / tw * 16, (y + h) / th * 16];
    };
    function geoElements(geo, tex) {
      const d = (geo && geo.description) || {}, tw = d.texture_width || 16, th = d.texture_height || 16;
      const els = [];
      const walk = (bone) => {
        for (const c of (bone.cubes || [])) {
          const o = c.origin || [0, 0, 0], sz = c.size || [0, 0, 0];
          const from = [o[0], o[1], o[2]];
          const to = [o[0] + Math.abs(sz[0]), o[1] + Math.abs(sz[1]), o[2] + Math.abs(sz[2])];
          if (to[0] === from[0] || to[1] === from[1] || to[2] === from[2]) continue; // 零厚度装饰面不参与
          const faces = {};
          const uv = c.uv;
          for (const f of ['north', 'south', 'east', 'west', 'up', 'down']) {
            let fu = null;
            if (uv && !Array.isArray(uv) && uv[f]) fu = beFace(uv[f], tw, th);
            faces[f] = { texture: tex, uv: fu || [0, 0, 16, 16] };
          }
          const el = { from, to, faces, bone: bone.name || '' };
          if (c.rotation && c.pivot && (c.rotation[0] || c.rotation[1] || c.rotation[2])) {
            const [rx, ry, rz] = c.rotation;
            const axis = Math.abs(rx) >= Math.abs(ry) && Math.abs(rx) >= Math.abs(rz) ? 'x' : Math.abs(ry) >= Math.abs(rz) ? 'y' : 'z';
            const angle = axis === 'x' ? rx : axis === 'y' ? ry : rz;
            el.rotation = { origin: c.pivot, axis, angle: Math.max(-45, Math.min(45, angle)) };
          }
          els.push(el);
        }
        for (const b of (bone.bones || [])) walk(b); // 少数包用嵌套 bones 写
      };
      for (const b of (geo.bones || [])) walk(b);
      return els;
    }
    // 基岩版实体的 geometry 用的是原版模型坐标（常见 -8..32，甚至 -180 这种骨骼坐标），
    // 而网页版的“模型方块”只接受 0..16 的像素空间。以前直接把这些坐标塞进方块，模型
    // 会被方块边界裁掉、看不见或者只剩下一个角。这里把整只生物等比缩放到方块内并居中。
    const fitEntityElements = (els) => {
      if (!els || !els.length) return els;
      // 一只生物模型里常有挂件、特效方块或骨骼坐标偏得很远的零件（例如 -180 的骨骼）。
      // 如果按“所有方块”的整体包围盒缩放，主体会被压成一根细线，看起来像模型坏了。
      // 先找体积最大的一块（通常是身体），只把离它不太远的主体部分当缩放基准；远处零件照旧保留，
      // 超出方块部分会被裁掉，但不会把整只生物压扁。
      const info = els.map((e) => {
        const dx = Math.abs(e.to[0] - e.from[0]), dy = Math.abs(e.to[1] - e.from[1]), dz = Math.abs(e.to[2] - e.from[2]);
        return { e, c: [(e.from[0] + e.to[0]) / 2, (e.from[1] + e.to[1]) / 2, (e.from[2] + e.to[2]) / 2], dim: Math.max(dx, dy, dz, 1e-3), vol: dx * dy * dz };
      });
      // 优先用躯干 / 身体骨骼当基准，而不是“体积最大的一块”（大型模型里常有一块藏在 -100 的装饰方块）
      const named = info.filter((q) => /(^|_)(body|torso|waist|hip|chest|upperbody|lowerbody)(_|$)/i.test(q.e.bone || ''));
      const limb = info.filter((q) => /body|torso|waist|hip|chest|head|neck|arm|leg|hand|foot|thigh|shin|skull/i.test(q.e.bone || ''));
      let seed = named.length ? named[0] : (limb.length ? limb[0] : info[0]);
      for (const q of (named.length ? named : limb.length ? limb : info)) if (q.vol > seed.vol) seed = q;
      const radius = Math.max(seed.dim * 3.2, 24);
      let core = info.filter((q) => {
        const d = Math.hypot(q.c[0] - seed.c[0], q.c[1] - seed.c[1], q.c[2] - seed.c[2]);
        return d <= radius && q.dim <= radius * 4;
      });
      if (!core.length) core = info;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (const q of core) {
        for (const p of [q.e.from, q.e.to]) {
          if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0];
          if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1];
          if (p[2] < z0) z0 = p[2]; if (p[2] > z1) z1 = p[2];
        }
      }
      const dx = Math.max(x1 - x0, 1e-3), dy = Math.max(y1 - y0, 1e-3), dz = Math.max(z1 - z0, 1e-3);
      const k = 15 / Math.max(dx, dy, dz);
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
      const tx = (x) => (x - cx) * k + 8;
      const ty = (y) => (y - y0) * k + 0.5;
      const tz = (z) => (z - cz) * k + 8;
      // 离主体太远的骨骼零件直接丢掉（它们本来就在 -180 这种位置，缩放后会变成穿出方块的尖刺）
      const keep = info.filter((q) => Math.hypot(q.c[0] - seed.c[0], q.c[1] - seed.c[1], q.c[2] - seed.c[2]) <= radius * 2);
      const picked = keep.length ? keep.map((q) => q.e) : els;
      return picked.map((e) => {
        const r = Object.assign({}, e, { from: [tx(e.from[0]), ty(e.from[1]), tz(e.from[2])], to: [tx(e.to[0]), ty(e.to[1]), tz(e.to[2])] });
        if (e.rotation) r.rotation = Object.assign({}, e.rotation, { origin: [tx(e.rotation.origin[0]), ty(e.rotation.origin[1]), tz(e.rotation.origin[2])] });
        return r;
      });
    };
    const geoOf = (v) => {
      if (!v) return null;
      if (typeof v === 'string') return geoByName.get(v) || null;
      const id = v.identifier || v.default || (v.geometries && v.geometries.default);
      return id ? geoByName.get(id) || null : null;
    };

    // 方块
    const blocks = {};
    let skipped = 0;
    step('正在转换基岩版方块…');
    for (const { j } of blockDefs) {
      const id = j.description.identifier, key = modId + '_' + beName(id), comp = j.components || {};
      const mi = comp['minecraft:material_instances'];
      if (!mi) { skipped++; continue; }
      const pick = (dir) => mi[dir] || (dir !== 'up' && dir !== 'down' ? mi.side : undefined) || mi['*'];
      const dirs = ['up', 'down', 'north', 'south', 'west', 'east'];
      const texs = {};
      let ok = true;
      for (const d of dirs) { const m = pick(d); const t = m ? await useTex(m.texture, 'block') : null; if (!t) { ok = false; break; } texs[d] = t; }
      if (!ok) { skipped++; continue; }
      const sec = comp['minecraft:destructible_by_mining'] ? Number(comp['minecraft:destructible_by_mining'].seconds_to_destroy) : 1.5;
      const bd = { name: dnOf(j) || nameFor(id, 'block'), hardness: sec > 0 ? sec : 1.5, shape: 'cube', textures: texs };
      // minecraft:geometry：按模型元件画，不再压成整块 cube（枪匠台、家具、机器这类模型才能看出形状）
      const geo = geoOf(comp['minecraft:geometry']);
      const els = geo ? geoElements(geo, texs.north || texs.up || texs.side) : null;
      if (els && els.length) { bd.shape = 'model'; bd.model = { elements: els }; bd.texture = texs.north || texs.up; }
      if (mi['*'] && mi['*'].render_method && mi['*'].render_method !== 'opaque') bd.transparent = true;
      blocks[key] = bd;
    }

    // 枪械：按 identifier 尾名认（krep:car15 / krep:car15_emp 等）
    const GUN_KIND = /(?:^|_)(car15|m16|mp5|g3|m9|l85|pkm|tabukar|tabuksr)(?:_emp)?$/;
    const gunOf = (id) => { const k = beName(id), m = GUN_KIND.exec(k); return m ? { kind: m[1], empty: /_emp$/.test(k) } : null; };

    // 物品
    const items = {};
    step('正在转换基岩版物品…');
    for (const { j } of itemDefs) {
      const id = j.description.identifier, key = modId + '_' + beName(id), comp = j.components || {};
      const icon = comp['minecraft:icon'];
      const ref = icon && (typeof icon === 'string' ? icon : icon.texture);
      const t = await useTex(ref, 'item');
      if (!t) { skipped++; continue; }
      const gun = gunOf(id);
      const stack = gun ? 1 : (comp['minecraft:max_stack_size'] ? Number(comp['minecraft:max_stack_size']) : 64);
      items[key] = { name: dnOf(j) || nameFor(id, 'item'), texture: t, stack: stack || 64 };
      if (gun) items[key].gun = gun;
      // 基岩版的 on_use（尤其手机这类 ActionFormData 界面）转换器不执行脚本；
      // 写个 ui 字段，游戏里右键 / 点“使用”时打开网页版的互动界面，而不是毫无反应。
      const onUse = comp['minecraft:on_use'] || comp['minecraft:on_use_on'] || comp['minecraft:custom_components'];
      if (/smartphone/i.test(id)) items[key].ui = 'smartphone';
      else if (onUse) items[key].ui = 'generic';
    }

    // ---- 实体（生物）模型：现在是“生物模型”方块 ----
    // 引擎的生物类型（MOB_TYPES）与渲染模型都是内置的，脚本模组没法新建会走路的生物；
    // 但模型、贴图、骨骼是数据，可以原样做成可摆放的静态模型方块，至少不再“看不见”。
    let entityModels = 0;
    for (const n of byEnd(/(^|\/)entity\/[^/]+\.json$/i)) {
      const j = await asJson(n);
      const desc = j && j['minecraft:client_entity'] && j['minecraft:client_entity'].description;
      if (!desc || !desc.identifier || /^minecraft:/.test(desc.identifier)) continue;
      const geo = geoOf(desc.geometry);
      if (!geo) continue;
      const tx = desc.textures && (typeof desc.textures === 'string' ? desc.textures : (desc.textures.default || Object.values(desc.textures)[0]));
      const t = await useTex(tx, 'block');
      if (!t) continue;
      const els = fitEntityElements(geoElements(geo, t));
      if (!els.length) continue;
      const eid = desc.identifier, short = beName(eid);
      const key = modId + '_model_' + short;
      if (blocks[key]) continue;
      const dn = lang['entity.' + eid + '.name'] || lang['entity.' + eid.replace(/:/g, '.') + '.name'] || beName(eid).replace(/_/g, ' ');
      blocks[key] = { name: '生物模型·' + dn, hardness: 0.8, shape: 'model', model: { elements: els }, texture: t, solid: false };
      // 刷怪蛋：引擎没有自定义生物，蛋会放下上面的静态模型（名字里写明）
      const egg = 'e' + usedTex.length;
      texFiles[egg + '.png'] = u8b64(eggPixels(desc.spawn_egg && desc.spawn_egg.base_color, desc.spawn_egg && desc.spawn_egg.overlay_color));
      usedTex.push(egg);
      items[key + '_egg'] = { name: '刷怪蛋·' + dn + '（模型）', texture: egg, stack: 64, statue: key };
      entityModels++;
    }

    // 配方
    const recipes = [];
    const mapId = (v) => {
      if (v == null) return null;
      if (v instanceof Object) v = v.item || v;
      if (typeof v !== 'string') return null;
      const parts = v.split(':'), k = beName(v);
      if (parts.length > 1 && parts[0] === 'minecraft') return (typeof BID !== 'undefined' && BID[k] !== undefined) || (typeof ITEM_KEY !== 'undefined' && ITEM_KEY[k] !== undefined) ? k : null;
      if (parts.length > 1 && parts[0] !== ns) return null;
      const key = modId + '_' + k;
      if (blocks[key] || items[key]) return key;
      if (parts.length === 1 && ((typeof BID !== 'undefined' && BID[k] !== undefined) || (typeof ITEM_KEY !== 'undefined' && ITEM_KEY[k] !== undefined))) return k;
      return null;
    };
    const listIng = (v) => Array.isArray(v) ? v.map((x) => mapId(x)) : [mapId(v)];
    step('正在转换基岩版配方…');
    for (const n of byEnd(/(^|\/)recipes\/[^/]+\.json$/i)) {
      const j = await asJson(n); if (!j) continue;
      const r = j['minecraft:recipe_shaped'] || j['minecraft:recipe_shapeless'] || j['minecraft:recipe_furnace'];
      if (!r) continue;
      const out = mapId(r.result || r.output);
      if (!out) continue;
      const cnt = (r.result && r.result.count) || r.count || 1;
      if (j['minecraft:recipe_shaped'] && r.pattern) {
        const keys = {}; let ok = true;
        for (const c in (r.key || {})) { const ing = listIng(r.key[c]); if (!ing[0]) { ok = false; break; } keys[c] = ing.length === 1 ? ing[0] : ing; }
        if (ok) recipes.push({ type: 'shaped', pattern: r.pattern, key: keys, result: out, count: cnt });
      } else if (j['minecraft:recipe_shapeless'] && r.ingredients) {
        const list = r.ingredients.map((x) => mapId(x)).filter(Boolean);
        if (list.length === r.ingredients.length) recipes.push({ type: 'shapeless', ingredients: list, result: out, count: cnt });
      } else if (j['minecraft:recipe_furnace']) {
        const inp = mapId(r.input);
        if (inp) recipes.push({ type: 'smelting', input: inp, result: out, xp: 0.1, time: 200 });
      }
    }

    if (!Object.keys(blocks).length && !Object.keys(items).length) throw new Error('这个基岩版附加包里没有能转换的方块/物品（需要 material_instances 或 minecraft:icon）');

    const usedB = new Set((typeof BLOCK_DATA !== 'undefined' ? BLOCK_DATA : []).map((b) => b.id));
    const usedI = new Set((typeof ITEM_DATA !== 'undefined' ? ITEM_DATA : []).map((b) => b.id));
    const local = typeof LocalMods !== 'undefined' ? LocalMods.list().map((m) => LocalMods.get(m.id)).filter(Boolean) : [];
    for (const m of local) if (m.ids) { for (const k in m.ids.blocks || {}) usedB.add(m.ids.blocks[k]); for (const k in m.ids.items || {}) usedI.add(m.ids.items[k]); }
    const idsB = {}, idsI = {}; let nb = 6200, ni = 40000;
    for (const k in blocks) { while (usedB.has(nb)) nb++; idsB[k] = nb; usedB.add(nb); }
    for (const k in items) { while (usedI.has(ni)) ni++; idsI[k] = ni; usedI.add(ni); }

    const prelude = { ids: { blocks: idsB, items: idsI }, textures: usedTex, name: modName, version: (await (async () => { for (const n of names) if (/manifest\.json$/i.test(n)) { const m = await asJson(n); if (m) return (m.header && m.header.version) || ''; } return ''; })()) };
    const data = 'OpusMC._prelude(' + JSON.stringify(modId) + ', ' + JSON.stringify(prelude) + ');\n' + 'OpusMC.data(' + JSON.stringify(modId) + ', ' + JSON.stringify({ blocks, items, recipes }) + ');\n';
    let bytes = data.length; for (const k in texFiles) bytes += texFiles[k].length;
    return { id: modId, name: modName, version: String(prelude.version || ''), data, tex: texFiles, ids: prelude.ids, blocks: Object.keys(blocks).length, items: Object.keys(items).length, recipes: recipes.length, entityModels, skipped, bytes, at: Date.now(), bedrock: true };
  }

  async function looksBedrock(buf) {
    try {
      const root = zipEntries(buf);
      const direct = (names) => ({
        man: names.some((n) => /manifest\.json$/i.test(n)),
        res: names.some((n) => /(^|\/)(blocks|items)\/[^/]+\.json$/i.test(n)) || names.some((n) => /terrain_texture\.json$/i.test(n)) ||
          names.some((n) => /(^|\/)entity\/[^/]+\.json$/i.test(n)) || names.some((n) => /\.geo\.json$/i.test(n)),
        java: names.some((n) => /fabric\.mod\.json|META-INF\/mods\.toml|META-INF\/neoforge\.mods\.toml/i.test(n)),
      });
      const r = direct([...root.keys()]);
      if (r.java) return false;
      if (r.man && r.res) return true;
      // .mcaddon 外层常常只套着 .mcpack：拆开再判断（改名成 .zip 也能认出来）
      let hit = false;
      for (const [n, get] of root) {
        if (!/\.(mcpack|mcaddon|zip)$/i.test(n)) continue;
        try {
          const sub = zipEntries(await get());
          const s2 = direct([...sub.keys()]);
          if (!s2.java && ((s2.man && s2.res) || /terrain_texture\.json$/i.test([...sub.keys()].join('|')))) { hit = true; break; }
        } catch (e) { }
      }
      return hit;
    } catch (e) { return false; }
  }

  async function convertAny(file, onStep) {
    if (/\.(mcaddon|mcpack)$/i.test(file.name || '')) return convertBedrock(file, onStep);
    const buf = new Uint8Array(await file.arrayBuffer());
    if (await looksBedrock(buf)) return convertBedrock(file, onStep);
    return convert(file, onStep);
  }

  return { convert, convertBedrock, convertAny };
})();
window.ModConverter = ModConverter;
