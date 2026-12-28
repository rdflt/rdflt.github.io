'use strict';
// ---------------------------------------------------------------------------
// 本地模组（导入的 Java / 基岩版模组转换出来的数据，以及玩家自己写的 JS 模组）：
// 存在 localStorage 里，开机时把数据脚本、代码脚本和贴图直接塞进页面（单文件版没有 mods/ 目录可读）。
// 数据按 OpusMC.data / OpusMC.js 注册，代码按 OpusMC.code 注册，和官方内置模组走同一套。
// ---------------------------------------------------------------------------
(function () {
  const KEY = 'opusmc:localmods';
  const ID = /^[a-z][a-z0-9_]{1,31}$/;

  function read() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { s = null; }
    if (!s || typeof s !== 'object') s = { v: 1, mods: {} };
    if (!s.mods) s.mods = {};
    return s;
  }
  function write(s) { localStorage.setItem(KEY, JSON.stringify(s)); }
  function list() {
    const s = read(), out = [];
    for (const id in s.mods) {
      const m = s.mods[id];
      if (!m || (!m.data && !m.code)) continue;
      out.push({
        id, name: m.name || id, version: m.version || '', author: m.author || '', brief: m.brief || m.description || '',
        blocks: m.blocks || 0, items: m.items || 0, enabled: m.enabled !== false, bytes: m.bytes || 0, at: m.at || 0,
        bedrock: !!m.bedrock, js: !!m.js, ids: m.ids || null,
      });
    }
    return out.sort((a, b) => (b.at || 0) - (a.at || 0));
  }
  function get(id) { return read().mods[id] || null; }
  const dirty = new Set();      // 这次页面里改过的本地模组（导入 / 启停 / 删除）：进世界前要重载
  function markDirty(id) { if (id) dirty.add(id); }
  function save(mod) {
    if (!mod || !ID.test(String(mod.id || ''))) throw new Error('模组 ID 不合规：' + (mod && mod.id));
    const s = read();
    s.mods[mod.id] = mod;
    write(s); // (存不下会 throw，调用方告诉玩家)
    markDirty(mod.id);
  }
  function remove(id) { const s = read(); delete s.mods[id]; write(s); markDirty(id); }
  function setEnabled(id, on) { const s = read(); if (s.mods[id]) { s.mods[id].enabled = !!on; write(s); markDirty(id); } }
  function enabledIds() { return list().filter((m) => m.enabled).map((m) => m.id); }
  // 这次页面启动时没有注入、或这次页面里改过（导入 / 启停 / 删除）的本地模组：进世界或建世界前要整页重载一次
  function pending() {
    const on = new Set(bootIds), out = [];
    for (const m of list()) if (dirty.has(m.id) || m.enabled !== on.has(m.id)) out.push(m);
    for (const id of dirty) if (!out.some((m) => m.id === id)) out.push({ id, name: id, enabled: false, bytes: 0 });
    return out;
  }
  // 开机时自动分配的编号 / 方块物品数量：下一次打开详情就有正确数字
  function updateIds(id, ids) {
    if (!ids) return;
    try { const s = read(); if (s.mods[id]) { s.mods[id].ids = ids; write(s); } } catch (e) { }
  }
  function updateStats(id, blocks, items) {
    try { const s = read(); if (s.mods[id]) { s.mods[id].blocks = blocks | 0; s.mods[id].items = items | 0; write(s); } } catch (e) { }
  }

  // ---- JS 模组文件：// @id xxx 开头的脚本（@name / @version / @author / @description 可选）----
  // 也支持脚本里写 OpusMC.js({ id:'xxx', ... }) 或 OpusMC.code('xxx', ...)，没有头注释时从文件名的英文部分推 ID。
  const cleanId = (v) => {
    let s = String(v || '').toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    if (!s) return '';
    if (!/^[a-z]/.test(s)) s = 'js_' + s;
    if (s.length < 2) s += '_m';
    return s.slice(0, 32);
  };
  const hash36 = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36).slice(0, 6);
  };
  function parseMeta(text, file) {
    const head = String(text || '').slice(0, Math.min(8192, String(text || '').length));
    const meta = {};
    const lines = head.split(/\r?\n/).slice(0, 48);
    for (const line of lines) {
      let m = /^\s*(?:\/\/+|#|\*|--)\s*@(id|modid|name|version|author|description|desc|license)\s*[=:]\s*(.*)$/i.exec(line);
      if (!m) m = /^\s*(?:\/\/+|#|\*|--)\s*@(id|modid|name|version|author|description|desc|license)\s+(.+)$/i.exec(line);
      if (m) { meta[m[1].toLowerCase()] = m[2].trim().replace(/^["']|["']$/g, ''); continue; }
      m = /^\s*(?:\/\/+|#|\*|--)\s*@mod\s+(.+)$/i.exec(line);
      if (m) {
        const kv = /([a-z_]+)\s*=\s*("[^"]*"|'[^']*'|[^\s]+)/gi, s = m[1];
        let q; while ((q = kv.exec(s))) meta[q[1].toLowerCase()] = q[2].replace(/^["']|["']$/g, '');
      }
    }
    const codeId = /OpusMC\.code\s*\(\s*['"]([a-z][a-z0-9_]{1,31})['"]/i.exec(head);
    const jsId = /OpusMC\.js\s*\(\s*\{[\s\S]{0,900}?\bid\s*:\s*['"]([a-z][a-z0-9_]{1,31})['"]/i.exec(head);
    const base = String((file && file.name) || '').replace(/\.[^.]+$/, '');
    const ascii = base.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    let id = cleanId(meta.id || meta.modid || (codeId && codeId[1]) || (jsId && jsId[1]) || ascii);
    if (!ID.test(id)) id = cleanId(ascii) || ('jsmod_' + hash36(base));
    if (!ID.test(id)) id = 'jsmod_' + hash36(base);
    const name = String(meta.name || base || id).trim().slice(0, 40);
    const author = String(meta.author || '本地玩家').trim().slice(0, 24);
    const version = String(meta.version || '1.0.0').trim().slice(0, 20);
    const description = String(meta.description || meta.desc || 'JS 模组：用 OpusMC API 写的脚本。').trim().slice(0, 120);
    return { id, name, author, version, description, license: String(meta.license || '').trim() };
  }
  const JSMods = {
    meta: parseMeta,
    async read(file, onStep) {
      const step = (s) => { try { onStep && onStep(s); } catch (e) { } };
      step('正在读取 JS 模组…');
      const text = await file.text();
      if (!text || !text.trim()) throw new Error('JS 文件是空的');
      if (text.length > 4 * 1024 * 1024) throw new Error('JS 模组太大（超过 4 MB），浏览器存不下');
      const meta = parseMeta(text, file);
      try { new Function(text); } catch (e) { throw new Error('JS 语法错误：' + String(e && e.message || e)); }
      step('正在保存 JS 模组…');
      return {
        id: meta.id, name: meta.name, version: meta.version, author: meta.author,
        brief: meta.description, description: meta.description, license: meta.license,
        js: true, data: text, code: '', tex: {}, ids: null,
        blocks: 0, items: 0, recipes: 0, bytes: text.length, at: Date.now(), src: String(file.name || ''),
      };
    },
  };

  // ---- 开机注入：数据脚本 / 代码脚本进 __MODSRC__，贴图进 __MF（单文件版的取文件垫片读它）----
  const bootIds = [];
  (function inject() {
    const s = read();
    window.__LOCAL_MODS__ = {};
    for (const id in s.mods) {
      const m = s.mods[id];
      if (!m || (!m.data && !m.code) || m.enabled === false || !ID.test(id)) continue;
      try {
        window.__MODSRC__ = window.__MODSRC__ || {};
        if (m.data) window.__MODSRC__[id + '.data'] = m.data;
        if (m.code) window.__MODSRC__[id + '.code'] = m.code;
        window.__MF = window.__MF || {};
        const tex = m.tex || {};
        for (const fn in tex) window.__MF['mods/' + id + '/textures/' + fn] = tex[fn];
        window.__LOCAL_MODS__[id] = { name: m.name || id, js: !!m.js };
        bootIds.push(id);
      } catch (e) { console.warn('本地模组注入失败：' + id, e); }
    }
  })();

  // ---- 让模组系统把这些 id 当成本地已装的模组 ----
  if (typeof Mods !== 'undefined') {
    // （单文件构建会把 stage 换成 __MODSRC__ 查表；这里再包一层，兼容源码/网页两种）
    Mods.stage = function (name) {
      for (const id of this.active) {
        const src = (window.__MODSRC__ || {})[id + '.' + name];
        if (src) document.write('<script>' + String(src).replace(/<\/script/gi, '<\\/script') + '</script>');
        // 本地模组没有 data.js / code.js 文件，不要再去请求一个不存在的路径
        else if (!(window.__LOCAL_MODS__ && window.__LOCAL_MODS__[id])) document.write('<script src="' + this.dir(id) + name + '.js"><\/script>');
      }
    };
    // 本地模组永远跟着页面走：不参与“换世界时该用哪些模组”的比较
    const localSet = new Set(bootIds);
    Mods.localIds = () => [...localSet];
    const origSame = Mods.same.bind(Mods);
    Mods.same = (a, b) => origSame((a || []).filter((x) => !localSet.has(x)), (b || []).filter((x) => !localSet.has(x)));
    const origDownloaded = Mods.isDownloaded.bind(Mods);
    Mods.isDownloaded = (id) => localSet.has(id) || origDownloaded(id);
    const origName = Mods.nameOf.bind(Mods);
    Mods.nameOf = (id) => { const m = window.__LOCAL_MODS__ && window.__LOCAL_MODS__[id]; return (m && m.name) || origName(id); };
    // 世界生成 / 区块 Worker 只需要真实模组目录里的 data.js；本地模组的数据已内联在页面里，传给 Worker 只会 404 然后回退主线程
    Mods.workerQuery = function () {
      const ids = (this.active || []).filter((x) => !localSet.has(x));
      return ids.length ? '?mods=' + ids.join(',') : '';
    };
    for (const id of bootIds) if (!Mods.active.includes(id)) Mods.active.push(id);
  }

  window.JSMods = JSMods;
  window.LocalMods = { KEY, read, write, list, get, save, remove, setEnabled, enabledIds, pending, updateIds, updateStats, bootIds };
})();
