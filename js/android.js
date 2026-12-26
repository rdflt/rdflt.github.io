'use strict';
// ---------------------------------------------------------------------------
// Android WebView 壳的桥接。
// 本 APK 的壳（com.opusmc.offline）注入的桥是 NativeBridge：exitApp / getLanIp / getPort / getVersion /
// httpPost / httpPostAsync / httpPostStreamAsync。旧壳用 AndroidBridge（含 keepAwake、局域网 UDP 发现）。
// 网页版两个都没有，这里的逻辑不会启用。
// ---------------------------------------------------------------------------
(() => {
  const Bridge = window.NativeBridge || window.AndroidBridge;
  if (!Bridge) return;
  window.GUIMC_ANDROID = true;
  // 新名字只是别名：全站读点仍认 window.GUIMC_ANDROID（壳和旧页面都写这个），改名会静默破坏 Android 检测。
  window.OPUSMC_ANDROID = true;
  try { document.documentElement.classList.add('guimc-android', 'opusmc-android'); } catch (e) { }

  // 让系统返回键表现得像 Esc：有界面先退回上一层，游戏中打开暂停菜单，标题页才退出 App。
  // 本壳的 onBackPressed 是 canGoBack ? goBack() : finish()，不回调 JS，所以这个函数目前没有调用者；
  // 留着是为了兼容会回调 AndroidBack 的旧壳。
  window.AndroidBack = function () {
    const g = window.game;
    if (!g || !g.ui) return false;
    const has = !!g.ui.screen || g.state === 'play';
    if (!has) return false;
    try {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      setTimeout(() => { try { window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true })); } catch (e) { } }, 40);
    } catch (e) { }
    return true;
  };

  // 页面切到后台时告诉原生层。NativeBridge 没有 keepAwake（只有旧壳的 AndroidBridge 有）：
  // 先 typeof 判断，免得每次切后台都抛一次 TypeError 再被吞掉。
  if (typeof Bridge.keepAwake === 'function') {
    document.addEventListener('visibilitychange', () => {
      try { Bridge.keepAwake(document.visibilityState === 'visible'); } catch (e) { }
    });
  }
  // 调试用的 Toy 模拟（toy.js:34 对 127.0.0.1 成立，而本壳页面正是 127.0.0.1）：
  // 清掉可能残留的开关，免得壳里冒出「Toy 模拟」面板和一个必然失败的「B站登录」按钮。
  try { if (localStorage.getItem('toymock') !== null) localStorage.removeItem('toymock'); } catch (e) { }
})();
