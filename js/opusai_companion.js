'use strict';
// ---------------------------------------------------------------------------
// opusai_companion.js — 让「鲸鲸」（AI 伙伴）改用玩家自己的 AI 接口
//
// 背景：本 APK 是离线版，壳里没有房间服务，companion.js 原来的
//   Account.api('/api/ai/chat') 永远连不上 → Companion.status 为空 → 鲸鲸不可用。
// 这里只做三件事，不改任何现有文件：
//   1. 把 Companion.status / load / on 换成「离线可用」的版本（不联网、不需要账号）；
//   2. 把 Companion.say / event 换成走玩家自己 API 的流式版本（经 NativeBridge，无 CORS）；
//   3. 在「AI 伙伴」界面加一个「AI 接口设置…」入口。
// 指令仍然只经原版 runCommand 直接执行（不弹窗确认）；回复里解析出来的命令在聊天栏公示后执行，
// 体积过大的 /fill /clone 会被跳过，避免卡死。
// 兼容旧 WebView：不使用 ?? / ?. / ||= / Object.hasOwn / .at() / replaceAll。
// ---------------------------------------------------------------------------
(function (root) {
  if (typeof Companion === 'undefined' || typeof OpusAI === 'undefined') return;

  var CFG_KEY = 'opusmc-ai';
  var HIST_KEY = 'opusmc-ai-history';
  var CN = { '自动': 'auto', auto: 'auto', openai: 'openai', OpenAI: 'openai', claude: 'anthropic', Claude: 'anthropic', anthropic: 'anthropic' };

  function cfgOf() {
    try { var c = JSON.parse(root.localStorage.getItem(CFG_KEY) || '{}'); return (c && typeof c === 'object') ? c : {}; } catch (e) { return {}; }
  }
  function cfgSave(c) { try { root.localStorage.setItem(CFG_KEY, JSON.stringify(c)); return true; } catch (e) { return false; } }
  // ---- 免费 AI：连接官方服务器并登录后自动启用，不再让玩家选择「服务器 AI」或配置 API ----
  function accNow() { try { return (typeof Account !== 'undefined') ? Account : null; } catch (e) { return null; } }
  function srvBase() { try { return (root.OpusServer && root.OpusServer.activeBase && root.OpusServer.activeBase()) || ''; } catch (e) { return ''; } }
  function ensureServerAI() {
    var A = accNow(), cur = cfgOf(), base = srvBase();
    if (cur && cur.serverAI && base && A && A.token && cur.key === A.token && cur.base === base + '/api/ai/v1') return Promise.resolve('');
    if (!base) return Promise.resolve((cur && cur.key && !cur.serverAI) ? '' : 'noserver');
    if (!A || !A.token || !A.serverAccount || !A.serverAccount()) return Promise.resolve((cur && cur.key && !cur.serverAI) ? '' : 'login');
    if (!root.OpusServer || !root.OpusServer.api) return Promise.resolve('notready');
    return root.OpusServer.api('/api/ai/status', {}).then(function (st) {
      if (!st || !st.on) return 'notready';
      var ms = st.models || [], model = st.defaultModel || '';
      if (!model && ms.length) model = (typeof ms[0] === 'string') ? ms[0] : ((ms[0] && ms[0].id) || '');
      if (!model) return 'notready';
      var ths = st.thinking || ['中'], th = ths.indexOf('中') >= 0 ? '中' : (ths[0] || '中');
      cfgSave({ base: base + '/api/ai/v1', key: A.token, model: model, thinking: th, protocol: 'openai', serverAI: true, label: st.name || '免费 AI' });
      return '';
    }, function (e) { return (e && e.status === 401) ? 'login' : 'net'; });
  }

  // ---- 1b. 数据域授权（scope）----
  // 玩家在聊天窗主动发起的对话默认只读 player / world / inventory 三个域；
  // 其余域（entities / chat / settings / advancements / command_help）必须玩家授权（本次或记住），
  // 未授权的域一律不采集、不发送。授权状态存 localStorage['opusmc-ai-scopes']，不写进游戏存档。
  var SCOPE_KEY = 'opusmc-ai-scopes';
  var SCOPES = [
    { id: 'player', label: '玩家', desc: '生命 / 饥饿 / 坐标 / 朝向 / 经验等级' },
    { id: 'world', label: '世界', desc: '时间 / 天气 / 维度 / 群系 / 脚下与周围方块' },
    { id: 'inventory', label: '背包', desc: '背包物品、手持物与盔甲' },
    { id: 'entities', label: '生物', desc: '24 格内的实体种类、数量与最近距离' },
    { id: 'chat', label: '聊天', desc: '聊天栏最近几行' },
    { id: 'settings', label: '设置', desc: '画面与操作设置（仅白名单字段）' },
    { id: 'advancements', label: '进度', desc: '已完成的进度' },
    { id: 'command_help', label: '指令表', desc: '可用指令清单' }
  ];
  var SCOPE_IDS = SCOPES.map(function (s) { return s.id; });
  var UI_SCOPES = ['player', 'world', 'inventory'];
  var SCOPE_MODES = ['once', 'remember'];
  var SETTING_KEYS = ['fov', 'renderDist', 'sens', 'volume', 'gamma', 'guiScale', 'clouds', 'bobbing', 'advTooltips',
    'resScale', 'shaders', 'maxFps', 'vsync', 'graphics', 'dynRes'];
  var BAD_KEY = /(token|secret|password|passwd|cookie|session|account|email|phone|ipaddr|device|imei|macaddr|room|peer|saves?|存档|账号|密码|设备|房间)/i;
  var STATIC_COMMANDS = ['help', 'seed', 'list', 'gamemode', 'gm', 'defaultgamemode', 'difficulty', 'time', 'weather', 'give', 'clear',
    'tp', 'teleport', 'summon', 'kill', 'effect', 'enchant', 'xp', 'experience', 'setblock', 'fill', 'clone', 'gamerule', 'spawnpoint', 'setworldspawn',
    'say', 'me', 'msg', 'tell', 'w', 'tm', 'tellraw', 'title', 'playsound', 'stopsound', 'particle', 'damage', 'ride', 'tag', 'random', 'locate',
    'advancement', 'attribute', 'data', 'execute', 'function', 'scoreboard', 'team', 'trigger', 'spectate', 'spreadplayers', 'worldborder',
    'item', 'place', 'loot', 'recipe', 'schedule', 'debug', 'return', 'tick', 'bossbar', 'setidletimeout', 'clearspawnpoint', 'datapack', 'tpdim', 'dimension'];
  var scopeState = { session: {}, remembered: {}, mode: 'once', need: [] };

  function isScope(name) { return SCOPE_IDS.indexOf(String(name === undefined || name === null ? '' : name)) >= 0; }
  function scopeDef(name) { for (var i = 0; i < SCOPES.length; i++) if (SCOPES[i].id === name) return SCOPES[i]; return null; }
  function normList(v) {
    if (Array.isArray(v)) return v.slice();
    if (typeof v === 'string') return [v];
    return [];
  }
  function scopesLoad() {
    try {
      var o = JSON.parse(root.localStorage.getItem(SCOPE_KEY) || '{}');
      if (o && typeof o === 'object') {
        var rem = {}, src = (o.remembered && typeof o.remembered === 'object') ? o.remembered : {};
        for (var k in src) if (Object.prototype.hasOwnProperty.call(src, k) && isScope(k) && src[k]) rem[k] = true;
        scopeState.remembered = rem;
        if (SCOPE_MODES.indexOf(o.mode) >= 0) scopeState.mode = o.mode;
      }
    } catch (e) { }
  }
  function scopesSave() {
    try { root.localStorage.setItem(SCOPE_KEY, JSON.stringify({ mode: scopeState.mode, remembered: scopeState.remembered })); return true; } catch (e) { return false; }
  }
  function extraGranted(name) { return !!(scopeState.session[name] || scopeState.remembered[name]); }
  // 读：是否已授权（默认三域恒为已授权）；写：打开 / 撤销某个域
  function scopeEnabled(name, on) {
    var n = String(name === undefined || name === null ? '' : name);
    if (!isScope(n)) return false;
    if (on === undefined) return UI_SCOPES.indexOf(n) >= 0 || extraGranted(n);
    if (on) { scopeState.session[n] = true; if (scopeState.mode === 'remember') scopeState.remembered[n] = true; }
    else { delete scopeState.session[n]; delete scopeState.remembered[n]; }
    scopesSave();
    return !!on;
  }
  function authorize(scopes, opts) {
    var out = [];
    try {
      var ids = normList(scopes), remember = !!(opts && opts.remember), prev = scopeState.mode, i;
      if (remember) scopeState.mode = 'remember';
      for (i = 0; i < ids.length; i++) {
        var s = String(ids[i]);
        if (isScope(s) && scopeEnabled(s, true)) {
          out.push(s);
          var j = scopeState.need.indexOf(s);
          if (j >= 0) scopeState.need.splice(j, 1);
        }
      }
      scopeState.mode = prev;
      scopesSave();
    } catch (e) { }
    return out;
  }
  function scopesState() {
    return { mode: scopeState.mode, ui: UI_SCOPES.slice(), session: Object.assign({}, scopeState.session), remembered: Object.assign({}, scopeState.remembered), need: scopeState.need.slice() };
  }
  function revokeAll() { scopeState.session = {}; scopeState.remembered = {}; scopeState.need = []; scopesSave(); return true; }
  function resetSessionScopes() { scopeState.session = {}; return true; }
  // 请求 ∩ 授权
  function authorizedScopes(requested) {
    var out = [], list = normList(requested);
    for (var i = 0; i < list.length; i++) {
      var n = String(list[i]);
      if (isScope(n) && out.indexOf(n) < 0 && scopeEnabled(n)) out.push(n);
    }
    return out;
  }
  // say() 实际请求的域：默认三域 + 玩家已额外授权的域
  function requestFor() {
    var out = UI_SCOPES.slice();
    for (var i = 0; i < SCOPE_IDS.length; i++) {
      var id = SCOPE_IDS[i];
      if (out.indexOf(id) < 0 && extraGranted(id)) out.push(id);
    }
    return out;
  }

  function round1(v) { var n = Number(v); return isFinite(n) ? Math.round(n * 10) / 10 : null; }
  function itemName(id) {
    try { if (typeof ITEMS !== 'undefined' && ITEMS && ITEMS[id]) return String(ITEMS[id].cn || ITEMS[id].key || ITEMS[id].name || id); } catch (e) { }
    return String(id);
  }
  function blockName(id) {
    try { if (typeof BLOCKS !== 'undefined' && BLOCKS && BLOCKS[id]) return String(BLOCKS[id].key || BLOCKS[id].name || id); } catch (e) { }
    return String(id);
  }
  function clockOf(t) {
    var d = ((Number(t) || 0) % 24000 + 24000) % 24000;
    var hh = Math.floor((d / 1000 + 6) % 24), mm = Math.floor((d % 1000) * 0.06);
    return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
  }
  // 深度清洗：去掉函数 / undefined、超长字符串、超长数组，以及黑名单键名（第二道防线）
  function sanitize(v, d) {
    d = d || 0;
    if (d > 4 || v === null || v === undefined) return null;
    var t = typeof v, i;
    if (t === 'number') return isFinite(v) ? v : null;
    if (t === 'boolean') return v;
    if (t === 'string') return v.length > 2000 ? v.slice(0, 2000) : v;
    if (Array.isArray(v)) {
      var arr = [];
      for (i = 0; i < v.length && arr.length < 64; i++) { var x = sanitize(v[i], d + 1); if (x !== null) arr.push(x); }
      return arr;
    }
    if (t === 'object') {
      var out = {}, n = 0;
      for (var k in v) {
        if (n >= 64) break;
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        if (BAD_KEY.test(k)) continue;
        var y = sanitize(v[k], d + 1);
        if (y === null) continue;
        out[k] = y; n++;
      }
      return out;
    }
    return null;
  }

  function colPlayer(g) {
    var o = {}, p = g && g.player;
    if (!p) return o;
    try { if (typeof p.health === 'number') o.health = round1(p.health); } catch (e) { }
    try { if (typeof p.maxHealth === 'number') o.maxHealth = p.maxHealth; } catch (e) { }
    try { if (typeof p.food === 'number') o.food = p.food; } catch (e) { }
    try { if (Array.isArray(p.pos) && p.pos.length >= 3) o.pos = [round1(p.pos[0]), round1(p.pos[1]), round1(p.pos[2])]; } catch (e) { }
    try { if (typeof p.yaw === 'number') o.yaw = round1(p.yaw); if (typeof p.pitch === 'number') o.pitch = round1(p.pitch); } catch (e) { }
    try { if (typeof g.xpLevel === 'function') o.xpLevel = g.xpLevel(); } catch (e) { }
    return o;
  }
  function colWorld(g) {
    var o = {}, w = g && g.world, p = g && g.player;
    try { if (typeof g.worldTime === 'number') o.worldTime = g.worldTime; } catch (e) { }
    try { if (typeof g.dayTime === 'function') { var t = g.dayTime(); o.dayTime = t; o.clock = clockOf(t); } } catch (e) { }
    try { if (g.weather !== undefined) o.weather = g.weather > 0.5 ? 'rain' : 'clear'; } catch (e) { }
    try { if (g.dim) o.dim = String(g.dim); } catch (e) { }
    try { if (g.mode) o.mode = String(g.mode); } catch (e) { }
    try { if (g.difficulty !== undefined) o.difficulty = g.difficulty; } catch (e) { }
    try {
      if (p && Array.isArray(p.pos) && w && typeof w.getBlock === 'function') {
        var x = Math.floor(p.pos[0]), z = Math.floor(p.pos[2]), by = Math.floor(p.pos[1] + (w.minY || 0));
        o.blockBelow = blockName(w.getBlock(x, by - 1, z));
        o.blockFeet = blockName(w.getBlock(x, by, z));
        o.blockHead = blockName(w.getBlock(x, by + 1, z));
        var cnt = {}, dx, dz, dy;
        for (dx = -2; dx <= 2; dx++) for (dz = -2; dz <= 2; dz++) for (dy = -1; dy <= 2; dy++) {
          var n = blockName(w.getBlock(x + dx, by + dy, z + dz));
          cnt[n] = (cnt[n] || 0) + 1;
        }
        o.nearbyBlocks = Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a]; }).slice(0, 16).map(function (k) { return k + '×' + cnt[k]; });
      }
    } catch (e) { }
    try { if (p && Array.isArray(p.pos) && typeof biomeName === 'function') o.biome = String(biomeName(g, Math.floor(p.pos[0]), Math.floor(p.pos[2]))); } catch (e) { }
    return o;
  }
  function colInventory(g) {
    var o = {}, p = g && g.player, inv = p && p.inv;
    if (!inv) return o;
    try {
      var slots = Array.isArray(inv.slots) ? inv.slots : [], agg = {}, order = [], used = 0, i;
      for (i = 0; i < slots.length && i < 40; i++) {
        var s = slots[i];
        if (!s) continue;
        used++;
        var n = itemName(s.id), c = Number(s.count);
        if (!isFinite(c)) c = 1;
        if (agg[n] === undefined) { agg[n] = 0; order.push(n); }
        agg[n] += c;
      }
      order.sort(function (a, b) { return agg[b] - agg[a]; });
      o.items = order.slice(0, 32).map(function (k) { return k + '×' + agg[k]; });
      o.usedSlots = used;
      var h = inv.held;
      o.held = h ? itemName(h.id) + (h.count > 1 ? '×' + h.count : '') : '空手';
      var armor = [];
      for (i = 36; i <= 39; i++) if (slots[i]) armor.push(itemName(slots[i].id));
      if (armor.length) o.armor = armor;
    } catch (e) { }
    return o;
  }
  function colEntities(g) {
    var o = { near: [], total: 0 };
    try {
      var p = g && g.player;
      if (!p || !Array.isArray(g.entities) || !Array.isArray(p.pos)) return o;
      var agg = {}, order = [], i;
      for (i = 0; i < g.entities.length; i++) {
        var e = g.entities[i];
        if (!e || e.dead || !Array.isArray(e.pos)) continue;
        var dx = e.pos[0] - p.pos[0], dy = e.pos[1] - p.pos[1], dz = e.pos[2] - p.pos[2];
        var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (!(d <= 24)) continue;
        var name = String((e.T && (e.T.cn || e.T.key || e.T.name)) || e.type || 'unknown');
        if (!agg[name]) { agg[name] = { name: name, count: 0, nearest: 999 }; order.push(name); }
        var cur = agg[name];
        cur.count++;
        if (d < cur.nearest) cur.nearest = round1(d);
      }
      order.sort(function (a, b) { return agg[a].nearest - agg[b].nearest; });
      o.near = order.slice(0, 16).map(function (k) { return agg[k]; });
      var tot = 0;
      for (i = 0; i < o.near.length; i++) tot += o.near[i].count;
      o.total = tot;
    } catch (e) { }
    return o;
  }
  function colChat(g) {
    var o = { recent: [] };
    try {
      var chat = g && g.ui && Array.isArray(g.ui.chat) ? g.ui.chat : null;
      if (!chat) return o;
      var lines = [];
      for (var i = chat.length - 1; i >= 0 && lines.length < 8; i--) {
        var m = chat[i];
        if (!m || m.ai || !m.text) continue;
        lines.unshift(String(m.text).slice(0, 200));
      }
      o.recent = lines;
    } catch (e) { }
    return o;
  }
  function colSettings(g) {
    var o = {};
    try {
      var s = g && g.settings;
      if (!s) return o;
      for (var i = 0; i < SETTING_KEYS.length; i++) {
        var k = SETTING_KEYS[i], v = s[k];
        if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') o[k] = v;
      }
    } catch (e) { }
    return o;
  }
  function colAdvancements(g) {
    var o = { done: [], count: 0 };
    try {
      var adv = g && g.adv;
      if (!adv || typeof adv !== 'object') return o;
      var keys = Object.keys(adv).filter(function (k) { return adv[k]; });
      o.count = keys.length;
      o.done = keys.slice(0, 64).map(function (k) {
        try { return (typeof ADVANCEMENTS !== 'undefined' && ADVANCEMENTS && ADVANCEMENTS[k] && ADVANCEMENTS[k][0]) || k; } catch (e) { return k; }
      });
    } catch (e) { }
    return o;
  }
  function colCommandHelp() {
    var o = {};
    try {
      var list = null;
      try { if (typeof CMD_RUN === 'object' && CMD_RUN) list = Object.keys(CMD_RUN).slice(); } catch (e) { list = null; }
      o.commands = (list && list.length ? list : STATIC_COMMANDS).slice(0, 80).map(function (c) { return '/' + c; });
      o.note = '指令必须以 / 开头，单条不超过 200 字符';
    } catch (e) { }
    return o;
  }
  var COLLECTORS = {
    player: colPlayer, world: colWorld, inventory: colInventory, entities: colEntities,
    chat: colChat, settings: colSettings, advancements: colAdvancements, command_help: colCommandHelp
  };
  // 返回「请求 ∩ 授权」的域的数据；force=true 时把请求的域视为已授权（玩家在聊天窗主动发起的请求）
  function collect(g, scopes, force) {
    var out = {};
    try {
      var req = (scopes === undefined || scopes === null) ? UI_SCOPES.slice() : normList(scopes);
      var granted = force ? req.filter(function (s) { return isScope(s); }) : authorizedScopes(req);
      for (var i = 0; i < granted.length; i++) {
        var fn = COLLECTORS[granted[i]];
        if (typeof fn !== 'function') continue;
        try { var v = fn(g); if (v && typeof v === 'object') out[granted[i]] = sanitize(v, 0); } catch (e) { }
      }
    } catch (e) { }
    return sanitize(out, 0) || {};
  }

  // 解析失败检测：优先用结构化解析器（ai-parse 挂上来的 Companion.parseReply / OpusAI.parseStructured）；
  // 没有挂解析器时，只要拿到非空文字就算成功。
  // ---------------------------------------------------------------------------
  // 三段结构化解析（宽容模式）
  //
  // AI 被要求按 `## 思考过程` / `## 指令` / `## 告诉玩家的话` 三段输出，但**不强制**：
  //   · 段缺失 / 标题写错 / 顺序乱 → 仍然尽力提取（只把「完全提不到任何文字」当失败）；
  //   · 段外多余内容 → 不报错，并入可见文本；
  //   · 命令写在句子里 → 也能扫出来（但排除 URL 的 // 和路径里的 /）。
  // 思考过程永远不显示给玩家（等于折叠）。
  // ---------------------------------------------------------------------------
  var H_THINK = /^##[ \t]*思考过程[ \t]*$/;
  var H_CMD = /^##[ \t]*指令[ \t]*$/;
  var H_SAY = /^##[ \t]*告诉玩家的话[ \t]*$/;
  var H_ANY = /^##[ \t]*(.+?)[ \t]*$/;
  // 一条命令：行首（可带列表符号/「命令：」）的 /小写命令名
  var CMD_LINE = /^(?:[-*+•]\s*)?(?:命令[:：]\s*)?(\/[a-z_:][^\n]{0,255})$/;
  // 句子里夹着的命令：前面必须是行首或空白/中文标点；命令名与参数都只吃 ASCII
  // （否则会把「/time set day 吧」的「吧」当成参数交给游戏，触发未知命令报错）。
  // 参数里的合法字符：字母数字、@ . _ : - 以及参数之间的单个空格。
  var CMD_INLINE = /(?:^|[\s，。；：、,;:!?(（【「『"])(\/[a-z_][a-z0-9_:]*[ \t][a-z0-9@._:\-]+(?:[ \t][a-z0-9@._:\-]+){0,24})/gi;
  var CMD_OK = /^\/[a-z_:]+/;
  var DANGER = /^\/(?:kill|clear|gamerule|op|deop|whitelist|ban|ban-ip|pardon|pardon-ip|stop|save-all|save-off|execute|forceload|worldborder|setidletimeout|debug|reload|datapack|function|schedule|tag|team|scoreboard|defaultgamemode|difficulty|spreadplayers|setblock|fill|clone|setworldspawn|spawnpoint|tp|teleport|ride|attribute|effect|enchant|xp|experience|advancement|loot|item|particle|playsound|stopsound|title|tellraw|trigger|msg|tell|w|say|me)(?:[ \t]|$)/;

  function uniqPush(arr, v) { if (arr.indexOf(v) < 0) arr.push(v); }

  // 把一段文本里的命令抓出来；rejected 收集不合规的原文与原因
  function harvestCmds(text, cmds, rejected) {
    var lines = String(text || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i].trim();
      if (!raw) continue;
      var m = CMD_LINE.exec(raw);
      if (m) {
        var c = String(m[1]).trim();
        if (CMD_OK.test(c)) uniqPush(cmds, c);
        else uniqPush(rejected, { raw: c, reason: '命令必须以 / 加小写命令名开头（不能有大写字母）' });
        continue;
      }
      // 句子里夹着的命令（整行本身不是命令时才扫，避免重复）
      CMD_INLINE.lastIndex = 0;
      var g;
      while ((g = CMD_INLINE.exec(raw)) !== null) {
        var c2 = String(g[1]).trim();
        // 行内扫到的命令名必须小写（g 的 i 标志只是为了容忍后面参数里的 @s）
        if (CMD_OK.test(c2) && c2.length <= 256) uniqPush(cmds, c2);
        else if (/^\/[A-Za-z_]/.test(c2)) uniqPush(rejected, { raw: c2, reason: '命令必须以 / 加小写命令名开头（不能有大写字母）' });
      }
    }
  }

  // 一行本身像命令但命令名不合规（大写 / 含空格在开头等）→ 记进 rejected
  function harvestRejected(text, rejected) {
    var lines = String(text || '').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var raw = lines[i].trim();
      if (!raw || raw.charAt(0) !== '/') continue;
      if (CMD_OK.test(raw)) continue;
      // 以 / 开头但不是合法命令名：典型的就是首字母大写
      if (/^\/[A-Za-z_][^\n]{0,255}$/.test(raw)) {
        uniqPush(rejected, { raw: raw, reason: '命令必须以 / 加小写命令名开头（不能有大写字母）' });
      }
    }
  }

  // 返回 { ok, think, say, commands, rejected, error }
  function parseReply(reply) {
    var src = String(reply === undefined || reply === null ? '' : reply);
    if (!src.trim()) return { ok: false, error: 'AI 没有返回任何内容', think: '', say: '', commands: [], rejected: [] };
    var lines = src.split('\n');
    var sec = 'pre', think = [], cmdSec = [], saySec = [], pre = [], other = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (H_THINK.test(ln)) { sec = 'think'; continue; }
      if (H_CMD.test(ln)) { sec = 'cmd'; continue; }
      if (H_SAY.test(ln)) { sec = 'say'; continue; }
      var h = H_ANY.exec(ln);
      if (h) {
        // 标题写错了：按关键词归类，实在认不出就当普通文字，不报错
        var t = String(h[1]);
        if (/思考|推理|分析|reasoning|think/i.test(t)) { sec = 'think'; continue; }
        if (/指令|命令|command/i.test(t)) { sec = 'cmd'; continue; }
        if (/告诉|回复|回答|玩家|say|answer/i.test(t)) { sec = 'say'; continue; }
        other.push(ln);
        continue;
      }
      if (sec === 'think') think.push(ln);
      else if (sec === 'cmd') cmdSec.push(ln);
      else if (sec === 'say') saySec.push(ln);
      else pre.push(ln);
    }
    var cmds = [], rejected = [];
    harvestCmds(cmdSec.join('\n'), cmds, rejected);
    harvestRejected(cmdSec.join('\n'), rejected);
    // 可见文本优先用「告诉玩家的话」；没有就退到「指令段以外、思考段以外」的全部文字
    var visible = saySec.join('\n').trim();
    if (!visible) visible = [pre.join('\n'), other.join('\n')].join('\n').trim();
    if (!visible) visible = src.trim(); // 极端兜底：只有思考段时，把原文给玩家
    // 可见文本里夹着的命令也要抓（但不要重复抓「指令」段已经抓到的）
    harvestCmds(visible, cmds, rejected);
    harvestRejected(visible, rejected);
    // 旧的「need: 域」授权行不该显示给玩家（数据现在默认全量随请求发送）
    if (NEED_RE.test(visible)) {
      var vis2 = visible.split('\n').filter(function (ln) { return !NEED_RE.test(ln); }).join('\n').trim();
      if (vis2) visible = vis2;
    }
    return {
      ok: true,
      think: think.join('\n').trim(),
      say: visible,
      commands: cmds,
      rejected: rejected,
      error: ''
    };
  }
  try { Companion.parseReply = parseReply; } catch (e) { }
  try { if (root.OpusAI) root.OpusAI.parseStructured = parseReply; } catch (e) { }

  // 高危命令必须玩家确认；普通命令也走确认，但文案更轻
  function isDangerous(cmd) { return DANGER.test(String(cmd || '').trim()); }
  try { Companion.isDangerous = isDangerous; } catch (e) { }

  // 逐条确认后执行。onDone 在全部处理完后调用（用于继续后续流程）。
  function runConfirmed(g, self, list, i, onDone) {
    if (i >= list.length) { if (onDone) onDone(); return; }
    var cmd = list[i];
    var danger = isDangerous(cmd);
    var title = danger ? '⚠ 高危命令' : '执行命令';
    var body = (danger ? '这条命令可能造成不可逆的后果，鲸鲸请求执行：\n' : '鲸鲸请求执行：\n') + cmd
      + (danger ? '\n\n确认执行吗？' : '');
    var go = function (yes) {
      try { if (typeof g.ui.close === 'function') g.ui.close(); } catch (e) { }
      if (!yes) {
        try { g.ui.message('[' + self.name + '] 已取消：' + cmd, '#AAAAAA'); } catch (e) { }
        // 同步推进下一条，别依赖 setTimeout（否则上一条还没问完就跳下一条，
        // 而且异步推进会让「取消」提示丢失、测试里也断言不到）
        runConfirmed(g, self, list, i + 1, onDone);
        return;
      }
      try {
        g.ui.message('[' + self.name + '帮你输入了] ' + cmd, '#FFFF55');
        if (g.ui.chat && g.ui.chat.length) g.ui.chat[g.ui.chat.length - 1].ai = true;
        (self.runRaw || runCommand)(g, cmd);
      } catch (err) {
        try { self.show(g, '<' + self.name + '> ', '命令没执行成功：' + (err && err.message), '#FF8080'); } catch (e2) { }
      }
      runConfirmed(g, self, list, i + 1, onDone);
    };
    try {
      if (typeof ConfirmScreen === 'function' && g && g.ui && typeof g.ui.open === 'function') {
        g.ui.open(new ConfirmScreen(g, title, body, danger ? '仍然执行' : '执行', go));
        return;
      }
    } catch (e) { }
    // 没有确认界面可用时：高危命令一律不执行，普通命令直接跑（总比卡死好）
    if (danger) {
      try { g.ui.message('[' + self.name + '] 已拦截高危命令（无法确认）：' + cmd, '#FF8080'); } catch (e) { }
      runConfirmed(g, self, list, i + 1, onDone);
    } else go(true);
  }
  try { Companion.runConfirmed = runConfirmed; } catch (e) { }

  // ---- 鲸鲸给出的命令：交给游戏原版命令系统直接执行（不再弹窗确认）----
  // 唯一的前置拦截：/fill 与 /clone 一次改动的方块数超过 AI_MAX_VOLUME 会直接把手机卡死，直接跳过并提示。
  var AI_MAX_VOLUME = 512;
  function aiCoord(w, i, g, base) {
    try {
      var s = String(w === undefined || w === null ? '' : w).trim();
      if (!s) return null;
      if (s.charAt(0) === '^') { var c = s.length > 1 ? parseFloat(s.slice(1)) : 0; return isNaN(c) ? null : c; }
      if (s.charAt(0) === '~') { var r = s.length > 1 ? parseFloat(s.slice(1)) : 0; if (isNaN(r)) return null; return (Number(base[i]) || 0) + r; }
      var v = parseFloat(s);
      if (isNaN(v)) return null;
      if (i === 1) { try { if (typeof vanillaY === 'function') v -= vanillaY(g); } catch (e) { } }
      return v;
    } catch (e) { return null; }
  }
  function aiCmdVolume(cmd, g) {
    try {
      var m = /^\/(fill|clone)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s|$)/.exec(String(cmd || '').trim());
      if (!m) return 0;
      var a = [m[2], m[3], m[4]], b = [m[5], m[6], m[7]];
      var local = a.concat(b).every(function (w) { return String(w).charAt(0) === '^'; });
      var base = (g && g.player && Array.isArray(g.player.pos)) ? g.player.pos : [0, 0, 0];
      var vol = 1;
      for (var i = 0; i < 3; i++) {
        var av = aiCoord(a[i], i, g, base), bv = aiCoord(b[i], i, g, base);
        if (av === null || bv === null) return 0; // 解析不了就交给原版校验
        if (!local && (String(a[i]).charAt(0) === '^' || String(b[i]).charAt(0) === '^')) return 0;
        vol *= Math.abs(Math.floor(bv) - Math.floor(av)) + 1;
      }
      return isFinite(vol) ? vol : 0;
    } catch (e) { return 0; }
  }
  // ---- 撤销鲸鲸上一次改动：执行 /fill /clone /setblock 前，把受影响的方块记下来（最多保留最近 5 次）----
  var undoStack = [];
  function aiBoxFromCmd(cmd, g) {
    // 返回一组 [lo, hi] 区域（内部坐标，已向下取整）；解析不了返回 null
    try {
      var s = String(cmd || '').trim();
      var base = (g && g.player && Array.isArray(g.player.pos)) ? g.player.pos : [0, 0, 0];
      var mk = function (a, b, c) {
        var ws = [a, b, c], out = [];
        for (var i = 0; i < 3; i++) {
          if (String(ws[i]).charAt(0) === '^') return null; // 本地坐标（^）不算快照，避免算错
          var v = aiCoord(ws[i], i, g, base);
          if (v === null) return null;
          out.push(Math.floor(v));
        }
        return out;
      };
      var box = function (A, B) {
        var lo = [], hi = [];
        for (var i = 0; i < 3; i++) { lo.push(Math.min(A[i], B[i])); hi.push(Math.max(A[i], B[i])); }
        return [lo, hi];
      };
      var m;
      if ((m = /^\/setblock\s+(\S+)\s+(\S+)\s+(\S+)(?:\s|$)/.exec(s))) {
        var p = mk(m[1], m[2], m[3]); if (!p) return null; return [[p, p]];
      }
      if ((m = /^\/fill\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s|$)/.exec(s))) {
        var A = mk(m[1], m[2], m[3]), B = mk(m[4], m[5], m[6]); if (!A || !B) return null; return [box(A, B)];
      }
      if ((m = /^\/clone\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s|$)/.exec(s))) {
        var A2 = mk(m[1], m[2], m[3]), B2 = mk(m[4], m[5], m[6]), D = mk(m[7], m[8], m[9]);
        if (!A2 || !B2 || !D) return null;
        var src = box(A2, B2), size = [src[1][0] - src[0][0] + 1, src[1][1] - src[0][1] + 1, src[1][2] - src[0][2] + 1];
        var dst = [D, [D[0] + size[0] - 1, D[1] + size[1] - 1, D[2] + size[2] - 1]];
        var move = /(?:^|\s)move(?:\s|$)/.test(s);
        return move ? [src, dst] : [dst];
      }
      return null;
    } catch (e) { return null; }
  }
  function snapshotBoxes(g, boxes, cap, bes) {
    try {
      if (!g || !g.world || typeof g.world.getBlock !== 'function') return null;
      if (!boxes || !boxes.length) return null;
      var w = g.world, blocks = [], seen = {}, total = 0, lim = cap || 4096;
      for (var bi = 0; bi < boxes.length; bi++) {
        var lo = boxes[bi][0], hi = boxes[bi][1];
        var vol = (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1);
        total += vol;
        if (!(vol > 0) || total > lim) return null;
        for (var x = lo[0]; x <= hi[0]; x++) for (var y = lo[1]; y <= hi[1]; y++) for (var z = lo[2]; z <= hi[2]; z++) {
          var k = x + ',' + y + ',' + z;
          if (seen[k]) continue;
          seen[k] = 1;
          var id = w.getBlock(x, y, z);
          if (id === undefined || id === null) continue;
          var meta = (typeof w.getMeta === 'function') ? (w.getMeta(x, y, z) || 0) : 0;
          blocks.push([x, y, z, id, meta]);
          // 方块实体（箱子里的物品、告示牌文字、熔炉进度、命令方块…）也一并记下，撤销时才能原样放回
          if (bes && g.blockEntities && typeof g.blockEntities.get === 'function') {
            var be = g.blockEntities.get(k);
            if (be) { try { bes.push([k, JSON.parse(JSON.stringify(be))]); } catch (eB) { } }
          }
        }
      }
      if (!blocks.length) return null;
      return blocks;
    } catch (e) { return null; }
  }
  function snapshotForAiCmd(g, cmd) {
    try {
      var boxes = aiBoxFromCmd(cmd, g);
      if (!boxes) return null;
      var bes = [];
      var blocks = snapshotBoxes(g, boxes, 4096, bes);
      if (!blocks) return null;
      // 与 /clone 同法：用 JSON 深拷贝保存方块实体，执行命令后原对象可能已被改动/删除
      return { cmd: String(cmd), blocks: blocks, bes: bes.length ? bes : null, world: g.world, at: Date.now() };
    } catch (e) { return null; }
  }

  // ---- 1.6.0：大范围 /fill 自动拆分（每步 ≤ AI_MAX_VOLUME，分帧依次执行，整组一次撤销）----
  var AI_SPLIT_MAX = 8192;
  var AI_STEP_DELAY = 60;
  var aiScheduler = function (fn, ms) { return setTimeout(fn, ms); };
  var splitRuns = [];
  function cancelSplitRuns() {
    var list = splitRuns;
    splitRuns = [];
    for (var i = 0; i < list.length; i++) {
      try {
        list[i].dead = true;
        if (typeof list[i].stop === 'function') list[i].stop();
      } catch (e) { }
    }
  }
  function aiSplitBox(lo, hi, limit) {
    var out = [];
    var rec = function (a, b) {
      var dims = [b[0] - a[0] + 1, b[1] - a[1] + 1, b[2] - a[2] + 1];
      var vol = dims[0] * dims[1] * dims[2];
      if (vol <= limit) { out.push([a.slice(), b.slice()]); return; }
      var k = (dims[0] >= dims[1] && dims[0] >= dims[2]) ? 0 : (dims[1] >= dims[2] ? 1 : 2);
      var mid = a[k] + Math.floor(dims[k] / 2) - 1;
      var b1 = b.slice(); b1[k] = mid;
      var a2 = a.slice(); a2[k] = mid + 1;
      rec(a.slice(), b1); rec(a2, b.slice());
    };
    rec(lo.slice(), hi.slice());
    return out;
  }
  function aiSplitFill(cmd, g) {
    // 只拆"/普通 /fill"：绝对坐标或 ~ 坐标、非 hollow/outline；返回若干条每步 ≤ AI_MAX_VOLUME 的绝对坐标命令
    try {
      var m = /^\/fill\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)(?:\s+([\s\S]+))?$/.exec(String(cmd || '').trim());
      if (!m) return null;
      for (var i = 1; i <= 6; i++) if (String(m[i]).charAt(0) === '^') return null;
      var rest = String(m[8] || '').trim();
      if (/(?:^|\s)(hollow|outline)(?:\s|$)/.test(rest)) return null;
      var boxes = aiBoxFromCmd(cmd, g);
      if (!boxes || boxes.length !== 1) return null;
      var lo = boxes[0][0], hi = boxes[0][1];
      var vol = (hi[0] - lo[0] + 1) * (hi[1] - lo[1] + 1) * (hi[2] - lo[2] + 1);
      if (!(vol > AI_MAX_VOLUME) || vol > AI_SPLIT_MAX) return null;
      var parts = aiSplitBox(lo, hi, AI_MAX_VOLUME), out = [], oy = 0;
      try { oy = (typeof vanillaY === 'function') ? (Number(vanillaY(g)) || 0) : 0; } catch (e) { oy = 0; }
      for (var k = 0; k < parts.length; k++) {
        var a = parts[k][0], b = parts[k][1];
        out.push('/fill ' + a[0] + ' ' + (a[1] + oy) + ' ' + a[2] + ' ' + b[0] + ' ' + (b[1] + oy) + ' ' + b[2] + ' ' + m[7] + (rest ? ' ' + rest : ''));
      }
      return out.length > 1 ? out : null;
    } catch (e) { return null; }
  }
  function runAiSplit(g, self, cmd, parts, vol) {
    var rec = { cmd: String(cmd), blocks: [], bes: null, world: g.world, at: Date.now(), parts: parts.length, split: true };
    var blocks = null, bes = [];
    try { blocks = snapshotBoxes(g, aiBoxFromCmd(cmd, g), AI_SPLIT_MAX, bes); } catch (e) { blocks = null; }
    if (blocks && blocks.length) { rec.blocks = blocks; rec.bes = bes.length ? bes : null; pushUndo(rec); }
    try {
      g.ui.message('[' + self.name + '] 这条 /fill 范围较大（约 ' + vol + ' 格），已自动拆成 ' + parts.length + ' 步依次执行' + (blocks && blocks.length ? '（可在 AI 伙伴界面一次性撤销）' : '') + '…', '#FFFF55');
      if (g.ui.chat && g.ui.chat.length) g.ui.chat[g.ui.chat.length - 1].ai = true;
    } catch (e) { }
    var finished = false, waiters = [];
    var ctrl = null;
    var finish = function (stop) {
      if (finished) return;
      finished = true;
      var k0 = splitRuns.indexOf(ctrl); if (k0 >= 0) splitRuns.splice(k0, 1);
      var ws = waiters; waiters = [];
      for (var w = 0; w < ws.length; w++) { try { ws[w](!!stop); } catch (e) { } }
    };
    ctrl = { dead: false, stop: function () { finish(true); } };
    splitRuns.push(ctrl);
    var idx = 0;
    var stepFail = function (why) {
      try {
        g.ui.message('[' + self.name + '] 自动拆分执行到第 ' + idx + '/' + parts.length + ' 步时失败' + (why ? '：' + why : '（原因见上方红字）') + '，已停止剩余步骤。', '#FF8080');
        if (g.ui.chat && g.ui.chat.length) g.ui.chat[g.ui.chat.length - 1].ai = true;
      } catch (e) { }
      // 第 1 步就失败：一个方块都没动，刚压进撤销栈的整组快照没用了，撤掉（免得之后“撤销”提示恢复了 N 格其实没变）
      if (idx <= 1 && rec.blocks && rec.blocks.length) { var ui = undoStack.indexOf(rec); if (ui >= 0) undoStack.splice(ui, 1); }
    };
    var step = function () {
      try {
        if (finished) return;
        if (ctrl.dead) { finish(true); return; }
        if (g.world !== rec.world || g.state !== 'play') { finish(true); return; }
        if (idx >= parts.length) {
          try {
            g.ui.message('[' + self.name + '] 大范围填充完成（共 ' + parts.length + ' 步）。', '#80FF80');
            if (g.ui.chat && g.ui.chat.length) g.ui.chat[g.ui.chat.length - 1].ai = true;
          } catch (e) { }
          try { Jing.pulse = (typeof performance !== 'undefined' ? performance.now() : Date.now()); Jing.call(8000); } catch (e) { }
          finish(false);
          return;
        }
        var c = parts[idx++];
        var ok;
        try { ok = (self.runRaw || runCommand)(g, c); }
        catch (e) { stepFail(String((e && e.message) || e)); finish(false); return; }
        // 原版 cmdExec 出错不抛异常：只打红字并 return false。按返回值判断这一步是否真的成功
        if (ok === false) { stepFail(''); finish(false); return; }
        aiScheduler(step, AI_STEP_DELAY);
      } catch (e) { finish(true); }
    };
    aiScheduler(step, 0);
    return { waitDone: function (cb) { if (finished) { try { cb(false); } catch (e) { } } else waiters.push(cb); } };
  }
  function pushUndo(snap) {
    if (!snap) return;
    // 只保留当前世界的快照：换世界/回标题后旧世界的方块数据不再占内存，也不会误撤销到别的世界
    var kept = [];
    for (var i = 0; i < undoStack.length; i++) if (undoStack[i] && undoStack[i].world === snap.world) kept.push(undoStack[i]);
    kept.push(snap);
    while (kept.length > 5) kept.shift();
    undoStack = kept;
  }
  function undoLast(g) {
    if (!g || !g.world || typeof cmdSetBlock !== 'function') return 0;
    // 还有拆分出来的 /fill 步骤在排队时，先叫停它们：否则撤销完，排队的步骤会接着把区域再改一遍
    cancelSplitRuns();
    // 只弹出属于当前世界的最近一条；别的世界的快照留在栈里（不能在别的世界点一次撤销就把当前世界的记录清掉）
    var idx = -1;
    for (var j = undoStack.length - 1; j >= 0; j--) { if (undoStack[j] && undoStack[j].world === g.world) { idx = j; break; } }
    if (idx < 0) return 0;
    var snap = undoStack.splice(idx, 1)[0];
    if (!snap) return 0;
    var besMap = null;
    try { if (snap.bes && snap.bes.length) { besMap = {}; for (var j = 0; j < snap.bes.length; j++) besMap[snap.bes[j][0]] = snap.bes[j][1]; } } catch (e) { besMap = null; }
    for (var i = snap.blocks.length - 1; i >= 0; i--) {
      var b = snap.blocks[i], bk = b[0] + ',' + b[1] + ',' + b[2];
      try { cmdSetBlock(g, b[0], b[1], b[2], b[3], b[4]); } catch (e) { }
      // cmdSetBlock 会清掉该位置的方块实体；原来有方块实体的，从快照里原样放回（箱子物品、告示牌文字、熔炉进度…）
      try {
        if (g.blockEntities && typeof g.blockEntities.set === 'function') {
          if (besMap && besMap[bk]) {
            var be = JSON.parse(JSON.stringify(besMap[bk]));
            if (Array.isArray(be.pos)) be.pos = [b[0], b[1], b[2]];
            g.blockEntities.set(bk, be);
            if (be.type === 'sign' && be.text && g.signs && typeof g.signs.set === 'function') g.signs.set(bk, be.text);
          } else if (g.signs && typeof g.signs.delete === 'function' && g.signs.has(bk) && !g.blockEntities.has(bk)) {
            g.signs.delete(bk); // 被填充掉的告示牌留下的文字缓存也清掉
          }
        }
      } catch (e2) { }
    }
    try { if (typeof g.flushMesh === 'function') g.flushMesh(); } catch (e) { }
    return snap.blocks.length;
  }
  try {
    Companion.aiCmdVolume = aiCmdVolume; Companion.AI_MAX_VOLUME = AI_MAX_VOLUME;
    Companion.aiSplitFill = aiSplitFill; Companion.aiSplitBox = aiSplitBox; Companion.AI_SPLIT_MAX = AI_SPLIT_MAX;
    Companion._setAiScheduler = function (fn) { aiScheduler = fn || function (f, ms) { return setTimeout(f, ms); }; };
    Companion.aiSplitActive = function () { return splitRuns.length; };
    Companion.undoAi = undoLast; Companion.aiSnapshot = snapshotForAiCmd;
    Companion.hasUndo = function (g) {
      for (var i = undoStack.length - 1; i >= 0; i--) if (!g || undoStack[i].world === g.world) return true;
      return false;
    };
    Companion.aiUndoDepth = function () { return undoStack.length; };
  } catch (e) { }

  function runAiCommand(g, self, cmd) {
    try {
      var vol = aiCmdVolume(cmd, g);
      if (vol > AI_MAX_VOLUME) {
        if (vol <= AI_SPLIT_MAX && /^\/fill\s/i.test(String(cmd || '').trim())) {
          var parts = aiSplitFill(cmd, g);
          if (parts) return runAiSplit(g, self, cmd, parts, vol);
        }
        try {
          var why = vol > AI_SPLIT_MAX ? ('单次最多 ' + AI_SPLIT_MAX + ' 格，超过自动拆分上限') : ('单次最多 ' + AI_MAX_VOLUME + ' 格，只有普通 /fill 支持自动拆分');
          g.ui.message('[' + self.name + '] 这条命令范围太大（约 ' + vol + ' 格，' + why + '），为避免卡死已跳过：' + cmd, '#FF8080');
          if (g.ui.chat && g.ui.chat.length) g.ui.chat[g.ui.chat.length - 1].ai = true;
        } catch (e) { }
        return false;
      }
      var snap = snapshotForAiCmd(g, cmd);
      g.ui.message('[' + self.name + '帮你输入了] ' + cmd, '#FFFF55');
      if (g.ui.chat && g.ui.chat.length) g.ui.chat[g.ui.chat.length - 1].ai = true;
      var ret = (self.runRaw || runCommand)(g, cmd);
      // 原版 cmdExec 失败时只打红字并 return false：命令没成功就不入撤销栈（否则“撤销”会提示恢复了 N 格其实没变）
      if (snap && ret !== false) pushUndo(snap);
      return ret !== false;
    } catch (err) {
      try { self.show(g, '<' + self.name + '> ', '命令没执行成功：' + (err && err.message), '#FF8080'); } catch (e2) { }
      return false;
    }
  }

  function replyParseError(reply) {
    try {
      if (typeof reply !== 'string' || !reply.trim()) return new Error('回复为空，无法解析');
      var fn = null;
      if (typeof Companion.parseReply === 'function') fn = Companion.parseReply;
      else if (root.OpusAI && typeof root.OpusAI.parseStructured === 'function') fn = root.OpusAI.parseStructured;
      if (!fn) return null;
      var r = fn(reply);
      if (r && typeof r === 'object' && r.ok === false) return new Error(r.error || '回复格式不对');
      return null;
    } catch (e) { return e instanceof Error ? e : new Error(String((e && e.message) || e)); }
  }
  // 网络 / 鉴权 / 超时类失败不重试（避免重复扣费）；格式与解析类失败重试一次
  function retryable(e) {
    var m = String((e && e.message) || e || '');
    return !/超时|timeout|timed out|网络请求失败|failed to connect|unable to resolve host|connection reset|connection refused|unknownhost|connectexception|HTTP \d|密钥|还没有设置 AI 接口|401|403|429|无法发起网络请求|networkerror/i.test(m);
  }
  var REPAIR = '你的上一次回复格式不对，请按三段格式重新输出（## 思考过程 / ## 指令 / ## 告诉玩家的话，三段都要有、标题一字不改）。原问题：';
  var SCOPE_HINT = '\n【数据说明】上面这份 JSON 就是本局游戏的全部可读数据，已经包含 玩家(player)、世界(world)、背包(inventory)、附近生物(entities)、聊天(chat)、设置(settings)、进度(advancements)、可用指令(command_help)。'
    + '里面的数据请直接使用，没有的不要编造或瞎猜；数据已经全部给你了，不需要向玩家索要授权，也不要输出 need: 之类的行。';
  var NEED_RE = /^[ \t]*(?:need|needs|scopes|需要的数据域|需要的数据|需要)\s*[:：]\s*(.+)$/im;
  function takeNeed(reply) {
    var out = [];
    try {
      var m = String(reply).match(NEED_RE);
      if (!m) return out;
      var parts = String(m[1]).split(/[,，、;；\s]+/);
      for (var i = 0; i < parts.length; i++) {
        var s = String(parts[i]).trim().toLowerCase();
        if (isScope(s) && UI_SCOPES.indexOf(s) < 0 && out.indexOf(s) < 0 && !extraGranted(s)) out.push(s);
      }
    } catch (e) { }
    return out;
  }
  // 数据已经全量随每次请求发送（见 say），这里不再弹窗让玩家授权；
  // 如果模型仍按旧习惯写了 need: 行，就本次会话直接放行，且不打扰玩家。
  function onReply(g, self, reply) {
    try {
      var need = takeNeed(reply);
      if (need.length) authorize(need, { remember: false });
    } catch (e) { }
  }

  scopesLoad();
  try {
    Companion.isScope = isScope;
    Companion.scopes = SCOPES;
    Companion.uiScopes = UI_SCOPES;
    Companion.scopeEnabled = scopeEnabled;
    Companion.authorize = authorize;
    Companion.authorizedScopes = authorizedScopes;
    Companion.collect = collect;
    Companion.scopesState = scopesState;
    Companion.revokeAll = revokeAll;
    Companion.resetSessionScopes = resetSessionScopes;
    Companion.pendingNeed = function () { return scopeState.need.slice(); };
    Companion.scopesText = function () {
      var st = scopesState(), on = [], off = [];
      for (var i = 0; i < SCOPES.length; i++) (scopeEnabled(SCOPES[i].id) ? on : off).push(SCOPES[i].label);
      return '已授权：' + (on.join('、') || '无') + '；未授权：' + (off.join('、') || '无') + (st.need.length ? '；等待授权：' + st.need.join('、') : '');
    };
  } catch (e) { try { console.warn('[opusai] scopes', e); } catch (e2) { } }

  // ---- 1. 离线可用：不联网的 status ----
  try {
    Companion.status = { on: true, unlocked: true, shared: true, name: '鲸鲸', freeLeft: 9999 };
    Companion.history = (function () {
      try { var h = JSON.parse(root.localStorage.getItem(HIST_KEY) || '[]'); return Array.isArray(h) ? h.slice(-24) : []; } catch (e) { return []; }
    })();
    Companion.load = function () { return Promise.resolve(Companion.status); };
    // 默认开着；玩家在「AI 伙伴」里关掉（jingOn === false）才关
    Companion.on = function (g) { try { return !(g && g.settings && g.settings.jingOn === false); } catch (e) { return true; } };
    // ready / unlocked / shown 原来都要问服务器（Account.has('jing') 要求已登录 + 关注 + 三连）。
    // 离线版没有账号体系，这里改成只看 status —— 否则「和鲸鲸聊天」恒置灰、快速模式恒不走 AI、鲸鲸实体不显示。
    // 用 defineProperty：原版这三个是只有 getter 的访问器，直接赋值在 strict mode 下会抛 TypeError。
    var force = function (v) { try { Object.defineProperty(Companion, v, { configurable: true, get: function () { return true; } }); } catch (e) { } };
    force('ready'); force('unlocked'); force('shown');
    // quick：只认玩家自己的开关（aiQuick）与 on()，不再要求 ready
    Companion.quick = function (g, text) {
      try {
        if (!g || !g.settings || g.settings.aiQuick === false || !Companion.on(g)) return false;
        return text === undefined || !(g.net && g.net.room) || String(text).indexOf(Companion.name) >= 0;
      } catch (e) { return false; }
    };
  } catch (e) { try { console.warn('[opusai] status', e); } catch (e2) { } }

  // ---- 2. 请求与回复 ----
  var warnedNoKey = 0;
  // ---- 回复长度上限：阶梯试探 + 记住成功档位（"回复不要有上限"）----
  var LIMIT_KEY = 'opusmc-ai-maxtok';
  function limitKey() {
    try { var c = cfgOf(); return String(c.protocol || 'auto') + '|' + String(c.base || '') + '|' + String(c.model || '') + '|' + String(c.thinking || ''); } catch (e) { return ''; }
  }
  function limitLadder(protocol) {
    // OpenAI 兼容：最高档试起，最后一档 0 = 不传 max_tokens（交给服务端）；Claude 的 max_tokens 必填，不带 0
    return protocol === 'anthropic' ? [64000, 32000, 16000, 8192, 4096] : [64000, 32768, 16384, 8192, 4096, 0];
  }
  function loadLimitIdx(key) {
    try { var m = JSON.parse(root.localStorage.getItem(LIMIT_KEY) || '{}'); var v = m && m[key]; return (typeof v === 'number' && v >= 0) ? v : 0; } catch (e) { return 0; }
  }
  function saveLimitIdx(key, idx) {
    try { var m = JSON.parse(root.localStorage.getItem(LIMIT_KEY) || '{}'); if (!m || typeof m !== 'object') m = {}; m[key] = idx; root.localStorage.setItem(LIMIT_KEY, JSON.stringify(m)); } catch (e) { }
  }
  function isMaxTokenError(e) {
    var m = String((e && e.message) || e || '');
    if (!/max_tokens|max_completion_tokens|max_output_tokens/i.test(m)) return false;
    return /400|422|invalid|maximum|exceed|too large|range|less than|greater than|at most|limit/i.test(m);
  }
  function nativeAsk(messages, onDelta) {
    var cfg = cfgOf();
    var probe = OpusAI.buildRequest(cfg, messages, !!onDelta);
    var ladder = limitLadder(probe.protocol);
    var key = limitKey();
    var start = Math.min(loadLimitIdx(key), ladder.length - 1);
    var attempt = function (i) {
      var req = OpusAI.buildRequest(cfg, messages, !!onDelta, ladder[i]);
      var p = onDelta ? OpusAINative.postStream(req, onDelta, 120000) : OpusAINative.ask(req, 90000);
      return p.then(function (reply) { saveLimitIdx(key, i); return reply; }, function (e) {
        if (i + 1 < ladder.length && isMaxTokenError(e)) return attempt(i + 1);
        throw e;
      });
    };
    return attempt(start);
  }

  // ---- 思考摘要（单独一条消息，像 ChatGPT 的思考摘要）----
  var THINK_PHRASES = ['正在琢磨你的问题…', '正在思考怎么做最合适…', '正在组织语言…'];
  function thinkSnippet(think) {
    try {
      var t = String(think || '');
      if (t.length > 400) t = t.slice(-400);
      t = t.replace(/```[\s\S]*?```/g, ' ').replace(/[#*`>_~|]/g, '').replace(/\s+/g, ' ').trim();
      if (!t) return '';
      var parts = t.split(/[。！？!?\n]/), last = '';
      for (var i = parts.length - 1; i >= 0; i--) {
        var seg = parts[i].replace(/^[\s,，、;；:：\-]+|[\s,，、;；:：\-]+$/g, '');
        if (seg) { last = seg; break; }
      }
      if (!last) last = t;
      if (last.length > 36) last = '…' + last.slice(-36);
      return last;
    } catch (e) { return ''; }
  }

  // 标签展开：本游戏不支持 #minecraft:logs 这类标签，/fill 只能用具体方块 ID
  var WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak'];
  var LOG_IDS = [];
  for (var w = 0; w < WOODS.length; w++) LOG_IDS.push(WOODS[w] + '_log', WOODS[w] + '_wood', 'stripped_' + WOODS[w] + '_log', 'stripped_' + WOODS[w] + '_wood');
  LOG_IDS.push('crimson_stem', 'crimson_hyphae', 'stripped_crimson_stem', 'stripped_crimson_hyphae', 'warped_stem', 'warped_hyphae', 'stripped_warped_stem', 'stripped_warped_hyphae');
  var LEAF_IDS = WOODS.map(function (x) { return x + '_leaves'; }).concat(['azalea_leaves', 'flowering_azalea_leaves']);
  var TAGMAP = { '#minecraft:logs': LOG_IDS, '#minecraft:leaves': LEAF_IDS, '#logs': LOG_IDS, '#leaves': LEAF_IDS };

  function expandCmd(cmd) {
    var out = [cmd];
    for (var tag in TAGMAP) {
      if (!Object.prototype.hasOwnProperty.call(TAGMAP, tag)) continue;
      if (!out.some(function (c) { return c.indexOf(tag) >= 0; })) continue;
      out = out.reduce(function (acc, c) {
        if (c.indexOf(tag) < 0) { acc.push(c); return acc; }
        for (var i = 0; i < TAGMAP[tag].length; i++) acc.push(c.split(tag).join('minecraft:' + TAGMAP[tag][i]));
        return acc;
      }, []);
    }
    return out;
  }

  var SYS = '你是《OpusMC+》里的游戏助手「鲸鲸」，用简洁、友好的中文回答，可以适当用颜文字。'
    + '只输出给玩家看的中文最终回答，不要输出思考过程、英文计划（如 **Preparing...**）或 Markdown 标题。'
    + '需要替玩家执行游戏命令时，把命令单独放一行、以 / 开头（例如 /time set day、/give @s apple 1），游戏会按原版命令直接执行；不要把命令写在句子里，也不要用文字描述命令代替命令本身：要执行就一定写出完整可执行的命令。'
    + '只使用本游戏支持的原版命令（命令名和参数都照 Minecraft Java 原版）：/help /seed /list /gamemode /defaultgamemode /difficulty /time /weather /give /clear /tp /teleport /summon /kill /effect /enchant /xp /experience /setblock /fill /clone /gamerule /spawnpoint /setworldspawn /say /me /msg /tell /w /tm /tellraw /title /playsound /stopsound /particle /damage /ride /tag /random /locate /advancement /attribute /data /execute /function /scoreboard /team /trigger /spectate /spreadplayers /worldborder /item /place /loot /recipe /schedule /debug /return /tick /bossbar /setidletimeout /clearspawnpoint /datapack。参数写法照 Minecraft 原版：/time set day、/give @s apple 1、/weather clear、/gamemode creative @s、/fill x1 y1 z1 x2 y2 z2 minecraft:air。坐标可以用绝对数字或 ~ 相对坐标；不确定坐标就先不写命令。'
    + '严禁大范围方块命令：单条 /fill 或 /clone 的区域不得超过 200 格（例如 5×5×5 以内，坐标差每轴不超过 5）；玩家要清理、填充或建造更大范围时，必须拆成多次小范围命令，每次一处（例如一块 4×5×4），不要一条命令改几百上千格，否则会让游戏卡死。如果玩家明确要求一大片区域，可以写一条不超过 8000 格的普通 /fill（坐标用绝对数字或 ~，不要用 ^，不要用 hollow/outline），游戏会自动拆成小步依次执行；/clone 仍然绝不能超过 200 格。'
    + '本游戏不支持 #minecraft:logs 这类标签，/fill 只能用具体方块 ID（如 minecraft:oak_log、minecraft:oak_leaves），清空方块用 minecraft:air 或 air。'
    + '参数写法（照抄格式，把尖括号换成具体值）：/time set <day|night|noon|midnight|数字>；/weather <clear|rain>；/gamemode <survival|creative|spectator> [玩家]；/give <@s|玩家> <物品英文ID> [数量]；/tp <@s|玩家> <x> <y> <z>；/summon <生物英文ID>；/kill [@e[type=生物ID]]；/clear；/effect give <@s|玩家> <效果ID> [秒数] [等级]；/xp <数量> [@s|玩家]；/setblock <x> <y> <z> <方块ID>；/fill <x1> <y1> <z1> <x2> <y2> <z2> <方块ID> [replace|hollow|outline|keep|destroy]；/clone <x1> <y1> <z1> <x2> <y2> <z2> <目标x> <目标y> <目标z>；/gamerule <规则> <值>。玩家身上给物品优先用 /give @s <物品ID> <数量>。'
    + '查找结构的原版写法是 /locate structure <结构ID>（例如 /locate structure minecraft:village_plains），structure 不能省略，也没有 /locate village_plains 这种写法；查找生物群系用 /locate biome <群系ID>。'
    + '如果命令返回“未知或不完整的命令”并提示没有开启「允许命令」，说明这个存档没开允许命令：告诉玩家在「创建新的世界」里把「允许命令」设为开（新版本默认就是开）。'
    + '当前游戏状况：';

  var activeCancel = null;
  function say(g, text, echo, quiet) {
    if (echo === undefined) echo = true;
    if (quiet === undefined) quiet = false;
    if (Companion.busy) return Promise.resolve();
    var cfg = cfgOf();
    if (!cfg.key) {
      // 快速模式下玩家每说一句话都会走到这里：只在头几次提醒，别刷屏
      if (!quiet && warnedNoKey < 3) {
        warnedNoKey++;
        g.ui.message('<' + Companion.name + '> 请先登录服务器账号，登录后会自动使用免费 AI', '#FF8080');
      }
      return Promise.resolve();
    }
    Companion.busy = true;
    var self = Companion, name = self.name;
    var pnow = function () { return (typeof performance !== 'undefined' ? performance.now() : Date.now()); };
    var t0 = pnow();
    var refThink = null, refAns = null, ticker = null;
    var st = { think: '', content: '', answered: false, thinkSec: 0, snap: '', cancelled: false, done: false };
    var cancel = function () {
      if (st.done || st.cancelled) return;
      st.cancelled = true;
      try { if (root.OpusAINative && typeof root.OpusAINative.cancelAll === 'function') root.OpusAINative.cancelAll('已停止生成'); } catch (e) { }
    };
    activeCancel = cancel;
    var elapsed = function () { return Math.max(0, Math.round((pnow() - t0) / 1000)); };
    var rmChat = function (ref) { try { var i = g.ui.chat.indexOf(ref); if (i >= 0) g.ui.chat.splice(i, 1); } catch (e) { } };
    var pushChat = function (ref) { try { g.ui.chat.push(ref); if (g.ui.chat.length > 100) g.ui.chat.shift(); } catch (e) { } };
    var paintThink = function (final) {
      if (!refThink) return;
      var snip = thinkSnippet(st.think);
      if (snip) st.snap = snip;
      if (final) {
        refThink.text = '<' + name + '> 已思考 ' + elapsed() + ' 秒' + (st.snap ? ' · ' + st.snap : '');
        return;
      }
      var idle = (elapsed() - st.thinkSec) >= 2;
      if (st.snap) refThink.text = '<' + name + '> 思考中：' + st.snap + (idle ? '（已 ' + elapsed() + ' 秒）' : '');
      else refThink.text = '<' + name + '> ' + THINK_PHRASES[Math.floor(elapsed() / 2) % THINK_PHRASES.length] + (elapsed() > 0 ? '（已 ' + elapsed() + ' 秒）' : '');
    };
    var startTicker = function () {
      if (ticker) return;
      try { ticker = setInterval(function () { try { if (!st.answered) paintThink(false); } catch (e) { } }, 1000); } catch (e) { ticker = null; }
    };
    var stopTicker = function () { if (ticker) { try { clearInterval(ticker); } catch (e) { } ticker = null; } };
    var showContent = function (partial) {
      var txt = '<' + name + '> ' + String(partial).replace(/\n/g, ' ');
      if (!refAns) {
        refAns = { text: txt, color: '#7FE3FF', t: pnow(), ai: true };
        pushChat(refAns);
      } else refAns.text = txt;
      if (!st.answered) { st.answered = true; stopTicker(); paintThink(true); }
    };
    return Promise.resolve().then(function () {
      if (echo) self.show(g, '[对' + name + '说] ', text, '#AAAAAA');
      refThink = { text: '<' + name + '> 思考中…', color: '#8A96A3', t: pnow(), ai: true };
      pushChat(refThink);
      startTicker();
      // 数据全量发送（8 个域）+ 清洗，不再依赖玩家逐项授权
      var msgs = [{ role: 'system', content: SYS + JSON.stringify(collect(g, SCOPE_IDS, true)) + SCOPE_HINT }];
      var hist = self.history.slice(-10);
      for (var i = 0; i < hist.length; i++) msgs.push({ role: hist[i].r === 'u' ? 'user' : 'assistant', content: hist[i].t });
      msgs.push({ role: 'user', content: String(text) });
      // 解析失败自动重试一次：把「格式不对，请按三段格式重新输出」连同原问题再发一次（复用 nativeAsk）
      var askTry = function (list, retried) {
        return nativeAsk(list, function (partial, think) {
          try {
            if (st.cancelled) return;
            if (typeof think === 'string' && think) { st.think = (st.think + think).slice(-8000); st.thinkSec = elapsed(); }
            if (partial) { st.content = String(partial); showContent(st.content); }
            if (!st.answered) paintThink(false);
          } catch (e) { }
        }).then(function (reply) {
          var perr = replyParseError(reply);
          if (!perr) return reply;
          if (retried || !retryable(perr)) throw perr;
          if (refThink) refThink.text = '<' + name + '> 格式没对上，我再试一次…';
          if (refAns) { rmChat(refAns); refAns = null; }
          st.answered = false; st.content = ''; st.think = ''; st.thinkSec = elapsed();
          startTicker();
          var again = list.concat([
            { role: 'assistant', content: String(reply).slice(0, 2000) },
            { role: 'user', content: REPAIR + String(text) }
          ]);
          return askTry(again, true);
        });
      };
      return askTry(msgs, false);
    }).then(function (reply) {
      stopTicker();
      if (st.cancelled) return;
      self.history.push({ r: 'u', t: String(text) }, { r: 'a', t: reply });
      self.history = self.history.slice(-24);
      saveHistory();
      onReply(g, self, reply);
      // 用结构化解析器：思考过程不显示，命令按原版命令系统直接执行（不再弹窗确认）
      var pr = null;
      try { pr = parseReply(reply); } catch (e) { pr = { ok: false, error: String((e && e.message) || e) }; }
      if (!pr || !pr.ok) throw new Error((pr && pr.error) || '回复格式不对');
      for (var rj = 0; rj < pr.rejected.length; rj++) {
        try { g.ui.message('[' + self.name + '] 这条没执行：' + pr.rejected[rj].raw + '（' + pr.rejected[rj].reason + '）', '#FF8080'); } catch (e) { }
      }
      paintThink(true);
      var finalSay = (pr.say || (pr.commands.length ? '好，我帮你执行。' : '')).replace(/\n/g, ' ') || String(reply).replace(/\n/g, ' ');
      if (refAns) refAns.text = '<' + name + '> ' + finalSay;
      else { refAns = { text: '<' + name + '> ' + finalSay, color: '#7FE3FF', t: pnow(), ai: true }; pushChat(refAns); }
      // 展开 #minecraft:logs 这类标签后，按原版命令系统直接执行（不再弹窗确认；范围过大的 /fill /clone 会被跳过）
      var pending = [];
      for (var c0 = 0; c0 < pr.commands.length; c0++) {
        var expanded = expandCmd(pr.commands[c0]);
        for (var e = 0; e < expanded.length; e++) uniqPush(pending, expanded[e]);
      }
      // 依次执行：碰到需要分帧的自动拆分 /fill，要等它跑完（或被撤销／离开世界叫停）再执行后面的命令，
      // 保证命令实际生效顺序与回复里的书写顺序一致
      var ci = 0;
      var runNext = function () {
        while (ci < pending.length) {
          var rc = runAiCommand(g, self, pending[ci++]);
          if (rc && typeof rc.waitDone === 'function') { rc.waitDone(function (stopped) { if (!stopped) runNext(); }); return; }
        }
        try { Jing.pulse = pnow(); Jing.call(Math.min(20000, Math.max(6000, 4000 + String(reply).length * 120))); } catch (e) { }
      };
      runNext();
    }).catch(function (e) {
      stopTicker();
      if (st.cancelled) {
        if (refAns) { rmChat(refAns); refAns = null; }
        if (refThink) { refThink.text = '<' + name + '> 已停止生成'; refThink.color = '#AAAAAA'; }
        return;
      }
      var msg = (e && e.message) || String(e);
      if (refAns) { rmChat(refAns); refAns = null; }
      if (refThink) { refThink.text = '<' + name + '> ' + msg; refThink.color = '#FF8080'; }
      else if (!quiet) self.show(g, '<' + name + '> ', msg, '#FF8080');
    }).then(function () {
      stopTicker(); st.done = true; self.busy = false;
      if (activeCancel === cancel) activeCancel = null;
    });
  }
  var saveHistory = function () { try { root.localStorage.setItem(HIST_KEY, JSON.stringify(Companion.history || [])); } catch (e) { } };
  function clearHistory() {
    try { Companion.history.length = 0; } catch (e) { Companion.history = []; }
    try { root.localStorage.removeItem(HIST_KEY); } catch (e) { }
    return true;
  }
  function historyText() {
    try {
      var h = Companion.history || [], out = [];
      for (var i = 0; i < h.length; i++) out.push((h[i].r === 'u' ? '你：' : Companion.name + '：') + String(h[i].t || '').replace(/\n/g, ' '));
      return out.join('\n');
    } catch (e) { return ''; }
  }
  try {
    Companion.stopSay = function () { try { if (activeCancel) activeCancel(); return true; } catch (e) { return false; } };
    Companion.aiClearHistory = clearHistory;
    Companion.aiHistoryText = historyText;
  } catch (e) { }

  try {
    function sayWithServer(g, text, echo, quiet) {
      if (Companion.busy) return Promise.resolve();
      return ensureServerAI().then(function (why) {
        if (why) {
          if (!quiet) {
            var msg = why === 'login' ? ('<' + Companion.name + '> 请先登录服务器账号，登录后会自动使用免费 AI')
              : why === 'net' ? ('<' + Companion.name + '> 免费 AI 连接失败，请检查网络后重试')
              : why === 'noserver' ? ('<' + Companion.name + '> 请先连接服务器，登录后即可使用免费 AI')
              : ('<' + Companion.name + '> 免费 AI 暂时不可用，请稍后再试');
            try { g.ui.message(msg, '#FF8080'); } catch (e) { }
          }
          return;
        }
        return say(g, text, echo, quiet);
      });
    }
    Companion.say = function (g, text, echo, quiet) {
      if (!quiet && typeof JingSurvival !== 'undefined' && JingSurvival.command(g,text)) return Promise.resolve();
      return sayWithServer(g, text, echo, quiet);
    };
    Companion.event = function () { return Promise.resolve(); };
    Companion.remember = function () { return Promise.resolve(); };
    // 「回复玩家发送的每条消息」（原版叫「快速模式」）：玩家在聊天框里说的每一句话都交给鲸鲸回答。
    // 开关沿用原版的 settings.aiQuick（undefined / true = 开，false = 关），在「AI 伙伴」界面里切换。
    // 这里只补一个默认值：离线版没有服务器，本来就该开着。
    try {
      var g0 = root.game;
      if (g0 && g0.settings && g0.settings.aiQuick === undefined) { g0.settings.aiQuick = true; try { g0.saveSettings(); } catch (e) { } }
    } catch (e) { }
  } catch (e) { try { console.warn('[opusai] say', e); } catch (e2) { } }

  // ---- 3. 「AI 伙伴」界面里的入口 ----
  try {
    if (typeof CompanionScreen !== 'undefined') {
      var lay = CompanionScreen.prototype.layout;
      CompanionScreen.prototype.layout = function () {
        lay.call(this);
        if (!this.widgets) return;
        var u = this.game.ui, cx = u.w / 2, self = this;
        var lab = function (w) { try { return String(typeof w.label === 'function' ? w.label() : w.label || ''); } catch (e) { return ''; } };
        // 玩家版：不再显示「AI 接口设置」「服务器 AI / 共用密钥」等配置入口；鲸鲸自动使用服务器免费 AI
        this.widgets = this.widgets.filter(function (w) {
          var l = lab(w);
          if (l === '登录' || l === '完成' || l === 'AI 接口设置…' || l === '撤销鲸鲸改动' || l === '对话记录…' || l === '共用密钥…') return false;
          if (/^和.*聊天$/.test(l)) return false;
          return true;
        });
        var localPartner = typeof JingSurvival !== 'undefined' && JingSurvival.local(this.game);
        if (localPartner) this.widgets.push({ x: cx - 49, y: u.h - 56, w: 98, h: 20, gold: true,
          label: '生存伙伴', onClick: function () { JingSurvival.open(self.game, self); } });
        this.widgets.push(
          { x: cx - 150, y: u.h - 56, w: localPartner ? 98 : 148, h: 20, label: '撤销鲸鲸改动',
            tip: ['撤销鲸鲸上一次用命令改动的方块', '（/fill /clone /setblock；自动拆分的大 fill 一次就能撤销）'],
            onClick: function () { this.undoAi(); }.bind(this) },
          { x: cx + (localPartner ? 52 : 2), y: u.h - 56, w: localPartner ? 98 : 148, h: 20, label: '对话记录…',
            tip: ['查看最近的对话，可导出为文本或清空'],
            onClick: function () { this.openAiHistory(); }.bind(this) },
          { x: cx - 150, y: u.h - 30, w: 148, h: 20, gold: true, label: fitText('和' + Companion.name + '聊天', 140),
            tip: ['登录服务器账号后自动使用免费 AI', '进入世界后按 V 也能和' + Companion.name + '聊天'],
            onClick: function () {
              try { self.game.ui.hideInput(); } catch (e) { }
              var logged = false; try { logged = typeof Account !== 'undefined' && !!Account.loggedIn; } catch (e) { logged = false; }
              if (!logged) {
                if (typeof ServerAuthScreen === 'function') { self.game.ui.open(new ServerAuthScreen(self.game, self)); return; }
                self.say_note('请先到「选项 → 服务器 → 账号登录」登录，免费 AI 会自动启用', true);
                return;
              }
              if (self.game.state === 'play' && typeof CompanionChatScreen === 'function') self.game.ui.open(new CompanionChatScreen(self.game));
              else self.say_note('进入世界后按 V 和' + Companion.name + '聊天', true);
            }.bind(this) },
          { x: cx + 2, y: u.h - 30, w: 148, h: 20, label: '完成', onClick: function () { this.back(); }.bind(this) }
        );
      };
      CompanionScreen.prototype.drawExtra = function (ui) {
        var c = ui.ctx, cx = ui.w / 2;
        try { this.drawFields(ui); } catch (e) { }
        var logged = false; try { logged = typeof Account !== 'undefined' && !!Account.loggedIn; } catch (e) { logged = false; }
        var lines = ['鲸鲸：免费 AI 伙伴，会聊天、懂你在游戏里做什么'];
        if (logged) lines.push('已登录 ' + Account.name + ' · 免费 AI 自动启用');
        else lines.push('登录服务器账号即可使用免费 AI（无需配置）');
        lines.push('按 V 或在聊天框叫鲸鲸；可撤销改动、查看对话记录');
        lines.forEach(function (t, i) { Font.center(c, fitText(t, ui.w - 8), cx, 30 + i * 13, i === 1 ? '#7FE3FF' : '#A0A0A0'); });
        if (this.note) Font.center(c, fitText(this.note, ui.w - 8), cx, ui.h - 66, this.noteColor || '#A0A0A0');
      };
      CompanionScreen.prototype.openAiSettings = function () {
        this.say_note('免费 AI 会自动启用；请先登录服务器账号', true);
      };
      CompanionScreen.prototype.openAiHistory = function () {
        var g = this.game; try { g.ui.hideInput(); } catch (e) { }
        if (typeof OpusAIHistoryScreen === 'function') g.ui.open(new OpusAIHistoryScreen(g, this));
      };
      CompanionScreen.prototype.undoAi = function () {
        var g = this.game, n = 0;
        try { n = undoLast(g); } catch (e) { n = 0; }
        var left = 0;
        try { left = undoStack.length; } catch (e) { left = 0; }
        this.say_note(n > 0 ? ('已撤销鲸鲸上次改动（恢复 ' + n + ' 格方块）' + (left > 0 ? '，还可继续撤销 ' + left + ' 次' : '')) : '没有可以撤销的改动', n <= 0);
      };
      CompanionScreen.prototype.aiSetup = function () {
        var cur = cfgOf();
        var self = this;
        var ask = function (label, def) { try { return root.prompt(label, def); } catch (e) { return null; } };
        var base = ask('API 地址：可填服务根地址、/v1 或完整接口地址。Claude 官方：https://api.anthropic.com/v1', cur.base || 'https://api.deepseek.com/v1');
        if (base === null) return;
        var key = ask('API Key', cur.key || '');
        if (key === null) return;
        var model = ask('模型名：填写服务商提供的完整模型 ID（支持 Claude / DeepSeek 等）', cur.model || 'deepseek-chat');
        if (model === null) return;
        var inferred = /api\.anthropic\.com|\/messages\/?(?:[?#]|$)/i.test(String(base)) ? 'Claude' : '自动';
        var saved = cur.protocol === 'anthropic' ? 'Claude' : cur.protocol === 'openai' ? 'OpenAI' : '自动';
        var kind = ask('接口类型：自动 / OpenAI / Claude。第三方 Claude 中转若使用 OpenAI 格式请选择 OpenAI；使用 Messages 格式请选择 Claude。', cur.base === String(base).trim() ? saved : inferred);
        if (kind === null) return;
        var protocol = CN[String(kind).trim().toLowerCase()];
        if (!protocol) { self.say_note('接口类型请填写：自动、OpenAI 或 Claude', true); return; }
        var think = ask('思考强度：关 / 低 / 中 / 高。Claude 原生按模型能力适配；OpenAI 格式的 Claude 由服务商控制。', cur.thinking || '中');
        if (think === null) return;
        var th = ['关', '低', '中', '高'].indexOf(String(think).trim()) >= 0 ? String(think).trim() : '中';
        var config = { base: String(base).trim(), key: String(key).trim(), model: String(model).trim(), thinking: th, protocol: protocol };
        try { OpusAI.buildRequest(config, [{ role: 'user', content: '配置检查' }]); }
        catch (e) { self.say_note('配置未保存：' + (e && e.message), true); return; }
        cfgSave(config);
        self.say_note('接口已保存：' + (config.model || 'deepseek-chat'), false);
        self.layout();
      };
      // 用界面自带的提示行显示（CompanionScreen 是 FormScreen，有 say()）
      CompanionScreen.prototype.say_note = function (text, bad) {
        try { if (typeof this.say === 'function') { this.say(text, bad); return; } } catch (e) { }
        try { this.game.ui.message(text, bad ? '#FF8080' : '#80FF80'); } catch (e2) { }
      };

      // ---- AI 接口设置：游戏内表单（替代原来的 4 个 prompt 输入框）----
      // 注意：FormScreen / MenuScreen 在 net.js / ui.js 里是 ES6 class，只能用 super(...) 初始化，
      // 不能 FormScreen.call(this, ...)（会抛 TypeError: Class constructor cannot be invoked without 'new'，界面直接打不开）
      var OpusAISettingsScreen = null;
      if (typeof FormScreen === 'function') {
        OpusAISettingsScreen = class OpusAISettingsScreen extends FormScreen {
          constructor(game, parent) {
            super(game, 'AI 接口设置', parent);
            this.titleY = 12; // 标题占 y=12..20，说明文字在 y=22，互不重叠
            var cur = cfgOf();
            this.base = String(cur.base || 'https://api.deepseek.com/v1');
            this.key = String(cur.key || '');
            this.model = String(cur.model || 'deepseek-chat');
            this.thinking = ['关', '低', '中', '高'].indexOf(cur.thinking) >= 0 ? cur.thinking : '中';
            this.protocol = (cur.protocol === 'openai' || cur.protocol === 'anthropic') ? cur.protocol : 'auto';
            this.busy = false; this.note = ''; this.noteColor = '#A0A0A0';
          }
          layout() {
            var u = this.game.ui, cx = u.w / 2, self = this;
            this.fields = {};
            this.addField('base', cx - 150, 70, 300, 'API 地址（服务根地址、/v1 或完整接口地址）', 300, function (v) { return v.trim(); });
            this.addField('key', cx - 150, 106, 300, 'API Key（只存本机；上传小数据才上云）', 300, function (v) { return v.trim(); });
            this.addField('model', cx - 150, 142, 300, '模型名（服务商提供的完整模型 ID）', 120, function (v) { return v.trim(); });
            var pName = this.protocol === 'openai' ? 'OpenAI' : this.protocol === 'anthropic' ? 'Claude' : '自动';
            this.widgets = [
              { x: cx - 150, y: 32, w: 98, h: 20, label: '预设 DeepSeek', tip: ['地址 api.deepseek.com/v1，模型 deepseek-chat'], onClick: function () { self.applyPreset('deepseek'); } },
              { x: cx - 50, y: 32, w: 98, h: 20, label: '预设 OpenAI', tip: ['地址 api.openai.com/v1'], onClick: function () { self.applyPreset('openai'); } },
              { x: cx + 52, y: 32, w: 98, h: 20, label: '预设 Claude', tip: ['地址 api.anthropic.com/v1（Messages 接口）'], onClick: function () { self.applyPreset('claude'); } },
              { x: cx - 150, y: 170, w: 148, h: 20, label: '接口类型：' + pName, tip: ['自动：按 API 地址判断', 'OpenAI：/chat/completions 格式', 'Claude：/messages 格式'], onClick: function () { self.cycleProtocol(); } },
              { x: cx + 2, y: 170, w: 148, h: 20, label: '思考强度：' + this.thinking, tip: ['Claude 原生按模型能力适配', 'OpenAI 兼容接口由服务商控制'], onClick: function () { self.cycleThinking(); } },
              { x: cx - 150, y: u.h - 30, w: 96, h: 20, gold: true, label: '保存', enabled: !this.busy, onClick: function () { self.submit(); } },
              { x: cx - 50, y: u.h - 30, w: 96, h: 20, label: this.busy ? '测试中…' : '测试连接', enabled: !this.busy, tip: ['用当前填写的内容发一条很短的消息测试'], onClick: function () { self.test(); } },
              { x: cx + 52, y: u.h - 30, w: 96, h: 20, label: '返回', onClick: function () { self.back(); } }
            ];
          }
          applyPreset(kind) {
            try { this.game.ui.hideInput(); } catch (e) { }
            if (kind === 'deepseek') { this.base = 'https://api.deepseek.com/v1'; this.protocol = 'auto'; if (!this.model || /^gpt-|^claude/i.test(this.model)) this.model = 'deepseek-chat'; }
            else if (kind === 'openai') { this.base = 'https://api.openai.com/v1'; this.protocol = 'openai'; if (!this.model || /^deepseek|^claude/i.test(this.model)) this.model = 'gpt-4o-mini'; }
            else { this.base = 'https://api.anthropic.com/v1'; this.protocol = 'anthropic'; if (!this.model || /^deepseek|^gpt-/i.test(this.model)) this.model = 'claude-sonnet-4-5'; }
            this.field = null;
            this.say('已填入预设，填上你的 API Key 后点「保存」', false);
            this.layout();
          }
          cycleProtocol() {
            var v = ['auto', 'openai', 'anthropic'];
            this.protocol = v[(v.indexOf(this.protocol) + 1) % v.length];
            this.layout();
          }
          cycleThinking() {
            var v = ['关', '低', '中', '高'];
            this.thinking = v[(v.indexOf(this.thinking) + 1) % v.length];
            this.layout();
          }
          config() {
            return { base: String(this.base || '').trim(), key: String(this.key || '').trim(), model: String(this.model || '').trim(), thinking: this.thinking, protocol: this.protocol };
          }
          submit() {
            if (this.busy) return;
            // 在输入框里按回车会走到这里（FormScreen.focus 的 onEnter → submit）：保存后要把输入框收起、取消字段高亮，
            // 否则输入框悬在原处、该字段一直高亮且不再由画布绘制（Key 明文留在输入框里）
            try { this.game.ui.hideInput(); } catch (e) { }
            this.field = null;
            var config = this.config();
            try { OpusAI.buildRequest(config, [{ role: 'user', content: '配置检查' }]); }
            catch (e) { this.say('配置未保存：' + (e && e.message), true); this.layout(); return; }
            cfgSave(config);
            this.say('已保存：' + (config.model || 'deepseek-chat') + '（接口：' + (config.protocol === 'openai' ? 'OpenAI' : config.protocol === 'anthropic' ? 'Claude' : '自动') + '）', false);
            this.layout();
          }
          test() {
            if (this.busy) return;
            try { this.game.ui.hideInput(); this.field = null; } catch (e) { }
            var config = this.config(), req;
            if (!config.key) { this.say('请先填写 API Key 再测试连接', true); return; }
            try { req = OpusAI.buildRequest(config, [{ role: 'user', content: '你好，请只回复一个字：好' }], false, 0); }
            catch (e) { this.say('配置有误：' + (e && e.message), true); return; }
            var self = this;
            this.busy = true; this.say('正在测试连接…', false); this.layout();
            var done = function (text, bad) {
              self.busy = false;
              if (text) self.say('连接成功：' + String(text).replace(/\s+/g, ' ').slice(0, 24), false);
              else self.say(bad, true);
              if (self.game.ui.screen === self) self.layout();
            };
            try {
              OpusAINative.ask(req, 25000).then(
                function (txt) { done(txt && String(txt).trim() ? txt : '', '接口没有返回文字'); },
                function (e) { done('', '连接失败：' + ((e && e.message) || e)); }
              );
            } catch (e) { done('', '连接失败：' + ((e && e.message) || e)); }
          }
          back() {
            try { this.game.ui.hideInput(); } catch (e) { }
            this.game.ui.open(this.parent || new CompanionScreen(this.game, null));
          }
          onEsc() { this.back(); }
          drawExtra(ui) {
            var c = ui.ctx, cx = ui.w / 2;
            var nt = this.note; this.note = '';
            // API Key 平时遮住，只露后 4 位；正在编辑 Key 时才显示原文
            var realKey = this.key, masked = this.field !== 'key' && !!String(realKey || '');
            if (masked) { var ks = String(realKey); this.key = '••••••••••••' + (ks.length > 4 ? ks.slice(-4) : ''); }
            this.drawFields(ui);
            if (masked) this.key = realKey;
            this.note = nt;
            Font.center(c, fitText('用自己的 AI：DeepSeek / OpenAI 兼容 / Claude，不限次数，按服务商计费', ui.w - 12), cx, 22, '#A0A0A0');
            Font.center(c, fitText(nt || '只带最近 10 条对话 + 当前游戏状态；单次输出上限自动升到 64000', ui.w - 12), cx, Math.min(198, ui.h - 42), nt ? this.noteColor : '#808080');
          }
        };
      }

      // ---- 对话记录：查看 / 导出文本 / 清空（两步确认）----
      var OpusAIHistoryScreen = null;
      if (typeof MenuScreen === 'function') {
        OpusAIHistoryScreen = class OpusAIHistoryScreen extends MenuScreen {
          constructor(game, parent) {
            super(game, '对话记录');
            this.parent = parent; this.titleY = 14; this.page = 0; this.confirmClear = false;
            this.note = ''; this.noteColor = '#A0A0A0';
            this.lines = []; this.pages = 1; this.perPage = 8;
            this.rebuild();
          }
          rows() {
            return Math.max(4, Math.floor((this.game.ui.h - 96) / 12));
          }
          rebuild() {
            var u = this.game.ui, hist = Companion.history || [], out = [], i, k, j;
            var w = Math.max(120, u.w - 16), who, parts, ls;
            for (i = 0; i < hist.length; i++) {
              who = hist[i].r === 'u' ? '你：' : (Companion.name + '：');
              parts = String(hist[i].t || '').split('\n');
              for (k = 0; k < parts.length; k++) {
                ls = wrapText(who + parts[k], w);
                for (j = 0; j < ls.length; j++) out.push({ text: ls[j], color: hist[i].r === 'u' ? '#AAAAAA' : '#7FE3FF' });
              }
            }
            if (!out.length) out.push({ text: '还没有对话记录。', color: '#A0A0A0' });
            this.lines = out;
            this.perPage = this.rows();
            this.pages = Math.max(1, Math.ceil(out.length / this.perPage));
            if (this.page >= this.pages) this.page = this.pages - 1;
            if (this.page < 0) this.page = 0;
          }
          layout() {
            var u = this.game.ui, cx = u.w / 2, self = this;
            this.rebuild();
            var has = !!(Companion.history && Companion.history.length);
            this.widgets = [
              { x: cx - 150, y: u.h - 28, w: 48, h: 20, label: '<', enabled: this.page > 0, onClick: function () { self.page--; self.confirmClear = false; self.layout(); } },
              { x: cx - 98, y: u.h - 28, w: 48, h: 20, label: '>', enabled: this.page < this.pages - 1, onClick: function () { self.page++; self.confirmClear = false; self.layout(); } },
              { x: cx - 46, y: u.h - 28, w: 64, h: 20, label: '导出', enabled: has, onClick: function () { self.exportTxt(); } },
              { x: cx + 22, y: u.h - 28, w: 60, h: 20, gold: this.confirmClear, label: this.confirmClear ? '确认清空' : '清空', enabled: has, onClick: function () { self.clear(); } },
              { x: cx + 86, y: u.h - 28, w: 64, h: 20, label: '返回', onClick: function () { self.back(); } }
            ];
          }
          say(text, bad) {
            this.note = text; this.noteColor = bad ? '#FF6060' : '#A0A0A0';
          }
          exportTxt() {
            var body = historyText();
            if (!body) { this.say('还没有对话记录', true); return; }
            var name = '鲸鲸对话-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.txt';
            try {
              var blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
              var url = URL.createObjectURL(blob);
              var a = document.createElement('a');
              a.href = url; a.download = name;
              document.body.appendChild(a);
              a.click();
              try { document.body.removeChild(a); } catch (e) { }
              setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) { } }, 4000);
              this.say('已导出：' + name, false);
            } catch (e) { this.say('导出失败：' + ((e && e.message) || e), true); }
            this.confirmClear = false;
            this.layout();
          }
          clear() {
            if (!(Companion.history && Companion.history.length)) { this.say('还没有对话记录', true); this.layout(); return; }
            if (!this.confirmClear) { this.confirmClear = true; this.say('再点一次「确认清空」就会删掉全部对话记录', false); this.layout(); return; }
            this.confirmClear = false;
            clearHistory();
            this.page = 0;
            this.say('对话记录已清空', false);
            this.layout();
          }
          back() {
            try { this.game.ui.hideInput(); } catch (e) { }
            this.game.ui.open(this.parent || new CompanionScreen(this.game, null));
          }
          onEsc() { this.back(); }
          drawExtra(ui) {
            var c = ui.ctx, cx = ui.w / 2, hist = Companion.history || [];
            Font.center(c, fitText('第 ' + (this.page + 1) + ' / ' + this.pages + ' 页 · 共 ' + hist.length + ' 条', ui.w - 12), cx, 24, '#808080');
            var from = this.page * this.perPage, y = 36;
            for (var i = 0; i < this.perPage && from + i < this.lines.length; i++) {
              var ln = this.lines[from + i];
              Font.draw(c, ln.text, 8, y + i * 12, ln.color);
            }
            if (this.note) Font.center(c, fitText(this.note, ui.w - 12), cx, Math.min(198, ui.h - 42), this.noteColor);
          }
        };
      }

      // ---- 和鲸鲸聊天：生成中显示「停止」按钮 ----
      if (typeof CompanionChatScreen !== 'undefined') {
        var opusStopWidget = function (ui) {
          var tw = 60;
          try { tw = Font.width(Companion.name + '正在想…'); } catch (e) { }
          var w = 36, x = Math.min(ui.w - w - 4, 4 + tw + 8);
          return { x: x, y: ui.h - 29, w: w, h: 14, label: '停止' };
        };
        var opusChatDraw = CompanionChatScreen.prototype.draw;
        CompanionChatScreen.prototype.draw = function (ui) {
          opusChatDraw.call(this, ui);
          try { if (Companion.busy) ui.button(opusStopWidget(ui)); } catch (e) { }
        };
        var opusChatDown = CompanionChatScreen.prototype.mouseDown;
        CompanionChatScreen.prototype.mouseDown = function (ui, mx, my, b) {
          try { if (Companion.busy && ui.hit(opusStopWidget(ui), mx, my)) { Companion.stopSay(); return; } } catch (e) { }
          if (opusChatDown) return opusChatDown.call(this, ui, mx, my, b);
        };
      }
    }
  } catch (e) { try { console.warn('[opusai] screen', e); } catch (e2) { } }
})(typeof window !== 'undefined' ? window : globalThis);
