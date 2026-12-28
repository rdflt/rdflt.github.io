'use strict';
// ---------------------------------------------------------------------------
// 本地解锁补丁（离线版）：
//   · 披风 / 皮肤 / 装饰品：按“超级管理员”身份全开（游戏自身的 admin 通道，
//     Capes.unlocked 与 Cosmetics.owned 都会走这条路，联机时别人也能看到你的外观）
//   · 模组界面：has('online') 一律为真，不再要求关注 / 三连
//   · 皮肤保存：写进本机账号数据，不向服务器发请求
// 注：联机房间仍由服务器校验账号，这里的解锁只作用于本机。
// ---------------------------------------------------------------------------
(function () {
  if (typeof Account === 'undefined') return;
  const ALL = ['anim', 'static', 'skin', 'online', 'jing'];
  const ownHas = Account.has.bind(Account);
  Account.has = function (what) { return ALL.indexOf(what) >= 0 ? true : ownHas(what); };
  Account.allUnlocked = function () { return true; };
  Account.tripleOk = function () { return true; };

  // 本机“超管”档案：外观全开、皮肤可保存（只用于单机；不算登录状态）
  // 1.7.6：默认不登录 —— 不再把本机档案当成已登录（原版 Account.loggedIn = !!(token && data)，
  // 本机档案没有 token，所以 loggedIn 为 false；登录服务器账号后 token/data.id 才为真）
  if (!Account.data) {
    Account.data = {
      name: (Account.data && Account.data.name) || '玩家',
      super: true,
      unlocks: { follow: true, triple: true },
      owned: [],
      skin: null,
      roomKey: 'local',
    };
  }
  Account.data.super = true;
  Account.data.unlocks = { follow: true, triple: true };
  if (!Array.isArray(Account.data.owned)) Account.data.owned = [];

  // 不再向服务器核对解锁状态 / 拉闸门
  Account.loadGate = async () => ({ follow: false, triple: false, videos: [], aiVideos: [], requireAccount: false });
  Account.checkUnlocks = async () => null;
  Account.refresh = async () => Account.data;
  Account.update = async (f) => { Object.assign(Account.data, f || {}); Account.save(); return Account.data; };

  // 披风与装饰：数据层已全开，这里再兜一层（防止别处直接调用）
  if (typeof Capes !== 'undefined' && Capes.unlocked) Capes.unlocked = function () { return true; };
  if (typeof Cosmetics !== 'undefined') {
    Cosmetics.has = function () { return true; };
    Cosmetics.owned = function () {
      // 注意导出的名字是 LIST（原来误写成 list，导致 owned() 恒为空，活动披风被锁）
      const L = Array.isArray(Cosmetics.list) ? Cosmetics.list : (Array.isArray(Cosmetics.LIST) ? Cosmetics.LIST : []);
      const ids = L.map((d) => d.id);
      const extra = (Account.data && Account.data.owned) || [];
      return [...new Set([...ids, ...extra])];
    };
  }
  // 公告：离线版没有服务器，公告板自己写一条（置顶、进游戏自动掉下来一次）
  // (**…** 在公告里显示为金色，news.js 的 rich())
  if (typeof NewsBoard !== 'undefined') {
    const LOCAL_ID = 'opusmc-offline-notice';
    const at = 1795233600000; // 2026-11-21 12:00 (+08:00)，固定时间：每次开都算“已读”之前的同一条
    const item = {
      id: LOCAL_ID,
      title: '公告',
      at,
      pin: true,
      imp: true,
      body: '近日 OpusMC 已下架，原 B 站 Toy 已失效。\n该版本为其最后一个版本的单机备份，不可使用联机服务。\n关注 B 站 **-益0** 以获取最新更新资源。',
    };
    const l = (NewsBoard.list || []).filter((x) => x && x.id !== LOCAL_ID);
    NewsBoard.list = [item, ...l];
    NewsBoard.ver++;
    // 离线版没有服务器：不显示“新建 / 编辑 / 删除”（改了也存不回去）
    try { NewsBoard.isSuper = () => false; NewsBoard.fetchAdmin = async () => { }; } catch (e) { }
  }

  Account.save();
})();
