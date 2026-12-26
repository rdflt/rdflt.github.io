'use strict';
// 战术枪械：弹匣数量显示在屏幕右下角（开火 / 换弹仍然由 js/modguns.js 处理）
OpusMC.code('guns', (api) => {
  api.on('hud', (h) => {
    try {
      const g = api.raw.game, p = g && g.player; if (!p) return;
      const held = p.inv.held, def = held && ITEMS[held.id];
      if (!def || typeof ModGuns === 'undefined') return;
      const prof = ModGuns.profileFor(def); if (!prof) return;
      p._gunMag = p._gunMag || {};
      if (p._gunMag[prof.baseKey] === undefined) p._gunMag[prof.baseKey] = prof.empty ? 0 : prof.cap;
      const mag = p._gunMag[prof.baseKey] || 0;
      const ak = ModGuns.ammoKey(prof);
      let ammo = '';
      if (ak) { let n = 0; for (const s of p.inv.slots) if (s && ITEMS[s.id] && ITEMS[s.id].key === ak) n += s.count || 0; ammo = '  ' + n; }
      const line = prof.label + '  ' + mag + '/' + prof.cap + (ammo ? '  备弹 ' + ammo.trim() : '');
      const col = mag === 0 ? '#FF5555' : '#FFFFFF';
      h.text(line, h.width - h.textWidth(line) - 4, h.height - 30, col);
    } catch (e) { }
  });
});
