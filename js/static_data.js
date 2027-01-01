'use strict';
// ---------------------------------------------------------------------------
// OpusMC 静态托管版（GitHub Pages）：玩家个人数据导入 / 导出
//   · 玩家数据默认只存在自己的浏览器里（localStorage + IndexedDB「mc-js-clone」）；
//     只有玩家登录服务器后主动点「云端存档」上传，才会把对应世界的 .opusmc 存到该账号的云存档槽位（2 槽 × 25 MB）
//   · 右下角「💾 玩家数据」→ 导出为一个 .json 文件（设置、AI 配置、服务器配置、全部世界/区块/资源包）
//   · 换设备/清缓存前导出，在新设备打开同一页面后「导入玩家数据」即可原样恢复
// 只在浏览器里工作，不依赖 NativeBridge；APK 版不需要它（APK 用系统下载 + 文件存储）。
// ---------------------------------------------------------------------------
(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.OpusStaticData) return;
  const APP = 'opusmc-player-data', VER = 1;
  const LS_KEEP = /^(mcjs|opus|opusmc-|mc-js)/;      // 属于本游戏 / 本补丁的 localStorage 键
  // 2.4.6: only this game's keys belong in a player-data file. 登录令牌 / 一次性导航数据 are not settings or
  // worlds: exporting them leaked the session token, and clearLS() used to log the player out on import.
  const LS_SKIP = /^(__mcjs_test|mcjs-account|mcjs-nav)$/;

  // ---------- base64 工具（分块，避免大数组爆栈） ----------
  function b64(u8) {
    let s = '', CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  }
  function unb64(str) {
    const bin = atob(str || ''), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function blobToB64(blob) {
    return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => { const s = String(fr.result || ''); res(s.slice(s.indexOf(',') + 1)); }; fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
  }

  // ---------- 把任意存储值编码为 JSON 可存的东西（TypedArray / ArrayBuffer / Blob / Date / Map / Set / undefined） ----------
  async function enc(v, seen) {
    if (v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v;
    if (v === undefined) return { __t: 'u' };
    if (typeof v === 'bigint') return { __t: 'bi', d: String(v) };
    if (typeof v !== 'object') return { __t: 'u' };
    if (v instanceof Uint8Array) return { __t: 'u8', d: b64(v) };
    if (v instanceof ArrayBuffer) return { __t: 'u8', d: b64(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) return { __t: 'v', n: v.constructor.name, d: b64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) };
    if (typeof Blob !== 'undefined' && v instanceof Blob) return { __t: 'blob', m: v.type || '', d: await blobToB64(v) };
    if (v instanceof Date) return { __t: 'date', d: v.toISOString() };
    if (v instanceof RegExp) return { __t: 're', d: String(v) };
    if (v instanceof Map) { const out = []; for (const [k, x] of v) out.push([await enc(k, seen), await enc(x, seen)]); return { __t: 'map', d: out }; }
    if (v instanceof Set) { const out = []; for (const x of v) out.push(await enc(x, seen)); return { __t: 'set', d: out }; }
    if (seen.has(v)) return { __t: 'u' };
    seen.add(v);
    if (Array.isArray(v)) { const out = []; for (const x of v) out.push(await enc(x, seen)); seen.delete(v); return out; }
    const out = {};
    for (const k of Object.keys(v)) { try { out[k] = await enc(v[k], seen); } catch (e) { out[k] = { __t: 'u' }; } }
    seen.delete(v);
    return out;
  }
  function dec(v) {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(dec);
    switch (v.__t) {
      case 'u': return undefined;
      case 'bi': return BigInt(v.d);
      case 'u8': return unb64(v.d);
      case 'v': {
        const b = unb64(v.d); const C = { Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array }[v.n];
        if (!C) return b;
        try { return new C(b.buffer, 0, Math.floor(b.byteLength / (C.BYTES_PER_ELEMENT || 1))); } catch (e) { return b; }
      }
      case 'blob': return new Blob([unb64(v.d)], { type: v.m || '' });
      case 'date': return new Date(v.d);
      case 're': { const m = /^\/(.*)\/([a-z]*)$/.exec(v.d || ''); return m ? new RegExp(m[1], m[2]) : new RegExp(v.d || ''); }
      case 'map': return new Map((v.d || []).map(([k, x]) => [dec(k), dec(x)]));
      case 'set': return new Set((v.d || []).map(dec));
    }
    const o = {};
    for (const k of Object.keys(v)) o[k] = dec(v[k]);
    return o;
  }

  // ---------- localStorage ----------
  function dumpLS() {
    const o = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || !LS_KEEP.test(k) || LS_SKIP.test(k)) continue; // (same-origin pages of other projects are not ours)
        o[k] = localStorage.getItem(k);
      }
    } catch (e) { }
    return o;
  }
  function clearLS() {
    try {
      const drop = [];
      for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k && LS_KEEP.test(k) && !LS_SKIP.test(k)) drop.push(k); }
      drop.forEach((k) => localStorage.removeItem(k));
    } catch (e) { }
  }

  // ---------- IndexedDB（存档数据库 mc-js-clone：worlds / chunks / packs） ----------
  async function dumpIDB() {
    const out = { ok: false, stores: {} };
    if (typeof indexedDB === 'undefined') return out;
    let db = null;
    try {
      if (typeof DB !== 'undefined' && DB.conn) db = await DB.conn();
      else db = await new Promise((res, rej) => { const r = indexedDB.open('mc-js-clone'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
      if (!db || !db.objectStoreNames) return out;
      for (const store of Array.from(db.objectStoreNames)) {
        const rows = [];
        await new Promise((res, rej) => {
          let rq;
          try { rq = db.transaction(store, 'readonly').objectStore(store).openCursor(); } catch (e) { return res(); }
          rq.onsuccess = () => {
            const c = rq.result;
            if (!c) return res();
            let val = c.value;
            if (val && typeof val === 'object' && !(val instanceof Blob) && 'value' in val && Object.keys(val).length === 1) val = val.value; // 带 keyPath 的记录
            rows.push([c.key, val]);
            c.continue();
          };
          rq.onerror = () => res();
        });
        out.stores[store] = rows;
      }
      out.ok = true;
    } catch (e) { out.err = String(e && e.message || e); }
    return out;
  }
  async function restoreIDB(stores) {
    const names = Object.keys(stores || {});
    if (!names.length) return { ok: true, n: 0 };
    let db = null;
    try {
      if (typeof DB !== 'undefined' && DB.conn) db = await DB.conn();
      else {
        db = await new Promise((res, rej) => {
          const r = indexedDB.open('mc-js-clone');
          r.onupgradeneeded = () => { const d = r.result; for (const s of names) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, s === 'worlds' ? { keyPath: 'id' } : undefined); };
          r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
        });
      }
      let n = 0;
      for (const store of names) {
        const rows = stores[store] || [];
        if (!db.objectStoreNames.contains(store)) {
          // 当前数据库没有这个仓库：关掉升一级建出来
          const ver = db.version + 1; try { db.close(); } catch (e) { }
          db = await new Promise((res, rej) => {
            const r = indexedDB.open('mc-js-clone', ver);
            r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains(store)) d.createObjectStore(store, store === 'worlds' ? { keyPath: 'id' } : undefined); };
            r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('数据库被其他页面占用'));
          });
        }
        const keyPath = store === 'worlds' ? 'id' : null;
        await new Promise((res, rej) => {
          const tx = db.transaction(store, 'readwrite'), os = tx.objectStore(store);
          try { os.clear(); } catch (e) { }
          for (const [k, raw] of rows) {
            const val = dec(raw);
            try { if (keyPath) os.put(val); else os.put(val, k); n++; } catch (e) { console.warn('导入记录失败', store, k, e); }
          }
          tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('事务中止'));
        });
      }
      try { if (typeof DB !== 'undefined' && db) DB.db = db; } catch (e) { }
      return { ok: true, n };
    } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
  }

  // ---------- 导出 ----------
  async function exportData(onStep) {
    const step = (t) => { try { onStep && onStep(t); } catch (e) { } };
    step('读取设置…');
    const ls = dumpLS();
    step('读取存档数据库…');
    const idb = await dumpIDB();
    step('打包…');
    const encStores = {};
    let worlds = 0, chunks = 0, packs = 0;
    if (idb.ok) {
      for (const store of Object.keys(idb.stores)) {
        const rows = idb.stores[store]; encStores[store] = [];
        for (const [k, v] of rows) {
          encStores[store].push([await enc(k, new WeakSet()), await enc(v, new WeakSet())]);
          if (store === 'worlds') worlds++; else if (store === 'chunks') chunks++; else if (store === 'packs') packs++;
        }
      }
    }
    const data = {
      app: APP, v: VER, exportedAt: new Date().toISOString(), game: 'OpusMC 2.5.5 静态托管版',
      ua: navigator.userAgent.slice(0, 160),
      summary: { worlds, chunks, packs, lsKeys: Object.keys(ls).length, idb: !!idb.ok },
      ls, idb: idb.ok ? { stores: encStores } : null,
    };
    step('生成文件…');
    const json = JSON.stringify(data);
    const name = 'OpusMC-玩家数据-' + new Date().toISOString().slice(0, 10).replace(/-/g, '') + '.json';
    if (typeof OpusServer === 'undefined' || !OpusServer.hasBridge || !OpusServer.hasBridge()) {
      // 浏览器：<a download>
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' })); a.download = name;
      document.body.appendChild(a); a.click(); setTimeout(() => { try { URL.revokeObjectURL(a.href); a.remove(); } catch (e) { } }, 4000);
    } else {
      // APK 壳：交给壳的保存逻辑
      try { NativeBridge.saveFile(name, 'application/json', json); } catch (e) { }
    }
    return { name, size: json.length, worlds, chunks, packs, lsKeys: Object.keys(ls).length, idb: !!idb.ok };
  }

  // ---------- 导入 ----------
  async function importData(text, onStep) {
    const step = (t) => { try { onStep && onStep(t); } catch (e) { } };
    let data = null;
    try { data = JSON.parse(text); } catch (e) { throw new Error('不是有效的 JSON 文件'); }
    if (!data || data.app !== APP) throw new Error('这不是 OpusMC 玩家数据文件（缺少 app 标记）');
    if (typeof data.v !== 'number' || data.v > VER) throw new Error('数据文件版本太新（v' + data.v + '），请更新页面后再导入');
    if (!data.ls || typeof data.ls !== 'object') throw new Error('数据文件里没有玩家设置数据');
    step('写入设置数据…');
    clearLS();
    let nls = 0;
    for (const k of Object.keys(data.ls)) {
      // (ignore unrelated keys and login/transient keys from old or hand-edited files: never clobber another
      //  site on the same origin, and keep the current browser's login session intact)
      if (!LS_KEEP.test(k) || LS_SKIP.test(k)) continue;
      try { localStorage.setItem(k, String(data.ls[k])); nls++; } catch (e) { }
    }
    let idbr = { ok: true, n: 0 };
    if (data.idb && data.idb.stores) { step('写入存档数据库…'); idbr = await restoreIDB(data.idb.stores); }
    return { lsKeys: nls, idb: idbr, summary: data.summary || {} };
  }

  // ---------- 右下角悬浮面板 ----------
  const css = `
#osdBtn{position:fixed;right:8px;bottom:34px;z-index:9998;background:rgba(28,28,34,.88);color:#ffd966;border:1px solid rgba(255,217,102,.55);
  border-radius:16px;padding:5px 11px;font:12px/1.3 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;cursor:pointer;
  box-shadow:0 2px 8px rgba(0,0,0,.45);user-select:none;-webkit-tap-highlight-color:transparent;opacity:.82}
#osdBtn.osd-rot{right:auto;left:40px}
#osdBtn:hover{opacity:1}
#osdMask{position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:none;align-items:center;justify-content:center}
#osdMask.on{display:flex}
#osdPanel{width:min(340px,92vw);max-height:88vh;overflow:auto;background:#1e1e26;color:#e8e8ea;border:1px solid #55556a;border-radius:10px;
  padding:14px 16px 12px;font:13px/1.55 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.6)}
#osdPanel h3{margin:0 0 6px;font-size:15px;color:#ffd966}
#osdPanel p{margin:6px 0;color:#b9b9c6;font-size:12px}
#osdPanel button{display:block;width:100%;margin:7px 0;padding:8px 10px;border-radius:7px;border:1px solid #6b6b85;background:#2d2d3a;color:#eee;
  font:inherit;font-size:13px;cursor:pointer}
#osdPanel button:hover{background:#3a3a4c}
#osdPanel button.gold{border-color:#c8a23c;color:#ffd966}
#osdPanel button:disabled{opacity:.5;cursor:default}
#osdStat{min-height:18px;margin-top:6px;font-size:12px;color:#8fd18f;white-space:pre-wrap;word-break:break-all}
#osdStat.bad{color:#ff8a8a}`;

  function mount() {
    if (document.getElementById('osdBtn')) return;
    if (!document.body) { setTimeout(mount, 200); return; }
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    const btn = document.createElement('div'); btn.id = 'osdBtn'; btn.textContent = '💾 玩家数据'; btn.title = 'OpusMC 静态托管版：导出 / 导入你的本地数据';
    const mask = document.createElement('div'); mask.id = 'osdMask';
    mask.innerHTML = `<div id="osdPanel"><h3>本地玩家数据（默认保存在本机浏览器）</h3>
      <p>存档、设置、AI 配置、资源包默认都保存在你自己的浏览器里；清浏览器数据 / 换设备前请先导出备份。登录服务器后可在「单人游戏 → 世界列表 → 云端」手动上传云存档（2 槽 × 25 MB）。</p>
      <button class="gold" id="osdEx">导出玩家数据（.json）</button>
      <button id="osdIm">导入玩家数据（选择 .json 文件）</button>
      <p>导入会<b>覆盖</b>当前浏览器里本游戏的全部世界与设置。单世界的备份/恢复仍可在「编辑世界」里用 .opusmc 备份 / 导出原版存档。</p>
      <input type="file" id="osdFile" accept=".json,application/json" style="display:none">
      <div id="osdStat"></div>
      <button id="osdClose">关闭</button></div>`;
    document.body.appendChild(btn); document.body.appendChild(mask);
    // 2.4.2: never cover the touch HUD while actually playing; it stays one tap away as soon as a menu/pause is open.
    let lastRot = null;
    const syncBtn = () => {
      try {
        // 2.4.3: hidden during every play-state screen too (pause / chat / inventory / options...): the pill covered the
        // bottom-right Send / Done keys there. It stays on the title and world-list pages (the main page), as documented.
        const g = window.game, hide = !!(g && g.state === 'play');
        if (hide && mask.classList.contains('on')) mask.classList.remove('on');
        btn.style.display = hide ? 'none' : '';
        // 2.4.2: a phone held upright has the stage turned 90°; keep the pill on the stage's bottom-right corner
        const rot = !!(typeof Stage !== 'undefined' && Stage.rot);
        if (rot !== lastRot) { lastRot = rot; btn.classList.toggle('osd-rot', rot); }
      } catch (e) { }
      requestAnimationFrame(syncBtn);
    };
    requestAnimationFrame(syncBtn);
    const stat = mask.querySelector('#osdStat');
    const say = (t, bad) => { stat.textContent = t || ''; stat.className = bad ? 'bad' : ''; };
    const ex = mask.querySelector('#osdEx'), im = mask.querySelector('#osdIm'), file = mask.querySelector('#osdFile');
    btn.onclick = () => { mask.classList.add('on'); say(''); };
    mask.querySelector('#osdClose').onclick = () => mask.classList.remove('on');
    mask.onclick = (e) => { if (e.target === mask) mask.classList.remove('on'); };
    ex.onclick = async () => {
      ex.disabled = true;
      try { const r = await exportData((s) => say(s)); say('已导出：' + r.name + '\n（' + (r.size / 1024).toFixed(1) + ' KB，' + r.worlds + ' 个世界 / ' + r.chunks + ' 个区块 / ' + r.packs + ' 个资源包 / ' + r.lsKeys + ' 项设置）'); if (typeof Sound !== 'undefined' && Sound.click) Sound.click(); }
      catch (e) { say('导出失败：' + String(e && e.message || e), true); }
      ex.disabled = false;
    };
    im.onclick = () => { file.value = ''; file.click(); };
    file.onchange = async () => {
      const f = file.files && file.files[0]; if (!f) return;
      im.disabled = true;
      try {
        say('读取文件…');
        const text = await f.text();
        const pre = JSON.parse(text);
        if (!pre || pre.app !== APP) throw new Error('这不是 OpusMC 玩家数据文件');
        const sm = pre.summary || {};
        if (!window.confirm('导入这份数据会覆盖当前浏览器里本游戏的全部世界与设置（' + (sm.worlds || '?') + ' 个世界 / ' + (sm.chunks || '?') + ' 个区块 / ' + (sm.lsKeys || '?') + ' 项设置，导出于 ' + String(pre.exportedAt || '未知时间').slice(0, 16).replace('T', ' ') + '）。\n\n确定导入吗？')) { say('已取消导入'); im.disabled = false; return; }
        const r = await importData(text, (s) => say(s));
        if (!r.idb.ok) throw new Error('设置已写入，但存档数据库写入失败：' + (r.idb.err || '未知错误'));
        say('导入完成：' + r.lsKeys + ' 项设置 / ' + r.idb.n + ' 条存档记录，正在刷新页面…');
        setTimeout(() => { try { location.reload(); } catch (e) { } }, 600);
      } catch (e) { say('导入失败：' + String(e && e.message || e), true); im.disabled = false; }
    };
  }

  window.OpusStaticData = { APP, VER, exportData, importData, dumpLS, dumpIDB, _enc: enc, _dec: dec };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => setTimeout(mount, 400));
  else setTimeout(mount, 400);
})();