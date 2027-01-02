'use strict';
// ---------------------------------------------------------------------------
// 本地存档文件（网页版自制格式，离线可用）：
//   EditWorldScreen 的「进行备份」把这个世界导出成一个 .opusmc 文件；
//   CreateWorldScreen「游戏」页的「导入备份存档」把它读回来，变成一个普通的新世界。
//
// 格式（体积优先）：
//   [0..3]  魔数：'OSV1'
//   [4]     标志位：1 = 后面的负载是 gzip
//   [5..]   负载 = UTF-8 JSON：
//             { magic:'OPUSMC-SAVE', v:1, at, meta:<世界记录>,
//               chunks:{ overworld:[…], nether:[…], end:[…] } }
//           每个区块 { x, z, b, m, w? }，b/m/w 是存进 IndexedDB 的 RLE 数组的 base64
//   区块只导出「已经生成并保存过」的那些：没去过的地形下次按种子重新生成，所以文件能很小。
// ---------------------------------------------------------------------------
const SaveShare = (() => {
  // 文件头：只用 'OSV1'。
  const HEAD = [0x4F, 0x53, 0x56, 0x31]; // 'OSV1'
  const MAGIC = 'OPUSMC-SAVE';
  const okMagic = (m) => m === MAGIC;
  const okHead = (b) => b[0] === HEAD[0] && b[1] === HEAD[1] && b[2] === HEAD[2] && b[3] === HEAD[3];
  const DIMS = [['overworld', ''], ['nether', '~nether'], ['end', '~end'], ['sky', '~sky']];

  // ---- base64 <-> 数组 ----
  function toB64(arr) {
    if (!arr || !arr.length) return '';
    const u8 = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
    let s = '';
    const step = 0x8000;
    for (let i = 0; i < u8.length; i += step) s += String.fromCharCode.apply(null, u8.subarray(i, i + step));
    return btoa(s);
  }
  function fromB64(s, kind) {
    if (!s) return kind === 'w' ? new Uint32Array(0) : new Uint16Array(0);
    if (typeof s !== 'string') throw new Error('区块数据不是 base64 字符串');
    let bin;
    try { bin = atob(s); } catch (e) { throw new Error('区块 base64 已损坏'); }
    const n = bin.length, u8 = new Uint8Array(n);
    for (let i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
    if (kind === 'w') {
      // Uint32Array needs a byte length that is a multiple of 4
      if (n % 4) throw new Error('水位数据长度不对（不是 4 的倍数）');
      return new Uint32Array(u8.buffer, 0, n >> 2);
    }
    if (n % 2) throw new Error('区块数据长度不对（不是 2 的倍数）');
    return new Uint16Array(u8.buffer, 0, n >> 1);
  }

  // 备份文件在写进数据库之前先整体校验：坏文件、截断文件不会先建一个“看起来有、其实空”的世界。
  function validatePack(pack) { return inspectPack(pack).total; }
  function inspectPack(pack) {
    if (!pack || !okMagic(pack.magic) || !pack.meta || typeof pack.meta !== 'object') throw new Error('存档文件已损坏');
    const chunks = pack.chunks;
    if (!chunks || typeof chunks !== 'object') throw new Error('存档里没有区块数据');
    // Some older backups have no generation flag. The encoded chunk height
    // distinguishes the original 256 layers from the newer 384-layer format.
    let total = 0, gen = Number(pack.meta.gen || 0);
    if (![0, 1, 2].includes(gen)) throw new Error('无法识别的存档地形版本');
    for (const [dim] of DIMS) {
      const list = chunks[dim];
      if (list == null) continue;
      if (!Array.isArray(list)) throw new Error('存档的 ' + dim + ' 区块列表已损坏');
      const seen = new Set();
      for (const c of list) {
        if (!c || typeof c !== 'object') throw new Error('存档里有损坏的区块记录');
        const { x, z } = c;
        if (!Number.isInteger(x) || !Number.isInteger(z)) throw new Error('区块坐标缺失或无效');
        const key = x + ',' + z;
        if (seen.has(key)) throw new Error(dim + ' 区块坐标重复: ' + key);
        seen.add(key);
        if (x < -32768 || x > 32767 || z < -32768 || z > 32767) throw new Error('区块坐标超出范围: ' + c.x + ',' + c.z);
        if (typeof c.b !== 'string' || !c.b || typeof c.m !== 'string') throw new Error('区块 ' + x + ',' + z + ' 缺少方块数据');
        if (c.w != null && typeof c.w !== 'string') throw new Error('区块 ' + x + ',' + z + ' 的水位数据已损坏');
        // 真正解码一次，长度/字符坏在这里就报，而不是写到一半才炸
        // Valid base64 can still contain a truncated sequence of (value, count)
        // pairs. The decoder silently fills missing cells with air.
        for (const field of [c.b, c.m]) {
          const runs = fromB64(field);
          let n = 0;
          for (let i = 1; i < runs.length; i += 2) {
            if (!runs[i]) throw new Error('区块 ' + x + ',' + z + ' 含无效重复次数');
            n += runs[i];
          }
          if (!gen && (n === 65536 || n === 98304)) gen = n === 65536 ? 1 : 2;
          if (runs.length % 2 || n !== (gen === 2 ? 98304 : 65536))
            throw new Error(dim + ' 区块 ' + x + ',' + z + ' 数据长度异常，请检查备份');
        }
        if (c.w) for (const cell of fromB64(c.w, 'w')) {
          if (cell >= (gen === 2 ? 98304 : 65536)) throw new Error('区块 ' + key + ' 水位坐标超出范围');
        }
        total++;
      }
    }
    return { total, gen };
  }

  // ---- gzip（浏览器支持就压，不支持就存明文；标志位记着）----
  async function gzipBytes(bytes) {
    const st = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
    return new Uint8Array(await new Response(st).arrayBuffer());
  }
  async function gunzipBytes(bytes) {
    const st = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(st).arrayBuffer());
  }

  // ---- 区块键（DB: id + ':' + cx + ':' + cz；DB.chunkKeys 返回 ckey 数字）----
  const keyX = (k) => Math.floor(k / 65536) - 32768;
  const keyZ = (k) => (k % 65536) - 32768;

  // ---- 打包一个世界 ----
  async function packWorld(id, onStep) {
    const meta = await DB.getWorld(id);
    if (!meta) throw new Error('找不到这个世界');
    const plain = typeof DB.plain === 'function' ? DB.plain(meta) : meta;
    if (!plain || plain.id !== id) throw new Error('这个世界读不出来');
    const pack = { magic: MAGIC, v: 1, at: Date.now(), meta: plain, chunks: {} };
    const live = (typeof game !== 'undefined' && game && game.world) ? game : null;
    for (const [dim, suffix] of DIMS) {
      const sid = id + suffix;
      let keys;
      try { keys = await DB.chunkKeys(sid); } catch (e) { throw new Error('读取 ' + dim + ' 的区块列表失败: ' + (e && e.message || e)); }
      const list = [];
      let n = 0;
      for (const k of keys) {
        const cx = keyX(k), cz = keyZ(k);
        let rec;
        try { rec = await DB.getChunk(sid, cx, cz); } catch (e) { throw new Error('读取区块 ' + cx + ',' + cz + ' 失败: ' + (e && e.message || e)); }
        if (!rec || !rec.b || !rec.b.length || !rec.m || !rec.m.length)
          throw new Error(dim + ' 区块 ' + cx + ',' + cz + ' 数据不完整，已中止备份');
        const c = { x: cx, z: cz, b: toB64(rec.b), m: toB64(rec.m) };
        if (rec.w && rec.w.length) c.w = toB64(rec.w);
        list.push(c);
        if (onStep && ++n % 48 === 0) { onStep(n, keys.size); await new Promise((r) => setTimeout(r, 0)); }
      }
      if (!list.length && live && live.state === 'play' && live.worldMeta && live.worldMeta.id === id && (live.dim || 'overworld') === dim && live.world.chunks && typeof encodeChunk === 'function') {
        for (const ch of live.world.chunks.values()) {
          if (!ch) continue;
          const rec = encodeChunk(ch);
          if (!rec || !rec.b) continue;
          const c = { x: ch.cx | 0, z: ch.cz | 0, b: toB64(rec.b), m: toB64(rec.m) };
          if (rec.w && rec.w.length) c.w = toB64(rec.w);
          list.push(c);
        }
        if (list.length && onStep) onStep(list.length, list.length);
      }
      pack.chunks[dim] = list;
    }
    return pack;
  }

  function safeName(s) { return String(s || '世界').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60) || '世界'; }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';

  // 打包成一个 .opusmc 文件的字节（云存档上传 / 导出下载共用）。返回 { name, bytes, meta, size, chunks }
  async function buildFile(id, onStep) {
    const pack = await packWorld(id, onStep);
    const total = validatePack(pack);
    if (!total) throw new Error('这个世界没有可导出的区块数据（未进入或尚未生成地形），请先进入该世界再导出');
    let body = new TextEncoder().encode(JSON.stringify(pack));
    let gz = false;
    if (typeof CompressionStream === 'function') {
      try { body = await gzipBytes(body); gz = true; } catch (e) { gz = false; }
    }
    const head = new Uint8Array([HEAD[0], HEAD[1], HEAD[2], HEAD[3], gz ? 1 : 0]);
    const bytes = new Uint8Array(head.length + body.length);
    bytes.set(head, 0); bytes.set(body, head.length);
    return { name: safeName(pack.meta.name) + '.opusmc', bytes, meta: pack.meta, size: bytes.length, chunks: total };
  }

  // 导出到浏览器下载。返回 { name, size, copied, chunks }
  async function exportWorld(id, onStep) {
    const file = await buildFile(id, onStep);
    const blob = new Blob([file.bytes], { type: 'application/octet-stream' });
    download(blob, file.name);
    let copied = false;
    if (typeof copyText === 'function') {
      try {
        const raw = file.bytes, step = 0x8000;
        let bin = '';
        for (let i = 0; i < raw.length; i += step) bin += String.fromCharCode.apply(null, raw.subarray(i, i + step));
        const text = 'OpusMC 存档备份 ' + file.name + '\n' + btoa(bin);
        copied = await Promise.race([copyText(text), new Promise((r) => setTimeout(() => r(false), 5000))]);
      } catch (e) { copied = false; }
    }
    return { name: file.name, size: file.size, copied: !!copied, chunks: file.chunks };
  }

  // ---- 读文件 / 读内存字节（导入备份、云存档下载共用） ----
  async function readBytes(raw) {
    const buf = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (buf.length < 6 || !okHead(buf)) throw new Error('这不是 OpusMC 的存档文件（.opusmc）');
    const flag = buf[4];
    let body = buf.subarray(5);
    if (flag & 1) {
      if (typeof DecompressionStream !== 'function') throw new Error('当前浏览器不支持解压这个存档，请换新版浏览器');
      body = await gunzipBytes(body);
    }
    let pack;
    try { pack = JSON.parse(new TextDecoder().decode(body)); } catch (e) { throw new Error('存档文件已损坏'); }
    if (!pack || !okMagic(pack.magic) || !pack.meta) throw new Error('存档文件已损坏');
    return pack;
  }
  async function readFile(file) { return readBytes(new Uint8Array(await file.arrayBuffer())); }

  function decodedRecord(c) {
    const rec = { b: fromB64(c.b), m: fromB64(c.m) };
    if (c.w) rec.w = fromB64(c.w, 'w');
    return rec;
  }
  // A fresh import can write in batches because no existing world is at risk.
  async function writeChunks(pack, id, onStep) {
    let total = 0, done = 0;
    for (const [dim, suffix] of DIMS) {
      const list = (pack.chunks && pack.chunks[dim]) || [];
      total += list.length;
      const sid = id + suffix;
      for (let i = 0; i < list.length; i += 48) {
        const batch = [];
        for (const c of list.slice(i, i + 48)) {
          batch.push([c.x, c.z, decodedRecord(c)]);
        }
        await DB.putChunks(sid, batch);
        done += batch.length;
        if (onStep) { onStep(done, total); await new Promise((r) => setTimeout(r, 0)); }
      }
    }
    if (done !== total) throw new Error('区块没有全部写入（' + done + '/' + total + '）');
    return done;
  }

  // ---- 导入：写成一个新的世界（新 id，绝不覆盖现有存档）----
  async function importPack(pack, onStep) {
    const { total, gen } = inspectPack(pack);
    if (!total) throw new Error('这个备份里没有区块数据，无法导入');
    const base = pack.meta;
    const id = 'w' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36).padStart(2, '0');
    const meta = { ...base, id, created: Date.now(), lastPlayed: Date.now() };
    meta.gen = gen;
    // 列表中已有同名世界时加个后缀，免得两个世界分不清
    try {
      const list = await DB.listWorlds();
      const names = new Set(list.map((w) => w.name));
      if (names.has(meta.name)) {
        let k = 0, cand = meta.name + '（导入）';
        while (names.has(cand)) { k++; cand = meta.name + '（导入' + (k + 1) + '）'; }
        meta.name = cand;
      }
    } catch (e) { }
    try {
      // 先写区块，全部成功才登记世界：中途失败不会留下一个空壳/半截世界
      const done = await writeChunks(pack, id, onStep);
      if (done !== total) throw new Error('只写入了 ' + done + '/' + total + ' 个区块');
      await DB.putWorld(meta);
      return { meta, chunks: done };
    } catch (e) {
      try { await DB.deleteWorld(id); } catch (_) { }
      throw new Error('导入失败，已清理未完成的世界: ' + (e && e.message || e));
    }
  }

  // ---- 覆盖恢复：用存档内容替换已存在的世界（保留它原来的 id 和名字）----
  async function restoreWorld(pack, id, name, onStep) {
    const { total, gen } = inspectPack(pack);
    if (!total) throw new Error('这个备份里没有区块数据，无法恢复');
    const meta = { ...pack.meta, id, name, lastPlayed: Date.now() };
    meta.gen = gen;
    await DB.replaceWorld(meta, DIMS.map(([, suffix]) => id + suffix), function* () {
      let done = 0;
      for (const [dim, suffix] of DIMS) for (const c of pack.chunks[dim] || []) {
        yield [id + suffix + ':' + c.x + ':' + c.z, decodedRecord(c)];
        if (++done % 48 === 0 && onStep) onStep(done, total);
      }
    });
    return { meta, chunks: total };
  }

  return { exportWorld, buildFile, readBytes, readFile, importPack, restoreWorld, packWorld, validatePack, fmtSize };
})();
