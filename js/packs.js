'use strict';
// ---------------------------------------------------------------------------
// 材质包（原版资源包 zip，26.2 格式）：assets/minecraft/textures/block|item/*.png
// 导入后按贴图名替换游戏里同名的 16×16 贴图（渲染器的纹理阵列与图标一起更新，不用重启）。
// 包存在存档数据库的 packs 里；当前启用的包记在 localStorage，下次打开自动套用。
// ---------------------------------------------------------------------------
const ResourcePacks = (() => {
  const KEY = 'mcjs-pack-current';
  const memStore = new Map();
  let base = null;          // 原生贴图快照（tileData 的拷贝），用于“恢复原版”
  let touching = new Set(); // 当前包覆盖过的贴图名
  let touchedAll = new Set(); // 从上次恢复原版以来被任何包覆盖过的贴图名

  // ---- 存储：优先 IndexedDB 的 packs，存不了就用 localStorage，再不行就只在这次打开里有效 ----
  async function storePut(p) {
    if (typeof DB !== 'undefined' && DB.backend === 'idb') {
      try { await DB.tx('packs', 'readwrite', (s) => s.put(p, p.id)); return; } catch (e) { console.warn('材质包存入数据库失败', e); }
    }
    try { localStorage.setItem('mcjs:pack:' + p.id, JSON.stringify(p)); return; } catch (e) { }
    memStore.set(p.id, p);
  }
  async function storeAll() {
    if (typeof DB !== 'undefined' && DB.backend === 'idb') {
      try { return (await DB.tx('packs', 'readonly', (s) => s.getAll())) || []; } catch (e) { }
    }
    const out = [...memStore.values()];
    try { for (const k of LS.keys('mcjs:pack:')) { const p = LS.get(k); if (p) out.push(p); } } catch (e) { }
    return out;
  }
  async function storeDel(id) {
    memStore.delete(id);
    if (typeof DB !== 'undefined' && DB.backend === 'idb') {
      try { await DB.tx('packs', 'readwrite', (s) => s.delete(id)); } catch (e) { }
    }
    try { localStorage.removeItem('mcjs:pack:' + id); } catch (e) { }
  }
  async function getPack(id) { return (await storeAll()).find((p) => p.id === id) || null; }
  const currentId = () => { try { return localStorage.getItem(KEY); } catch (e) { return null; } };

  // ---- zip：读中央目录，stored 直接取，deflate 交给 NBT.inflate ----
  function zipEntries(buf) {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('不是有效的 zip 文件');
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

  // ---- 一张 png → 16×16 的 dataURL（高清包按比例缩到 16，动画贴图取第一帧）----
  // 一张贴图 16×16 的 RGBA 存成 base64（不用 PNG 再编码一次，省很多时间，也省空间）
  let pcv = null, pcx = null;
  function pixCanvas() {
    if (!pcv) { pcv = document.createElement('canvas'); pcv.width = pcv.height = 16; pcx = pcv.getContext('2d', { willReadFrequently: true }); }
    return pcx;
  }
  function b64FromBytes(u8) { let s = ''; const n = 0x8000; for (let i = 0; i < u8.length; i += n) s += String.fromCharCode.apply(null, u8.subarray(i, i + n)); return btoa(s); }
  function bytesFromB64(b) { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
  async function tileThumb(bytes) {
    let im;
    const blob = new Blob([bytes], { type: 'image/png' });
    if (typeof createImageBitmap === 'function') { try { im = await createImageBitmap(blob); } catch (e) { im = null; } }
    if (!im) {
      im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('贴图读不出来')); i.src = URL.createObjectURL(blob); })
        .catch(() => null);
    }
    if (!im) return null;
    const cx = pixCanvas();
    const s = Math.min(im.width || 16, im.height || 16) || 16;
    cx.imageSmoothingEnabled = false;
    cx.clearRect(0, 0, 16, 16);
    cx.drawImage(im, 0, 0, s, s, 0, 0, 16, 16);
    if (im.close) im.close();
    return b64FromBytes(cx.getImageData(0, 0, 16, 16).data);
  }
  // 存的可能是新的像素 base64，也可能是旧版本的 dataURL
  async function tilePixels(v) {
    if (typeof v === 'string' && v.slice(0, 5) === 'data:') return pixels(v);
    return bytesFromB64(v);
  }
  async function pixels(dataURL) {
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('贴图读不出来')); i.src = dataURL; });
    const cx = pixCanvas();
    cx.imageSmoothingEnabled = false; cx.clearRect(0, 0, 16, 16); cx.drawImage(im, 0, 0, 16, 16, 0, 0, 16, 16);
    return cx.getImageData(0, 0, 16, 16).data;
  }

  // ---- 导入一个原版资源包 zip ----
  async function importZip(file, onStep) {
    const buf = new Uint8Array(await file.arrayBuffer());
    const all = zipEntries(buf);
    // 原版资源包、Java 模组的 jar 都按 assets/<命名空间>/textures/block|item/*.png 取图；
    // 模组的贴图按文件名对到游戏里同名贴图（文件在哪个命名空间不影响）
    const cands = [];
    for (const [path, get] of all) {
      const at = path.indexOf('assets/');
      if (at < 0) continue;
      const parts = path.slice(at + 7).split('/'); // <命名空间>/textures/block|item/...
      if (parts.length < 4 || parts[1] !== 'textures' || (parts[2] !== 'block' && parts[2] !== 'item')) continue;
      const file = parts[parts.length - 1];
      if (!/\.png$/i.test(file)) continue;
      const name = file.slice(0, -4);
      const tile = parts[2] === 'item' ? 'i_' + name : name;
      if (typeof ASSETS === 'undefined' || !ASSETS.tiles || ASSETS.tiles[tile] === undefined) continue;
      if (!cands.some((c) => c.tile === tile)) cands.push({ tile, get });
    }
    // 是不是 Java 模组（里面有 .class / fabric.mod.json 之类），顺手读一下模组名
    let classes = 0;
    for (const path of all.keys()) if (path.endsWith('.class')) classes++;
    let modName = '';
    try {
      const metaKey = ['fabric.mod.json', 'META-INF/neoforge.mods.toml', 'META-INF/mods.toml'].find((k) => all.has(k));
      if (metaKey) {
        let txt = new TextDecoder('utf-8').decode(await all.get(metaKey)());
        if (metaKey.endsWith('.json')) { const j = JSON.parse(txt); modName = (j.name || j.id || '').toString(); }
        else { const m2 = /displayName\s*=\s*"([^"]+)"/.exec(txt) || /modId\s*=\s*"([^"]+)"/.exec(txt); if (m2) modName = m2[1]; }
      }
    } catch (e) { }
    const models = await parseModels(all);
    if (!cands.length && !Object.keys(models).length) {
      throw new Error(classes ? '这个 Java 模组里没有能对上的贴图或方块模型（网页版不能运行模组代码，只能借用它包里同名的贴图和模型）' : '这个文件里没有能用的贴图，也没有能对上的方块模型（贴图应在 assets/.../textures/block 或 item 下）');
    }
    const tiles = {};
    let done = 0;
    for (const c of cands) {
      try {
        const b = await c.get();
        const url = await tileThumb(b);
        if (url) tiles[c.tile] = url;
      } catch (e) { /* 单张贴图坏了就跳过 */ }
      if (onStep && ++done % 20 === 0) { onStep(done, cands.length); await new Promise((r) => setTimeout(r, 0)); }
    }
    // 方块贴图也更新同名的物品图标（石头的物品图标等）
    for (const name of Object.keys(tiles)) {
      if (name.startsWith('i_')) continue;
      const ik = 'i_' + name;
      if (ASSETS.tiles[ik] !== undefined && !(ik in tiles)) tiles[ik] = tiles[name];
    }
    const pack = {
      id: 'p' + Date.now().toString(36),
      name: (modName || file.name.replace(/\.(zip|mcpack|jar)$/i, '')),
      at: Date.now(), bytes: file.size, tiles, models,
      java: classes > 0, classes,
    };
    await storePut(pack);
    return { ...pack, count: Object.keys(tiles).length };
  }

  // ---- Java 资源包里的方块模型（OptiFine 那种“更好的草”就只改模型，没有贴图）----
  // 只处理能落到已有贴图上的改动：模型某个面用的贴图名，游戏里本来就有这张贴图。
  const MODEL_FACES = ['west', 'east', 'down', 'up', 'north', 'south'];
  const CUBE_TPL = {
    'cube_bottom_top': { down: '#bottom', up: '#top', north: '#side', south: '#side', west: '#side', east: '#side' },
    'cube_all': { down: '#all', up: '#all', north: '#all', south: '#all', west: '#all', east: '#all' },
    'cube': { down: '#down', up: '#up', north: '#north', south: '#south', west: '#west', east: '#east' },
  };
  const texName = (v) => { let s = String(v || '').replace(/^minecraft:/, ''); const i = s.indexOf('block/'); if (i >= 0) s = s.slice(i + 6); return s.replace(/^block\//, ''); };
  async function parseModels(all) {
    const jm = new Map(); // 模型名 -> json（assets/<ns>/models/ 下的）
    const bs = new Map(); // 方块名 -> blockstates json
    const td = new TextDecoder('utf-8');
    for (const [path, get] of all) {
      try {
        if (path.indexOf('assets/') < 0 || !path.endsWith('.json')) continue;
        const rel = path.slice(path.indexOf('assets/') + 7).replace(/^[^/]+\//, '');
        if (rel.startsWith('models/')) jm.set(rel.slice(7, -5), JSON.parse(td.decode(await get())));
        else if (rel.startsWith('blockstates/')) bs.set(rel.slice(12, -5), JSON.parse(td.decode(await get())));
      } catch (e) { }
    }
    const getModel = (nm) => jm.get(nm) || jm.get('block/' + nm.replace(/^block\//, '')) || jm.get(nm.replace(/^block\//, '')) || null;
    function chainOf(name) {
      const out = []; let cur = String(name || '').replace(/^minecraft:/, ''), guard = 0;
      while (cur && guard++ < 8 && !out.some((c) => c.name === cur)) {
        const j = getModel(cur); out.push({ name: cur, json: j || null });
        cur = j && j.parent ? String(j.parent).replace(/^minecraft:/, '') : '';
      }
      return out;
    }
    function texOf(ref, chain) {
      let v = String(ref || ''), guard = 0;
      while (v.charAt(0) === '#' && guard++ < 8) {
        const key = v.slice(1); let found;
        for (const c of chain) if (c.json && c.json.textures && c.json.textures[key] !== undefined) { found = c.json.textures[key]; break; }
        if (found === undefined) return null; v = String(found);
      }
      return v;
    }
    function facesOf(name) {
      const chain = chainOf(name); if (!chain.length || !chain[0].json) return null;
      const tex = {}; // 根 -> 子合并，子的优先
      for (let i = chain.length - 1; i >= 0; i--) { const j = chain[i].json; if (j && j.textures) for (const k in j.textures) tex[k] = j.textures[k]; }
      let el = null;
      for (const c of chain) if (c.json && c.json.elements && c.json.elements.length) { el = c.json.elements; break; }
      const faces = {};
      let tint = false;
      if (el) {
        for (const e of el) { if (!e.faces) continue; for (const d in e.faces) { if (faces[d]) continue; const f = e.faces[d]; const t = texOf(f && f.texture, chain); if (t) { faces[d] = texName(t); if (f && f.tintindex !== undefined) tint = true; } } }
      } else {
        const base = chain[chain.length - 1].name.replace(/^block\//, '');
        const tpl = CUBE_TPL[base];
        if (!tpl) return null;
        for (const d in tpl) { const t = texOf(tpl[d], chain); if (t) faces[d] = texName(t); }
      }
      if (!faces.up && !faces.north && !faces.west) return null;
      return { faces, tint };
    }
    const models = {};
    for (const [bname, st] of bs) {
      const id = typeof BID !== 'undefined' ? BID[bname] : undefined;
      if (id === undefined) continue;
      let mname = null;
      try {
        const v = st && st.variants; if (v) { for (const k in v) { const e = Array.isArray(v[k]) ? v[k][0] : v[k]; if (e && e.model) { mname = e.model; break; } } }
      } catch (e) { }
      const f = facesOf(mname || bname);
      if (!f) continue;
      const ok = MODEL_FACES.every((d) => !f.faces[d] || (typeof ASSETS !== 'undefined' && ASSETS.tiles[f.faces[d]] !== undefined));
      if (!ok) continue;
      models[bname] = { faces: f.faces, tint: f.tint };
    }
    return models;
  }
  let modelOrig = null; // 被模型包改过的方块：原样存一份，恢复原版用
  function applyModels(pack, game) {
    const models = pack && pack.models; if (!models) return 0;
    let n = 0;
    if (!modelOrig) modelOrig = new Map();
    for (const bkey in models) {
      const id = typeof BID !== 'undefined' ? BID[bkey] : undefined;
      if (id === undefined) continue;
      const b = BLOCKS[id], m = models[bkey];
      if (!modelOrig.has(bkey)) modelOrig.set(bkey, { tex: b.tex.slice(), overlay: b.overlay.slice(), tintSides: b.tintSides });
      for (let k = 0; k < 6; k++) {
        const t = m.faces[MODEL_FACES[k]];
        if (t !== undefined) b.tex[k] = T(t);
      }
      b.overlay = [0, 0, 0, 0, 0, 0];
      if (m.tint) b.tintSides = true;
      n++;
    }
    remesh(game);
    return n;
  }
  function restoreModels(game) {
    let n = 0;
    if (modelOrig) for (const [bkey, o] of modelOrig) {
      const id = typeof BID !== 'undefined' ? BID[bkey] : undefined; if (id === undefined) continue;
      const b = BLOCKS[id];
      b.tex = o.tex.slice(); b.overlay = o.overlay.slice(); b.tintSides = o.tintSides;
      n++;
    }
    modelOrig = null;
    remesh(game);
    return n;
  }
  function remesh(game) {
    const w = game && game.world;
    if (!w || !w.chunks || typeof w.chunks.values !== 'function' || typeof ALL_SECTIONS === 'undefined') return;
    for (const ch of w.chunks.values()) ch.dirty = ALL_SECTIONS;
  }

  // ---- 套用 / 恢复 ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // 进游戏 / 刚开机那一小会儿渲染器可能还没建完贴图数组；等它一下，别让“刚进游戏立刻套材质包”失败
  async function readyRenderer(game) {
    let r = null;
    for (let i = 0; i < 60; i++) {
      r = game && (game.renderer || game.render);
      if (r && r.tileData && r.tileData.length && typeof r.setLayer === 'function') return r;
      await sleep(100);
    }
    return r;
  }
  function rebuildIcons(r) {
    // 贴图数组换了以后，物品 / 手持图标还是开机时烤的那张图集：不重建就会像“材质包没生效”
    try { if (r && typeof r.buildIcons === 'function') r.buildIcons(); } catch (e) { console.warn('材质包图标重建失败', e); }
  }
  async function apply(id, game) {
    const pack = await getPack(id);
    if (!pack) throw new Error('找不到这个材质包');
    if (!game && typeof window !== 'undefined') game = window.game;
    const r = await readyRenderer(game);
    if (!r || !r.tileData || !r.setLayer) throw new Error('游戏画面还没准备好，稍后再试');
    if (!base) base = r.tileData.slice();
    let n = 0;
    touching = new Set();
    for (const [name, url] of Object.entries(pack.tiles)) {
      const k = ASSETS.tiles[name];
      if (k === undefined || k === null) continue;
      const px = await tilePixels(url);
      r.setLayer(k, px);
      touching.add(name); touchedAll.add(name); n++;
    }
    try { applyModels(pack, game); } catch (e) { console.warn('材质包的模型改动套用失败', e); }
    rebuildIcons(r);
    try { localStorage.setItem(KEY, pack.id); } catch (e) { }
    return n;
  }
  async function restore(game) {
    const r = game && game.renderer;
    if (base && r && r.setLayer) {
      for (const name of touchedAll) {
        const k = ASSETS.tiles[name];
        if (k === undefined || k === null) continue;
        r.setLayer(k, base.slice(k * 1024, (k + 1) * 1024));
      }
    } else {
      // 没见过原图就只清掉记录：再打开一次就是原版
    }
    restoreModels(game);
    rebuildIcons(r);
    touching = new Set(); touchedAll = new Set();
    try { localStorage.removeItem(KEY); } catch (e) { }
  }
  // 启动时自动套用上次的包（不阻塞第一帧）
  async function autoApply(renderer) {
    const id = currentId();
    if (!id) return;
    // 开机时存档库可能还没连上，等它一下再读包
    if (typeof DB !== 'undefined' && DB.wait) { try { await DB.wait(); } catch (e) { } }
    let pack = await getPack(id);
    for (let i = 0; i < 8 && !pack; i++) { await new Promise((r) => setTimeout(r, 250)); pack = await getPack(id); }
    if (!pack) return;
    if (!base && renderer && renderer.tileData) base = renderer.tileData.slice();
    let n = 0; touching = new Set();
    for (const [name, url] of Object.entries(pack.tiles)) {
      const k = ASSETS.tiles[name];
      if (k === undefined || k === null) continue;
      try { const px = await tilePixels(url); renderer.setLayer(k, px); touching.add(name); touchedAll.add(name); n++; } catch (e) { }
    }
    try { applyModels(pack, { world: null }); } catch (e) { } // 启动时世界还没进来，套上定义即可，区块加载时自然用新模型
    rebuildIcons(renderer);
    return n;
  }

  async function remove(id) { await storeDel(id); if (currentId() === id) { touching = new Set(); try { localStorage.removeItem(KEY); } catch (e) { } } }

  async function list() {
    const packs = await storeAll();
    const cur = currentId();
    return packs.map((p) => ({ ...p, count: Object.keys(p.tiles || {}).length, current: p.id === cur, java: !!p.java }))
      .sort((a, b) => b.at - a.at);
  }

  // 渲染器建好贴图之后把上次启用的包套上（不 await，第一帧不等它）
  if (typeof Renderer !== 'undefined' && Renderer.prototype && Renderer.prototype.init) {
    const orig = Renderer.prototype.init;
    Renderer.prototype.init = async function () {
      const r = await orig.apply(this, arguments);
      try { if (this.tileData) autoApply(this).catch((e) => console.warn('材质包自动套用失败', e)); } catch (e) { }
      return r;
    };
  }

  return { importZip, apply, restore, remove, list, autoApply, currentId, zipEntries };
})();
