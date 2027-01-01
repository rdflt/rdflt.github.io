'use strict';
// ---------------------------------------------------------------------------
// cmdcompat.js — a patch on top of cmdrun.js that brings the single player command system up to vanilla's
// (parsing, argument handling, results and error messages):
//   - vanilla aliases and the minecraft: namespace everywhere (command, item, block, entity, effect, particle,
//     sound, gamerule)
//   - the commands cmdrun.js doesn't have: advancement, attribute, data, execute, function, scoreboard, team,
//     trigger, spectate, spreadplayers, worldborder, item, place, loot, recipe, schedule, debug, return, tick,
//     bossbar, setidletimeout, clearspawnpoint and the server-only ones (whitelist/ban/op/deop/kick/save-all/
//     stop ...) which answer with a vanilla style "server only" message instead of "unknown command"
//   - brigadier style errors (unknown / incomplete / wrong type / out of range / no target / no permission), in
//     Chinese and with the "…/<cmd> <--[此处]" pointer cmdrun.js already uses
//   - CmdCompat.parse(line) -> { name, args, argv, ns, alias, known, ok, error }
//     CmdCompat.exec(g, line, src) -> { ok, name, message, error }   (wraps cmdExec, never replaces it)
//     CmdCompat.catalog() -> [{ name, aliases, usage, description, args }]
// It only ADDS keys to CMD_RUN (never overrides one that is there), every Game.prototype hook keeps the original
// and falls back, and nothing is ever thrown out of this file.
// ---------------------------------------------------------------------------
(function (root) {
  if (!root) root = typeof globalThis !== 'undefined' ? globalThis : {};

  const CmdCompat = { version: '1.0.0' };

  // ---- reading globals that cmdrun.js declares with const / class (not properties of window) ------------------
  const _cache = {};
  function ref(name) {
    if (name in _cache) return _cache[name];
    let v;
    try { v = root[name]; } catch (e) { v = undefined; }
    if (v === undefined) { try { v = (0, eval)(name); } catch (e) { v = undefined; } }
    if (v === undefined || v === null) v = undefined;
    return (_cache[name] = v);
  }
  const has = (name) => ref(name) !== undefined;

  // ---- small helpers --------------------------------------------------------------------------------------------
  const NS_RE = /^minecraft:/i;
  const stripNs = (s) => String(s == null ? '' : s).replace(NS_RE, '');
  const unq = (s) => {
    s = String(s == null ? '' : s);
    if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) return s.slice(1, -1).replace(/\\(.)/g, '$1');
    return s;
  };
  const vanillaY = (g) => { const f = ref('vanillaY'); if (typeof f === 'function') { try { return f(g); } catch (e) { /* fall */ } } return (g && g.world && g.world.minY) || 0; };

  // ---- the errors: cmdrun.js's CmdError, so that cmdExec prints them as plain command errors -------------------
  let _CE = null;
  function ctor() { if (!_CE) _CE = ref('CmdError') || class CmdCompatError extends Error { }; return _CE; }
  function fail(msg) { throw new (ctor())(String(msg)); }

  // "…/give @s stone<--[此处]" — the pointer goes right after the word it complains about, like vanilla
  const ptrEnd = (cmd, words) => '…/' + [cmd].concat(words || []).join(' ') + '<--[此处]';
  const ptrAt = (cmd, words, at) => ptrEnd(cmd, (words || []).slice(0, at + 1));
  const Err = {
    unknown: (cmd) => '未知或不完整的命令，错误见下\n' + ptrEnd(cmd, []),
    unknownAt: (cmd, words, at) => '未知或不完整的命令，错误见下\n' + ptrAt(cmd, words, at),
    incomplete: (cmd, words) => '命令不完整，错误见下\n' + ptrEnd(cmd, words),
    type: (cmd, words, at, expect, actual) => '参数类型错误：此处应为 ' + expect + '，实际为 ' + actual + '\n' + ptrAt(cmd, words, at),
    range: (cmd, words, at, label, v, min, max) => label + (v < min ? '不能小于 ' + min : '不能大于 ' + max) + '，实际为 ' + v + '\n' + ptrAt(cmd, words, at),
    noEntity: (cmd, words, at) => '未找到实体\n' + ptrAt(cmd, words, at),
    noPlayer: (cmd, words, at) => '未找到玩家\n' + ptrAt(cmd, words, at),
    perm: (cmd) => '未知或不完整的命令，错误见下\n' + ptrEnd(cmd, []) + '\n（这个世界还没有开启「允许命令」：新建世界时把「允许命令」设为开）',
    serverOnly: (cmd) => '未知或不完整的命令，错误见下\n' + ptrEnd(cmd, []) + '\n（/' + cmd + ' 仅在服务器上可用，单人游戏不支持）',
  };
  CmdCompat.Err = Err;

  // ---- aliases and the commands handled somewhere else ----------------------------------------------------------
  const ALIAS = { teleport: 'tp', tell: 'msg', w: 'msg', tm: 'msg', experience: 'xp', gm: 'gamemode' };
  const ELSEWHERE = { };
  const FREE = new Set(['help', 'seed', 'me', 'msg', 'tell', 'w', 'list', 'trigger', 'random']);
  CmdCompat.ALIASES = ALIAS;

  // ---- the tokenizer: quoted strings, [ ] { } nesting, \ escapes -----------------------------------------------
  function tokenize(s) {
    const out = []; let raw = '', val = '', depth = 0, q = null, started = false, error = null;
    const push = () => { if (started) { out.push({ raw, val }); raw = ''; val = ''; started = false; } };
    const n = s.length;
    for (let i = 0; i < n; i++) {
      const c = s[i];
      if (q) {
        if (c === '\\' && i + 1 < n) { raw += c + s[i + 1]; val += s[i + 1]; i++; started = true; continue; }
        raw += c; started = true;
        if (c === q) q = null; else val += c;
        continue;
      }
      if (c === '"' || c === "'") { q = c; raw += c; started = true; continue; }
      if (c === '\\' && i + 1 < n) { raw += c + s[i + 1]; val += s[i + 1]; i++; started = true; continue; }
      if (c === '[' || c === '{') { depth++; raw += c; val += c; started = true; continue; }
      if (c === ']' || c === '}') { depth--; raw += c; val += c; started = true; if (depth < 0 && !error) error = '多余的 ' + c; continue; }
      if (/\s/.test(c) && depth <= 0) { push(); continue; }
      raw += c; val += c; started = true;
    }
    if (q && !error) error = '引号没有闭合';
    if (depth > 0 && !error) error = '括号没有闭合';
    push();
    return { tokens: out, error };
  }
  CmdCompat.tokenize = tokenize;

  // ---- parse: { name, args, argv, ns, alias, known, ok, error } ------------------------------------------------
  function parse(line) {
    const res = { ok: false, name: '', ns: '', alias: '', known: false, args: [], argv: [], raw: String(line == null ? '' : line), error: null };
    try {
      let s = res.raw.trim();
      if (s[0] === '/') s = s.slice(1).trim();
      if (!s) { res.error = Err.unknown(''); return res; }
      const t = tokenize(s);
      const head = t.tokens.length ? t.tokens[0].raw : s.split(/\s+/)[0];
      const m = /^([a-z0-9_.-]+):([a-z0-9_.-]+)$/i.exec(head);
      res.ns = m ? m[1].toLowerCase() : '';
      res.name = (m ? m[2] : head).toLowerCase();
      res.args = t.tokens.slice(1).map((x) => x.raw);
      res.argv = t.tokens.slice(1).map((x) => x.val);
      res.alias = ALIAS[res.name] || res.name;
      if (t.error) { res.error = '未知或不完整的命令，错误见下\n…/' + head + '<--[此处]\n（' + t.error + '）'; return res; }
      const reg = registry();
      res.known = typeof reg[res.alias] === 'function' || typeof reg[res.name] === 'function' || !!ELSEWHERE[res.name];
      if (!res.known) { res.error = Err.unknown(res.name); return res; }
      res.ok = true;
    } catch (e) { res.error = '解析命令时出现意外错误：' + (e && e.message ? e.message : e); }
    return res;
  }
  CmdCompat.parse = parse;

  // ---- argument readers (with vanilla style errors) ------------------------------------------------------------
  let CUR = null; // { name, a } while one of this file's commands runs
  const curName = () => (CUR && CUR.name) || '';
  function req(a, i) {
    if (a[i] === undefined || a[i] === '') fail(Err.incomplete(curName(), a));
    return a[i];
  }
  function intOf(a, i, label, min = -Infinity, max = Infinity) {
    const w = a[i], v = Number(w);
    if (w === undefined || w === '' || w === null || !Number.isFinite(v) || !Number.isInteger(v)) fail(Err.type(curName(), a, i, '整数', String(w)));
    if (v < min) fail(Err.range(curName(), a, i, label, v, min, max));
    if (v > max) fail(Err.range(curName(), a, i, label, v, min, max));
    return v;
  }
  function numOf(a, i, label) {
    const w = a[i], v = Number(w);
    if (w === undefined || w === '' || w === null || !Number.isFinite(v)) fail(Err.type(curName(), a, i, '数字', String(w)));
    return v;
  }
  function timeOf(a, i) {
    const w = String(a[i] === undefined ? '' : a[i]);
    const m = /^(\d+(?:\.\d+)?)([tsd]?)$/.exec(w);
    if (!m) fail(Err.type(curName(), a, i, '时间（如 100、10s、1d）', w));
    return Math.round(parseFloat(m[1]) * ({ '': 1, t: 1, s: 20, d: 24000 })[m[2]]);
  }
  const isPl = (e) => { const C = ref('Player'); if (C && e instanceof C) return true; return !!(e && e.inv && e.inv.slots && e.inv.slots.length === 41); };
  function needT(list, a, at) { if (!list || !list.length) fail(Err.noEntity(curName(), a || [], at === undefined ? Math.max(0, (a || []).length - 1) : at)); return list; }
  function needP(list, a, at) { const l = (list || []).filter(isPl); if (!l.length) fail(Err.noPlayer(curName(), a || [], at === undefined ? Math.max(0, (a || []).length - 1) : at)); return l; }
  const typeOf = (e) => {
    const f = ref('cmdType'); if (typeof f === 'function') { try { return f(e); } catch (x) { /* fall */ } }
    if (!e) return 'entity';
    if (e.inv) return 'player';
    return e.type ? String(e.type) : 'entity';
  };
  const nameOf = (g, e) => {
    const f = ref('cmdName'); if (typeof f === 'function') { try { return f(g, e); } catch (x) { /* fall */ } }
    if (!e) return '实体';
    if (e === g.player) return g.playerName || '玩家';
    return e.customName || e.type || '实体';
  };
  function posOf(ctx, x, y, z, centre) {
    const f = ref('cmdPos');
    if (typeof f === 'function') { try { return f(ctx, x, y, z, centre); } catch (e) { if (e instanceof ctor()) throw e; /* fall */ } }
    if ([x, y, z].some((w) => w === undefined)) fail(Err.incomplete(curName(), [x, y, z].filter((w) => w !== undefined)));
    return [x, y, z].map((w, i) => (String(w)[0] === '~' ? ctx.pos[i] + (parseFloat(String(w).slice(1)) || 0) : parseFloat(w) + (centre && i !== 1 && !String(w).includes('.') ? 0.5 : 0)));
  }
  const blockPosOf = (ctx, x, y, z) => posOf(ctx, x, y, z, false).map(Math.floor);
  // the targets of a selector; cmdrun.js's cmdTargets when it is there, a small one otherwise
  function targets(ctx, w, opts) {
    const f = ref('cmdTargets');
    if (typeof f === 'function') { try { return f(ctx, w, opts) || []; } catch (e) { if (e instanceof ctor()) throw e; /* fall */ } }
    return fallbackTargets(ctx, w);
  }
  function fallbackTargets(ctx, w) {
    const g = ctx.g, p = g.player;
    if (w === undefined) fail(Err.incomplete(curName(), []));
    if (w[0] !== '@') return g.entities.filter((e) => !e.dead && e.customName === w).concat(w === (g.playerName || '') || /^[A-Za-z0-9_]{1,16}$/.test(w) ? [p] : []);
    const m = /^@([parse])(?:\[(.*)\])?$/.exec(w);
    if (!m) fail(Err.type(curName(), [w], 0, '有效的目标选择器', w));
    let list = m[1] === 's' ? [ctx.entity || p] : m[1] === 'e' ? [p].concat(g.entities.filter((e) => !e.dead)) : [p];
    const args = {};
    if (m[2]) for (const kv of m[2].split(',')) { const i = kv.indexOf('='); if (i > 0) args[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); }
    for (const k of ['type', 'name', 'tag']) if (args[k] !== undefined) {
      const neg = args[k][0] === '!', want = stripNs(neg ? args[k].slice(1) : args[k]);
      const get = (e) => (k === 'type' ? typeOf(e) : k === 'name' ? unq(nameOf(g, e)) : (e.tags && e.tags.has ? (e.tags.has(want) ? want : '') : ''));
      list = list.filter((e) => (get(e) === want) !== neg);
    }
    if (args.limit !== undefined) list = list.slice(0, Math.max(1, parseInt(args.limit, 10) || 1));
    else if (m[1] === 'p' || m[1] === 'r') list = list.slice(0, 1);
    return list;
  }
  function blockOf(w) {
    const f = ref('cmdBlock');
    if (typeof f === 'function') { try { return f(w); } catch (e) { if (e instanceof ctor()) throw e; /* fall */ } }
    const m = /^(?:[a-z0-9_.-]+:)?([a-z0-9_]+)(?:\[(.*)\])?$/.exec(String(w || ''));
    if (m && (m[1] === 'air' || m[1] === 'cave_air' || m[1] === 'void_air')) return [0, 0];
    const BID = ref('BID');
    if (!m || !BID || BID[m[1]] === undefined) fail('未知的方块：' + stripNs(w));
    return [BID[m[1]], 0];
  }
  function itemOf(w) {
    const f = ref('cmdItem');
    if (typeof f === 'function') { try { return f(w); } catch (e) { if (e instanceof ctor()) throw e; /* fall */ } }
    const m = /^(?:[a-z0-9_.-]+:)?([a-z0-9_]+)(?:\[(.*)\])?$/.exec(String(w || ''));
    const IK = ref('ITEM_KEY');
    if (!m || !IK || IK[m[1]] === undefined) fail('未知的物品：' + stripNs(w));
    return { id: IK[m[1]], count: 1, dmg: 0 };
  }
  const itemCn = (st) => { try { const IT = ref('ITEMS'); return (IT && IT[st.id] && IT[st.id].cn) || String(st.id); } catch (e) { return String(st && st.id); } };

  // ---- new state: everything lives in g.worldMeta (saved with the world); {} when there is none ---------------
  function store(g, key) {
    try {
      if (!g) return {};
      const base = g.worldMeta && typeof g.worldMeta === 'object' ? g.worldMeta : (g._cmdcompat || (g._cmdcompat = {}));
      if (!base || typeof base !== 'object') return {};
      if (!base[key] || typeof base[key] !== 'object') base[key] = {};
      return base[key];
    } catch (e) { return {}; }
  }
  CmdCompat.store = store;

  // ---- SNBT and NBT paths ----------------------------------------------------------------------------------------
  function snbt(s) {
    s = String(s == null ? '' : s);
    let i = 0; const n = s.length;
    const ws = () => { while (i < n && /\s/.test(s[i])) i++; };
    const bad = () => fail('无效的数据标签');
    const key = () => {
      ws();
      if (s[i] === '"' || s[i] === "'") return String(val());
      let r = ''; while (i < n && !/[:,\}\]\s]/.test(s[i])) r += s[i++];
      if (!r) bad();
      return r;
    };
    const val = () => {
      ws();
      const c = s[i];
      if (c === '{') {
        i++; const o = {}; ws();
        if (s[i] === '}') { i++; return o; }
        for (;;) { const k = key(); ws(); if (s[i] !== ':') bad(); i++; o[k] = val(); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === '}') { i++; break; } bad(); }
        return o;
      }
      if (c === '[') {
        i++; const arr = []; ws();
        if (s[i] === ']') { i++; return arr; }
        for (;;) { arr.push(val()); ws(); if (s[i] === ',') { i++; continue; } if (s[i] === ']') { i++; break; } bad(); }
        return arr;
      }
      if (c === '"' || c === "'") { const q = s[i++]; let r = ''; while (i < n && s[i] !== q) { if (s[i] === '\\') i++; r += s[i++]; } if (i >= n) bad(); i++; return r; }
      let r = ''; while (i < n && !/[,}\]\s]/.test(s[i])) r += s[i++];
      if (!r) bad();
      if (/^[+-]?\d+$/.test(r)) return parseInt(r, 10);
      if (/^[+-]?(\d+\.\d*|\.\d+)([eE][+-]?\d+)?[fFdD]?$/.test(r)) return parseFloat(r);
      if (/^[+-]?\d+[bBsSlL]$/.test(r)) return parseInt(r, 10);
      if (r === 'true' || r === 'false') return r === 'true';
      return r;
    };
    ws();
    if (i >= n) bad();
    const v = val(); ws();
    return v;
  }
  function toSnbt(v) {
    try {
      if (v === null || v === undefined) return '{}';
      if (v instanceof Set) return toSnbt([...v]);
      if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(+v.toFixed(6));
      if (typeof v === 'boolean') return v ? '1b' : '0b';
      if (typeof v === 'string') return JSON.stringify(v);
      if (Array.isArray(v)) return '[' + v.map(toSnbt).join(',') + ']';
      return '{' + Object.keys(v).map((k) => (/^[A-Za-z0-9_.+-]+$/.test(k) ? k : JSON.stringify(k)) + ':' + toSnbt(v[k])).join(',') + '}';
    } catch (e) { return '{}'; }
  }
  const pathParts = (p) => { const out = [], re = /([^.\[\]]+)|\[(\d+)\]/g; let m; while ((m = re.exec(String(p)))) out.push(m[2] !== undefined ? +m[2] : m[1]); return out; };
  function pathGet(o, p) {
    const parts = p ? pathParts(p) : [];
    let c = o;
    for (const k of parts) { if (c === null || c === undefined) return undefined; c = c[k]; }
    return c;
  }
  function pathSet(o, p, v) {
    const parts = pathParts(p);
    if (!parts.length) fail('无效的路径：' + p);
    let c = o;
    for (let i = 0; i < parts.length - 1; i++) { const k = parts[i]; if (c[k] === null || typeof c[k] !== 'object') c[k] = typeof parts[i + 1] === 'number' ? [] : {}; c = c[k]; }
    c[parts[parts.length - 1]] = v;
  }
  CmdCompat.snbt = snbt; CmdCompat.toSnbt = toSnbt;

  // ---- depth guard for execute / function / schedule ------------------------------------------------------------
  let DEPTH = 0;
  function guard() { if (DEPTH >= 24) fail('命令嵌套层数过深'); DEPTH++; }
  function unguard() { DEPTH = Math.max(0, DEPTH - 1); }

  // ---- functions (data packs) ------------------------------------------------------------------------------------
  function runFunction(g, name) {
    const fns = store(g, 'functions'), key = stripNs(name);
    const def = fns[key] || fns[name];
    if (def === undefined) fail('未知的函数：' + name);
    const lines = Array.isArray(def) ? def : String(def).split('\n');
    let n = 0;
    guard();
    try {
      for (const l of lines) { const t = String(l).trim(); if (!t || t[0] === '#') continue; exec(g, t[0] === '/' ? t : '/' + t); n++; }
    } finally { unguard(); }
    return n;
  }

  // ---- the command table ------------------------------------------------------------------------------------------
  const DEFS = {};
  function def(name, usage, description, args, fn) { DEFS[name] = { usage, description, args, fn }; }
  function makeRunner(name, fn) {
    return function (ctx, a) {
      const prev = CUR; CUR = { name, a: a || [] };
      try { return fn.call(this, ctx, a || []); }
      catch (e) { if (e instanceof ctor()) throw e; throw new (ctor())('执行命令时出现意外错误：' + (e && e.message ? e.message : e)); }
      finally { CUR = prev; }
    };
  }

  const OBJ_NAME = /^[A-Za-z0-9_.+-]{1,64}$/;
  const sc = (g) => { const s = store(g, 'scores'); if (!s.objectives) s.objectives = {}; if (!s.values) s.values = {}; if (!s.display) s.display = {}; return s; };
  const teams = (g) => store(g, 'teams');
  const bossbars = (g) => store(g, 'bossbars');
  const wb = (g) => { const b = store(g, 'worldborder'); if (!b.size) b.size = 59999968; if (!b.center) b.center = [0, 0]; return b; };
  const tickState = (g) => { const t = store(g, 'tick'); if (t.rate === undefined) t.rate = 20; return t; };

  // ---- /advancement ------------------------------------------------------------------------------------------------
  def('advancement', '/advancement <grant|revoke> <目标> <everything|only|from|until|through> <进度> [条件]', '授予或撤销进度', [
    { name: '操作', type: 'literal', choices: ['grant', 'revoke'] }, { name: '目标', type: 'targets' },
    { name: '模式', type: 'literal', choices: ['everything', 'only', 'from', 'until', 'through'] }, { name: '进度', type: 'string', optional: true }, { name: '条件', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this, op = req(a, 0);
    if (op !== 'grant' && op !== 'revoke') fail(Err.unknownAt('advancement', a, 0));
    const ts = needP(targets(ctx, req(a, 1)), a, 1);
    const mode = req(a, 2);
    if (!['everything', 'only', 'from', 'until', 'through'].includes(mode)) fail(Err.unknownAt('advancement', a, 2));
    const st = store(g, 'advancements'), who = nameOf(g, ts[0]);
    if (!st[who]) st[who] = {};
    const done = st[who];
    const name = mode === 'everything' ? null : stripNs(req(a, 3));
    const crit = a[4] !== undefined ? unq(a[4]) : null;
    const has = (k) => !!done[k];
    let n = 0;
    if (mode === 'everything') {
      if (op === 'grant') { for (const k of Object.keys(done)) n++; n = Math.max(n, 1); done.__all = true; }
      else { n = Object.keys(done).length; st[who] = {}; }
    } else {
      if (op === 'grant') { if (!done[name]) { done[name] = { criteria: {} }; n++; } if (crit) { done[name].criteria[crit] = true; n++; } }
      else if (done[name]) { delete done[name]; n++; }
      // (from / until / through need a tree of advancements: only the named one is handled here)
    }
    if (op === 'grant') ctx.say(mode === 'everything' ? '已将所有进度授予 ' + who : '已将进度 ' + name + ' 授予 ' + who);
    else ctx.say(mode === 'everything' ? '已撤销 ' + who + ' 的所有进度' : '已撤销 ' + who + ' 的进度 ' + name);
    return n;
  });

  // ---- /attribute ----------------------------------------------------------------------------------------------------
  const ATTR_DEF = { 'generic.max_health': 20, 'generic.movement_speed': 0.1, 'generic.attack_damage': 1, 'generic.attack_speed': 4, 'generic.knockback_resistance': 0,
    'generic.scale': 1, 'generic.step_height': 0.6, 'generic.gravity': 0.08, 'generic.jump_strength': 0.42, 'generic.safe_fall_distance': 3, 'generic.fall_damage_multiplier': 1,
    'generic.reach_distance': 4.5, 'generic.follow_range': 32, 'generic.max_absorption': 0, 'generic.armor': 0, 'generic.armor_toughness': 0, 'generic.luck': 0, 'generic.burning_time': 1,
    'generic.explosion_knockback_resistance': 0, 'generic.movement_efficiency': 0, 'generic.oxygen_bonus': 0, 'generic.water_movement_efficiency': 0, 'generic.block_interaction_range': 4.5, 'generic.entity_interaction_range': 3 };
  const ATTR_ALIAS = { max_health: 'generic.max_health', movement_speed: 'generic.movement_speed', attack_damage: 'generic.attack_damage', scale: 'generic.scale', step_height: 'generic.step_height', gravity: 'generic.gravity', jump_strength: 'generic.jump_strength', knockback_resistance: 'generic.knockback_resistance', armor: 'generic.armor', luck: 'generic.luck' };
  const attrName = (w) => { const k = stripNs(w).toLowerCase(); return ATTR_ALIAS[k] || (ATTR_DEF[k] !== undefined ? k : null); };
  function attrOf(e, key) {
    const A = e.attrs || (e.attrs = {});
    if (!A[key]) A[key] = { base: undefined, modifiers: [] };
    return A[key];
  }
  function attrBase(e, key) {
    const A = attrOf(e, key);
    if (typeof A.base === 'number') return A.base;
    if (key === 'generic.max_health' && typeof e.maxHealth === 'number') return e.maxHealth;
    if (key === 'generic.step_height' && typeof e.stepHeight === 'number') return e.stepHeight;
    return ATTR_DEF[key] === undefined ? 0 : ATTR_DEF[key];
  }
  function attrValue(e, key) {
    const A = attrOf(e, key); let v = attrBase(e, key);
    for (const m of A.modifiers) { if (m.op === 'add_value') v += m.value; else if (m.op === 'add_multiplied_base') v += attrBase(e, key) * m.value; else if (m.op === 'add_multiplied_total') v *= 1 + m.value; }
    return v;
  }
  function attrApply(e, key) {
    try {
      const v = attrValue(e, key);
      if (key === 'generic.max_health' && typeof e.maxHealth === 'number') { e.maxHealth = Math.max(1, v); if (typeof e.health === 'number' && e.health > e.maxHealth) e.health = e.maxHealth; }
      else if (key === 'generic.step_height' && typeof e.stepHeight === 'number') e.stepHeight = Math.max(0, v);
      else if (key === 'generic.scale') e.scaleAttr = Math.max(0.01, v);
    } catch (x) { /* never break */ }
  }
  const OPS = ['add_value', 'add_multiplied_base', 'add_multiplied_total'];
  def('attribute', '/attribute <目标> <属性> get [倍率] | base get|set <值> | modifier add|remove|value get <ID> [值] [运算]', '读取或修改实体的属性', [
    { name: '目标', type: 'targets' }, { name: '属性', type: 'resource' },
    { name: '子命令', type: 'literal', choices: ['get', 'base', 'modifier'] }, { name: '参数', type: 'string', optional: true }, { name: '值', type: 'string', optional: true }, { name: '运算', type: 'literal', optional: true, choices: OPS },
  ], function (ctx, a) {
    const g = this, ts = needT(targets(ctx, req(a, 0)), a, 0), e = ts[0];
    const key = attrName(req(a, 1));
    if (!key) fail('未知的属性：' + stripNs(a[1]));
    const sub = req(a, 2);
    if (sub === 'get') {
      const v = attrValue(e, key) * (a[3] !== undefined ? numOf(a, 3, '倍率') : 1);
      ctx.say(nameOf(g, e) + ' 的 ' + key + ' 属性值为 ' + (+v.toFixed(6)), '#FFFFFF', true);
      return v;
    }
    if (sub === 'base') {
      const op = req(a, 3);
      if (op === 'get') { const v = attrBase(e, key) * (a[4] !== undefined ? numOf(a, 4, '倍率') : 1); ctx.say(nameOf(g, e) + ' 的 ' + key + ' 基础值为 ' + (+v.toFixed(6)), '#FFFFFF', true); return v; }
      if (op === 'set') { const v = numOf(a, 4, '值'); attrOf(e, key).base = v; attrApply(e, key); ctx.say('已将 ' + nameOf(g, e) + ' 的 ' + key + ' 基础值设为 ' + v); return v; }
      fail(Err.unknownAt('attribute', a, 3));
    }
    if (sub === 'modifier') {
      const op = req(a, 3), A = attrOf(e, key);
      if (op === 'add') {
        const id = stripNs(req(a, 4)), value = numOf(a, 5, '值'), o = a[6] !== undefined ? a[6] : 'add_value';
        if (!OPS.includes(o)) fail(Err.unknownAt('attribute', a, 6));
        if (A.modifiers.some((m) => m.id === id)) fail('已存在 ID 为 ' + id + ' 的修饰器');
        A.modifiers.push({ id, value, op: o }); attrApply(e, key);
        ctx.say('已为 ' + nameOf(g, e) + ' 的 ' + key + ' 添加修饰器 ' + id);
        return;
      }
      if (op === 'remove') {
        const id = stripNs(req(a, 4)), i = A.modifiers.findIndex((m) => m.id === id);
        if (i < 0) fail('未找到 ID 为 ' + id + ' 的修饰器');
        A.modifiers.splice(i, 1); attrApply(e, key);
        ctx.say('已移除 ' + nameOf(g, e) + ' 的 ' + key + ' 的修饰器 ' + id);
        return;
      }
      if (op === 'value') {
        const get = req(a, 4), id = stripNs(req(a, 5)), m = A.modifiers.find((x) => x.id === id);
        if (get !== 'get') fail(Err.unknownAt('attribute', a, 4));
        if (!m) fail('未找到 ID 为 ' + id + ' 的修饰器');
        ctx.say('修饰器 ' + id + ' 的值为 ' + m.value, '#FFFFFF', true);
        return m.value;
      }
      fail(Err.unknownAt('attribute', a, 3));
    }
    fail(Err.unknownAt('attribute', a, 2));
  });

  // ---- /data ---------------------------------------------------------------------------------------------------------
  const beAt = (g, x, y, z) => { const m = g.blockEntities; return m && typeof m.get === 'function' ? (m.get(x + ',' + y + ',' + z) || null) : null; };
  function entData(g, e) {
    const o = { Pos: [+e.pos[0].toFixed(3), +(e.pos[1] + vanillaY(g)).toFixed(3), +e.pos[2].toFixed(3)] };
    if (typeof e.health === 'number') o.Health = +e.health.toFixed(3);
    if (e.customName) o.CustomName = e.customName;
    if (e.tags && e.tags.size) o.Tags = [...e.tags];
    if (e.noAI) o.NoAI = true;
    if (e.inv) { o.SelectedItemSlot = e.inv.sel; o.Inventory = e.inv.slots.map((s) => (s ? { id: s.id, Count: s.count } : null)).filter(Boolean); }
    return o;
  }
  function entApply(e, o) {
    if (!o || typeof o !== 'object') return;
    if (o.CustomName !== undefined) e.customName = unq(String(o.CustomName));
    if (Array.isArray(o.Tags)) e.tags = new Set(o.Tags.map(String));
    if (o.NoAI !== undefined) e.noAI = !!o.NoAI;
    if (typeof o.Health === 'number') e.health = o.Health;
    if (o.NoGravity !== undefined) e.noGravity = !!o.NoGravity;
    if (o.Invulnerable !== undefined) e.invulnerable = !!o.Invulnerable;
  }
  def('data', '/data get|merge|modify|remove block <x y z> [路径]  |  /data get|merge|modify|remove entity <目标> [路径]', '读写方块实体和实体的数据标签', [
    { name: '操作', type: 'literal', choices: ['get', 'merge', 'modify', 'remove'] }, { name: '来源', type: 'literal', choices: ['block', 'entity'] },
    { name: '位置或目标', type: 'string' }, { name: '路径或标签', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this, op = req(a, 0);
    if (!['get', 'merge', 'modify', 'remove'].includes(op)) fail(Err.unknownAt('data', a, 0));
    const src = req(a, 1);
    let obj = null, label = '';
    if (src === 'block') {
      const p = blockPosOf(ctx, req(a, 2), req(a, 3), req(a, 4));
      obj = beAt(g, p[0], p[1], p[2]);
      label = '位于 ' + p[0] + ', ' + (p[1] + vanillaY(g)) + ', ' + p[2] + ' 的方块';
      if (!obj) fail('该位置没有方块实体');
    } else if (src === 'entity') {
      const e = needT(targets(ctx, req(a, 2)), a, 2)[0];
      obj = { __ent: e, __view: entData(g, e) };
      label = nameOf(g, e);
    } else if (src === 'storage') fail('此游戏没有命令存储（/data storage）');
    else fail(Err.unknownAt('data', a, 1));
    const data = src === 'entity' ? obj.__view : obj;
    const at = src === 'block' ? 5 : 3;
    if (op === 'get') {
      const path = a[at], v = path ? pathGet(data, path) : data;
      if (v === undefined) fail('未找到路径 ' + path);
      ctx.say(label + ' 的数据为：' + toSnbt(v), '#FFFFFF', true);
      return v;
    }
    if (op === 'merge') {
      const o = snbt(a.slice(at).join(' '));
      if (!o || typeof o !== 'object' || Array.isArray(o)) fail('无效的数据标签');
      Object.assign(data, o);
      if (src === 'entity') entApply(obj.__ent, o);
      ctx.say('已合并 ' + label + ' 的数据');
      return;
    }
    if (op === 'remove') {
      const path = req(a, at), parts = pathParts(path);
      if (parts.length !== 1 || !(parts[0] in data)) fail('未找到路径 ' + path);
      delete data[parts[0]];
      if (src === 'entity') entApply(obj.__ent, data);
      ctx.say('已移除 ' + label + ' 的 ' + path);
      return;
    }
    // modify
    const path = req(a, at), mode = req(a, at + 1);
    if (!['set', 'merge', 'append', 'insert', 'prepend'].includes(mode)) fail(Err.unknownAt('data', a, at + 1));
    const rest = a.slice(at + 2);
    let v;
    if (mode === 'set' || mode === 'merge') { if (rest[0] !== 'value') fail(Err.unknownAt('data', a, at + 2)); v = snbt(rest.slice(1).join(' ')); }
    else if (mode === 'insert' || mode === 'prepend') { if (rest[0] !== 'value') fail(Err.unknownAt('data', a, at + 2)); v = snbt(rest.slice(1).join(' ')); }
    else v = snbt(rest.join(' '));
    if (mode === 'set') pathSet(data, path, v);
    else if (mode === 'merge') { const cur = pathGet(data, path); if (cur && typeof cur === 'object' && !Array.isArray(cur) && v && typeof v === 'object') Object.assign(cur, v); else pathSet(data, path, v); }
    else {
      const cur = pathGet(data, path);
      const arr = Array.isArray(cur) ? cur : [];
      if (mode === 'append') arr.push(v);
      else if (mode === 'prepend') arr.unshift(v);
      else { const idx = rest[0] === 'value' ? arr.length : (parseInt(rest[0], 10) || 0); arr.splice(Math.max(0, Math.min(arr.length, idx)), 0, v); }
      pathSet(data, path, arr);
    }
    if (src === 'entity') entApply(obj.__ent, data);
    ctx.say('已修改 ' + label + ' 的 ' + path);
  });

  // ---- /execute ------------------------------------------------------------------------------------------------------
  def('execute', '/execute [as <目标>] [at <目标>] [positioned <x y z>] [if|unless block <x y z> <方块>] [if|unless entity <选择器>] run <命令>', '以指定身份、位置和条件执行命令（子集）', [
    { name: '子命令', type: 'literal', choices: ['as', 'at', 'positioned', 'if', 'unless', 'run'] }, { name: '参数', type: 'string', optional: true }, { name: '命令', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this;
    if (!a.length) fail(Err.incomplete('execute', a));
    const base = { g, pos: ctx.pos, rot: ctx.rot || [0, 0], entity: ctx.entity || null, src: ctx.src, name: ctx.name };
    let states = [{ pos: [...ctx.pos], rot: [...(ctx.rot || [0, 0])], entity: ctx.entity || g.player || null }];
    let i = 0, ran = false;
    for (; i < a.length; i++) {
      const w = a[i];
      if (w === 'run') { ran = true; break; }
      if (w === 'as') {
        const ts = needT(targets(base, req(a, i + 1)), a, i + 1);
        states = states.flatMap((s) => ts.map((e) => ({ ...s, entity: e })));
        i += 1; continue;
      }
      if (w === 'at') {
        const ts = needT(targets(base, req(a, i + 1)), a, i + 1);
        states = states.flatMap((s) => ts.map((e) => ({ ...s, pos: [...(e.pos || s.pos)], rot: [e.yaw || 0, e.pitch || 0] })));
        i += 1; continue;
      }
      if (w === 'positioned') {
        const x = a[i + 1], y = a[i + 2], z = a[i + 3];
        if (x === undefined || y === undefined || z === undefined) fail(Err.incomplete('execute', a.slice(0, i + 1)));
        states = states.map((s) => ({ ...s, pos: posOf({ ...base, pos: s.pos, rot: s.rot, entity: s.entity }, x, y, z, true) }));
        i += 3; continue;
      }
      if (w === 'if' || w === 'unless') {
        const neg = w === 'unless', what = req(a, i + 1);
        if (what === 'block') {
          const x = a[i + 2], y = a[i + 3], z = a[i + 4], bl = a[i + 5];
          if (x === undefined || y === undefined || z === undefined || bl === undefined) fail(Err.incomplete('execute', a.slice(0, i + 2)));
          const want = blockOf(bl);
          states = states.filter((s) => {
            const p = posOf({ ...base, pos: s.pos, rot: s.rot, entity: s.entity }, x, y, z, false).map(Math.floor);
            const id = g.world && typeof g.world.getBlock === 'function' ? g.world.getBlock(p[0], p[1], p[2]) : 0;
            return neg ? id !== want[0] : id === want[0];
          });
          i += 5; continue;
        }
        if (what === 'entity') {
          const sel = req(a, i + 2), found = targets(base, sel).length > 0;
          if (!(neg ? !found : found)) states = [];
          i += 2; continue;
        }
        fail(Err.unknownAt('execute', a, i + 1));
      }
      // in / rotated / facing / align / anchored / store / on / summon / if data|biome|items|predicate|blocks ...
      fail(Err.unknownAt('execute', a, i));
    }
    if (!ran) fail(Err.incomplete('execute', a));
    const line = a.slice(i + 1).join(' ');
    if (!line.trim()) fail(Err.incomplete('execute', a));
    if (!states.length) return 0; // the condition matched nothing: vanilla says nothing
    guard();
    try {
      for (const s of states) {
        const src = { pos: [...s.pos], rot: [...s.rot], entity: s.entity, name: ctx.name || '@',
          say: (m, always) => ctx.say(m, '#AAAAAA', always),
          fail: (m) => { throw new (ctor())(String(m)); } };
        const r = exec(g, line, src);
        if (!r.ok) fail(r.error || '未知或不完整的命令，错误见下\n' + ptrEnd(line.split(/\s+/)[0] || '', []));
      }
    } finally { unguard(); }
    return states.length;
  });

  // ---- /function -----------------------------------------------------------------------------------------------------
  def('function', '/function <函数>', '运行数据包函数（worldMeta.functions 里的命令列表）', [{ name: '函数', type: 'resource' }], function (ctx, a) {
    const n = runFunction(this, req(a, 0));
    ctx.say('已运行函数 ' + stripNs(a[0]) + '（' + n + ' 条命令）');
    return n;
  });

  // ---- /scoreboard ---------------------------------------------------------------------------------------------------
  def('scoreboard', '/scoreboard objectives add|remove|list|setdisplay …  |  /scoreboard players set|get|add|remove|list|reset|enable …', '计分板：计分项和分数', [
    { name: 'objectives|players', type: 'literal', choices: ['objectives', 'players'] }, { name: '操作', type: 'literal' }, { name: '参数', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this, S = sc(g), sub = req(a, 0);
    if (sub === 'objectives') {
      const op = req(a, 1);
      if (op === 'add') {
        const name = req(a, 2), crit = a[3] !== undefined ? stripNs(a[3]) : 'dummy', disp = a.slice(4).join(' ');
        if (!OBJ_NAME.test(name)) fail(Err.type('scoreboard', a, 2, '有效的计分项名称', name));
        if (S.objectives[name]) fail('已存在名为 ' + name + ' 的计分项');
        S.objectives[name] = { criteria: crit, display: disp || null };
        ctx.say('已添加新的计分项 ' + name);
        return;
      }
      if (op === 'remove') {
        const name = req(a, 2);
        if (!S.objectives[name]) fail('未知的计分项：' + name);
        delete S.objectives[name]; delete S.values[name];
        for (const k of Object.keys(S.display)) if (S.display[k] === name) delete S.display[k];
        ctx.say('已移除计分项 ' + name);
        return;
      }
      if (op === 'list') {
        const names = Object.keys(S.objectives);
        ctx.say(names.length ? '共有 ' + names.length + ' 个计分项：' + names.join(', ') : '没有计分项', '#FFFFFF', true);
        return names;
      }
      if (op === 'setdisplay') {
        const slot = req(a, 2), obj = a[3];
        if (obj !== undefined) { if (!S.objectives[obj]) fail('未知的计分项：' + obj); S.display[slot] = obj; }
        else delete S.display[slot];
        ctx.say('已将显示位置 ' + slot + ' 设为 ' + (obj === undefined ? '无' : obj));
        return;
      }
      fail(Err.unknownAt('scoreboard', a, 1));
    }
    if (sub === 'players') {
      const op = req(a, 1);
      if (op === 'list') {
        const arg = a[2];
        if (arg !== undefined && S.objectives[arg]) {
          const holders = Object.keys(S.values[arg] || {});
          ctx.say(holders.length ? '计分项 ' + arg + ' 有 ' + holders.length + ' 个持有者：' + holders.join(', ') : '计分项 ' + arg + ' 没有分数', '#FFFFFF', true);
          return holders;
        }
        const holders = arg !== undefined ? [nameOf(g, needT(targets(ctx, arg), a, 2)[0])] : Object.keys(S.values).flatMap((o) => Object.keys(S.values[o]));
        ctx.say(holders.length ? '共有 ' + holders.length + ' 个分数持有者：' + [...new Set(holders)].join(', ') : '没有分数', '#FFFFFF', true);
        return holders;
      }
      if (!['set', 'get', 'add', 'remove', 'reset', 'enable'].includes(op)) fail(Err.unknownAt('scoreboard', a, 1));
      const ts = needT(targets(ctx, req(a, 2)), a, 2);
      const obj = req(a, 3);
      if (!S.objectives[obj]) fail('未知的计分项：' + obj);
      if (!S.values[obj]) S.values[obj] = {};
      const V = S.values[obj];
      if (op === 'enable') { for (const e of ts) nameOf(g, e); ctx.say('已启用 ' + ts.length + ' 个实体的触发器 ' + obj); return; }
      if (op === 'reset') {
        let n = 0;
        for (const e of ts) { const h = nameOf(g, e); if (a[4] !== undefined) { if (h in V) { delete V[h]; n++; } } else { for (const o of Object.keys(S.values)) if (nameOf(g, e) in S.values[o]) { delete S.values[o][nameOf(g, e)]; n++; } } }
        ctx.say('已重置 ' + n + ' 个分数');
        return n;
      }
      if (op === 'get') {
        const h = nameOf(g, ts[0]);
        if (!(h in V)) fail(h + ' 没有 ' + obj + ' 的分数');
        ctx.say(h + ' 的 ' + obj + ' 分数为 ' + V[h], '#FFFFFF', true);
        return V[h];
      }
      const n = intOf(a, 4, '分数', op === 'set' ? -2147483648 : 1, op === 'set' ? 2147483647 : 2147483647);
      for (const e of ts) {
        const h = nameOf(g, e), cur = V[h] || 0;
        V[h] = op === 'set' ? n : op === 'add' ? cur + n : Math.max(-2147483648, cur - n);
      }
      const who = ts.length === 1 ? nameOf(g, ts[0]) : ts.length + ' 个实体';
      ctx.say(op === 'set' ? '已将 ' + who + ' 的 ' + obj + ' 分数设为 ' + n : op === 'add' ? '已为 ' + who + ' 的 ' + obj + ' 分数增加 ' + n : '已从 ' + who + ' 的 ' + obj + ' 分数减去 ' + n);
      return;
    }
    fail(Err.unknownAt('scoreboard', a, 0));
  });

  // ---- /team ---------------------------------------------------------------------------------------------------------
  const TEAM_OPTS = ['displayName', 'color', 'friendlyFire', 'seeFriendlyInvisibles', 'nametagVisibility', 'deathMessageVisibility', 'collisionRule', 'prefix', 'suffix'];
  def('team', '/team add|remove|list|join|leave|modify …', '队伍：创建、删除、加入、离开和选项', [
    { name: '操作', type: 'literal', choices: ['add', 'remove', 'list', 'join', 'leave', 'modify'] }, { name: '队伍', type: 'string', optional: true }, { name: '成员或选项', type: 'string', optional: true }, { name: '值', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this, T = teams(g), op = req(a, 0);
    if (op === 'add') {
      const name = req(a, 1);
      if (!OBJ_NAME.test(name)) fail(Err.type('team', a, 1, '有效的队伍名称', name));
      if (T[name]) fail('已存在名为 ' + name + ' 的队伍');
      T[name] = { display: a.slice(2).join(' ') || name, options: {}, members: [] };
      ctx.say('已创建队伍 ' + name);
      return;
    }
    if (op === 'list') {
      const name = a[1];
      if (name !== undefined) {
        if (!T[name]) fail('未知的队伍：' + name);
        const m = T[name].members;
        ctx.say(m.length ? '队伍 ' + name + ' 有 ' + m.length + ' 名成员：' + m.join(', ') : '队伍 ' + name + ' 没有成员', '#FFFFFF', true);
        return m;
      }
      const names = Object.keys(T);
      ctx.say(names.length ? '共有 ' + names.length + ' 支队伍：' + names.join(', ') : '没有队伍', '#FFFFFF', true);
      return names;
    }
    if (op === 'leave') {
      const ts = needT(targets(ctx, req(a, 1)), a, 1);
      let n = 0;
      for (const e of ts) { const h = nameOf(g, e); for (const k of Object.keys(T)) { const i = T[k].members.indexOf(h); if (i >= 0) { T[k].members.splice(i, 1); n++; } } }
      ctx.say('已让 ' + (ts.length === 1 ? nameOf(g, ts[0]) : ts.length + ' 个实体') + ' 离开队伍');
      return n;
    }
    const name = req(a, 1);
    if (!T[name]) fail('未知的队伍：' + name);
    if (op === 'remove') {
      delete T[name];
      ctx.say('已移除队伍 ' + name);
      return;
    }
    if (op === 'join') {
      const ts = a[2] !== undefined ? needT(targets(ctx, a[2]), a, 2) : [g.player];
      for (const e of ts) {
        const h = nameOf(g, e);
        for (const k of Object.keys(T)) { const i = T[k].members.indexOf(h); if (i >= 0) T[k].members.splice(i, 1); }
        if (!T[name].members.includes(h)) T[name].members.push(h);
      }
      ctx.say('已将 ' + (ts.length === 1 ? nameOf(g, ts[0]) : ts.length + ' 个实体') + ' 加入队伍 ' + name);
      return;
    }
    if (op === 'modify') {
      const opt = req(a, 2);
      if (!TEAM_OPTS.includes(opt)) fail(Err.unknownAt('team', a, 2));
      const v = a.slice(3).join(' ');
      if (opt === 'displayName') T[name].display = v;
      else if (['friendlyFire', 'seeFriendlyInvisibles'].includes(opt)) { if (v !== 'true' && v !== 'false') fail(Err.type('team', a, 3, 'true 或 false', v)); T[name].options[opt] = v === 'true'; }
      else T[name].options[opt] = v;
      ctx.say('已修改队伍 ' + name + ' 的 ' + opt);
      return;
    }
    fail(Err.unknownAt('team', a, 0));
  });

  // ---- /trigger ------------------------------------------------------------------------------------------------------
  def('trigger', '/trigger <计分项> [add|set <值>]', '修改触发型计分项的分数', [
    { name: '计分项', type: 'string' }, { name: '操作', type: 'literal', optional: true, choices: ['add', 'set'] }, { name: '值', type: 'int', optional: true },
  ], function (ctx, a) {
    const g = this, S = sc(g), obj = req(a, 0);
    if (!S.objectives[obj]) fail('未知的计分项：' + obj);
    if (!S.values[obj]) S.values[obj] = {};
    const h = g.playerName || '玩家', cur = S.values[obj][h] || 0;
    const op = a[1] || 'add';
    if (op !== 'add' && op !== 'set') fail(Err.unknownAt('trigger', a, 1));
    const n = a[2] !== undefined ? intOf(a, 2, '值', -2147483648, 2147483647) : 1;
    S.values[obj][h] = op === 'add' ? cur + n : n;
    ctx.say('已将 ' + obj + ' 触发器的值' + (op === 'add' ? '增加 ' + n + '（现为 ' + S.values[obj][h] + '）' : '设为 ' + n));
    return S.values[obj][h];
  });

  // ---- /spectate -----------------------------------------------------------------------------------------------------
  def('spectate', '/spectate <目标> [<玩家>]', '旁观一个实体', [{ name: '目标', type: 'targets' }, { name: '玩家', type: 'targets', optional: true }], function (ctx, a) {
    const g = this, t = needT(targets(ctx, req(a, 0)), a, 0)[0];
    const who = a[1] !== undefined ? needP(targets(ctx, a[1]), a, 1)[0] : g.player;
    if (t === who || !t.pos) fail('无法旁观该实体');
    if (g.mode !== 'spectator' && who === g.player) fail('只有旁观模式才能旁观实体');
    g.cmdSpectate = t;
  });

  // ---- /spreadplayers -----------------------------------------------------------------------------------------------
  def('spreadplayers', '/spreadplayers <x> <z> <散布距离> <最大范围> [respectTeams] <目标>', '把实体随机分散到一片区域里', [
    { name: 'x', type: 'double' }, { name: 'z', type: 'double' }, { name: '散布距离', type: 'float', min: 0 }, { name: '最大范围', type: 'float', min: 1 }, { name: 'respectTeams', type: 'literal', optional: true }, { name: '目标', type: 'targets' },
  ], function (ctx, a) {
    const g = this, cx = numOf(a, 0, 'x'), cz = numOf(a, 1, 'z');
    const spread = numOf(a, 2, '散布距离'), range = numOf(a, 3, '最大范围');
    if (spread < 0) fail(Err.range('spreadplayers', a, 2, '散布距离', spread, 0, Infinity));
    if (range < 1) fail(Err.range('spreadplayers', a, 3, '最大范围', range, 1, Infinity));
    if (range < spread) fail('最大范围必须不小于散布距离');
    const at = a[4] === 'respectTeams' ? 5 : 4;
    const ts = needT(targets(ctx, req(a, at)), a, at);
    const placed = [];
    for (const e of ts) {
      let best = null;
      for (let k = 0; k < 16; k++) {
        const ang = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * range;
        const x = cx + Math.cos(ang) * r, z = cz + Math.sin(ang) * r;
        if (placed.every((p) => Math.hypot(p[0] - x, p[1] - z) >= spread)) { best = [x, z]; break; }
        if (!best) best = [x, z];
      }
      placed.push(best);
      let y = e.pos[1];
      try { if (g.world && typeof g.world.surfaceY === 'function') y = g.world.surfaceY(Math.floor(best[0]), Math.floor(best[1])) + 1; } catch (x2) { /* keep */ }
      e.pos = [best[0], y, best[1]]; if (e.prev) e.prev = [...e.pos]; if (e.vel) e.vel = [0, 0, 0]; e.fallDist = 0;
    }
    ctx.say('已将 ' + (ts.length === 1 ? nameOf(g, ts[0]) : ts.length + ' 个实体') + ' 分散至 (' + cx + ', ' + cz + ') 周围');
    return ts.length;
  });

  // ---- /worldborder ---------------------------------------------------------------------------------------------------
  def('worldborder', '/worldborder center <x> <z> | set|add <距离> [时间] | get | damage amount|buffer <值> | warning time|distance <值>', '世界边界', [
    { name: '操作', type: 'literal', choices: ['center', 'set', 'add', 'get', 'damage', 'warning'] }, { name: '参数', type: 'string', optional: true }, { name: '值', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this, B = wb(g), op = req(a, 0);
    if (op === 'center') {
      const x = numOf(a, 1, 'x'), z = numOf(a, 2, 'z');
      B.center = [x, z];
      ctx.say('已将世界边界中心设为 ' + x + ', ' + z);
      return;
    }
    if (op === 'get') { ctx.say('世界边界目前为 ' + B.size + ' 格宽', '#FFFFFF', true); return B.size; }
    if (op === 'set' || op === 'add') {
      const d = numOf(a, 1, '距离'), t = a[2] !== undefined ? timeOf(a, 2) : 0;
      if (d < 1 || d > 59999968) fail(Err.range('worldborder', a, 1, '距离', d, 1, 59999968));
      const now = op === 'set' ? d : B.size + d;
      if (now < 1 || now > 59999968) fail(Err.range('worldborder', a, 1, '距离', now, 1, 59999968));
      B.size = now; B.target = now; B.ticks = t;
      ctx.say('已将世界边界大小设为 ' + now + ' 格宽');
      return now;
    }
    if (op === 'damage' || op === 'warning') {
      const what = req(a, 1), v = numOf(a, 2, '值');
      const key = op === 'damage' ? (what === 'amount' ? 'damagePerBlock' : what === 'buffer' ? 'damageBuffer' : null) : (what === 'time' ? 'warningTime' : what === 'distance' ? 'warningBlocks' : null);
      if (!key) fail(Err.unknownAt('worldborder', a, 1));
      if (v < 0) fail(Err.range('worldborder', a, 2, '值', v, 0, Infinity));
      B[key] = v;
      ctx.say('已将世界边界的 ' + op + ' ' + what + ' 设为 ' + v);
      return v;
    }
    fail(Err.unknownAt('worldborder', a, 0));
  });

  // ---- /item ---------------------------------------------------------------------------------------------------------
  function slotIndex(e, slot) {
    const s = String(slot || '');
    const m = /^(hotbar|inventory|container)\.(\d+)$/.exec(s);
    if (m) { const n = parseInt(m[2], 10); if (m[1] === 'hotbar') return n <= 8 ? n : -1; if (m[1] === 'inventory') return n <= 26 ? 9 + n : -1; return -1; }
    if (s === 'weapon.mainhand') return e.inv && typeof e.inv.sel === 'number' ? e.inv.sel : 0;
    if (s === 'weapon.offhand') return 40;
    const am = /^armor\.(head|chest|legs|feet)$/.exec(s);
    if (am) return 36 + ['head', 'chest', 'legs', 'feet'].indexOf(am[1]);
    return -1;
  }
  def('item', '/item replace entity <目标> <栏位> with <物品> [数量]  |  /item replace block <x y z> <栏位> with <物品> [数量]  |  /item modify …', '替换栏位里的物品', [
    { name: 'replace|modify', type: 'literal', choices: ['replace', 'modify'] }, { name: 'entity|block', type: 'literal', choices: ['entity', 'block'] },
    { name: '目标或位置', type: 'string' }, { name: '栏位', type: 'string' }, { name: 'with', type: 'literal', optional: true }, { name: '物品', type: 'item', optional: true }, { name: '数量', type: 'int', optional: true },
  ], function (ctx, a) {
    const g = this, op = req(a, 0);
    if (op !== 'replace' && op !== 'modify') fail(Err.unknownAt('item', a, 0));
    const src = req(a, 1);
    if (src !== 'entity' && src !== 'block') fail(Err.unknownAt('item', a, 1));
    let e = null, be = null;
    if (src === 'entity') { e = needP(targets(ctx, req(a, 2)), a, 2)[0]; if (!e.inv) fail('该实体没有物品栏'); }
    else { const p = blockPosOf(ctx, req(a, 2), req(a, 3), req(a, 4)); be = beAt(g, p[0], p[1], p[2]); if (!be || !Array.isArray(be.items)) fail('该方块没有物品栏'); }
    const slotAt = src === 'entity' ? 3 : 5;
    const slot = req(a, slotAt);
    if (op === 'modify') fail('未知的物品修饰器：' + unq(a[slotAt + 1] || ''));
    if (a[slotAt + 1] !== 'with') fail(Err.unknownAt('item', a, slotAt + 1));
    const st = itemOf(req(a, slotAt + 2));
    const ms = (() => { const f = ref('maxStack'); try { return typeof f === 'function' ? f(st.id) : 64; } catch (x) { return 64; } })();
    const n = a[slotAt + 3] !== undefined ? intOf(a, slotAt + 3, '数量', 1, Math.max(1, ms)) : 1;
    const stack = { ...st, count: n, dmg: st.dmg || 0 };
    if (src === 'entity') {
      const i = slotIndex(e, slot);
      if (i < 0 || !e.inv.slots || i >= e.inv.slots.length) fail('无效的栏位：' + slot);
      e.inv.slots[i] = stack;
      ctx.say('已替换 ' + nameOf(g, e) + ' 的 ' + slot + ' 栏位');
      return;
    }
    const m = /^(?:container\.)?(\d+)$/.exec(slot);
    if (!m) fail('无效的栏位：' + slot);
    be.items[parseInt(m[1], 10)] = stack;
    ctx.say('已替换方块的 ' + slot + ' 栏位');
  });

  // ---- /place --------------------------------------------------------------------------------------------------------
  def('place', '/place feature|structure|template <名称> [<x> <y> <z>]', '在指定位置放置地物、结构或模板', [
    { name: '类型', type: 'literal', choices: ['feature', 'structure', 'template'] }, { name: '名称', type: 'resource' }, { name: 'x', type: 'vec3', optional: true },
  ], function (ctx, a) {
    const g = this, kind = req(a, 0);
    if (!['feature', 'structure', 'template'].includes(kind)) fail(Err.unknownAt('place', a, 0));
    const name = stripNs(req(a, 1));
    const p = a[2] !== undefined ? posOf(ctx, a[2], a[3], a[4], true) : [...ctx.pos];
    const at = [Math.floor(p[0]), Math.floor(p[1]), Math.floor(p[2])];
    if (kind === 'structure') {
      const S = ref('CMD_STRUCTS');
      if (Array.isArray(S) && !S.includes(name)) fail('未知的结构：' + name);
    } else if (kind === 'feature') {
      const F = ref('FEATURE_NAMES') || ref('FEATURES');
      if (F && typeof F === 'object' && !Array.isArray(F) && !(name in F) && !Object.keys(F).includes(name)) fail('未知的特征：' + name);
    } else {
      const T = store(g, 'templates');
      if (!(name in T)) fail('未知的模板：' + name);
    }
    const hooks = [g.placeStructure, g.placeFeature, g.placeTemplate, g.structGen];
    for (const h of hooks) {
      if (typeof h !== 'function') continue;
      try { h.call(g, name, at[0], at[1], at[2]); ctx.say('已在 ' + at[0] + ', ' + (at[1] + vanillaY(g)) + ', ' + at[2] + ' 放置 ' + name); return; } catch (x) { /* try the next */ }
    }
    fail('无法放置' + (kind === 'structure' ? '结构' : kind === 'feature' ? '特征' : '模板') + '：' + name);
  });

  // ---- /loot ---------------------------------------------------------------------------------------------------------
  def('loot', '/loot give <目标> mine <x y z> [工具]  |  /loot spawn|insert|replace …', '生成战利品（最小集：give … mine）', [
    { name: '模式', type: 'literal', choices: ['give', 'spawn', 'insert', 'replace'] }, { name: '参数', type: 'string' }, { name: '来源', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this, mode = req(a, 0);
    if (!['give', 'spawn', 'insert', 'replace'].includes(mode)) fail(Err.unknownAt('loot', a, 0));
    let at = 1, ts = null;
    if (mode === 'give') { ts = needP(targets(ctx, req(a, 1)), a, 1); at = 2; }
    else if (mode === 'spawn' || mode === 'insert') { at = 4; }
    else fail(Err.unknownAt('loot', a, 0));
    const src = req(a, at);
    if (src !== 'mine') fail(Err.unknownAt('loot', a, at));
    const p = blockPosOf(ctx, req(a, at + 1), req(a, at + 2), req(a, at + 3));
    if (!g.world || typeof g.world.getBlock !== 'function') fail('该位置尚未加载');
    const id = g.world.getBlock(p[0], p[1], p[2]), meta = typeof g.world.getMeta === 'function' ? g.world.getMeta(p[0], p[1], p[2]) : 0;
    if (!id) fail('该位置没有方块');
    if (typeof g.dropBlockLoot === 'function') g.dropBlockLoot(p[0], p[1], p[2], id, meta, null);
    ctx.say('已在 ' + p[0] + ', ' + (p[1] + vanillaY(g)) + ', ' + p[2] + ' 生成战利品');
    if (ts) return ts.length;
  });

  // ---- /recipe -------------------------------------------------------------------------------------------------------
  def('recipe', '/recipe give|take <目标> <配方|*>', '给予或移除配方', [
    { name: '操作', type: 'literal', choices: ['give', 'take'] }, { name: '目标', type: 'targets' }, { name: '配方', type: 'resource' },
  ], function (ctx, a) {
    const g = this, op = req(a, 0);
    if (op !== 'give' && op !== 'take') fail(Err.unknownAt('recipe', a, 0));
    const ts = needP(targets(ctx, req(a, 1)), a, 1), name = stripNs(req(a, 2));
    const R = ref('RECIPES') || ref('RECIPE_DATA');
    if (name !== '*' && R && typeof R === 'object' && !Array.isArray(R) && !(name in R)) fail('未知的配方：' + name);
    let n = 0;
    for (const e of ts) {
      const set = e.recipes || (e.recipes = new Set());
      if (op === 'give') { if (name === '*') n++; else if (!set.has(name)) { set.add(name); n++; } }
      else { if (name === '*') { n += set.size; set.clear(); } else if (set.delete(name)) n++; }
    }
    const who = ts.length === 1 ? nameOf(g, ts[0]) : ts.length + ' 个玩家';
    ctx.say(op === 'give' ? '已给予 ' + who + ' 配方 ' + name : '已移除 ' + who + ' 的配方 ' + name);
    return n;
  });

  // ---- /schedule -----------------------------------------------------------------------------------------------------
  def('schedule', '/schedule function <函数> <时间> [append|replace]  |  /schedule clear <函数>', '安排一个函数稍后运行', [
    { name: 'function|clear', type: 'literal', choices: ['function', 'clear'] }, { name: '函数', type: 'resource' }, { name: '时间', type: 'time', optional: true }, { name: '模式', type: 'literal', optional: true, choices: ['append', 'replace'] },
  ], function (ctx, a) {
    const g = this, S = store(g, 'schedule'), op = req(a, 0);
    const name = stripNs(req(a, 1));
    if (op === 'clear') {
      if (!S[name]) fail('未安排函数 ' + name);
      delete S[name];
      ctx.say('已清除函数 ' + name + ' 的计划');
      return;
    }
    if (op !== 'function') fail(Err.unknownAt('schedule', a, 0));
    const t = timeOf(a, 2);
    if (S[name] && a[3] !== 'append' && a[3] !== 'replace' && false) { /* vanilla replaces by default */ }
    S[name] = { at: (g.tickCount || 0) + t, ticks: t };
    ctx.say('已将函数 ' + name + ' 安排在 ' + t + ' 刻后执行');
  });

  // ---- /debug --------------------------------------------------------------------------------------------------------
  def('debug', '/debug start|stop|function <函数>', '性能分析（最小集）', [{ name: '操作', type: 'literal', choices: ['start', 'stop', 'function'] }, { name: '函数', type: 'string', optional: true }], function (ctx, a) {
    const g = this, D = store(g, 'debug'), op = req(a, 0);
    if (op === 'start') { D.on = true; D.start = g.tickCount || 0; ctx.say('已开始性能分析'); return; }
    if (op === 'stop') { if (!D.on) fail('尚未开始性能分析'); D.on = false; ctx.say('已停止性能分析'); return; }
    if (op === 'function') { const n = runFunction(g, req(a, 1)); ctx.say('已运行函数 ' + stripNs(a[1]) + '（' + n + ' 条命令）'); return n; }
    fail(Err.unknownAt('debug', a, 0));
  });

  // ---- /return -------------------------------------------------------------------------------------------------------
  def('return', '/return <值>  |  /return run <命令>', '结束当前函数并返回值', [{ name: '值', type: 'int' }, { name: 'run', type: 'literal', optional: true }], function (ctx, a) {
    const g = this;
    if (a[0] === 'run') {
      const line = a.slice(1).join(' ');
      if (!line.trim()) fail(Err.incomplete('return', a));
      const r = exec(g, line);
      g.cmdReturn = r.ok ? 1 : 0;
      if (!r.ok) fail(r.error || Err.unknown(line.split(/\s+/)[0] || ''));
      return g.cmdReturn;
    }
    g.cmdReturn = intOf(a, 0, '值');
    return g.cmdReturn;
  });

  // ---- /tick ---------------------------------------------------------------------------------------------------------
  def('tick', '/tick query | rate <速率> | freeze | unfreeze | step [<时间>|stop] | sprint [<时间>|stop]', '查询或控制刻速与冻结', [
    { name: '操作', type: 'literal', choices: ['query', 'rate', 'freeze', 'unfreeze', 'step', 'sprint'] }, { name: '参数', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this, T = tickState(g), op = req(a, 0);
    if (op === 'query') { ctx.say('当前刻速为 ' + T.rate + '.0', '#FFFFFF', true); return T.rate; }
    if (op === 'rate') { const r = numOf(a, 1, '速率'); if (r < 1 || r > 10000) fail(Err.range('tick', a, 1, '速率', r, 1, 10000)); T.rate = r; ctx.say('已将刻速设为 ' + r + '.0'); return r; }
    if (op === 'freeze') { T.frozen = true; ctx.say('已冻结游戏'); return; }
    if (op === 'unfreeze') { T.frozen = false; T.stepLeft = 0; ctx.say('已解除冻结'); return; }
    if (op === 'step') {
      if (a[1] === 'stop') { T.stepLeft = 0; ctx.say('已停止单步'); return; }
      const t = a[1] !== undefined ? timeOf(a, 1) : 1;
      T.stepLeft = Math.max(1, t); T.frozen = true;
      ctx.say('已单步执行 ' + t + ' 刻');
      return;
    }
    if (op === 'sprint') {
      if (a[1] === 'stop') { T.sprintLeft = 0; ctx.say('已停止冲刺'); return; }
      const t = a[1] !== undefined ? timeOf(a, 1) : 60;
      T.sprintLeft = Math.max(1, t);
      ctx.say('已冲刺 ' + t + ' 刻');
      return;
    }
    fail(Err.unknownAt('tick', a, 0));
  });

  // ---- /bossbar ------------------------------------------------------------------------------------------------------
  const BB_SET = ['name', 'color', 'style', 'value', 'max', 'players', 'visible'], BB_GET = ['max', 'players', 'value', 'visible'];
  def('bossbar', '/bossbar add <ID> <名称> | remove <ID> | list | set <ID> <选项> <值> | get <ID> <选项>', 'Boss 条（最小集：数据保存，不渲染）', [
    { name: '操作', type: 'literal', choices: ['add', 'remove', 'list', 'set', 'get'] }, { name: 'ID', type: 'string', optional: true }, { name: '选项或名称', type: 'string', optional: true }, { name: '值', type: 'string', optional: true },
  ], function (ctx, a) {
    const g = this, B = bossbars(g), op = req(a, 0);
    if (op === 'list') { const ids = Object.keys(B); ctx.say(ids.length ? '共有 ' + ids.length + ' 个 Boss 条：' + ids.join(', ') : '没有 Boss 条', '#FFFFFF', true); return ids; }
    const id = stripNs(req(a, 1));
    if (op === 'add') {
      if (B[id]) fail('已存在 ID 为 ' + id + ' 的 Boss 条');
      B[id] = { name: unq(a.slice(2).join(' ')) || id, color: 'white', style: 'progress', value: 0, max: 100, visible: true, players: [] };
      ctx.say('已创建 Boss 条 ' + id);
      return;
    }
    if (op === 'remove') { if (!B[id]) fail('未知的 Boss 条：' + id); delete B[id]; ctx.say('已移除 Boss 条 ' + id); return; }
    if (!B[id]) fail('未知的 Boss 条：' + id);
    const opt = req(a, 2);
    if (op === 'set') {
      if (!BB_SET.includes(opt)) fail(Err.unknownAt('bossbar', a, 2));
      const v = a.slice(3).join(' ');
      if (opt === 'name') B[id].name = v;
      else if (opt === 'visible') { if (v !== 'true' && v !== 'false') fail(Err.type('bossbar', a, 3, 'true 或 false', v)); B[id].visible = v === 'true'; }
      else if (opt === 'value' || opt === 'max') B[id][opt] = intOf(a, 3, opt === 'max' ? '最大值' : '值', opt === 'max' ? 1 : 0);
      else if (opt === 'players') B[id].players = a.slice(3);
      else B[id][opt] = v;
      ctx.say('已更改 Boss 条 ' + id + ' 的 ' + opt);
      return;
    }
    if (op === 'get') {
      if (!BB_GET.includes(opt)) fail(Err.unknownAt('bossbar', a, 2));
      const v = opt === 'players' ? B[id].players.length : B[id][opt];
      ctx.say('Boss 条 ' + id + ' 的 ' + opt + ' 为 ' + v, '#FFFFFF', true);
      return v;
    }
    fail(Err.unknownAt('bossbar', a, 0));
  });

  // ---- /datapack：本复刻版没有数据包 --------------------------------------------------------------------------------
  def('datapack', '/datapack list [available|enabled] | enable <名称> | disable <名称>', '管理数据包（本游戏没有数据包）', [{ name: '操作', type: 'literal', choices: ['list', 'enable', 'disable'] }, { name: '名称', type: 'string', optional: true }], function (ctx, a) {
    const op = String(req(a, 0)).toLowerCase();
    if (op === 'list') {
      const w = a[1] ? String(a[1]).toLowerCase() : '';
      if (w && w !== 'available' && w !== 'enabled') fail(Err.unknownAt('datapack', a, 1));
      ctx.say('共有 0 个已启用的数据包：vanilla', '#FFFFFF', true);
      return;
    }
    if (op === 'enable' || op === 'disable') fail('找不到数据包 ' + stripNs(unq(req(a, 1))));
    fail(Err.unknownAt('datapack', a, 0));
  });

  // ---- /setidletimeout and /clearspawnpoint ---------------------------------------------------------------------------
  def('setidletimeout', '/setidletimeout <分钟>', '设置玩家空闲被踢出的时间', [{ name: '分钟', type: 'int', min: 0 }], function (ctx, a) {
    const m = intOf(a, 0, '分钟', 0);
    store(this, 'idle').minutes = m;
    ctx.say('已将空闲超时设为 ' + m + ' 分钟');
    return m;
  });
  def('clearspawnpoint', '/clearspawnpoint [<目标>]', '清除重生点', [{ name: '目标', type: 'targets', optional: true }], function (ctx, a) {
    const g = this, ts = a[0] !== undefined ? needP(targets(ctx, a[0]), a, 0) : [g.player];
    for (const e of ts) { e.spawn = null; e.bedSpawn = false; e.spawnDim = null; }
    ctx.say('已清除 ' + (ts.length === 1 ? nameOf(g, ts[0]) : ts.length + ' 个玩家') + ' 的重生点');
  });

  // ---- the server-only ones: a vanilla style message, never a crash -----------------------------------------------
  for (const name of ['whitelist', 'ban', 'ban-ip', 'banlist', 'pardon', 'pardon-ip', 'op', 'deop', 'kick', 'save-all', 'save-off', 'save-on', 'stop', 'reload', 'perf', 'publish', 'forceload', 'jfr']) {
    def(name, '/' + name + ' …', '仅服务器可用的命令（单人游戏给出提示）', [{ name: '参数', type: 'string', optional: true }], function () { fail(Err.serverOnly(name)); });
  }

  // ---- existing commands, for the catalogue --------------------------------------------------------------------------
  const EXISTING = [
    ['help', [], '/help', '打开命令列表', []], ['seed', [], '/seed', '显示世界种子', []], ['list', [], '/list', '在线玩家', []],
    ['gamemode', ['gm'], '/gamemode <模式> [目标]', '切换游戏模式', [{ name: '模式', type: 'literal', choices: ['survival', 'creative', 'adventure', 'spectator'] }, { name: '目标', type: 'targets', optional: true }]],
    ['defaultgamemode', [], '/defaultgamemode <模式>', '设置默认游戏模式', [{ name: '模式', type: 'literal', choices: ['survival', 'creative', 'adventure', 'spectator'] }]],
    ['difficulty', [], '/difficulty [难度]', '查看或设置难度', [{ name: '难度', type: 'literal', optional: true, choices: ['peaceful', 'easy', 'normal', 'hard'] }]],
    ['time', [], '/time set|add|query <时间>', '设置或查询时间', [{ name: '操作', type: 'literal', choices: ['set', 'add', 'query'] }, { name: '时间', type: 'time' }]],
    ['weather', [], '/weather clear|rain|thunder [时长]', '设置天气', [{ name: '天气', type: 'literal', choices: ['clear', 'rain', 'thunder'] }, { name: '时长', type: 'time', optional: true }]],
    ['give', [], '/give <目标> <物品> [数量]', '给予物品', [{ name: '目标', type: 'targets' }, { name: '物品', type: 'item' }, { name: '数量', type: 'int', optional: true }]],
    ['clear', [], '/clear [目标] [物品] [最大数量]', '清除物品', [{ name: '目标', type: 'targets', optional: true }, { name: '物品', type: 'item', optional: true }, { name: '最大数量', type: 'int', optional: true }]],
    ['tp', ['teleport'], '/tp [目标] <x y z | 目标实体> [偏航 俯仰]', '传送', [{ name: '目标', type: 'targets', optional: true }, { name: 'x', type: 'vec3' }]],
    ['summon', [], '/summon <实体> [x y z] [NBT]', '生成实体', [{ name: '实体', type: 'resource' }, { name: '位置', type: 'vec3', optional: true }]],
    ['kill', [], '/kill [目标]', '杀死实体', [{ name: '目标', type: 'targets', optional: true }]],
    ['effect', [], '/effect give|clear <目标> [效果] [秒数] [等级] [隐藏粒子]', '给予或清除状态效果', [{ name: '操作', type: 'literal', choices: ['give', 'clear'] }, { name: '目标', type: 'targets' }, { name: '效果', type: 'resource' }]],
    ['enchant', [], '/enchant <目标> <魔咒> [等级]', '给手上的物品附魔', [{ name: '目标', type: 'targets' }, { name: '魔咒', type: 'resource' }, { name: '等级', type: 'int', optional: true }]],
    ['xp', ['experience'], '/xp add|set|query <目标> [数量] [points|levels]', '经验', [{ name: '操作', type: 'literal', choices: ['add', 'set', 'query'] }, { name: '目标', type: 'targets' }, { name: '数量', type: 'int' }, { name: '单位', type: 'literal', optional: true, choices: ['points', 'levels'] }]],
    ['setblock', [], '/setblock <x y z> <方块> [destroy|keep|replace]', '放置方块', [{ name: '位置', type: 'vec3' }, { name: '方块', type: 'block' }, { name: '模式', type: 'literal', optional: true, choices: ['destroy', 'keep', 'replace'] }]],
    ['fill', [], '/fill <x1 y1 z1> <x2 y2 z2> <方块> [模式]', '填充区域', [{ name: '起点', type: 'vec3' }, { name: '终点', type: 'vec3' }, { name: '方块', type: 'block' }]],
    ['clone', [], '/clone <x1 y1 z1> <x2 y2 z2> <目标 x y z> [mask] [flow]', '复制区域', [{ name: '起点', type: 'vec3' }, { name: '终点', type: 'vec3' }, { name: '目标', type: 'vec3' }]],
    ['gamerule', [], '/gamerule <规则> [值]', '查看或修改游戏规则', [{ name: '规则', type: 'resource' }, { name: '值', type: 'string', optional: true }]],
    ['spawnpoint', [], '/spawnpoint [目标] [x y z]', '设置重生点', [{ name: '目标', type: 'targets', optional: true }, { name: '位置', type: 'vec3', optional: true }]],
    ['setworldspawn', [], '/setworldspawn [x y z]', '设置世界重生点', [{ name: '位置', type: 'vec3', optional: true }]],
    ['say', [], '/say <消息>', '向所有人说话', [{ name: '消息', type: 'message' }]],
    ['me', [], '/me <动作>', '以第三人称说话', [{ name: '动作', type: 'message' }]],
    ['msg', ['tell', 'w'], '/msg <玩家> <消息>', '悄悄话', [{ name: '玩家', type: 'targets' }, { name: '消息', type: 'message' }]],
    ['tellraw', [], '/tellraw <目标> <JSON 文本>', '发送 JSON 消息', [{ name: '目标', type: 'targets' }, { name: '文本', type: 'json' }]],
    ['title', [], '/title <目标> title|subtitle|actionbar|clear|reset|times <文本>', '显示标题', [{ name: '目标', type: 'targets' }, { name: '操作', type: 'literal' }, { name: '文本', type: 'json', optional: true }]],
    ['playsound', [], '/playsound <声音> [来源] [目标] [x y z] [音量] [音调]', '播放声音', [{ name: '声音', type: 'resource' }]],
    ['stopsound', [], '/stopsound [目标] [<声音>] [来源]', '停止声音', [{ name: '目标', type: 'targets', optional: true }]],
    ['particle', [], '/particle <粒子> [x y z] [dx dy dz] [速度] [数量]', '显示粒子', [{ name: '粒子', type: 'resource' }]],
    ['damage', [], '/damage <目标> <伤害> [伤害类型] [by <来源>]', '造成伤害', [{ name: '目标', type: 'targets' }, { name: '伤害', type: 'float' }]],
    ['ride', [], '/ride <目标> mount <载具> | dismount', '骑乘实体', [{ name: '目标', type: 'targets' }, { name: '操作', type: 'literal', choices: ['mount', 'dismount'] }]],
    ['tag', [], '/tag <目标> add|remove|list [标签]', '给实体加标签', [{ name: '目标', type: 'targets' }, { name: '操作', type: 'literal', choices: ['add', 'remove', 'list'] }, { name: '标签', type: 'string', optional: true }]],
    ['random', [], '/random value|roll <范围>', '随机数', [{ name: '操作', type: 'literal', choices: ['value', 'roll'] }, { name: '范围', type: 'range' }]],
    ['locate', [], '/locate structure|biome|poi <名称>', '查找最近的结构', [{ name: '类型', type: 'literal', choices: ['structure', 'biome', 'poi'] }, { name: '名称', type: 'resource' }]],
    ['tpdim', [], '/tpdim <维度>', '前往某个维度', [{ name: '维度', type: 'literal', choices: ['overworld', 'nether', 'end'] }]],
  ];
  const ALIASES_OF = {};
  for (const k of Object.keys(ALIAS)) (ALIASES_OF[ALIAS[k]] || (ALIASES_OF[ALIAS[k]] = [])).push(k);

  // ---- the registry: cmdrun.js's CMD_RUN, or a local one when it isn't loaded ------------------------------------
  const LOCAL = {};
  let REG = null;
  const ADDED = [];
  const SNAP = {};
  function registry() {
    if (REG) return REG;
    const r = ref('CMD_RUN');
    return (REG = r && typeof r === 'object' ? r : LOCAL);
  }
  function install(reg) {
    try {
      const target = reg || registry();
      if (!target || typeof target !== 'object') return { added: [], skipped: [] };
      const added = [], skipped = [];
      try { for (const k of Object.keys(target)) if (!(k in SNAP)) SNAP[k] = target[k]; } catch (e) { /* ignore */ }
      for (const name of Object.keys(DEFS)) {
        if (target[name] !== undefined) { skipped.push(name); if (!(name in SNAP)) SNAP[name] = target[name]; continue; }
        target[name] = makeRunner(name, DEFS[name].fn);
        ADDED.push(name); added.push(name);
      }
      // (existing aliases stay as they are; make sure the vanilla ones at least resolve)
      for (const [al, canon] of Object.entries(ALIAS)) if (target[al] === undefined && typeof target[canon] === 'function') { target[al] = target[canon]; added.push(al); }
      return { added, skipped };
    } catch (e) { return { added: [], skipped: [], error: String(e && e.message ? e.message : e) }; }
  }
  let _installed = false;
  function ensureInstalled() {
    if (_installed && REG) return;
    _installed = true;
    install(registry());
    hookTick();
  }
  CmdCompat.install = install;
  CmdCompat.registry = registry;
  CmdCompat.added = () => ADDED.slice();

  // ---- Game.prototype.tick: /schedule and /tick (the original is kept and restored on failure) -------------------
  let _origTick = null;
  function preTick(g) {
    const t = tickState(g);
    if (t.sprintLeft > 0) t.sprintLeft--;
    if (!t.frozen) return false;
    if (t.stepLeft > 0) { t.stepLeft--; return false; }
    return true; // frozen: skip the world's tick
  }
  function postTick(g) {
    const S = store(g, 'schedule');
    for (const k of Object.keys(S)) {
      if ((g.tickCount || 0) < S[k].at) continue;
      const at = S[k].at;
      delete S[k];
      try { runFunction(g, k); } catch (e) { /* a failed scheduled function must not break the game */ }
      if (S[k]) S[k].at = at;
    }
    const t = tickState(g);
    let n = 0;
    while (t.sprintLeft > 0 && n++ < 8 && _origTick) { t.sprintLeft--; try { _origTick.call(g); } catch (e) { break; } }
  }
  function hookTick() {
    try {
      const G = ref('Game');
      if (!G || !G.prototype || typeof G.prototype.tick !== 'function') return false;
      if (_origTick) return true;
      const orig = G.prototype.tick;
      const wrapped = function () {
        let skip = false;
        try { skip = preTick(this); } catch (e) { skip = false; }
        if (skip) return undefined;
        let r;
        try { r = orig.apply(this, arguments); } finally { try { postTick(this); } catch (e) { /* never break the tick */ } }
        return r;
      };
      _origTick = orig;
      G.prototype.tick = wrapped;
      if (typeof G.prototype.tick !== 'function') { G.prototype.tick = orig; _origTick = null; return false; }
      return true;
    } catch (e) { _origTick = null; return false; }
  }
  function unhookTick() {
    try {
      const G = ref('Game');
      if (G && G.prototype && _origTick) G.prototype.tick = _origTick;
      _origTick = null;
    } catch (e) { /* ignore */ }
  }
  CmdCompat.uninstall = function () {
    try { unhookTick(); const t = registry(); for (const k of ADDED) delete t[k]; ADDED.length = 0; _installed = false; } catch (e) { /* ignore */ }
  };

  // ---- catalog() -----------------------------------------------------------------------------------------------------
  function catalog() {
    const out = [], seen = {};
    const push = (name, aliases, usage, description, args) => {
      if (seen[name]) return;
      seen[name] = true;
      out.push({ name, aliases: aliases || [], usage, description, args: args || [] });
    };
    for (const [name, aliases, usage, description, args] of EXISTING) push(name, aliases.concat(ALIASES_OF[name] || []), usage, description, args);
    for (const name of Object.keys(DEFS)) push(name, ALIASES_OF[name] || [], DEFS[name].usage, DEFS[name].description, DEFS[name].args);
    try { for (const k of Object.keys(registry())) if (!seen[k] && typeof registry()[k] === 'function') push(k, ALIASES_OF[k] || [], '/' + k, '（由其他模块提供）', []); } catch (e) { /* ignore */ }
    return out;
  }
  CmdCompat.catalog = catalog;
  CmdCompat.catalogOf = (name) => catalog().find((c) => c.name === stripNs(name) || (c.aliases || []).includes(stripNs(name))) || null;
  // commands.js's shape [name, usage, description, choices] for the ones commands.js doesn't have (never replaces its table)
  CmdCompat.helpEntries = () => Object.keys(DEFS).map((n) => [n, DEFS[n].usage, DEFS[n].description, DEFS[n].args.map((x) => x.choices || [])]);

  // ---- exec(): wraps cmdExec, returns { ok, name, message, error } --------------------------------------------------
  function mkCtx(g, src) {
    if (src) return { g, pos: [...src.pos], rot: src.rot || [0, 0], entity: src.entity || null, src, name: src.name, say: (m, color, always = false) => src.say(m, always) };
    const p = g.player;
    return { g, pos: [...p.pos], rot: [p.yaw || 0, p.pitch || 0], entity: p, say: (m, color = '#AAAAAA', always = false) => { if (always || g.rule('send_command_feedback')) g.ui.message(m, color); } };
  }
  function emitErr(g, src, m) { try { if (src && typeof src.fail === 'function') src.fail(m); else if (g && g.ui && typeof g.ui.message === 'function') g.ui.message(m, '#FF5555'); } catch (e) { /* ignore */ } }
  function fallbackExec(g, line, src) {
    const p = parse(line);
    if (!p.ok) { emitErr(g, src, p.error); return false; }
    const reg = registry(), fn = reg[p.alias] || reg[p.name];
    if (typeof fn !== 'function') { emitErr(g, src, Err.unknown(p.name)); return false; }
    if (!src && !g.cheats && !FREE.has(p.name)) { emitErr(g, src, Err.perm(p.name)); return false; }
    try { fn.call(g, mkCtx(g, src), p.args); return true; }
    catch (e) { emitErr(g, src, e && e.message ? e.message : String(e)); return false; }
  }
  function makeCapture(g, src) {
    const cap = { last: null, err: null, restore() { } };
    const ui = g && g.ui, om = ui && typeof ui.message === 'function' ? ui.message : null;
    if (om) {
      ui.message = function (m, c) { try { if (c === '#FF5555') cap.err = String(m); else cap.last = String(m); } catch (e) { /* ignore */ } return om.apply(this, arguments); };
    }
    const os = src && typeof src.say === 'function' ? src.say : null, of = src && typeof src.fail === 'function' ? src.fail : null;
    if (os) src.say = function (m) { try { cap.last = String(m); } catch (e) { /* ignore */ } return os.apply(this, arguments); };
    if (of) src.fail = function (m) { try { cap.err = String(m); } catch (e) { /* ignore */ } return of.apply(this, arguments); };
    cap.restore = () => {
      try { if (om) ui.message = om; } catch (e) { /* ignore */ }
      try { if (os) src.say = os; if (of) src.fail = of; } catch (e) { /* ignore */ }
    };
    return cap;
  }
  function exec(g, line, src) {
    const res = { ok: false, name: '', message: '', error: null, raw: String(line == null ? '' : line) };
    try {
      ensureInstalled();
      const p = parse(line);
      res.name = p.name;
      if (!p.ok) { res.error = p.error; res.message = p.error; emitErr(g, src, p.error); return res; }
      const cap = makeCapture(g, src);
      let ok = false;
      try { const f = ref('cmdExec'); ok = !!(typeof f === 'function' ? f(g, line, src) : fallbackExec(g, line, src)); }
      finally { cap.restore(); }
      res.ok = ok;
      res.error = cap.err || null;
      res.message = cap.last || cap.err || '';
      if (!res.ok && !res.error) res.error = res.message || Err.unknown(p.name);
    } catch (e) {
      res.ok = false;
      res.error = '执行命令时出现意外错误：' + (e && e.message ? e.message : e);
      res.message = res.error;
      try { emitErr(g, src, res.error); } catch (x) { /* ignore */ }
    }
    return res;
  }
  CmdCompat.exec = exec;

  // ---- self test: a pure mock game, nothing of the real one -------------------------------------------------------
  function mockGame() {
    const slots = new Array(41).fill(null);
    const msgs = [];
    const player = {
      pos: [0, 64, 0], prev: [0, 64, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, health: 20, maxHealth: 20, stepHeight: 0.6, xp: 0,
      tags: new Set(), customName: null, fallDist: 0,
      inv: { slots, sel: 0, get held() { return slots[0]; }, add(st) { const i = slots.findIndex((x) => !x); if (i < 0) return st.count; slots[i] = { ...st }; return 0; } },
      hurt() { return true; }, die() { }, mount() { }, dismount() { },
    };
    const zombie = { pos: [4, 64, 4], prev: [4, 64, 4], vel: [0, 0, 0], yaw: 0, pitch: 0, health: 20, maxHealth: 20, type: 'zombie', tags: new Set(), customName: 'Zed' };
    const g = {
      player, playerName: 'Steve', world: { minY: 0, getBlock: () => 0, getMeta: () => 0, setBlock() { }, isLoaded: () => true, surfaceY: () => 63 },
      ui: { message(m, c) { msgs.push([String(m), c || '#AAAAAA']); }, chat: [], open() { }, close() { } },
      entities: [zombie], settings: {}, worldMeta: {}, cheats: true, mode: 'survival', tickCount: 0, worldTime: 0, difficulty: 2, gameRules: {},
      blockEntities: new Map(), particles: { spawn() { } }, msgs,
      rule: (k) => { const R = ref('GAME_RULES'); if (k === 'send_command_feedback') return true; return R && R[k] !== undefined ? R[k] : undefined; },
      flushMesh() { }, saveWorld() { }, setMode() { }, xpLevel: () => 0, xpTotalFor: () => 0, xpNeeded: () => 7, lookDir: () => [0, 0, -1],
      dropItem() { }, dropXp() { }, addEntity() { }, dropBlockLoot() { }, cmdPlaced: null,
    };
    return g;
  }
  CmdCompat.mockGame = mockGame;

  function selftest() {
    const cases = [];
    const add = (name, pass, detail) => cases.push({ name, pass: !!pass, detail: detail === undefined ? '' : String(detail) });
    const like = (s, re) => typeof s === 'string' && re.test(s);
    try {
      ensureInstalled();
      // (when cmdrun.js isn't loaded the local registry stands in for CMD_RUN: give it the existing commands as stubs,
      //  so that parse() and the alias tests see the same table the game has)
      if (registry() === LOCAL) for (const [n] of EXISTING) if (LOCAL[n] === undefined) LOCAL[n] = function (ctx) { ctx.say('（测试桩）/' + n); };
      const g = mockGame();
      const gNoCheats = Object.assign(mockGame(), { cheats: false });

      // ① parse, legal lines
      const p1 = parse('/give @s minecraft:diamond_sword[custom_name="a b"] 64');
      add('parse 合法行', p1.ok && p1.name === 'give' && p1.args.length === 3 && p1.argv[1].includes('a b'), JSON.stringify({ name: p1.name, n: p1.args.length, argv: p1.argv }));
      const p2 = parse('/execute as @e[type=zombie] run say hi');
      add('parse 嵌套与选择器', p2.ok && p2.name === 'execute' && p2.args.length === 5 && p2.args[1] === '@e[type=zombie]', JSON.stringify(p2.args));
      const p3 = parse('/data merge block ~ ~ ~ {a:1,b:[1,2],c:"x y"}');
      add('parse 花括号内空格', p3.ok && p3.args.length === 6 && p3.args[5] === '{a:1,b:[1,2],c:"x y"}', JSON.stringify(p3.args));
      const p4 = parse('/say a\\ b "c d"');
      add('parse 转义与引号', p4.ok && p4.argv.length === 2 && p4.argv[0] === 'a b' && p4.argv[1] === 'c d', JSON.stringify(p4.argv));
      // ① parse, illegal lines
      const p5 = parse('/say "abc');
      add('parse 未闭合引号', !p5.ok && like(p5.error, /引号没有闭合/) && like(p5.error, /<--\[此处\]/), p5.error);
      const p6 = parse('/data get block ~ ~ ~ {a:');
      add('parse 未闭合括号', !p6.ok && like(p6.error, /括号没有闭合/), p6.error);
      const p7 = parse('/give @s ]');
      add('parse 多余的括号', !p7.ok && like(p7.error, /多余的/), p7.error);

      // ② aliases and the namespace
      const a1 = parse('/teleport @s ~ ~ ~'), a2 = parse('/tp @s ~ ~ ~');
      add('别名归一 teleport/tp', a1.ok && a2.ok && a1.alias === 'tp' && a2.alias === 'tp' && a1.name === 'teleport', a1.alias + ' / ' + a2.alias);
      const a3 = parse('minecraft:give @s stone');
      add('指令名去命名空间', a3.ok && a3.ns === 'minecraft' && a3.name === 'give' && a3.alias === 'give', JSON.stringify({ ns: a3.ns, name: a3.name }));
      add('stripNs 物品/方块/实体/效果', stripNs('minecraft:stone') === 'stone' && stripNs('minecraft:zombie') === 'zombie' && stripNs('minecraft:speed') === 'speed' && stripNs('minecraft:keep_inventory') === 'keep_inventory', stripNs('minecraft:stone'));

      // ③ the error messages
      const e1 = exec(g, '/foobarbaz 1 2');
      add('未知指令提示', !e1.ok && like(e1.error, /未知或不完整的命令，错误见下/) && like(e1.error, /…\/foobarbaz<--\[此处\]/), e1.error);
      const e2 = exec(g, '/scoreboard objectives add');
      add('参数不足提示', !e2.ok && like(e2.error, /命令不完整，错误见下/) && like(e2.error, /<--\[此处\]/), e2.error);
      const e3 = exec(g, '/data get entity @e[type=not_a_mob]');
      add('选择器无匹配提示', !e3.ok && like(e3.error, /未找到实体/) && like(e3.error, /<--\[此处\]/), e3.error);
      if (registry() !== LOCAL) { const e3b = exec(g, '/kill @e[type=not_a_mob]'); add('选择器无匹配提示（已有指令 /kill）', !e3b.ok && like(e3b.error, /未找到实体/), e3b.error); }
      const e4 = exec(g, '/scoreboard objectives add bad$name dummy');
      add('参数类型错误提示', !e4.ok && like(e4.error, /参数类型错误/) && like(e4.error, /<--\[此处\]/), e4.error);
      const e5 = exec(g, '/scoreboard objectives add ok dummy') && exec(g, '/scoreboard players add @s ok -5');
      add('取值越界提示', e5 && typeof e5 === 'object' && !e5.ok && like(e5.error, /不能小于 1/) && like(e5.error, /<--\[此处\]/), e5.error);
      const e6 = exec(gNoCheats, '/give @s stone');
      add('权限不足提示', !e6.ok && like(e6.error, /未知或不完整的命令，错误见下/) && like(e6.error, /<--\[此处\]/), e6.error);
      const e7 = exec(g, '/op Steve');
      add('服务器专用命令提示', !e7.ok && like(e7.error, /仅在服务器上可用/), e7.error);

      // ④ the new commands run on the mock without throwing
      const lines = ['/advancement grant @s everything', '/advancement revoke @s everything', '/attribute @s minecraft:generic.max_health base set 30', '/attribute @s minecraft:generic.max_health get',
        '/data get entity @s', '/data merge entity @s {CustomName:"Bob"}', '/execute as @e run say hi', '/execute if block ~ ~ ~ air run say hi',
        '/function nope', '/scoreboard objectives add test dummy', '/scoreboard objectives list', '/scoreboard players set @s test 5', '/scoreboard players get @s test',
        '/team add red', '/team join red @s', '/team list', '/trigger test add 1', '/spectate @e[type=zombie]', '/spreadplayers 0 0 2 10 @s',
        '/worldborder center 0 0', '/worldborder set 100', '/worldborder get', '/item replace entity @s hotbar.0 with stone', '/place structure village',
        '/loot give @s mine ~ ~ ~', '/recipe give @s *', '/schedule function nope 10', '/debug start', '/debug stop', '/return 1', '/tick query',
        '/tick rate 40', '/tick freeze', '/tick unfreeze', '/bossbar add bar "My Bar"', '/bossbar set bar value 5', '/bossbar get bar value', '/bossbar list',
        '/setidletimeout 10', '/clearspawnpoint @s', '/whitelist add Steve', '/save-all', '/stop', '/execute store result score @s test run say x'];
      let bad = [];
      for (const l of lines) {
        const r = exec(g, l);
        if (typeof r.ok !== 'boolean' || typeof r.message !== 'string' || typeof r.name !== 'string') bad.push(l + ' -> 形状不对');
        else if (like(r.error, /意外错误/) || like(r.message, /意外错误/)) bad.push(l + ' -> ' + (r.error || r.message));
      }
      add('新增指令在 mock 上不抛异常', bad.length === 0, bad.join(' | '));
      const sc1 = exec(g, '/scoreboard objectives list');
      add('scoreboard 持久在 worldMeta', !!(g.worldMeta && g.worldMeta.scores && g.worldMeta.scores.objectives && g.worldMeta.scores.objectives.test) && sc1.ok, JSON.stringify(g.worldMeta.scores && Object.keys(g.worldMeta.scores.objectives)));
      const r2 = exec(g, '/scoreboard players set @s test 7') && exec(g, '/scoreboard players get @s test');
      add('scoreboard 读写往返', r2 && r2.ok && /7/.test(r2.message), r2 && r2.message);
      const at = exec(g, '/attribute @s minecraft:generic.max_health base set 30');
      add('attribute 生效', at.ok && g.player.maxHealth === 30, 'maxHealth=' + g.player.maxHealth);

      // ⑤ the existing commands are not overridden
      const reg = registry();
      if (reg !== LOCAL && SNAP.give !== undefined) add('已有指令未被覆盖（真实 CMD_RUN）', reg.give === SNAP.give && reg.tp === SNAP.tp && reg.setblock === SNAP.setblock, 'give/tp/setblock 均指向原函数');
      const sentinel = function () { };
      const fake = { give: sentinel, tp: sentinel, setblock: sentinel };
      install(fake);
      add('已有指令未被覆盖（独立注册表）', fake.give === sentinel && fake.tp === sentinel && typeof fake.scoreboard === 'function' && typeof fake.execute === 'function', Object.keys(fake).join(','));

      const cat = catalog();
      add('catalog 自描述表', Array.isArray(cat) && cat.length > 40 && cat.every((c) => c && typeof c.name === 'string' && Array.isArray(c.aliases) && typeof c.usage === 'string' && typeof c.description === 'string' && Array.isArray(c.args)), cat.length + ' 条');
      const cat2 = catalog();
      add('catalog 不含覆盖项', cat2.length === cat.length && cat2[0].name === cat[0].name, cat2.length + ' 条');
    } catch (e) {
      add('selftest 未抛出异常', false, e && e.message ? e.message : String(e));
    }
    return { pass: cases.length > 0 && cases.every((c) => c.pass), cases };
  }
  CmdCompat.selftest = selftest;

  // ---- go ------------------------------------------------------------------------------------------------------------
  try {
    ensureInstalled();
    if (typeof root.setTimeout === 'function') root.setTimeout(() => { try { if (!REG) ensureInstalled(); } catch (e) { /* ignore */ } }, 0);
  } catch (e) { /* never throw out of this file */ }
  root.CmdCompat = CmdCompat;
  if (typeof module !== 'undefined' && module && module.exports) module.exports = CmdCompat;
  if (typeof module !== 'undefined' && module && typeof require === 'function' && require.main === module) {
    const r = selftest();
    try { console.log(JSON.stringify(r, null, 2)); } catch (e) { /* ignore */ }
    if (!r.pass && typeof process !== 'undefined') process.exitCode = 1;
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
