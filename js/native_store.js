'use strict';
// ---------------------------------------------------------------------------
// APK shell persistence helper (2.1.1).
// Android WebView keeps localStorage per origin (port included), inside a small
// quota, and writes it asynchronously. If the local web server binds another
// port, the quota is full, or the app is closed right after a write, the saved
// login/server/settings can be lost. MainActivity exposes OpusPrefs backed by
// SharedPreferences (synchronous commit); here the few keys needed to keep the
// player signed in are mirrored there and restored before the game boots.
// On the plain web / static build window.OpusPrefs is absent and this does nothing.
// ---------------------------------------------------------------------------
(function () {
  var B = window.OpusPrefs;
  if (!B || typeof B.get !== 'function' || typeof B.set !== 'function') return;
  var KEYS = ['mcjs-account', 'opusmc-server', 'mcjs-settings'];
  var ls = window.localStorage;
  var origGet = Storage.prototype.getItem, origSet = Storage.prototype.setItem, origRemove = Storage.prototype.removeItem;
  function ok(k) { return KEYS.indexOf(k) >= 0; }
  try {
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i], nv = null, lv = null;
      try { nv = B.get(k); } catch (e) { nv = null; }
      try { lv = ls.getItem(k); } catch (e) { lv = null; }
      if (nv !== null && nv !== undefined) {
        // Native copy is always the newest (written on every change, even when localStorage throws).
        try { origSet.call(ls, k, String(nv)); } catch (e) { }
      } else if (lv !== null) {
        // Upgrade from a build without the bridge: seed native with what is already stored.
        try { B.set(k, String(lv)); } catch (e) { }
      }
    }
  } catch (e) { }
  try {
    // Reads go straight to the native copy: localStorage may still hold a stale value when its quota is full
    // (the setItem below threw after the native write succeeded).
    Storage.prototype.getItem = function (key) {
      if (this === ls && ok(key)) {
        try { var nv = B.get(key); if (nv !== null && nv !== undefined) return String(nv); } catch (e) { }
      }
      return origGet.apply(this, arguments);
    };
    Storage.prototype.setItem = function (key, value) {
      if (this === ls && ok(key)) {
        try { if (value === null || value === undefined) B.remove(key); else B.set(key, String(value)); } catch (e) { }
      }
      return origSet.apply(this, arguments);
    };
    Storage.prototype.removeItem = function (key) {
      if (this === ls && ok(key)) { try { B.remove(key); } catch (e) { } }
      return origRemove.apply(this, arguments);
    };
  } catch (e) { }
})();