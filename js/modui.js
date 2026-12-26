'use strict';
// ---------------------------------------------------------------------------
// 导入模组的物品界面。基岩版模组的脚本（@minecraft/server-ui 的 ActionFormData /
// ModalFormData）不会在网页版里运行，所以带 on_use 的物品以前点了没有反应。
// 这里给转换器加上的 def.ui 字段提供界面：智能手机走 SmartphoneScreen，其余物品走
// 一个通用的说明界面。原版 / JS 模组物品不经过这里，完全不受影响。
// ---------------------------------------------------------------------------
class ModUseScreen extends MenuScreen {
  constructor(game, stack, def) {
    super(game, '');
    this.stack = stack; this.def = def || {};
    this.bgDim = 0.55; this.blurBg = true;
  }
  layout() {
    const u = this.game.ui, cx = u.w / 2;
    const y = Math.max(74, Math.min(u.h - 60, Math.floor(u.h / 2 - 16)));
    this.widgets = [
      { x: cx - 100, y, w: 200, h: 20, label: '关闭', onClick: () => this.game.ui.close() },
    ];
  }
  drawExtra(ui) {
    const cx = ui.w / 2, d = this.def;
    Font.center(ui.ctx, d.cn || d.key || '模组物品', cx, 42, '#FFFFFF');
    Font.center(ui.ctx, '这个物品带有 on_use 互动，但原模组脚本界面未在网页版运行。', cx, 66, '#B8C4D8');
    Font.center(ui.ctx, '物品已经正常导入；下面的按钮用于关闭界面。', cx, 82, '#8FA2BA');
    const y = Math.max(105, Math.min(ui.h - 48, Math.floor(ui.h / 2 + 16)));
    Font.center(ui.ctx, '提示：如果它是手机，请重新导入最新版智能手机模组，或使用“设置”里的模组重载。', cx, y, '#FFD479');
  }
  onEsc() { this.game.ui.close(); }
}

class SmartphoneScreen extends MenuScreen {
  constructor(game, stack, def) {
    super(game, '');
    this.stack = stack; this.def = def || {};
    this.view = 'home';
    this.note = '';
    this.bgDim = 0.62; this.blurBg = true;
    this.apps = [
      ['settings', '设置'], ['appstore', '应用商店'], ['store', '商店'],
      ['bank', '银行'], ['music', '音乐'], ['daynight', '昼夜'],
      ['weather', '天气'], ['effects', '效果'], ['discraft', '唱片机'],
    ];
    this.appTitle = { settings: '设置', appstore: '应用商店', store: '商店', bank: '银行',
      music: '音乐', daynight: '昼夜', weather: '天气', effects: '效果', discraft: '唱片机' };
  }
  frame() {
    const u = this.game.ui;
    const w = Math.min(356, Math.max(190, u.w - 18));
    const h = Math.min(460, Math.max(170, u.h - 16));
    return { x: Math.floor((u.w - w) / 2), y: Math.floor((u.h - h) / 2), w, h };
  }
  layout() {
    const u = this.game.ui, f = this.frame();
    const cx = f.x + f.w / 2;
    const bx = f.x + 12, bw = f.w - 24;
    const bottom = f.y + f.h - 30;
    if (this.view === 'home') {
      const cols = 3, gap = 7;
      const cw = Math.floor((bw - gap * (cols - 1)) / cols);
      const bh = Math.max(28, Math.min(44, Math.floor((f.h - 100 - gap * 2) / 3)));
      const top = f.y + 58;
      const ws = this.apps.map(([id, label], i) => {
        const col = i % cols, row = (i / cols) | 0;
        return { x: bx + col * (cw + gap), y: top + row * (bh + gap), w: cw, h: bh,
          label, onClick: () => this.openView(id) };
      });
      this.widgets = ws.concat([
        { x: bx, y: bottom, w: bw, h: 22, label: '关闭手机', onClick: () => this.game.ui.close() },
      ]);
      return;
    }
    // 子页面：标题 + 选项 + 返回
    const opts = this.options(this.view);
    const cols = opts.length > 2 ? 2 : 1, gap = 7;
    const cw = Math.floor((bw - gap * (cols - 1)) / cols);
    const bh = Math.max(26, Math.min(40, Math.floor((f.h - 116 - gap * 2) / Math.max(2, Math.ceil(opts.length / cols)))));
    const top = f.y + 70;
    this.widgets = opts.map((o, i) => {
      const col = i % cols, row = (i / cols) | 0;
      return { x: bx + col * (cw + gap), y: top + row * (bh + gap), w: cw, h: bh, label: o[0], onClick: o[1] };
    });
    this.widgets.push({ x: bx, y: bottom, w: Math.floor((bw - gap) / 2), h: 22, label: '返回', onClick: () => this.openView('home') });
    this.widgets.push({ x: bx + Math.floor((bw - gap) / 2) + gap, y: bottom, w: bw - Math.floor((bw - gap) / 2) - gap, h: 22, label: '关闭手机', onClick: () => this.game.ui.close() });
  }
  openView(v) { this.view = v; this.note = ''; this.layout(); }
  act(fn, note) { try { fn(); } catch (e) { } this.note = note || ''; this.layout(); }
  options(v) {
    const g = this.game, p = g.player;
    if (v === 'settings') return [
      ['通知：' + (this.notif === false ? '关' : '开'), () => this.act(() => { this.notif = this.notif === false; }, '通知已切换')],
      ['声音：跟随游戏', () => this.act(() => { }, '声音随游戏设置')],
      ['清除本页提示', () => this.act(() => { }, '')],
    ];
    if (v === 'appstore') return [
      ['商店', () => this.openView('store')], ['银行', () => this.openView('bank')], ['音乐', () => this.openView('music')],
      ['昼夜', () => this.openView('daynight')], ['天气', () => this.openView('weather')], ['效果', () => this.openView('effects')],
    ];
    if (v === 'store') return [
      ['绿宝石换苹果（演示）', () => this.act(() => { if (g.mode === 'creative' || p.inv.add(makeStack('apple'))) { } }, '已放入苹果（演示）')],
      ['面包（演示）', () => this.act(() => { p.inv.add(makeStack('bread')); }, '已放入面包（演示）')],
      ['返回商店首页', () => this.openView('home')],
    ];
    if (v === 'bank') return [
      ['余额：0 绿宝石', () => this.act(() => { }, '银行尚未接入经济系统')],
      ['存入 1 颗绿宝石（演示）', () => this.act(() => { }, '演示：余额不变')],
    ];
    if (v === 'music') return [
      ['Pigstep', () => this.act(() => { if (g.ui.actionBar) g.ui.actionBar = { text: '♪ Pigstep（演示）', t: performance.now() }; }, '正在播放：Pigstep（演示）')],
      ['Cat', () => this.act(() => { if (g.ui.actionBar) g.ui.actionBar = { text: '♪ Cat（演示）', t: performance.now() }; }, '正在播放：Cat（演示）')],
      ['13', () => this.act(() => { if (g.ui.actionBar) g.ui.actionBar = { text: '♪ 13（演示）', t: performance.now() }; }, '正在播放：13（演示）')],
      ['停止播放', () => this.act(() => { if (g.ui.actionBar) g.ui.actionBar = { text: '音乐已停止', t: performance.now() }; }, '音乐已停止')],
    ];
    if (v === 'daynight') return [
      ['白天', () => this.act(() => { g.worldTime = 1000; }, '时间设为白天')],
      ['正午', () => this.act(() => { g.worldTime = 6000; }, '时间设为正午')],
      ['日落', () => this.act(() => { g.worldTime = 12000; }, '时间设为日落')],
      ['夜晚', () => this.act(() => { g.worldTime = 18000; }, '时间设为夜晚')],
      ['午夜', () => this.act(() => { g.worldTime = 23000; }, '时间设为午夜')],
    ];
    if (v === 'weather') return [
      ['晴天', () => this.act(() => { g.rainTarget = 0; g.weather = 0; g.thunder = false; }, '天气设为晴天')],
      ['雨天', () => this.act(() => { g.rainTarget = 1; g.weather = 1; g.thunder = false; }, '天气设为雨天')],
      ['雷雨', () => this.act(() => { g.rainTarget = 1; g.weather = 1; g.thunder = true; }, '天气设为雷雨')],
    ];
    if (v === 'effects') return [
      ['生命恢复 30 秒', () => this.act(() => { p.addEffect('regeneration', 0, 600); }, '已获得生命恢复')],
      ['速度 30 秒', () => this.act(() => { p.addEffect('speed', 1, 600); }, '已获得速度')],
      ['跳跃提升 30 秒', () => this.act(() => { p.addEffect('jump_boost', 1, 600); }, '已获得跳跃提升')],
      ['急迫 30 秒', () => this.act(() => { p.addEffect('haste', 1, 600); }, '已获得急迫')],
      ['夜视 30 秒', () => this.act(() => { p.addEffect('night_vision', 0, 600); }, '已获得夜视')],
      ['水下呼吸 30 秒', () => this.act(() => { p.addEffect('water_breathing', 0, 600); }, '已获得水下呼吸')],
    ];
    if (v === 'discraft') return [
      ['唱片机：放入唱片', () => this.act(() => { }, '唱片机需要唱片物品（演示）')],
      ['随机播放一张唱片', () => this.act(() => { if (g.ui.actionBar) g.ui.actionBar = { text: '♪ 随机唱片（演示）', t: performance.now() }; }, '随机播放（演示）')],
    ];
    return [];
  }
  drawExtra(ui) {
    const f = this.frame(), c = ui.ctx, cx = f.x + f.w / 2;
    c.save();
    c.fillStyle = 'rgba(5,8,14,0.96)'; c.fillRect(f.x, f.y, f.w, f.h);
    c.strokeStyle = 'rgba(150,190,255,0.55)'; c.lineWidth = 2; c.strokeRect(f.x + 1, f.y + 1, f.w - 2, f.h - 2);
    c.fillStyle = '#0B1220'; c.fillRect(f.x + 8, f.y + 8, f.w - 16, 38);
    Font.center(c, this.def.cn || '智能手机', cx, f.y + 18, '#FFFFFF');
    Font.center(c, 'OpusMC 手机界面 · 电量 100%', cx, f.y + 33, '#8FB6E8');
    // signal / battery
    c.fillStyle = '#7CE38B'; c.fillRect(f.x + f.w - 34, f.y + 25, 18, 7);
    c.fillStyle = '#223'; c.fillRect(f.x + f.w - 33, f.y + 26, 16, 5);
    c.fillStyle = '#7CE38B'; c.fillRect(f.x + f.w - 16, f.y + 27, 3, 3);
    if (this.view !== 'home') {
      Font.center(c, this.appTitle[this.view] || this.view, cx, f.y + 48, '#FFE08A');
    }
    if (this.note) Font.center(c, this.note, cx, f.y + f.h - 44, '#9FE0A8');
    c.restore();
  }
  onEsc() { if (this.view === 'home') this.game.ui.close(); else this.openView('home'); }
}

// 数据模组物品的入口。转换器给带 on_use 的物品写 ui（smartphone / generic）。
// 已经导入过的旧手机物品没有 ui 字段，这里按 key 兜底识别。
(function () {
  if (typeof Game === 'undefined') return;
  const origUse = Game.prototype.use;
  Game.prototype.use = function () {
    const p = this.player, held = p && p.inv && p.inv.held, def = held && ITEMS[held.id];
    if (def && !p.sneaking && (def.ui || /smartphone/i.test(def.key || ''))) {
      if (typeof SmartphoneScreen !== 'undefined' && (def.ui === 'smartphone' || /smartphone/i.test(def.key || '')))
        this.ui.open(new SmartphoneScreen(this, held, def));
      else if (typeof ModUseScreen !== 'undefined') this.ui.open(new ModUseScreen(this, held, def));
      else return origUse.apply(this, arguments);
      p.swing(); return;
    }
    return origUse.apply(this, arguments);
  };
})();
