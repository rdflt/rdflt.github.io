'use strict';
// ---------------------------------------------------------------------------
// 1.7.1 · 导出为「原版存档」（.zip，Java 版 Anvil 结构，1.21.4 数据版本 4189）
//   世界目录结构：
//     level.dat（gzip NBT：LevelName/Seed/Time/Spawn/GameType/GameRules/Player/WorldGenSettings）
//     region/r.X.Z.mca  entities/r.X.Z.mca        主世界
//     DIM-1/region/...  DIM-1/entities/...        下界
//     DIM1/region/...   DIM1/entities/...         末地
//   区块复用 export.js（RoomExport.build 的 vanilla 模式）：方块状态调色板 + 3D 群系 + 方块实体 + 实体 + 玩家。
//   解压到原版 .minecraft/saves/<名字>/ 即可在原版客户端（1.21.4+）或支持导入的服务器里打开。
// ---------------------------------------------------------------------------
const VanillaExport = (() => {
  const DV = 4189; // 1.21.4
  const enc = new TextEncoder();

  // ---- CRC32 ----
  let CT = null;
  function crc32(u8) {
    if (!CT) { CT = new Uint32Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); CT[i] = c >>> 0; } }
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CT[(c ^ u8[i]) & 255] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  async function deflateRaw(u8) {
    if (typeof CompressionStream !== 'function') return null;
    try {
      const cs = new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(cs).arrayBuffer());
    } catch (e) { return null; }
  }

  // ---- ZIP（store / deflate-raw，UTF-8 文件名，无 zip64：>4GB 才需要）----
  async function makeZip(entries, onStep) {
    const parts = []; let off = 0; const cd = [];
    let i = 0;
    const d = new Date();
    const dosTime = ((d.getHours() & 31) << 11) | ((d.getMinutes() & 63) << 5) | ((d.getSeconds() >> 1) & 31);
    const dosDate = (((d.getFullYear() - 1980) & 127) << 9) | (((d.getMonth() + 1) & 15) << 5) | (d.getDate() & 31);
    for (const [path, data] of entries) {
      const name = enc.encode(path), crc = crc32(data);
      let method = 0, body = data;
      if (data.length > 256) { const df = await deflateRaw(data); if (df && df.length < data.length) { method = 8; body = df; } }
      const lh = new Uint8Array(30 + name.length), dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true); dv.setUint16(6, 0x0800, true); dv.setUint16(8, method, true);
      dv.setUint16(10, dosTime, true); dv.setUint16(12, dosDate, true); dv.setUint32(14, crc, true);
      dv.setUint32(18, body.length, true); dv.setUint32(22, data.length, true); dv.setUint16(26, name.length, true); dv.setUint16(28, 0, true);
      lh.set(name, 30);
      const ch = new Uint8Array(46 + name.length), cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true); cv.setUint16(10, method, true);
      cv.setUint16(12, dosTime, true); cv.setUint16(14, dosDate, true); cv.setUint32(16, crc, true);
      cv.setUint32(20, body.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, name.length, true);
      cv.setUint16(30, 0, true); cv.setUint16(32, 0, true); cv.setUint16(34, 0, true); cv.setUint16(36, 0, true); cv.setUint32(38, 0, true); cv.setUint32(42, off, true);
      ch.set(name, 46);
      parts.push(lh, body); cd.push(ch); off += lh.length + body.length;
      i++; if (onStep && (i & 7) === 0) { onStep(i / entries.length, '正在压缩 ' + i + ' / ' + entries.length); await new Promise((r) => setTimeout(r, 0)); }
    }
    const cdSize = cd.reduce((a, c) => a + c.length, 0);
    const eo = new Uint8Array(22), ev = new DataView(eo.buffer);
    ev.setUint32(0, 0x06054b50, true); ev.setUint16(4, 0, true); ev.setUint16(6, 0, true); ev.setUint16(8, cd.length, true); ev.setUint16(10, cd.length, true);
    ev.setUint32(12, cdSize, true); ev.setUint32(16, off, true); ev.setUint16(20, 0, true);
    const total = off + cdSize + 22, out = new Uint8Array(total); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    for (const c of cd) { out.set(c, o); o += c.length; }
    out.set(eo, o);
    return out;
  }

  // 把种子字符串变成原版的 64 位 long：纯数字直接用，其它字符串做 64 位 FNV 哈希
  function seedLong(s) {
    s = String(s == null ? '' : s).trim();
    if (/^-?\d{1,18}$/.test(s)) return BigInt(s);
    let h = 0xcbf29ce484222325n;
    for (const b of enc.encode(s)) { h ^= BigInt(b); h = BigInt.asUintN(64, h * 0x100000001b3n); }
    return BigInt.asIntN(64, h);
  }

  function gameType(meta) {
    const m = meta.mode || meta.gameMode || 'survival';
    if (m === 'creative') return 1; if (m === 'adventure') return 3; if (m === 'spectator') return 2; return 0;
  }

  function levelDat(meta, info, player) {
    const seed = seedLong(info.seed);
    const rules = {};
    for (const [k, v] of Object.entries(info.rules || {})) rules[k] = String(v);
    if (!rules.doDaylightCycle) rules.doDaylightCycle = 'true';
    const sp = info.spawn || [0, 64, 0];
    const gm = gameType(meta);
    const dims = {
      'minecraft:overworld': { type: 'minecraft:overworld', generator: { type: 'minecraft:noise', settings: 'minecraft:overworld', biome_source: { type: 'minecraft:multi_noise', preset: 'minecraft:overworld' } } },
      'minecraft:the_nether': { type: 'minecraft:the_nether', generator: { type: 'minecraft:noise', settings: 'minecraft:nether', biome_source: { type: 'minecraft:multi_noise', preset: 'minecraft:nether' } } },
      'minecraft:the_end': { type: 'minecraft:the_end', generator: { type: 'minecraft:noise', settings: 'minecraft:end', biome_source: { type: 'minecraft:the_end' } } },
    };
    if (meta.flat) {
      dims['minecraft:overworld'].generator = { type: 'minecraft:flat', settings: { biome: 'minecraft:plains', features: NBT.byte(0), lakes: NBT.byte(0),
        layers: [{ block: 'minecraft:bedrock', height: 1 }, { block: 'minecraft:dirt', height: 2 }, { block: 'minecraft:grass_block', height: 1 }], structure_overrides: [] } };
    }
    const Data = {
      DataVersion: DV, version: 19133, Version: { Id: DV, Name: '1.21.4', Series: 'main', Snapshot: NBT.byte(0) },
      LevelName: String(meta.name || info.name || '世界').slice(0, 64),
      GameType: gm, hardcore: NBT.byte(meta.mode === 'hardcore' ? 1 : 0), allowCommands: NBT.byte(meta.cheats ? 1 : 0),
      Difficulty: NBT.byte(meta.difficulty === 'peaceful' ? 0 : meta.difficulty === 'easy' ? 1 : meta.difficulty === 'hard' || meta.mode === 'hardcore' ? 3 : 2),
      DifficultyLocked: NBT.byte(0), initialized: NBT.byte(1), WasModded: NBT.byte(0),
      Time: BigInt(Math.max(0, Math.floor(meta.time || 0))), DayTime: BigInt(Math.max(0, Math.floor(meta.time || 0))),
      SpawnX: Math.floor(sp[0]), SpawnY: Math.floor(sp[1]), SpawnZ: Math.floor(sp[2]), SpawnAngle: NBT.float(0),
      clearWeatherTime: 0, rainTime: 0, thundering: NBT.byte(0), thunderTime: 0, raining: NBT.byte(0), raining_old: NBT.byte(0),
      LastPlayed: BigInt(Date.now()), SizeOnDisk: 0n,
      GameRules: rules,
      WorldGenSettings: { seed: NBT.long(seed), generate_features: NBT.byte(1), bonus_chest: NBT.byte(meta.bonusChest ? 1 : 0), dimensions: dims },
      DataPacks: { Enabled: ['vanilla'], Disabled: [] },
      ServerBrands: ['OpusMC'], WanderingTraderSpawnDelay: 0, WanderingTraderSpawnChance: 0, WanderingTraderId: '00000000-0000-0000-0000-000000000000',
    };
    if (player) Data.Player = player;
    return { Data };
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const safeName = (s) => String(s || '世界').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 60) || '世界';
  const fmtSize = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B';

  // 只生成 zip 字节（不下载），测试也用它
  async function buildZip(id, onStep) {
    if (typeof RoomExport === 'undefined' || typeof NBT === 'undefined') throw new Error('导出组件没有加载（请用最新版本的 OpusMC）');
    const meta = await DB.getWorld(id);
    if (!meta) throw new Error('找不到这个存档');
    if (meta.gen !== 2) throw new Error('这个存档是旧版地形生成的（1.18 之前），不能导出为原版 1.21 存档');
    const r = await RoomExport.build(meta, (f, t) => onStep && onStep(f * 0.85, t), { vanilla: true, dataVersion: DV });
    const entries = [];
    const ld = await NBT.deflate(NBT.write(levelDat(meta, r.info, r.player)), 'gzip');
    entries.push(['level.dat', ld]);
    for (const [p, d] of r.files) entries.push([p, d]);
    const zip = await makeZip(entries, (f, t) => onStep && onStep(0.85 + f * 0.15, t));
    onStep && onStep(1, '转换完成');
    return { zip, name: safeName(meta.name || r.info.name), chunks: r.stats.chunks, stats: r.stats, info: r.info };
  }

  // 导出并触发下载：返回 { name, size, chunks }
  async function exportWorld(id, onStep) {
    const r = await buildZip(id, onStep);
    const name = r.name + '-原版存档.zip';
    download(new Blob([r.zip], { type: 'application/zip' }), name);
    return { name, size: r.zip.length, chunks: r.chunks, stats: r.stats };
  }

  return { buildZip, exportWorld, levelDat, seedLong, crc32, makeZip, DV };
})();
window.VanillaExport = VanillaExport;
