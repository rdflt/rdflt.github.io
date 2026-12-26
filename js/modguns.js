'use strict';
// ---------------------------------------------------------------------------
// 导入模组的枪械 / 生物模型蛋 / 枪械工作台（内置适配层）
// 转换器只搬数据，枪械的开火逻辑原本在基岩版脚本里。这里按枪的名称为导入物品补一套
// 和原版接近的行为：右键（或按住）射击、弹匣、换弹（R / 打空自动）、子弹消耗、命中伤害。
// 不执行原模组脚本，所以数值、换弹动作、配件是简化版。
// ---------------------------------------------------------------------------
(function () {
  // kind: 弹匣容量 / 伤害 / 射速（tick）/ 换弹时长（tick）/ 子弹物品后缀
  const GUNS = {
    car15: { cap: 30, dmg: 7, rate: 3, reload: 24, ammo: 'm885', label: 'CAR-15' },
    m16: { cap: 30, dmg: 7, rate: 3, reload: 24, ammo: 'm885', label: 'M16' },
    l85: { cap: 30, dmg: 7, rate: 3, reload: 26, ammo: 'm885', label: 'L85' },
    mp5: { cap: 30, dmg: 5, rate: 3, reload: 20, ammo: 'mm9', label: 'MP5' },
    m9: { cap: 15, dmg: 5, rate: 4, reload: 16, ammo: 'mm9', label: 'M9' },
    g3: { cap: 20, dmg: 9, rate: 4, reload: 28, ammo: 'm43', label: 'G3' },
    tabukar: { cap: 30, dmg: 7, rate: 4, reload: 26, ammo: 'm43', label: '塔布克 AR' },
    tabuksr: { cap: 10, dmg: 12, rate: 8, reload: 34, ammo: 'm43', label: '塔布克 SR' },
    pkm: { cap: 100, dmg: 10, rate: 3, reload: 48, ammo: 'mmr762', label: 'PKM' },
    tacz_ai_awp: { cap: 5, dmg: 18, rate: 20, reload: 55, ammo: 'tacz_ammo_338', label: 'AWM' },
    tacz_ak47: { cap: 30, dmg: 7, rate: 4, reload: 26, ammo: 'tacz_ammo_762x39', label: 'AK-47' },
    tacz_db_long: { cap: 2, dmg: 9, rate: 12, reload: 30, ammo: 'tacz_ammo_12g', label: 'DB-4' },
    tacz_db_short: { cap: 2, dmg: 10, rate: 12, reload: 28, ammo: 'tacz_ammo_12g', label: 'DB-2' },
    tacz_deagle: { cap: 7, dmg: 12, rate: 8, reload: 20, ammo: 'tacz_ammo_50ae', label: '沙漠之鹰' },
    tacz_glock_17: { cap: 17, dmg: 5, rate: 4, reload: 16, ammo: 'tacz_ammo_9mm', label: 'Glock 17' },
    tacz_hk_g3: { cap: 20, dmg: 9, rate: 5, reload: 26, ammo: 'tacz_ammo_308', label: 'G3' },
    tacz_hk_mp5a5: { cap: 30, dmg: 4, rate: 3, reload: 18, ammo: 'tacz_ammo_9mm', label: 'MP5A5' },
    tacz_m249: { cap: 100, dmg: 7, rate: 3, reload: 50, ammo: 'tacz_ammo_556x45', label: 'M249' },
    tacz_m4a1: { cap: 30, dmg: 7, rate: 3, reload: 22, ammo: 'tacz_ammo_556x45', label: 'M4A1' },
    tacz_m95: { cap: 5, dmg: 20, rate: 25, reload: 55, ammo: 'tacz_ammo_50bmg', label: 'M95' },
    tacz_rpg7: { cap: 1, dmg: 25, rate: 30, reload: 60, ammo: 'tacz_ammo_rpg_rocket', label: 'RPG-7' },
    tacz_uzi: { cap: 32, dmg: 4, rate: 2, reload: 16, ammo: 'tacz_ammo_9mm', label: 'Uzi' },
    tacz_vector45: { cap: 25, dmg: 5, rate: 2, reload: 16, ammo: 'tacz_ammo_45acp', label: '维克托' },
  };
  const GEN = { cap: 30, dmg: 6, rate: 4, reload: 24, ammo: null, label: '枪械' };
  const KIND = /(?:^|_)(car15|m16|mp5|g3|m9|l85|pkm|tabukar|tabuksr)(?:_emp)?$/;
  const GENERIC = /(?:^|_)(gun|rifle|pistol|smg|shotgun|sniper|revolver|carbine|machinegun)(?:_|$)/i;
  const CN_GUN = /枪|步枪|手枪|冲锋枪|机枪|狙击/;

  const msg = (g, text, color) => { g.ui.actionBar = { text, t: performance.now(), color: color || '#FFFFFF' }; };
  const heldCount = (p, held) => (p.inv.slots[p.inv.sel] === held ? held.count : 0);

  function profileFor(def) {
    if (!def || !def.key) return null;
    const key = def.key, emp = /_emp$/.test(key);
    const m = KIND.exec(key);
    if (m) {
      const kind = m[1], base = GUNS[kind] || GEN;
      def.stack = 1; // 枪一次一把，不堆叠（只有确认是枪才改，普通方块/食物不动）
      return Object.assign({}, base, { id: kind, kind, baseKey: key.replace(/_emp$/, ''), emptyKey: (ITEM_KEY[key.replace(/_emp$/, '') + '_emp'] !== undefined ? key.replace(/_emp$/, '') + '_emp' : null), empty: emp, key });
    }
    if (def.gun && def.gun.kind && GUNS[def.gun.kind]) {
      def.stack = 1;
      const kind = def.gun.kind;
      return Object.assign({}, GUNS[kind], { id: kind, kind, baseKey: key.replace(/_emp$/, ''), emptyKey: null, empty: !!def.gun.empty, key });
    }
    if (GENERIC.test(key) || CN_GUN.test(def.cn || '')) {
      def.stack = 1;
      return Object.assign({}, GEN, { id: 'generic', kind: 'generic', baseKey: key.replace(/_emp$/, ''), emptyKey: null, empty: false, key });
    }
    return null;
    }

  // 当前弹匣：按枪的记录；第一次拿到时满弹，空枪物品为 0
  function magOf(p, prof) {
    p._gunMag = p._gunMag || {};
    if (p._gunMag[prof.baseKey] === undefined) p._gunMag[prof.baseKey] = prof.empty ? 0 : prof.cap;
    return p._gunMag[prof.baseKey];
  }
  function setHeld(p, key) {
    const id = ITEM_KEY[key];
    if (id === undefined) return false;
    p.inv.slots[p.inv.sel] = { id, count: 1, dmg: 0 };
    return true;
  }
  function swapBase(p, prof) { if (prof.baseKey !== prof.key) setHeld(p, prof.baseKey); }
  function swapEmpty(p, prof) { if (prof.emptyKey) setHeld(p, prof.emptyKey); }

  function ammoKey(prof) {
    if (!prof.ammo) return null;
    if (ITEM_KEY[prof.ammo] !== undefined) return prof.ammo;
    for (const k in ITEM_KEY) if (k === prof.ammo || k.endsWith('_' + prof.ammo)) return k;
    return null;
  }
  function ammoCount(p, ak) {
    let n = 0;
    for (const s of p.inv.slots) if (s && ITEMS[s.id] && ITEMS[s.id].key === ak) n += s.count || 0;
    return n;
  }
  function takeAmmo(p, ak, want) {
    let got = 0;
    for (let i = 0; i < p.inv.slots.length && got < want; i++) {
      const s = p.inv.slots[i];
      if (!s || !ITEMS[s.id] || ITEMS[s.id].key !== ak) continue;
      const n = Math.min(want - got, s.count || 0); got += n; s.count -= n;
      if (s.count <= 0) p.inv.slots[i] = null;
    }
    return got;
  }

  function beginReload(g, prof) {
    const p = g.player, ak = ammoKey(prof);
    if (g.mode === 'creative') { // 创造模式不耗子弹
      p._gunMag[prof.baseKey] = prof.cap; swapBase(p, prof);
      msg(g, `${prof.label} 已装填`, '#80FF80'); return true;
    }
    if (!ak) { // 没有配子弹的第三方枪：无限弹匣，直接补满
      p._gunMag[prof.baseKey] = prof.cap; swapBase(p, prof);
      msg(g, `${prof.label} 已装填`, '#80FF80'); return true;
    }
    if (ammoCount(p, ak) <= 0) { msg(g, `没有 ${ak.replace(/^.*_/, '')} 子弹了`, '#FF5555'); return false; }
    p._gunReload = { until: g.tickCount + prof.reload, prof };
    msg(g, `换弹中… ${prof.label}`, '#FFFF55');
    return true;
  }
  function finishReload(g, prof) {
    const p = g.player, ak = ammoKey(prof);
    if (ak && g.mode !== 'creative') {
      const need = prof.cap - (p._gunMag[prof.baseKey] || 0), got = takeAmmo(p, ak, need);
      p._gunMag[prof.baseKey] = (p._gunMag[prof.baseKey] || 0) + got;
    } else p._gunMag[prof.baseKey] = prof.cap;
    swapBase(p, prof); p._gunReload = null;
    msg(g, `${prof.label} ${p._gunMag[prof.baseKey]}/${prof.cap}`, '#80FF80');
    return true;
  }

  // 子弹是瞬时射线：命中最近的一个生物或方块，伤害按枪
  function shoot(g, prof) {
    const p = g.player, d = g.lookDir();
    const ox = p.pos[0], oy = p.pos[1] + p.eye() - 0.1, oz = p.pos[2];
    let hit = null, hx = ox + d[0] * 50, hy = oy + d[1] * 50, hz = oz + d[2] * 50;
    for (let t = 0.6; t < 50; t += 0.25) {
      const x = ox + d[0] * t, y = oy + d[1] * t, z = oz + d[2] * t;
      const bx = Math.floor(x), by = Math.floor(y), bz = Math.floor(z), id = g.world.getBlock(bx, by, bz);
      if (id && BLOCKS[id] && BLOCKS[id].solid) { hx = x; hy = y; hz = z; break; }
      for (const e of g.entities) {
        if (e === p || e.dead || !e.box || typeof e.hurt !== 'function') continue;
        const b = e.box();
        if (x > b[0] - 0.1 && x < b[3] + 0.1 && y > b[1] - 0.1 && y < b[4] + 0.1 && z > b[2] - 0.1 && z < b[5] + 0.1) { hit = e; hx = x; hy = y; hz = z; break; }
      }
      if (hit) break;
    }
    if (hit) {
      if (typeof hit.hurt === 'function') hit.hurt(prof.dmg, { type: 'arrow', attacker: p, player: true, knockFrom: [ox, oy, oz], knock: 0.2, speed2: prof.dmg });
      for (let i = 0; i < 5; i++) g.particles.spawn('crit', hx, hy, hz, (Math.random() - 0.5) * 0.2, Math.random() * 0.2, (Math.random() - 0.5) * 0.2);
    } else for (let i = 0; i < 3; i++) g.particles.spawn('smoke', hx, hy, hz, 0, 0.02, 0);
    // 枪口火光和硝烟
    for (let i = 0; i < 4; i++) g.particles.spawn('flame', ox + d[0] * 0.8, oy + d[1] * 0.8, oz + d[2] * 0.8, d[0] * 0.1, d[1] * 0.1, d[2] * 0.1);
    g.particles.spawn('smoke', ox + d[0] * 0.9, oy + d[1] * 0.9, oz + d[2] * 0.9, d[0] * 0.05, 0.02, d[2] * 0.05);
    if (Sound && Sound.noise) Sound.noise(p.pos, { freq: 800, freqEnd: 120, dur: 0.12, vol: 0.9, q: 0.8 });
    p.swing();
    p._gunKick = g.tickCount;
  }

  function gunUse(g, held, def, prof) {
    const p = g.player;
    // 换弹中：等时间到，或还没到就只提示
    if (p._gunReload) {
      if (g.tickCount < p._gunReload.until) { msg(g, `换弹中… ${prof.label}`, '#FFFF55'); return true; }
      finishReload(g, prof);
    }
    let mag = magOf(p, prof);
    if (mag <= 0) { beginReload(g, prof); return true; }
    if (p._gunCd && p._gunCd > g.tickCount) return true;
    p._gunCd = g.tickCount + prof.rate;
    g.useCd = Math.max(1, prof.rate);
    shoot(g, prof);
    mag--; p._gunMag[prof.baseKey] = mag;
    if (mag <= 0 && prof.emptyKey) swapEmpty(p, prof);
    msg(g, `${prof.label}  ${mag}/${prof.cap}`, '#FFFFFF');
    return true;
  }

  // 生物模型蛋：放在方块面上，生成可摆放的模型（不是会走的生物）
  function placeStatue(g, def) {
    const p = g.player, t = g.target, w = g.world;
    if (!t) return false;
    const D = DIRS[t.face] || [0, 1, 0];
    let x = t.pos[0], y = t.pos[1], z = t.pos[2], id = BID[def.statue];
    if (id === undefined) return false;
    const cur = w.getBlock(x, y, z), cb = BLOCKS[cur];
    if (!(cur === 0 || (cb && cb.replaceable))) { x += D[0]; y += D[1]; z += D[2]; }
    const at = w.getBlock(x, y, z);
    if (at !== 0 && !(BLOCKS[at] && BLOCKS[at].replaceable)) return false;
    w.setBlock(x, y, z, id, 0); g.flushMesh();
    if (g.mode !== 'creative') { p.inv.slots[p.inv.sel].count--; if (!p.inv.slots[p.inv.sel].count) p.inv.slots[p.inv.sel] = null; }
    p.swing();
    return true;
  }

  const origUse = Game.prototype.use;
  Game.prototype.use = function () {
    const p = this.player, held = p.inv.held, def = held && ITEMS[held.id];
    if (def) {
      if (def.statue) { if (placeStatue(this, def)) return; }
      const prof = profileFor(def);
      if (prof) return gunUse(this, held, def, prof);
    }
    return origUse.apply(this, arguments);
  };

  // 换弹计时结束就自动装填（手机上不用再点一下）
  const origTick = Game.prototype.tick;
  Game.prototype.tick = function () {
    const r = origTick.apply(this, arguments);
    const p = this.player;
    if (this.state === 'play' && p && p._gunReload && this.tickCount >= p._gunReload.until) {
      const held = p.inv.held, def = held && ITEMS[held.id], prof = def && profileFor(def);
      if (prof && prof.baseKey === p._gunReload.prof.baseKey) finishReload(this, p._gunReload.prof);
      else p._gunReload = null; // 换到别的物品上了：这次换弹作废
    }
    return r;
  };

  // R 键换弹（手机上没有键盘，打空后自动换）
  function reloadKey(g) {
    const p = g && g.player; if (!p) return false;
    const held = p.inv.held, def = held && ITEMS[held.id], prof = def && profileFor(def);
    if (!prof) return false;
    if (p._gunReload && g.tickCount < p._gunReload.until) return true;
    const mag = magOf(p, prof);
    if (mag >= prof.cap) { msg(g, `${prof.label} 弹匣是满的`, '#A0A0A0'); return true; }
    beginReload(g, prof);
    return true;
  }

  // 名字像枪械工作台的导入方块：右键打开 3×3 合成（原脚本的工作台界面用不了）
  for (const id in BID) {
    const b = BLOCKS[id]; if (!b) continue;
    if (/gunsmith|gun_?bench|weapon_?bench|armorer/.test(b.key) || /枪械|武器/.test(b.cn || '')) {
      b.onUse = (g) => { g.ui.open(new CraftingScreen(g, 3)); return true; };
    }
  }

  window.ModGuns = { GUNS, profileFor, reload: reloadKey, ammoKey };
})();
