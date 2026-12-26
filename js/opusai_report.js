'use strict';
// ---------------------------------------------------------------------------
// opusai_report.js — 举报键接本地记录 + 复制到剪贴板
//
// 本 APK 是离线版，没有举报后台。这里的做法：
//   1. 把一条举报记录（时间、世界、坐标、玩家名、正文）追加到 localStorage['opusmc-reports']（最多 50 条）；
//   2. 用原版 copyText() 把「可读文本 + JSON」写进剪贴板，玩家可以自己粘贴发给作者；
//   3. 打开一个输入框让玩家写正文（window.prompt 在 WebView 里可用）。
// 兼容旧 WebView：不使用 ?? / ?. / ||= / Object.hasOwn / .at() / replaceAll。
// ---------------------------------------------------------------------------
(function (root) {
  var KEY = 'opusmc-reports';
  var MAX = 50;

  function read() {
    try { var a = JSON.parse(root.localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function write(a) { try { root.localStorage.setItem(KEY, JSON.stringify(a.slice(-MAX))); return true; } catch (e) { return false; } }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function stamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function ctxOf(g) {
    var out = { world: '', mode: '', pos: null, name: '' };
    try {
      out.world = (g.worldMeta && g.worldMeta.name) || '';
      out.mode = g.mode || '';
      if (g.player && g.player.pos) out.pos = [Math.floor(g.player.pos[0]), Math.floor(g.player.pos[1]), Math.floor(g.player.pos[2])];
      out.name = (typeof Account !== 'undefined' && Account.loggedIn && Account.name) || (g.settings && g.settings.netName) || '';
    } catch (e) { }
    return out;
  }

  function textOf(rec) {
    var lines = [];
    lines.push('【OpusMC 举报】');
    lines.push('时间：' + rec.at);
    lines.push('世界：' + (rec.world || '（未进入世界）') + (rec.mode ? '（' + rec.mode + '）' : ''));
    if (rec.pos) lines.push('坐标：' + rec.pos.join(', '));
    if (rec.name) lines.push('玩家：' + rec.name);
    lines.push('内容：' + rec.text);
    return lines.join('\n');
  }

  function report(g) {
    var text = '';
    try { text = root.prompt('举报内容（会存在本机并复制到剪贴板，可自行发给作者）：', ''); } catch (e) { text = null; }
    if (text === null) return;
    text = String(text).trim();
    if (!text) { g.ui.message('举报内容不能为空', '#FFAA00'); return; }
    var c = ctxOf(g);
    var rec = { at: stamp(), world: c.world, mode: c.mode, pos: c.pos, name: c.name, text: text.slice(0, 800) };
    var list = read();
    list.push(rec);
    var saved = write(list);
    var body = textOf(rec) + '\n\n' + JSON.stringify(rec);
    var done = function (ok) {
      if (saved && ok) g.ui.message('举报已记录到本机并复制到剪贴板（共 ' + list.length + ' 条），请粘贴发给作者', '#55FF55');
      else if (saved) g.ui.message('举报已记录到本机（共 ' + list.length + ' 条），但复制到剪贴板失败', '#FFAA00');
      else g.ui.message('举报没能保存到本机', '#FF8080');
    };
    try {
      if (typeof copyText === 'function') copyText(body).then(done, function () { done(false); });
      else done(false);
    } catch (e) { done(false); }
  }

  root.OpusReports = { read: read, text: textOf, clear: function () { return write([]); } };
  try { if (typeof Game !== 'undefined') Game.prototype.reportIssue = function () { report(this); }; } catch (e) { }
  root.opusReportIssue = report;
})(typeof window !== 'undefined' ? window : globalThis);
