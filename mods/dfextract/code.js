'use strict';
// 方块撤离行动 —— 撤离射击玩法（code.js）
// 流程：行动终端 / 按 J / 输入 /df 打开界面 → 开始行动（随机跳点、刷箱子和 AI、两支撤离信标）
//       → 搜刮箱子、击杀 AI → 站在撤离信标旁 8 秒撤离 → 战利品进仓库，可在商人处换装备
//       行动中死亡或超时，战利品丢失（超时保留 60%）
OpusMC.code('dfextract', (api) => {
  const LOOT = self.DF_LOOT || {};
  const LOOT_KEYS = Object.keys(LOOT);
  const byRar = { common: [], uncommon: [], rare: [], epic: [] };
  for (const k of LOOT_KEYS) (byRar[LOOT[k].rar] || byRar.common).push(k);
  const val = (k) => (LOOT[k] ? LOOT[k].value : 0);
  const has = (k) => typeof ITEM_KEY !== 'undefined' && ITEM_KEY[k] !== undefined;
  const cn = (k) => (has(k) ? ITEMS[ITEM_KEY[k]].cn : k);

  const fmt = (n) => '¥' + Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const now = () => (api.raw.game && api.raw.game.tickCount) || 0;
  const pick = (a) => a[Math.floor(Math.random() * a.length)];

  // 行动中的临时状态（不存档）
  const rt = { pending: null, prog: 0, kills: 0, lastHud: 0, mobs: 0, guard: false };

  function st() {
    const s = api.store;
    if (typeof s.money !== 'number') s.money = 150000;
    if (!s.stash) s.stash = {};
    if (!s.stat) s.stat = { raids: 0, ok: 0, dead: 0, best: 0, kills: 0 };
    return s;
  }
  const safeSt = () => { try { return st(); } catch (e) { return null; } };

  function stashValue(s) {
    let v = 0;
    for (const k in s.stash) v += val(k) * s.stash[k];
    return v;
  }
  function addStash(s, key, n) { s.stash[key] = (s.stash[key] || 0) + n; }

  // ---- 战利品掉落 ----
  function roll(tier) {
    const out = [];
    const add = (k) => out.push(k);
    if (tier === 'common') {
      add(pick(byRar.common));
      if (Math.random() < 0.55) add(pick(byRar.common));
      if (Math.random() < 0.25) add(pick(byRar.uncommon));
    } else if (tier === 'rare') {
      add(pick(byRar.uncommon));
      if (Math.random() < 0.7) add(pick(byRar.rare));
      if (Math.random() < 0.3) add(pick(byRar.epic));
    } else {
      add(pick(byRar.rare));
      add(pick(byRar.epic));
      if (Math.random() < 0.45) add(pick(byRar.epic));
    }
    return out;
  }

  // ---- 开箱 ----
  function openCrate(tier, ev) {
    const s = safeSt(); if (!s) return;
    if (!s.raid) { api.message('只有行动中才有货：先开一次行动', '#FFAA55'); return; }
    if (tier === 'safe') {
      if (!api.player.take('dfextract_pass', 1)) { api.message('保险箱锁着：需要一张「军事通行证」', '#FFAA55'); return; }
      api.message('通行证已使用', '#AAAAAA');
    }
    const drops = roll(tier);
    let total = 0;
    for (const k of drops) {
      api.player.give(k, 1);
      total += val(k);
    }
    api.world.setBlock(ev.x, ev.y, ev.z, 'air');
    // 生命回复药水（40% 的箱子）
    let potNote = '';
    if (Math.random() < 0.4) {
      try {
        const strong = Math.random() < 0.3;
        const st2 = makeStack(ITEM_KEY['potion'], 1);
        st2.pot = strong ? 'strong_regeneration' : 'regeneration';
        const left = api.raw.game.player.inv.add(st2);
        if (left) api.raw.game.dropFromPlayer ? api.raw.game.dropFromPlayer(st2) : null;
        potNote = strong ? '  +1 瓶强效生命回复' : '  +1 瓶生命回复';
      } catch (err) { }
    }
    api.message(`搜到 ${drops.map((k) => cn(k)).join('、')}  ·  估值 ${fmt(total)}${potNote}`, '#80FF80');
    try { api.toast('搜刮', `${drops.length} 件 · ${fmt(total)}`, 'dfextract_terminal'); } catch (e) { }
  }

  // ---- 黑屏过渡 ----
  function beginTrans(label) { rt.trans = { t0: now(), label: label || '正在前往……', done: false, fadeAt: 0 }; }
  function endTrans() { const t = rt.trans; if (t && !t.done) { t.done = true; t.fadeAt = (now() - t.t0) / 20 + 0.2; } }

  // ---- 小型城市 ----
  const WALLS = ['stone_bricks', 'bricks', 'polished_andesite', 'quartz_block', 'cracked_stone_bricks', 'mossy_cobblestone'];
  const FLOORS = ['oak_planks', 'spruce_planks', 'birch_planks', 'dark_oak_planks'];
  const GUN_MOB = ['pillager', 'skeleton', 'stray'];
  const MELEE_MOB = ['zombie', 'husk', 'spider', 'zombie_villager'];


  // 给怪穿上全套钻石甲：这套引擎里的怪没有装备槽，直接按“满钻石甲”给护甲值（20 点，减伤 80%）
  function dressMob(x, y, z, type) {
    try {
      const g = api.raw.game;
      let best = null, bd = 1e9;
      for (const e of g.entities) {
        if (!e || e.dead || e.type !== type || !e.T) continue;
        const d = (e.pos[0] - x) ** 2 + (e.pos[1] - (y - g.world.minY)) ** 2 + (e.pos[2] - z) ** 2;
        if (d < bd) { bd = d; best = e; }
      }
      if (!best || bd > 36) return;
      if (!best.T.__diamond) best.T = Object.assign({}, best.T, { armor: 20, __diamond: true });
    } catch (err) { }
  }

  // 一次刷怪（含装甲）
  function summonMob(x, y, z, type) {
    try {
      const r = api.run(`summon ${type} ${x} ${y} ${z}`);
      if (r && r.ok) dressMob(x, y, z, type);
      return !!(r && r.ok);
    } catch (e) { return false; }
  }

  // 3×3 街区：9 个地块（中间一个是空地），外围马路，楼里每层都有箱子
  function planCity(cx, cz, base) {
    const G = 3, PLOT = 13, ROAD = 5, span = G * PLOT + (G + 1) * ROAD;
    const x0 = cx - (span >> 1), z0 = cz - (span >> 1);
    const flat = [], ops = [], crates = [], mobs = [];   // flat 已不用（空中不需要整平）
    const spawn = [x0 + 2, base + 1, z0 + 2];
    let maxH = 10;
    // 空中平台：3 层厚的悬浮地基（边缘一圈围栏，防止直接冲出去）
    const RIM = ['stone_bricks', 'cracked_stone_bricks', 'polished_andesite', 'mossy_cobblestone'];
    for (let lv = 0; lv < 3; lv++) {
      const y = base - lv;
      for (let x = x0 - 1; x <= x0 + span; x++) for (let z = z0 - 1; z <= z0 + span; z++) {
        const edge = x === x0 - 1 || x === x0 + span || z === z0 - 1 || z === z0 + span;
        let key;
        if (lv === 0) {
          const road = ((x - x0) % (PLOT + ROAD)) < ROAD || ((z - z0) % (PLOT + ROAD)) < ROAD;
          key = edge ? pick(RIM) : (road ? 'gravel' : 'smooth_stone');
        } else key = edge ? pick(RIM) : 'stone';
        ops.push([x, y, z, key]);
      }
    }
    for (let x = x0 - 1; x <= x0 + span; x++) {
      ops.push([x, base + 1, z0 - 1, pick(RIM)], [x, base + 1, z0 + span, pick(RIM)]);
    }
    for (let z = z0; z < z0 + span; z++) {
      ops.push([x0 - 1, base + 1, z, pick(RIM)], [x0 + span, base + 1, z, pick(RIM)]);
    }

    for (let i = 0; i < G; i++) for (let j = 0; j < G; j++) {
      const bx = x0 + ROAD + i * (PLOT + ROAD), bz = z0 + ROAD + j * (PLOT + ROAD);
      if (i === 1 && j === 1) {                       // 中央空地：几个箱子 + 灯柱
        for (let k = 0; k < 3; k++) crates.push({ x: bx + 2 + ((Math.random() * 8) | 0), y: base + 1, z: bz + 2 + ((Math.random() * 8) | 0), key: 'dfextract_crate_rare' });
        ops.push([bx + 6, base + 1, bz + 6, 'oak_log']);
        ops.push([bx + 6, base + 2, bz + 6, 'oak_log']);
        ops.push([bx + 6, base + 3, bz + 6, 'sea_lantern']);
        continue;
      }
      const w = 8 + ((Math.random() * 4) | 0), d = 8 + ((Math.random() * 4) | 0);
      const px = bx + ((PLOT - w) / 2 | 0), pz = bz + ((PLOT - d) / 2 | 0);
      const x2 = px + w - 1, z2 = pz + d - 1;
      const h = 8 + ((Math.random() * 15) | 0);
      if (h + 3 > maxH) maxH = h + 3;
      const wall = pick(WALLS), fl = pick(FLOORS), door = (Math.random() * 4) | 0;
      const mx = px + (w >> 1), mz = pz + (d >> 1);

      for (let y = base + 1; y <= base + h; y++) {
        const lv = (y - base) % 4, win = lv === 2;
        for (let x = px; x <= x2; x++) {
          const corner = x === px || x === x2;
          for (const z of [pz, z2]) {
            if (y <= base + 2 && ((z === pz && door === 0 && x === mx) || (z === z2 && door === 1 && x === mx))) continue;
            ops.push([x, y, z, !corner && win && ((x + z) % 2 === 0) ? 'glass' : wall]);
          }
        }
        for (let z = pz + 1; z < z2; z++) {
          for (const x of [px, x2]) {
            if (y <= base + 2 && ((x === px && door === 2 && z === mz) || (x === x2 && door === 3 && z === mz))) continue;
            ops.push([x, y, z, win && ((x + z) % 2 === 0) ? 'glass' : wall]);
          }
        }
      }
      for (let y = base + 4; y <= base + h; y += 4)
        for (let x = px + 1; x < x2; x++) for (let z = pz + 1; z < z2; z++) ops.push([x, y, z, fl]);
      for (let x = px; x <= x2; x++) for (let z = pz; z <= z2; z++) ops.push([x, base + h + 1, z, wall]);
      for (let x = px; x <= x2; x++) for (const z of [pz, z2]) ops.push([x, base + h + 2, z, wall]);
      for (let z = pz + 1; z < z2; z++) for (const x of [px, x2]) ops.push([x, base + h + 2, z, wall]);
      ops.push([px + 2, base + h, pz + 2, 'sea_lantern']);
      if (h > 10) ops.push([x2 - 2, base + h, z2 - 2, 'sea_lantern']);

      for (let y = base + 1; y < base + h; y += 4) {
        const n = 1 + ((Math.random() * 2) | 0);
        for (let k = 0; k < n; k++) {
          const r = Math.random();
          crates.push({
            x: px + 1 + ((Math.random() * (w - 2)) | 0), y,
            z: pz + 1 + ((Math.random() * (d - 2)) | 0),
            key: r < 0.12 ? 'dfextract_crate_safe' : r < 0.4 ? 'dfextract_crate_rare' : 'dfextract_crate_common',
          });
        }
      }
    }

    // 路灯：每个路口一盏
    for (let i = 0; i <= G; i++) for (let j = 0; j <= G; j++) {
      const lx = Math.min(x0 + span - 2, x0 + Math.floor(ROAD / 2) + i * (PLOT + ROAD));
      const lz = Math.min(z0 + span - 2, z0 + Math.floor(ROAD / 2) + j * (PLOT + ROAD));
      ops.push([lx, base + 1, lz, 'oak_log'], [lx, base + 2, lz, 'oak_log'], [lx, base + 3, lz, 'sea_lantern']);
    }

    // 街上的箱子
    for (let k = 0; k < 5; k++) {
      const x = x0 + 2 + ((Math.random() * (span - 4)) | 0), z = z0 + 2 + ((Math.random() * (span - 4)) | 0);
      crates.push({ x, y: base + 1, z, key: Math.random() < 0.3 ? 'dfextract_crate_rare' : 'dfextract_crate_common' });
    }
    // 怪：站在马路上（55% 拿枪）
    const n = 26 + ((Math.random() * 14) | 0);
    for (let k = 0; k < n; k++) {
      mobs.push({
        x: x0 + 2 + ((Math.random() * (span - 4)) | 0),
        z: z0 + 2 + ((Math.random() * (span - 4)) | 0),
        t: Math.random() < 0.55 ? pick(GUN_MOB) : pick(MELEE_MOB),
      });
    }
    const beacons = [
      [x0 + span - 3, base + 1, z0 + 2],
      [x0 + 2, base + 1, z0 + span - 3],
    ];
    return { flat, ops, crates, mobs, beacons, span, x0, z0, spawn, base, maxH, x: cx, z: cz };
  }

  // ---- 跳点 ----
  function startRaid() {
    const s = safeSt(); if (!s) { api.message('先进入一个单人世界', '#FF5555'); return; }
    if (s.raid) { api.message('已经在行动中：先撤离或者打完', '#FFAA55'); return; }
    if (!api.player) return;
    const p = api.player, back = [p.x, p.y, p.z];
    const ang = Math.random() * Math.PI * 2, dist = 400 + Math.random() * 380;
    const tx = Math.round(p.x + Math.cos(ang) * dist), tz = Math.round(p.z + Math.sin(ang) * dist);
    rt.pending = { x: tx, z: tz, back, tries: 0 };
    rt.kills = 0; rt.prog = 0;
    rt.guard = true;                                  // 过场 / 生成 / 下落全程免伤
    beginTrans('正在前往');
    api.player.addEffect('slow_falling', 400, 1);
    api.player.teleport(tx, 168, tz);
    api.closeMenu();
  }

  // 每 2 tick：等区块生成，然后把玩家放到地面并布置行动区域
  function tickTeleport() {
    const pd = rt.pending; if (!pd) return;
    const sy = api.world.surfaceY(pd.x, pd.z);
    pd.tries++;
    if (sy <= 5) {
      api.player.teleport(pd.x, 168, pd.z);
      api.player.addEffect('slow_falling', 200, 1);
      if (pd.tries > 300) {
        rt.pending = null; endTrans(); rt.guard = false;
        api.player.teleport(pd.back[0], pd.back[1], pd.back[2]);
        api.message('进入失败：地形没有加载出来，请再试一次', '#FF5555');
      }
      return;
    }
    const top = api.world.getBlock(pd.x, sy + 1, pd.z);
    if ((top === 'water' || top === 'flowing_water' || top === 'lava') && pd.tries < 200) {
      if (!pd.retry) pd.retry = 0;
      if (pd.retry < 6) {
        pd.retry++;
        pd.x = Math.round(pd.back[0] + Math.cos(Math.random() * 6.283) * (420 + pd.retry * 130));
        pd.z = Math.round(pd.back[2] + Math.sin(Math.random() * 6.283) * (420 + pd.retry * 130));
        pd.tries = 0;
        api.player.teleport(pd.x, 168, pd.z);
        api.player.addEffect('slow_falling', 200, 1);
        return;
      }
    }
    // 基准面取城区范围内的最高地面（避免城市被山埋住），最多比中心高 14 格
    // 空中场地：直接在高空搭平台，不需要地形整平
    {
      const probe = [];
      for (const q of [[-24, -24], [24, -24], [-24, 24], [24, 24], [0, 0]]) probe.push(api.world.surfaceY(pd.x + q[0], pd.z + q[1]));
      const ok = probe.every((h) => h > 5);
      if (ok && Math.max(...probe) - Math.min(...probe) > 18 && (pd.flatTry || 0) < 1) {
        pd.flatTry = (pd.flatTry || 0) + 1;
        pd.x = Math.round(pd.back[0] + Math.cos(Math.random() * 6.283) * (430 + pd.flatTry * 150));
        pd.z = Math.round(pd.back[2] + Math.sin(Math.random() * 6.283) * (430 + pd.flatTry * 150));
        pd.tries = 0;
        api.player.teleport(pd.x, 168, pd.z);
        api.player.addEffect('slow_falling', 200, 1);
        return;
      }
    }
    // 平台高度：在地形最高点上方 45 格（至少 y=150，最多 y=200）
    let peak = sy;
    for (let dx = -24; dx <= 24; dx += 6) for (let dz = -24; dz <= 24; dz += 6) {
      const h = api.world.surfaceY(pd.x + dx, pd.z + dz);
      if (h > peak) peak = h;
    }
    let base = Math.max(150, peak + 45);
    if (base > 200) base = 200;
    api.player.teleport(pd.x, base + 44, pd.z);
    api.player.addEffect('slow_falling', 400, 1);
    rt.pending = null;
    const B = planCity(pd.x, pd.z, base);
    B.back = pd.back; B.t0 = now(); B.placed = 0; B.exDone = []; B.mobDone = 0;
    B.total = B.flat.length + B.ops.length + B.crates.length + B.mobs.length + B.beacons.length;
    B.done0 = 0;
    rt.build = B;
    api.message('正在生成行动区域…', '#FFFF55');
  }

  // 分批铺设城市：地面整平 → 楼体 → 箱子 → 怪 → 信标
  function tickBuild() {
    const B = rt.build; if (!B) return;
    let budget = 2600;
    for (let i = B.flat.length - 1; i >= 0 && budget > 0; i--) {
      const x = B.flat[i][0], z = B.flat[i][1], isRoad = B.flat[i][2], inside = B.flat[i][3];
      if (!api.world.isLoaded(x, z)) continue;
      const sy = api.world.surfaceY(x, z);
      if (sy <= 5) continue;
      budget -= 3;
      B.flat.splice(i, 1);
      if (sy > B.base) { for (let y = B.base + 1; y <= Math.min(sy, B.base + 26); y++) api.world.setBlock(x, y, z, 'air'); }
      else if (sy < B.base) { for (let y = sy + 1; y <= B.base; y++) api.world.setBlock(x, y, z, 'stone'); }
      if (inside) api.world.setBlock(x, B.base, z, isRoad ? 'gravel' : 'smooth_stone');
      for (let y = B.base + 1; y <= Math.min(sy + 6, B.base + 34); y++) {
        const b = api.world.getBlock(x, y, z);
        if (b !== 'air' && b !== 'water' && y > sy) { api.world.setBlock(x, y, z, 'air'); budget -= 1; }
        else if (b === 'oak_leaves' || b === 'birch_leaves' || b === 'spruce_leaves' || b === 'oak_log' || b === 'birch_log' || b === 'spruce_log') { api.world.setBlock(x, y, z, 'air'); budget -= 1; }
        if (budget <= 0) break;
      }
    }
    for (let i = B.ops.length - 1; i >= 0 && budget > 0; i--) {
      const o = B.ops[i];
      if (!api.world.isLoaded(o[0], o[2])) continue;
      budget--;
      B.ops.splice(i, 1);
      api.world.setBlock(o[0], o[1], o[2], o[3]);
    }
    for (let i = B.crates.length - 1; i >= 0 && budget > 0; i--) {
      const c = B.crates[i];
      if (!api.world.isLoaded(c.x, c.z)) continue;
      budget--;
      B.crates.splice(i, 1);
      api.world.setBlock(c.x, c.y, c.z, c.key);
      B.placed++;
      (B.pos || (B.pos = [])).push([c.x, c.y, c.z]);
    }
    for (let i = B.mobs.length - 1; i >= 0 && budget > 0; i--) {
      const m = B.mobs[i];
      if (!api.world.isLoaded(m.x, m.z)) continue;
      budget--;
      B.mobs.splice(i, 1);
      if (api.world.getBlock(m.x, B.base + 1, m.z) !== 'air') continue;
      if (summonMob(m.x, B.base + 1, m.z, m.t)) B.mobDone++;
    }
    for (let i = B.beacons.length - 1; i >= 0 && budget > 0; i--) {
      const b = B.beacons[i];
      if (!api.world.isLoaded(b[0], b[2])) continue;
      budget--;
      B.beacons.splice(i, 1);
      api.world.setBlock(b[0], b[1], b[2], 'dfextract_beacon');
      B.exDone.push(b);
    }
    B.done0 = B.total - (B.flat.length + B.ops.length + B.crates.length + B.mobs.length + B.beacons.length);
    const waited = now() - B.t0;
    const done = !B.flat.length && !B.ops.length && !B.crates.length && !B.mobs.length && !B.beacons.length;
    if (done || waited > 400) finalizeRaid(B);
  }

  function finalizeRaid(B) {
    const s = safeSt();
    if (!s) { rt.build = null; return; }
    const ex = B.exDone.length ? B.exDone.slice() : [[B.spawn[0], B.spawn[1], B.spawn[2]]];
    while (ex.length < 2) ex.push(ex[0]);
    const t0 = now();
    s.raid = {
      until: t0 + 12 * 60 * 20, start: t0, back: B.back, extracts: ex, x: B.x, z: B.z,
      crates: B.placed, pos: B.pos || [], city: [B.x0, B.z0, B.span], base: B.base, maxH: B.maxH,
      site: [B.x0, B.z0, B.span, B.base, B.maxH],
    };
    s.stat.raids++;
    rt.build = null; rt.kills = 0; rt.prog = 0; rt.gunners = null; rt.enemyAt = 0;
    rt.graceUntil = t0 + 200;                       // 落地前 / 刚落地 7 秒内不开火
    rt.landed = false;
    // 从最高楼顶上方落下来（落地不卡方块）
    const dropY = B.base + B.maxH + 14;
    for (let y = B.spawn[1]; y <= dropY + 2; y++) {
      const b = api.world.getBlock(B.spawn[0], y, B.spawn[2]);
      if (b !== 'air') api.world.setBlock(B.spawn[0], y, B.spawn[2], 'air');
    }
    api.player.teleport(B.spawn[0] + 0.5, dropY, B.spawn[2] + 0.5);
    api.player.addEffect('slow_falling', 900, 1);
    // 跳到晚上
    try { api.world.time = 18000; } catch (e) { }
    endTrans();
    api.message(`已抵达行动区域：${B.placed} 个箱子、${B.mobDone} 个敌对目标、${ex.length} 支撤离信标（12 分钟）`, '#80FF80');
    api.message('敌人穿着钻石装备；要在行动里待满 1 分钟才能撤离', '#AAAAAA');
  }

  // ---- 撤离 ----
  function raidLoot(p) {
    const out = [];
    const inv = p.inv || (p.inv = {});
    // 直接读玩家的背包槽位
    const slots = inv.slots || [];
    for (let i = 0; i < slots.length; i++) {
      const st2 = slots[i]; if (!st2) continue;
      const k = ITEMS[st2.id] && ITEMS[st2.id].key;
      if (k && LOOT[k]) out.push({ i, k, n: st2.count || 1 });
    }
    return out;
  }

  function removeBeacons(s) {
    if (!s.raid || !s.raid.extracts) return;
    for (const e of s.raid.extracts) {
      try { api.world.setBlock(e[0], e[1], e[2], 'air'); } catch (x) { }
    }
  }


  // 撤离/失败后把空中场地拆掉（分批，别卡）
  function startClean(site, back) {
    if (!site) { if (back) api.player.teleport(back[0], back[1], back[2]); return; }
    rt.clean = {
      x0: Math.round(site[0]) - 2, x1: Math.round(site[0] + site[2]) + 1,
      z0: Math.round(site[1]) - 2, z1: Math.round(site[1] + site[2]) + 1,
      y: Math.round(site[3]) - 3, yTop: Math.round(site[3] + site[4]) + 4,
      x: Math.round(site[0]) - 2, z: Math.round(site[1]) - 2, back, n: 0,
    };
    try { api.player.addEffect('slow_falling', 200, 1); } catch (e) { }
    api.message('正在回收行动区域…', '#AAAAAA');
  }

  function tickClean() {
    const C = rt.clean; if (!C) return;
    let budget = 9000;
    for (; C.x <= C.x1 && budget > 0; C.x++) {
      for (C.z = C.z0; C.z <= C.z1 && budget > 0; C.z++) {
        budget -= 6;
        if (!api.world.isLoaded(C.x, C.z)) continue;
        for (let y = C.y; y <= C.yTop; y++) {
          if (api.world.getBlock(C.x, y, C.z) !== 'air') { api.world.setBlock(C.x, y, C.z, 'air'); budget -= 1; C.n++; }
        }
      }
    }
    if (C.x > C.x1) {
      rt.clean = null;
      if (C.back) api.player.teleport(C.back[0], C.back[1], C.back[2]);
      api.message('场地已回收', '#AAAAAA');
    }
  }

  function finish(force) {
    rt.trans = null; rt.gunners = null;
    const s = safeSt(); if (!s || !s.raid) return;
    const raid = s.raid;
    const p = api.raw.game.player;
    const loot = raidLoot(p);
    let total = 0;
    for (const l of loot) total += val(l.k) * l.n;

    // 超时撤离：只保住价值最高的 60%
    let keep = loot, kept = total;
    if (force) {
      keep = [];
      let acc = 0;
      for (const l of loot.slice().sort((a, b) => val(b.k) - val(a.k))) {
        if (acc >= total * 0.6) break;
        keep.push(l); acc += val(l.k) * l.n;
      }
      kept = keep.reduce((a, l) => a + val(l.k) * l.n, 0);
    }
    const keepSet = new Set(keep.map((l) => l.i));
    const slots = (p.inv && p.inv.slots) || [];
    for (const l of loot) {
      if (!keepSet.has(l.i)) { slots[l.i] = null; continue; }
      addStash(s, l.k, l.n);
      slots[l.i] = null;
    }

    const mins = Math.max(1, Math.round((now() - (raid.until - 12 * 60 * 20)) / 1200));
    s.stat.ok++;
    s.stat.kills += rt.kills;
    s.stat.best = Math.max(s.stat.best, kept);

    removeBeacons(s);
    s.raid = null; rt.guard = false;
    rt.prog = 0;
    startClean(raid.site, raid.back);

    api.message(force ? '时间到，强制撤离' : '撤离成功', force ? '#FFAA55' : '#80FF80');
    api.message(`行动 ${mins} 分钟 · 击杀 ${rt.kills} · 战利品 ${fmt(kept)}${force ? '（超时只保住 60%）' : ''}`, '#FFFFFF');
    if (kept > 0) api.message('战利品已放进仓库：用行动终端 → 仓库 卖出', '#AAAAAA');
  }

  // ---- 每 tick：撤离进度 ----
  function tickExtract() {
    const s = safeSt(); if (!s || !s.raid) { rt.prog = 0; return; }
    const p = api.player;
    let near = null, best = 1e9;
    for (const e of s.raid.extracts) {
      const dx = p.x - e[0], dy = p.y - e[1], dz = p.z - e[2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d < best) { best = d; near = e; }
    }
    const elapsed = now() - (s.raid.start || 0);
    if (near && best < 4.5) {
      if (elapsed < 1200) {
        rt.prog = 0;
        rt.waitMsg = (rt.waitMsg || 0) + 1;
        if (rt.waitMsg % 40 === 1) api.message(`行动开始 ${Math.ceil((1200 - elapsed) / 20)} 秒后才能撤离`, '#FFAA55');
        return;
      }
      rt.prog++;
    } else rt.prog = Math.max(0, rt.prog - 2);
    if (rt.prog >= 160) finish(false);
  }


  // 每 30 秒（600 tick）增援 10 只
  api.every(600, () => {
    let s; try { s = safeSt(); } catch (e) { return; }
    if (!s || !s.raid) return;
    const r = s.raid, c = r.city;
    if (!c) return;
    try {
      let n = 0;
      for (let k = 0; k < 10; k++) {
        const x = c[0] + 2 + ((Math.random() * (c[2] - 4)) | 0);
        const z = c[1] + 2 + ((Math.random() * (c[2] - 4)) | 0);
        if (!api.world.isLoaded(x, z)) continue;
        if (api.world.getBlock(x, r.base + 1, z) !== 'air') continue;
        const t = Math.random() < 0.55 ? pick(GUN_MOB) : pick(MELEE_MOB);
        if (summonMob(x, r.base + 1, z, t)) n++;
      }
      if (n) api.message(`增援抵达：${n} 个敌人（钻石装备）`, '#FF9955');
    } catch (e) { }
  });

  // ---- 持枪敌人 ----
  // 拿枪的怪（掠夺者/骷髅/流髑）会朝玩家点射：枪声 + 判定命中，最多同时 3 个人开火
  api.every(4, () => {
    let s; try { s = safeSt(); } catch (e) { return; }
    if (!s || !s.raid) return;
    try {
      const p = api.player, G = api.raw.game, oy = G.world.minY;
      const gm = (rt.gunners instanceof WeakMap) ? rt.gunners : (rt.gunners = new WeakMap());
      const t = now();
      if (rt.landed) { } else if (p.onGround) rt.landed = true;
      if (!rt.landed || t < (rt.graceUntil || 0)) { rt.guard = true; return; }
      rt.guard = false;
      let active = 0;
      for (const e of api.world.entities(p.x, p.y, p.z, 30)) {
        if (!GUN_MOB.includes(e.type)) continue;
        const dx = e.x - p.x, dy = e.y - p.y, dz = e.z - p.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < 9 || d2 > 900) continue;
        if (active >= 3) break;
        const h = e._e; if (!h) continue;
        if (t < (gm.get(h) || 0)) continue;
        gm.set(h, t + 60 + Math.round(Math.random() * 34));
        active++;
        try { if (typeof Sound !== 'undefined' && Sound.noise) Sound.noise([e.x, e.y - oy, e.z], { freq: 950, freqEnd: 150, dur: 0.1, vol: 0.55, q: 0.8 }); } catch (err) { }
        const dist = Math.sqrt(d2);
        if (Math.random() < 0.45 - Math.min(0.25, dist / 150)) {
          const dmg = 2 + Math.floor(Math.random() * 2);
          try { G.player.hurt(dmg, { type: "arrow", attacker: h }); } catch (err) { }
        }
      }
    } catch (e) { }
  });

  // 敌人计数（HUD 用）
  api.every(40, () => {
    let s; try { s = safeSt(); } catch (e) { return; }
    if (!s || !s.raid) { rt.enemyCnt = 0; return; }
    try {
      const p = api.player;
      rt.enemyCnt = api.world.entities(p.x, p.y, p.z, 80).filter((e) => GUN_MOB.includes(e.type) || MELEE_MOB.includes(e.type)).length;
    } catch (e) { rt.enemyCnt = 0; }
  });

  // ---- 加载期保护：过场 / 生成 / 下落阶段玩家不掉血 ----
  function guardPlayer() {
    let G; try { G = api.raw.game; } catch (e) { return null; }
    const p = G && G.player; if (!p) return null;
    if (!p.__dfGuard) {
      const orig = (typeof p.hurt === 'function') ? p.hurt.bind(p) : null;
      if (orig) {
        p.hurt = function (d, src) { if (rt.guard) return false; return orig(d, src); };
        p.__dfGuard = true;
      }
    }
    return p;
  }
  api.every(1, () => {
    if (!rt.guard) return;
    try {
      const p = guardPlayer(); if (!p) return;
      if (typeof p.maxHealth === 'number' && p.maxHealth > 0) p.health = p.maxHealth;
      else if ((p.health || 0) < 20) p.health = 20;
      if (api.player && !api.player.onGround) api.player.addEffect('slow_falling', 60, 1);
    } catch (e) { }
  });

  // ---- 计时 ----
  api.every(2, () => { try { tickTeleport(); tickBuild(); } catch (e) { } });
  api.every(1, () => { try { tickExtract(); } catch (e) { } });
  api.every(1, () => { try { tickClean(); } catch (e) { } });
  api.every(20, () => {
    try {
      const s = safeSt(); if (!s || !s.raid) return;
      if (now() >= s.raid.until) finish(true);
    } catch (e) { }
  });

  // ---- HUD ----
  api.on('hud', (h) => {
    // 黑屏过渡：进入行动时压黑，文字渐显
    const tr = rt.trans;
    if (tr) {
      const e = (now() - tr.t0) / 20;
      const a = tr.done ? Math.max(0, 1 - Math.max(0, e - tr.fadeAt) / 0.7) : Math.min(1, e / 1.0);
      if (a <= 0.002) rt.trans = null;
      else {
        try {
          const ctx = h.ctx;
          ctx.save();
          ctx.globalAlpha = a;
          ctx.fillStyle = '#000000';
          ctx.fillRect(0, 0, h.width, h.height);
          const ta = Math.max(0, Math.min(1, (e - 0.4) / 1.1));
          if (ta > 0) {
            ctx.globalAlpha = a * ta;
            const dots = '…'.repeat(1 + (Math.floor(e * 2.2) % 3));
            const B = rt.build;
            let pct = 0;
            if (B && B.total) pct = Math.min(100, Math.round((B.done0 / B.total) * 100));
            h.centerText(tr.label + dots, h.width / 2, h.height / 2 - 8, '#FFFFFF');
            ctx.globalAlpha = a * ta * 0.55;
            h.centerText('正在生成行动区域' + dots + '   ' + pct + '%', h.width / 2, h.height / 2 + 12, '#9FE8A0');
          }
          ctx.restore();
        } catch (err) { }
      }
    }
    const s = safeSt(); if (!s || !s.raid) return;
    const left = Math.max(0, s.raid.until - now());
    const mm = Math.floor(left / 1200), ss = Math.floor((left % 1200) / 20);
    const col = left < 1200 ? '#FF5555' : '#FFFFFF';
    h.centerText(`行动中 ${mm}:${ss < 10 ? '0' : ''}${ss}`, h.width / 2, 8, col);
    let v = 0;
    try {
      const p = api.raw.game.player;
      for (const l of raidLoot(p)) v += val(l.k) * l.n;
    } catch (e) { }
    h.text(`战利品 ${fmt(v)}   击杀 ${rt.kills}${rt.enemyCnt ? '   敌人 ' + rt.enemyCnt : ''}`, 4, 30, '#B0FFB0');
    // 最近的撤离点
    try {
      const p = api.player;
      let near = null, best = 1e9;
      for (const e of s.raid.extracts) {
        const dx = e[0] - p.x, dz = e[2] - p.z;
        const d = Math.sqrt(dx * dx + (e[1] - p.y) ** 2 + dz * dz);
        if (d < best) { best = d; near = e; }
      }
      if (near && best < 80) {
        const dx = near[0] - p.x, dz = near[2] - p.z;
        // 相对朝向：前方 = -Z
        const yaw = p.yaw * Math.PI / 180;
        const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
        const dot = dx * fx + dz * fz;
        const side = dx * (-fz) + dz * fx;
        const arrow = Math.abs(dot) < 0.4 * best ? (side > 0 ? '右' : '左') : (dot > 0 ? '前' : '后');
        if (rt.prog > 0) {
          const pct = Math.min(100, Math.round(rt.prog / 160 * 100));
          h.centerText(`撤离中 ${pct}%`, h.width / 2, 46, '#80FF80');
        } else h.text(`撤离点 ${Math.round(best)}m ${arrow}`, 4, 42, '#80FFFF');
      }
    } catch (e) { }
  });

  // ---- 击杀 ----
  api.on('entityDeath', (ev) => {
    const s = safeSt(); if (!s || !s.raid || !ev.byPlayer) return;
    rt.kills++;
    if (Math.random() < 0.3 && ev.entity) {
      try { api.world.dropItem(ev.entity.x, ev.entity.y, ev.entity.z, pick(byRar.common), 1); } catch (e) { }
    }
  });

  // ---- 死亡 ----
  api.on('playerDeath', () => {
    rt.trans = null; rt.gunners = null;
    const s = safeSt(); if (!s || !s.raid) return;
    const p = api.raw.game.player;
    let v = 0;
    try { for (const l of raidLoot(p)) v += val(l.k) * l.n; } catch (e) { }
    s.stat.dead++; s.stat.kills += rt.kills;
    removeBeacons(s);
    const site = s.raid.site;
    s.raid = null; rt.prog = 0; rt.guard = false;
    startClean(site, null);
    api.message('行动失败：身上的战利品全部丢失', '#FF5555');
    if (v > 0) api.message(`损失估值 ${fmt(v)}`, '#FF8888');
  });

  // 上次没打完的行动（退出游戏）：判失败
  api.on('worldLoad', () => {
    try {
      const s = st();
      if (s.raid) {
        s.stat.dead++; removeBeacons(s); s.raid = null; rt.guard = false;
        setTimeout(() => api.message('上次行动中断，判定为失败', '#FFAA55'), 1500);
      }
    } catch (e) { }
  });

  // ---- 界面 ----
  function openMain() {
    const s = safeSt(); if (!s) { api.message('先进入一个单人世界', '#FF5555'); return; }
    const lines = [
      `现金 ${fmt(s.money)}`,
      `仓库 ${Object.keys(s.stash).length} 种 · 估值 ${fmt(stashValue(s))}`,
      `战绩：撤离 ${s.stat.ok} / 失败 ${s.stat.dead} / 击杀 ${s.stat.kills}`,
      s.raid ? '状态：行动中' : '状态：待命',
    ];
    const btns = s.raid
      ? [{ label: '提前撤离（只保住 60%）', onClick: () => { finish(true); api.closeMenu(); } },
         { label: '仓库', onClick: openStash },
         { label: '商人', onClick: openShop },
         { label: '关闭', onClick: () => api.closeMenu() }]
      : [{ label: '开始行动', onClick: startRaid },
         { label: '仓库', onClick: openStash },
         { label: '商人', onClick: openShop },
         { label: s.money < 5000 ? '领取救济包（免费）' : '战绩', onClick: s.money < 5000 ? relief : statMenu },
         { label: '关闭', onClick: () => api.closeMenu() }];
    api.menu({ title: '方块撤离行动', lines, buttons: btns });
  }

  function statMenu() {
    const s = safeSt(); if (!s) return;
    api.menu({
      title: '战绩', lines: [
        `行动 ${s.stat.raids} 次`,
        `成功撤离 ${s.stat.ok} 次`,
        `行动失败 ${s.stat.dead} 次`,
        `击杀 ${s.stat.kills}`,
        `单次最高收入 ${fmt(s.stat.best)}`,
      ], buttons: [{ label: '返回', onClick: openMain }],
    });
  }

  function openStash() {
    const s = safeSt(); if (!s) return;
    const list = Object.keys(s.stash).filter((k) => s.stash[k] > 0)
      .sort((a, b) => val(b) * s.stash[b] - val(a) * s.stash[a]);
    const lines = [`现金 ${fmt(s.money)}`, `库存估值 ${fmt(stashValue(s))}`];
    for (const k of list.slice(0, 4)) lines.push(`${cn(k)} ×${s.stash[k]}  ${fmt(val(k) * s.stash[k])}`);
    if (!list.length) lines.push('仓库是空的：去行动里搜刮');
    api.menu({
      title: '仓库', lines,
      buttons: [
        { label: '全部卖出', onClick: () => sellAll(false) },
        { label: '只卖低价值（白/绿）', onClick: () => sellAll(true) },
        { label: '返回', onClick: openMain },
      ],
    });
  }

  function sellAll(lowOnly) {
    const s = safeSt(); if (!s) return;
    let got = 0, n = 0;
    for (const k in s.stash) {
      if (!s.stash[k]) continue;
      if (lowOnly && !(LOOT[k] && (LOOT[k].rar === 'common' || LOOT[k].rar === 'uncommon'))) continue;
      got += val(k) * s.stash[k]; n += s.stash[k]; delete s.stash[k];
    }
    s.money += got;
    api.message(got ? `卖出 ${n} 件，收入 ${fmt(got)}` : '没有可卖的', got ? '#80FF80' : '#AAAAAA');
    openStash();
  }

  function relief() {
    const s = safeSt(); if (!s) return;
    api.player.give('dfextract_weapon_knife', 1);
    api.player.give('dfextract_med_bandage', 4);
    api.player.give('dfextract_armor2', 1);
    s.money = Math.max(s.money, 6000);
    api.message('救济包：匕首、绷带 ×4、二级防弹衣', '#80FF80');
    openMain();
  }

  function buy(key, price, count, note) {
    const s = safeSt(); if (!s) return;
    if (!has(key)) { api.message(`买不了：${note || '需要「战术枪械」模组提供这个物品'}`, '#FF5555'); return; }
    if (s.money < price) { api.message(`现金不够：还差 ${fmt(price - s.money)}`, '#FF5555'); return; }
    s.money -= price;
    api.player.give(key, count || 1);
    api.message(`已购买 ${cn(key)}${count > 1 ? ' ×' + count : ''}  −${fmt(price)}  余额 ${fmt(s.money)}`, '#80FF80');
  }

  const SHOP = {
    '武器': [
      ['dfextract_gun_m4a1', 96000, 1], ['dfextract_gun_ak47', 78000, 1], ['dfextract_gun_mp5', 52000, 1],
      ['dfextract_gun_glock', 18000, 1], ['dfextract_gun_awm', 210000, 1], ['dfextract_gun_m249', 168000, 1],
      ['dfextract_weapon_knife', 2000, 1],
    ],
    '护具与药': [
      ['dfextract_armor2', 28000, 1], ['dfextract_armor4', 76000, 1], ['dfextract_armor6', 148000, 1],
      ['dfextract_med_bandage', 3500, 2], ['dfextract_med_kit', 18000, 1],
      ['dfextract_med_big', 64000, 1], ['dfextract_med_adren', 12000, 1],
    ],
    '弹药': [
      ['guns_tacz_ammo_556x45', 2600, 60], ['guns_tacz_ammo_762x39', 2400, 60],
      ['guns_tacz_ammo_9mm', 1800, 60], ['guns_tacz_ammo_338', 9000, 10],
      ['guns_tacz_ammo_12g', 3000, 20], ['guns_tacz_ammo_50bmg', 12000, 10],
      ['guns_tacz_ammo_50ae', 4200, 21],
    ],
    '钥匙': [
      ['dfextract_pass', 65000, 1],
    ],
  };

  function openShop() {
    const s = safeSt(); if (!s) return;
    api.menu({
      title: '商人 · 现金 ' + fmt(s.money),
      lines: ['买装备和子弹；卖战利品在仓库'],
      buttons: Object.keys(SHOP).map((cat) => ({ label: cat, onClick: () => openShopCat(cat) })).concat([{ label: '返回', onClick: openMain }]),
    });
  }

  function openShopCat(cat) {
    const s = safeSt(); if (!s) return;
    const list = SHOP[cat] || [];
    const btns = list.map(([k, price, n]) => ({
      label: `${cn(k)}${n > 1 ? ' ×' + n : ''}  ${fmt(price)}`,
      onClick: () => buy(k, price, n, cat === '弹药' ? '需要「战术枪械」模组（内置）' : ''),
    }));
    btns.push({ label: '返回', onClick: openShop });
    api.menu({ title: '商人 · ' + cat + ' · ' + fmt(s.money), lines: [], buttons: btns });
  }

  // ---- 医疗品 ----
  api.onUseItem('dfextract_med_bandage', () => useMed(8, null));
  api.onUseItem('dfextract_med_kit', () => useMed(24, null));
  api.onUseItem('dfextract_med_big', () => { useMed(999, ['regeneration', 30, 1]); });
  api.onUseItem('dfextract_med_adren', () => {
    api.player.addEffect('speed', 30, 2);
    api.player.consumeHeld(1);
    api.message('肾上腺素：速度提升 30 秒', '#80FF80');
  });

  function useMed(heal, effect) {
    const p = api.player;
    if (p.health >= p.maxHealth && !effect) { api.message('生命是满的', '#AAAAAA'); return; }
    p.health = Math.min(p.maxHealth, p.health + heal);
    if (effect) api.player.addEffect(effect[0], effect[1], effect[2]);
    api.player.consumeHeld(1);
    api.message(`治疗：${Math.round(p.health)}/${Math.round(p.maxHealth)}`, '#80FF80');
  }

  // ---- 入口 ----
  api.onUseItem('dfextract_terminal', () => openMain());
  api.onUseBlock('dfextract_crate_common', (ev) => openCrate('common', ev));
  api.onUseBlock('dfextract_crate_rare', (ev) => openCrate('rare', ev));
  api.onUseBlock('dfextract_crate_safe', (ev) => openCrate('safe', ev));
  api.onUseBlock('dfextract_beacon', () => api.message('站在信标旁 4 格内 8 秒即可撤离', '#80FF80'));

  api.key('menu', '撤离行动（界面）', 'KeyJ', () => openMain());
  api.command('df', { usage: '/df', description: '打开方块撤离行动界面' }, () => { openMain(); return ''; });

  // 第一次进世界给一个行动终端
  api.on('worldLoad', () => {
    try {
      const s = st();
      if (!s.gave) { s.gave = 1; api.player.give('dfextract_terminal', 1); }
    } catch (e) { }
  });
});