'use strict';
// ---------------------------------------------------------------------------
// opusai_native.js — 走壳的 NativeBridge 发 AI 请求（无 CORS、页面不被卡住）
//
// 本 APK 的壳（com.opusmc.offline）注入的 JS 桥 NativeBridge 提供：
//   httpPost(url, key, body)                     同步，返回响应体字符串
//   httpPostAsync(url, key, body, id)            异步，结果回调 window.__aiHttpResult(id, body)
//   httpPostStreamAsync(url, key, body, id)      流式，逐行回调 window.__aiStream(id, line)，
//                                                结束回调 window.__aiStreamEnd(id, err)
// 壳用 Java HttpURLConnection 直连，key 由壳按接口类型放进 Authorization: Bearer 或 x-api-key，
// 所以浏览器直连会遇到的 CORS / 预检问题在这里都不存在。
//
// 没有 NativeBridge（网页版、测试页）时自动退回 fetch。
// 兼容旧 WebView：不使用 ?? / ?. / ||= / Object.hasOwn / .at() / replaceAll。
// ---------------------------------------------------------------------------
(function (root) {
  var pending = Object.create(null);
  var streams = Object.create(null);
  var seq = 0;

  function hasNative() {
    try { return !!(root.NativeBridge && typeof root.NativeBridge.httpPostAsync === 'function'); } catch (e) { return false; }
  }
  function hasNativeStream() {
    try { return !!(root.NativeBridge && typeof root.NativeBridge.httpPostStreamAsync === 'function'); } catch (e) { return false; }
  }

  // 壳在请求结束后回调这两个全局函数（壳里写死的名字，不能改）
  root.__aiHttpResult = function (id, body) {
    var st = pending[String(id)];
    if (!st) return;
    delete pending[String(id)];
    clearTimeout(st.timer);
    st.resolve(body === undefined || body === null ? '' : String(body));
  };
  root.__aiStream = function (id, line) {
    var st = streams[String(id)];
    if (!st) return;
    if (st.bump) st.bump(); // 空闲超时：收到任何一行（包括思考增量）都重新计时，长回复不会被总时长掐断
    line = String(line === undefined || line === null ? '' : line).replace(/\r$/, '');
    if (!line) {
      var err = flushEvent(st);
      if (err) root.__aiStreamEnd(id, err);
      return;
    }
    if (line.indexOf('data:') === 0) { st.sawSSE = true; st.eventData.push(line.slice(5).replace(/^ /, '')); }
    else if (!/^(event:|id:|retry:|:)/.test(line) && st.raw.length < 1048576) st.raw += line + '\n';
  };
  root.__aiStreamEnd = function (id, err) {
    var st = streams[String(id)];
    if (!st) return;
    var pendingErr = flushEvent(st);
    err = err || pendingErr;
    delete streams[String(id)];
    clearTimeout(st.timer);
    // 流坏了就失败关闭：半截回复里的命令一条都不能执行
    if (err) { st.reject(new Error(String(err))); return; }
    if (st.sawSSE && !st.completed) { st.reject(new Error('回复连接提前结束，未执行不完整回复中的命令；请重试')); return; }
    if (st.content) { st.resolve(st.content); return; }
    if (!st.sawSSE && st.raw.trim()) {
      try { st.resolve(root.OpusAI.parseReply(st.raw)); } catch (e) { st.reject(e); }
      return;
    }
    st.reject(new Error('接口没有返回文字（检查接口类型、模型或输出上限）'));
  };

  function flushEvent(st) {
    if (!st.eventData.length) return '';
    // 逐条解析（而不是把攒下来的 data 行拼成一段）：壳的流式回调不保证每条事件后都有空行，
    // 拼起来解析会让一条坏数据毁掉前面已经收到的全部增量。
    var data = st.eventData;
    st.eventData = [];
    for (var i = 0; i < data.length; i++) {
      var event = root.OpusAI.parseStreamData(data[i]);
      if (event.error) return event.error;
      if (event.done) st.completed = true;
      var changed = false;
      if (event.think) { st.think = (st.think || '') + event.think; if (st.think.length > 8000) st.think = st.think.slice(-8000); changed = true; }
      if (event.text) { st.content += event.text; changed = true; }
      if (changed) { try { st.onDelta(st.content, st.think || ''); } catch (e) { } }
    }
    return '';
  }

  function nextId(prefix) {
    seq++;
    return prefix + Date.now() + '_' + seq + '_' + Math.random().toString(36).slice(2, 8);
  }

  // 非流式 POST。返回响应体字符串
  function post(req, timeoutMs) {
    var ms = timeoutMs || 90000;
    if (hasNative()) {
      return new Promise(function (resolve, reject) {
        var id = nextId('ai');
        var st = { resolve: resolve, reject: reject, timer: setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error('接口超时（' + Math.round(ms / 1000) + ' 秒）')); } }, ms) };
        pending[id] = st;
        try { root.NativeBridge.httpPostAsync(req.url, req.key, JSON.stringify(req.payload), id); }
        catch (e) { delete pending[id]; clearTimeout(st.timer); reject(e); }
      });
    }
    if (typeof fetch !== 'function') return Promise.reject(new Error('当前环境无法发起网络请求'));
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { try { ctrl.abort(); } catch (e) { } }, ms) : null;
    var init = { method: 'POST', headers: req.headers, body: JSON.stringify(req.payload) };
    if (ctrl) init.signal = ctrl.signal;
    return fetch(req.url, init).then(function (r) {
      return r.text().then(function (raw) {
        if (!r.ok) {
          var detail = '';
          try { root.OpusAI.parseReply(raw); } catch (e) { detail = e.message; }
          throw new Error('HTTP ' + r.status + (detail ? '：' + detail : ''));
        }
        return raw;
      });
    }).then(function (raw) { if (timer) clearTimeout(timer); return raw; }, function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  // 流式 POST。onDelta(partialText) 实时回调；resolve 完整文字
  function postStream(req, onDelta, timeoutMs) {
    var ms = timeoutMs || 120000;
    if (hasNativeStream()) {
      return new Promise(function (resolve, reject) {
        var id = nextId('s');
        var st = {
          content: '', think: '', raw: '', eventData: [], sawSSE: false, completed: false, onDelta: onDelta || function () { },
          resolve: resolve, reject: reject, timer: null,
          bump: function () {
            if (st.timer) clearTimeout(st.timer);
            st.timer = setTimeout(function () { if (streams[id]) { delete streams[id]; reject(new Error('接口超时（' + Math.round(ms / 1000) + ' 秒没有新数据）')); } }, ms);
          }
        };
        st.bump();
        streams[id] = st;
        try { root.NativeBridge.httpPostStreamAsync(req.url, req.key, JSON.stringify(req.payload), id); }
        catch (e) { delete streams[id]; clearTimeout(st.timer); reject(e); }
      });
    }
    // 没有流式桥：退回非流式（壳或浏览器都试）；必须把 stream 关掉，否则服务端仍回 SSE 文本、parseReply 一定失败
    var r2 = { protocol: req.protocol, url: req.url, key: req.key, headers: {}, payload: {} };
    for (var hk in req.headers) if (Object.prototype.hasOwnProperty.call(req.headers, hk) && hk !== 'Accept') r2.headers[hk] = req.headers[hk];
    r2.headers.Accept = 'application/json';
    for (var pk in req.payload) if (Object.prototype.hasOwnProperty.call(req.payload, pk)) r2.payload[pk] = req.payload[pk];
    r2.payload.stream = false;
    return post(r2, ms).then(function (raw) {
      var text = root.OpusAI.parseReply(raw);
      if (onDelta) { try { onDelta(text); } catch (e) { } }
      return text;
    });
  }

  // 一次完整的 AI 调用：非流式返回 parseReply 后的文字
  function ask(req, timeoutMs) {
    return post(req, timeoutMs).then(function (raw) { return root.OpusAI.parseReply(raw); });
  }

  // 停止生成：把所有还在等的请求立刻 reject 掉（原生壳那边的回调因为 id 已删除会被忽略）
  function cancelAll(msg) {
    var text = msg || '已停止生成', n = 0, k, st;
    for (k in streams) {
      if (!Object.prototype.hasOwnProperty.call(streams, k)) continue;
      st = streams[k]; delete streams[k];
      if (st.timer) clearTimeout(st.timer);
      try { st.reject(new Error(text)); } catch (e) { }
      n++;
    }
    for (k in pending) {
      if (!Object.prototype.hasOwnProperty.call(pending, k)) continue;
      st = pending[k]; delete pending[k];
      if (st.timer) clearTimeout(st.timer);
      try { st.reject(new Error(text)); } catch (e) { }
      n++;
    }
    return n;
  }

  root.OpusAINative = { hasNative: hasNative, hasNativeStream: hasNativeStream, post: post, postStream: postStream, ask: ask, cancelAll: cancelAll };
})(typeof window !== 'undefined' ? window : globalThis);
