'use strict';
// ---------------------------------------------------------------------------
// opusai.js — AI 协议适配层（与传输层分离：原生桥与浏览器 fetch 用同一套报文）
//
// 本层只提供协议适配，不读取、不修改任何其它 AI 组件的状态。
//   · 支持 OpenAI 兼容接口（/chat/completions）与 Claude 原生接口（/messages）
//   · 支持「思考强度」四档（关 / 低 / 中 / 高），Claude 4.6+ 走 adaptive，旧版走 budget_tokens
//   · parseReply / parseStreamData 把各种返回形态统一成「给玩家看的文字」
// 兼容旧 WebView：不使用 ?? / ?. / ||= / ||= / Object.hasOwn / .at() / replaceAll
// ---------------------------------------------------------------------------
(function (root) {
  var DEFAULT_BASE = 'https://api.deepseek.com/v1';
  var DEFAULT_CLAUDE_BASE = 'https://api.anthropic.com/v1';

  function protocolOf(cfg, url) {
    var choice = String((cfg && cfg.protocol) || 'auto').trim().toLowerCase();
    if (['claude', 'anthropic', 'messages'].indexOf(choice) >= 0) return 'anthropic';
    if (['openai', 'chat', 'chat/completions'].indexOf(choice) >= 0) return 'openai';
    if (choice !== 'auto') throw new Error('接口类型不正确，请选择自动、OpenAI 或 Claude');
    if (/\/messages\/?$/.test(url.pathname) || url.hostname.toLowerCase() === 'api.anthropic.com') return 'anthropic';
    // 由 OpenAI 兼容网关提供的 Claude 模型仍然说 OpenAI 话
    return 'openai';
  }

  function textOf(content) {
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return '';
    return content.filter(function (b) { return b && (b.type === 'text' || b.type === 'output_text') && typeof b.text === 'string'; })
      .map(function (b) { return b.text; }).join('');
  }

  function errorOf(j) {
    if (!j || !j.error) return '';
    if (typeof j.error === 'string') return j.error;
    return String(j.error.message || j.error.type || '接口请求失败');
  }

  function buildRequest(cfg, messages, stream, maxTokens) {
    cfg = cfg || {};
    var key = String(cfg.key || '').trim();
    if (!key) throw new Error('还没有设置 AI 接口：在「AI 伙伴」里点「AI 接口设置…」');
    var explicitClaude = /^(claude|anthropic|messages)$/i.test(String(cfg.protocol || ''));
    var url;
    try { url = new URL(String(cfg.base || (explicitClaude ? DEFAULT_CLAUDE_BASE : DEFAULT_BASE)).trim()); }
    catch (e) { throw new Error('API 地址无效，请填写完整的 http:// 或 https:// 地址'); }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new Error('API 地址必须使用 http:// 或 https://，Key 请填写在 API Key 中');
    url.hash = '';
    var protocol = protocolOf(cfg, url);
    var path = url.pathname.replace(/\/+$/, '');
    var endpoint = protocol === 'anthropic' ? '/messages' : '/chat/completions';
    if (/\/(messages|chat\/completions)$/.test(path)) {
      if (!path.endsWith(endpoint)) throw new Error('API 地址与接口类型不一致，请修改地址或接口类型');
    } else {
      if (!path) path = '/v1';
      path += endpoint;
    }
    url.pathname = path;
    var model = String(cfg.model || '').trim();
    if (!model && protocol === 'anthropic') throw new Error('请填写 Claude 模型的完整名称（使用服务商提供的模型 ID）');
    var actualModel = model || 'deepseek-chat';
    var clean = (Array.isArray(messages) ? messages : []).filter(function (m) { return m && ['system', 'user', 'assistant'].indexOf(m.role) >= 0; })
      .map(function (m) { return { role: m.role, content: textOf(m.content) }; });
    var thinking = ['关', '低', '中', '高'].indexOf(cfg.thinking) >= 0 ? cfg.thinking : '中';
    var headers = { 'Content-Type': 'application/json', Accept: stream ? 'text/event-stream' : 'application/json' };
    var payload;
    var cap = (typeof maxTokens === 'number' && maxTokens >= 0) ? maxTokens : null;
    if (protocol === 'anthropic') {
      var want = (cap !== null && cap > 0) ? cap : 4000;
      var system = clean.filter(function (m) { return m.role === 'system'; }).map(function (m) { return m.content; }).filter(Boolean).join('\n\n');
      payload = { model: actualModel, messages: clean.filter(function (m) { return m.role !== 'system' && m.content; }), max_tokens: want };
      if (system) payload.system = system;
      headers['x-api-key'] = key;
      headers['anthropic-version'] = '2023-06-01';
      // 浏览器直连 Claude 官方需要这个头（否则 CORS 拒绝）
      headers['anthropic-dangerous-direct-browser-access'] = 'true';
      // Claude 4.6+ 用 adaptive thinking；更早的支持思考的 Claude 用 token 预算
      var adaptive = /claude-(?:opus|sonnet)-4[-.][678](?:[-.]|$)/i.test(actualModel);
      var budgetThinking = /claude-(?:3[-.]7[-.]sonnet(?:[-.]|$)|(?:opus|sonnet|haiku)-4(?:[-.][015](?:[-.]|$)|-\d{8}$|$)|4[-.](?:opus|sonnet|haiku)(?:[-.]|$))/i.test(actualModel);
      if (thinking === '关' && (adaptive || budgetThinking)) {
        payload.thinking = { type: 'disabled' };
      } else if (thinking !== '关' && adaptive) {
        payload.thinking = { type: 'adaptive' };
        payload.output_config = { effort: { '低': 'low', '中': 'medium', '高': 'high' }[thinking] };
        payload.max_tokens = (cap !== null && cap > 0) ? cap : 8192;
      } else if (thinking !== '关' && budgetThinking) {
        var budget = { '低': 1024, '中': 2048, '高': 4096 }[thinking];
        if (cap !== null && cap > 0) {
          // 输出上限由阶梯给定：思考预算必须小于 max_tokens（至少留 1024 给正文）
          var b2 = Math.min(budget, cap - 1024);
          if (b2 >= 1024) { payload.thinking = { type: 'enabled', budget_tokens: b2 }; payload.max_tokens = cap; }
          else { payload.max_tokens = cap; }
        } else {
          payload.thinking = { type: 'enabled', budget_tokens: budget };
          payload.max_tokens = 4000 + budget;
        }
      }
      // Claude 不接受 OpenAI 的 reasoning_effort / temperature 约束
    } else {
      headers.Authorization = 'Bearer ' + key;
      payload = { model: actualModel, messages: clean };
      // 0 / 不传 = 不设上限（交给服务端）；否则用调用方给的阶梯值
      if (cap !== 0) payload.max_tokens = (cap !== null && cap > 0) ? cap : 4000;
      if (!/claude/i.test(actualModel)) {
        payload.temperature = 0.8;
        payload.reasoning_effort = { '关': 'none', '低': 'low', '中': 'medium', '高': 'high' }[thinking];
      }
    }
    if (stream) payload.stream = true;
    return { protocol: protocol, url: url.href, key: key, headers: headers, payload: payload };
  }

  function parseReply(raw) {
    var j;
    try { j = JSON.parse(raw); }
    catch (e) { throw new Error('接口返回的不是 JSON：' + String(raw).slice(0, 160)); }
    var error = errorOf(j);
    if (error) throw new Error(error);
    var choice = j && j.choices && j.choices[0];
    if ((j && j.stop_reason === 'max_tokens') || (choice && choice.finish_reason === 'length')) throw new Error('回复达到输出上限，内容不完整；请缩短问题或降低思考强度后重试');
    var text = textOf(j && j.content) || textOf(choice && choice.message && choice.message.content) || (choice && typeof choice.text === 'string' ? choice.text : '');
    if (!text) throw new Error('接口没有返回文字（检查模型、接口类型或输出上限）');
    return text;
  }

  function thinkOfDelta(d) {
    if (!d) return '';
    var v = d.reasoning_content;
    if (typeof v !== 'string') v = d.reasoning;
    if (typeof v !== 'string') v = d.thinking;
    if (v && typeof v === 'object' && typeof v.text === 'string') v = v.text;
    return typeof v === 'string' ? v : '';
  }

  function parseStreamData(data) {
    if (!data || data === '[DONE]') return { done: data === '[DONE]', text: '', think: '' };
    var j;
    try { j = JSON.parse(data); } catch (e) { return { error: '接口返回了损坏的流式数据，未执行不完整回复中的命令；请重试', text: '', think: '' }; }
    var error = errorOf(j);
    if (error) return { error: error, text: '', think: '' };
    // 正文（text）与思考（think）分开：思考只用于「思考中」的进度摘要，永远不会变成游戏指令
    if (j.type === 'content_block_delta') {
      var d = j.delta || {};
      if (d.type === 'thinking_delta' && typeof d.thinking === 'string') return { text: '', think: d.thinking };
      if (d.type === 'text_delta' && typeof d.text === 'string') return { text: d.text, think: '' };
      return { text: '', think: '' };
    }
    if (j.type === 'content_block_start') {
      var cb = j.content_block || {};
      if (cb.type === 'text' && typeof cb.text === 'string' && cb.text) return { text: cb.text, think: '' };
      if (cb.type === 'thinking' && typeof cb.thinking === 'string' && cb.thinking) return { text: '', think: cb.thinking };
      return { text: '', think: '' };
    }
    if (j.type === 'message_stop') return { done: true, text: '', think: '' };
    if (j.type === 'message_start') return { text: textOf(j.message && j.message.content), think: '' };
    if (j.type === 'message_delta') {
      var sr = j.delta && j.delta.stop_reason;
      if (sr === 'max_tokens') return { error: '回复达到输出上限，内容不完整；请缩短问题或降低思考强度后重试', text: '', think: '' };
      if (sr) return { done: true, text: '', think: '' };
      return { text: '', think: '' };
    }
    var choice = j.choices && j.choices[0];
    if (choice && choice.finish_reason === 'length') return { error: '回复达到输出上限，内容不完整；请缩短问题或降低思考强度后重试', text: '', think: '' };
    var txt = choice ? (textOf(choice.delta && choice.delta.content) || (choice && typeof choice.text === 'string' ? choice.text : '')) : '';
    var thk = thinkOfDelta(choice && choice.delta);
    var fin = !!(choice && choice.finish_reason);
    return { done: fin, text: txt, think: thk };
  }

  var api = { buildRequest: buildRequest, parseReply: parseReply, parseStreamData: parseStreamData, DEFAULT_BASE: DEFAULT_BASE, DEFAULT_CLAUDE_BASE: DEFAULT_CLAUDE_BASE };
  try { Object.freeze(api); } catch (e) { }
  root.OpusAI = api;
})(typeof window !== 'undefined' ? window : globalThis);
