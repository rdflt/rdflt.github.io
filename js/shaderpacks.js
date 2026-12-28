'use strict';
// ---------------------------------------------------------------------------
// 光影包导入：网页版不能运行完整的 Java / Iris 多缓冲光影管线，但可以接住「单张画面后处理」
// 的片段着色器（.fsh / .frag / .glsl，或 zip 里的 final.fsh / composite.fsh）。
// 这种包只需要采样上一帧画面，做色调、暗角、雾、噪点之类的效果，正好接在现有后处理链的最后。
// ---------------------------------------------------------------------------
(function () {
  const KEY = 'opusmc:shaderpacks', ACTIVE = 'opusmc:shaderpack-active';
  const MAX_SOURCE = 1 * 1024 * 1024;
  const HEAD = `#version 300 es
/* OPUSMC_WRAPPED */
precision highp float;
in vec2 v_uv; in vec4 v_color; out vec4 o;
uniform sampler2D u_src;
uniform sampler2D u_depth;
uniform sampler2D u_norm;
uniform sampler2D u_shadow;
uniform sampler2D u_aux0;
uniform sampler2D u_aux1;
uniform sampler2D u_noise;
uniform vec2 u_texel;
uniform vec2 u_res;
uniform float u_time;
uniform float u_frame;
#define colortex0 u_src
#define colortex1 u_norm
#define colortex2 u_aux0
#define colortex3 u_aux0
#define colortex4 u_aux0
#define colortex5 u_aux1
#define colortex6 u_aux1
#define colortex7 u_aux1
#define gcolor u_src
#define gaux1 u_aux0
#define gaux2 u_aux0
#define gaux3 u_aux0
#define gaux4 u_aux0
#define composite u_src
#define shadowtex0 u_shadow
#define shadowtex1 u_shadow
#define shadowcolor0 u_shadow
#define noisetex u_noise
#define depthtex0 u_depth
#define depthtex1 u_depth
#define depthtex2 u_depth
#define viewWidth u_res.x
#define viewHeight u_res.y
#define texcoord v_uv
#define texcoord0 v_uv
#define color v_color
#define vertexColor v_color
#define frameTimeCounter u_time
#define frameCounter u_frame
#define screenBrightness 1.0
#define rainStrength 0.0
float lum(vec3 c) { return dot(c, vec3(0.2125, 0.7154, 0.0721)); }
`;

  function read() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { }
    if (!s || typeof s !== 'object') s = { v: 1, packs: {} };
    if (!s.packs || typeof s.packs !== 'object') s.packs = {};
    return s;
  }
  function write(s) {
    try { localStorage.setItem(KEY, JSON.stringify(s)); }
    catch (e) {
      // localStorage is usually only ~5 MB for the whole origin; a 5 MB source plus metadata can overflow it.
      // Keep the reason useful instead of letting the raw QuotaExceededError reach the import screen.
      throw new Error('光影包太大：浏览器本地存储放不下（限制是单个文件 1 MB，但整个本地存储通常也只有约 5 MB）');
    }
  }
  function activeId() { try { return localStorage.getItem(ACTIVE) || null; } catch (e) { return null; } }
  // Photon is shipped inside the game as a proper built-in option. A full Iris pack needs
  // gbuffers + shadow + deferred passes that this WebGL2 renderer does not have; the built-in
  // version contains the part that is reproducible in screen space (grade, tone curve,
  // vignette, sharpen and dither) and is labelled as a compatibility version in the UI.
  function builtinPacks() {
    const src = String(window.PHOTON_BUILTIN_SOURCE || '').trim();
    if (!src) return [];
    return [{ id: 'builtin_photon', name: 'Photon v1.4（内置兼容版）', source: src, stages: [{ kind: 'final', source: src }], bytes: src.length, at: 0, builtin: true }];
  }
  function list() {
    const out = [];
    const s = read();
    for (const id in s.packs) {
      const p = s.packs[id];
      if (p && p.source) out.push({ id, name: p.name || id, source: p.source, stages: p.stages || [{ kind: 'final', source: p.source }], bytes: p.bytes || p.source.length, at: p.at || 0, active: id === activeId() });
    }
    const active = activeId();
    const builtins = builtinPacks().map((p) => (p.active = p.id === active, p));
    return builtins.concat(out.sort((a, b) => (b.at || 0) - (a.at || 0)));
  }
  function current() { return list().find((p) => p.active) || null; }

  // a single fragment source -> the game's final post pass source. Accepts GLSL 1.x names too.
  function fragment(raw) {
    let s = String(raw || '').replace(/\r/g, '');
    if (!/\bvoid\s+main\s*\(/.test(s)) throw new Error('光影包里没有 void main()');
    if (s.length > MAX_SOURCE) throw new Error('光影包太大（单个着色器文件最多 1 MB）');
    s = s.replace(/^\s*#version[^\n]*$/gmi, '');
    s = s.replace(/^\s*precision\s+[a-z]+\s+float\s*;\s*$/gmi, '');
    s = s.replace(/^\s*#extension[^\n]*$/gmi, '');
    s = s.replace(/^\s*#include[^\n]*$/gmi, '');
    // old GLSL names
    s = s.replace(/\bvarying\b/g, 'in').replace(/\battribute\b/g, 'in');
    // v_uv is supplied by the full-screen wrapper
    s = s.replace(/^\s*(?:layout\s*\([^)]*\)\s*)?(?:in|varying)\s+vec2\s+(?:v_uv|texcoord|texcoord0)\s*;\s*$/gmi, '');
    s = s.replace(/^\s*(?:layout\s*\([^)]*\)\s*)?(?:in|varying)\s+vec4\s+(?:color|v_color|vertexColor)\s*;\s*$/gmi, '');
    s = s.replace(/\btexture2D\s*\(/g, 'texture(').replace(/\btexture2DProj\s*\(/g, 'textureProj(').replace(/\btexture3D\s*\(/g, 'texture(');
    s = s.replace(/\bgl_FragData\s*\[\s*0\s*\]/g, 'o').replace(/\bgl_FragColor\b/g, 'o');
    // some packs name their output; the wrapper always uses o
    let outName = 'o';
    s = s.replace(/\b(?:layout\s*\([^)]*\)\s*)?out\s+vec4\s+(\w+)\s*;/g, (m, name) => { outName = name; return ''; });
    if (outName !== 'o') s = s.replace(new RegExp('\\b' + outName + '\\b', 'g'), 'o');
    // uniforms the wrapper supplies (do not redeclare)
    s = s.replace(/\buniform\s+(?:sampler2D|sampler2DArray|vec2|vec3|vec4|float|int|mat4)\s+(?:u_src|u_depth|u_norm|u_shadow|u_aux0|u_aux1|u_noise|u_texel|u_res|u_time|u_frame|colortex0|colortex1|colortex2|colortex3|colortex4|colortex5|colortex6|colortex7|gcolor|gaux1|gaux2|gaux3|gaux4|composite|shadowtex0|shadowtex1|shadowcolor0|noisetex|depthtex0|depthtex1|depthtex2|viewWidth|viewHeight|frameTimeCounter|frameCounter|screenBrightness|rainStrength)\s*;/g, '');
    return HEAD + '\n' + s;
  }

  function safeId(name) {
    let id = String(name || 'pack').toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
    if (!id) id = 'pack';
    if (!/^[a-z]/.test(id)) id = 'pack_' + id;
    return id.slice(0, 36);
  }
  function decode(u8) { return new TextDecoder('utf-8').decode(u8); }
  async function readEntry(entries, path) {
    if (!entries.has(path)) return null;
    const get = entries.get(path);
    return decode(await get());
  }
  function dirOf(path) { const i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i + 1); }
  function resolvePath(base, inc) {
    inc = inc.replace(/\\/g, '/');
    if (inc.startsWith('/')) return inc.slice(1);
    if (base) return base + inc;
    return inc;
  }
  async function expandIncludes(src, entries, base, depth = 0) {
    if (depth > 6) return src;
    let out = src;
    const re = /^\s*#include\s+["<]([^">]+)[">]\s*$/gmi;
    const matches = [...src.matchAll(re)];
    for (const m of matches) {
      const inc = m[1].replace(/\\/g, '/');
      // Iris / OptiFine: "shaders.settings" sits beside this file; "/composite.fsh" means the shaders/ folder.
      const tries = [resolvePath(base, inc), inc.replace(/^\//, ''), 'shaders/' + inc.replace(/^\//, ''), 'shaders/' + inc];
      let path = tries.find((p) => entries.has(p));
      if (!path) throw new Error('光影包缺少 ' + inc);
      const sub = await readEntry(entries, path);
      out = out.replace(m[0], await expandIncludes(sub, entries, dirOf(path), depth + 1));
    }
    return out;
  }

  function validate(source, game) {
    const fx = game && game.renderer && game.renderer.fx;
    if (!fx || !fx.ok) throw new Error('这个浏览器 / 设备不支持光影后处理');
    const src = fragment(source);
    return fx.compileCustom(src);
  }
  function validatePack(pack, game) {
    const fx = game && game.renderer && game.renderer.fx;
    if (!fx || !fx.ok) throw new Error('这个浏览器 / 设备不支持光影后处理');
    for (const st of (pack.stages || [{ kind: 'final', source: pack.source }])) fx.compileCustom(fragment(st.source));
  }

  function stageRank(path) {
    const base = path.split('/').pop().toLowerCase();
    const n = Number((base.match(/(\d+)/) || [0])[0]) || 0;
    return (base.startsWith('deferred') ? 0 : 1) * 100 + n;
  }

  async function fromZip(file, game) {
    const entries = ResourcePacks.zipEntries(new Uint8Array(await file.arrayBuffer()));
    let meta = null;
    for (const key of ['opusmc-shader.json', 'opusmc-shader.json', 'shaderpack.json', 'shader.json']) {
      const txt = await readEntry(entries, key).catch(() => null);
      if (txt) { try { meta = JSON.parse(txt); break; } catch (e) { } }
    }
    const names = [...entries.keys()];
    const shader = /\.(?:fsh|frag|fs|glsl)$/i;
    const compositeRe = /(?:^|\/)(?:shaders\/)?(?:deferred|composite)\d*\.(?:fsh|frag|fs|glsl)$/i;
    const finalRe = /(?:^|\/)final\.(?:fsh|frag|fs|glsl)$/i;
    const worldVariant = /(?:^|\/)(?:world[-_ ]?\d+|world_nether|world_the_end|dimensions?\/)/i;
    const composites = names.filter((x) => shader.test(x) && compositeRe.test(x) && !worldVariant.test(x)).sort((a, b) => stageRank(a) - stageRank(b));
    const finalName = names.find((x) => shader.test(x) && finalRe.test(x) && !worldVariant.test(x));
    const base = String(file.name || 'shader').replace(/\.[^.]+$/, '');
    let stages = [];
    if (meta && Array.isArray(meta.stages) && meta.stages.length) {
      for (const st of meta.stages) {
        if (!st || !st.file || !entries.has(st.file)) continue;
        let src = await readEntry(entries, st.file);
        src = await expandIncludes(src, entries, dirOf(st.file));
        stages.push({ kind: st.kind === 'final' ? 'final' : 'composite', file: st.file, source: src });
      }
    } else if (composites.length || finalName) {
      for (const path of composites) {
        let src = await readEntry(entries, path);
        src = await expandIncludes(src, entries, dirOf(path));
        stages.push({ kind: 'composite', file: path, source: src });
      }
      if (finalName) {
        let src = await readEntry(entries, finalName);
        src = await expandIncludes(src, entries, dirOf(finalName));
        stages.push({ kind: 'final', file: finalName, source: src });
      }
    }
    if (!stages.length) {
      // a single loose .fsh / .frag inside a zip: use the first one with a main()
      const loose = names.filter((x) => shader.test(x)).sort((a, b) => stageRank(a) - stageRank(b));
      let path = (meta && meta.fragment && entries.has(meta.fragment)) ? meta.fragment : loose[0];
      if (!path) throw new Error('这个 zip 里没有 .fsh / .frag / .glsl 光影文件');
      let src = await readEntry(entries, path);
      src = await expandIncludes(src, entries, dirOf(path));
      stages = [{ kind: 'final', file: path, source: src }];
    }
    const source = (stages.find((x) => x.kind === 'final') || stages[stages.length - 1]).source;
    const pack = { id: safeId((meta && meta.id) || (meta && meta.name) || base), name: (meta && meta.name) || base, source, stages };
    validatePack(pack, game);
    return pack;
  }

  async function fromFile(file) {
    const name = String(file.name || 'shader').replace(/\.[^.]+$/, '');
    let src = await file.text();
    return { id: safeId(name), name, source: src, stages: [{ kind: 'final', source: src }] };
  }

  async function importFile(file, game) {
    let pack;
    if (/\.zip$/i.test(file.name || '')) pack = await fromZip(file, game);
    else pack = await fromFile(file);
    for (const st of pack.stages) st.source = st.source.trim();
    pack.source = pack.source.trim();
    if (!/^\s*(?:\/\/|#|\*)/.test(pack.source) && pack.source.length > MAX_SOURCE) throw new Error('光影包太大（单个着色器文件最多 1 MB）');
    validatePack(pack, game);
    const s = read();
    const id = pack.id;
    s.packs[id] = { id, name: pack.name.slice(0, 50), source: pack.source, stages: pack.stages, bytes: pack.stages.reduce((n, x) => n + x.source.length, 0), at: Date.now() };
    write(s);
    return s.packs[id];
  }

  function apply(id, game) {
    const s = read();
    const p = builtinPacks().find((x) => x.id === id) || s.packs[id];
    if (!p) return { ok: false, error: '找不到这个光影包' };
    const fx = game && game.renderer && game.renderer.fx;
    if (!fx || !fx.ok) return { ok: false, error: '这个浏览器 / 设备不支持光影后处理' };
    if (!fx.setPack(p)) return { ok: false, error: fx.customError || '光影着色器编译失败' };
    try { localStorage.setItem(ACTIVE, id); } catch (e) { }
    // the pack chain is the last step of the built-in post chain: use at least 低 while it is on
    if (!(game.settings.shaders > 0)) game.settings.shaders = 1;
    game.applySettings(); game.saveSettings();
    return { ok: true, pack: p };
  }
  function useBuiltin(game) {
    try { localStorage.removeItem(ACTIVE); } catch (e) { }
    if (game && game.renderer && game.renderer.fx) game.renderer.fx.setCustom('');
    // also switch the built-in post chain off (settings.shaders = 0): before, the level stayed at 1-4 and the
    // video settings still showed "光影：低/中…" after this button said it was closed
    if (game && game.settings) {
      game.settings.shaders = 0;
      if (typeof game.applySettings === 'function') game.applySettings();
      if (typeof game.saveSettings === 'function') game.saveSettings();
    }
  }
  function remove(id) {
    if (id === 'builtin_photon') return;
    const s = read();
    delete s.packs[id];
    write(s);
    if (activeId() === id) { try { localStorage.removeItem(ACTIVE); } catch (e) { } }
  }
  function pickFile(screen) {
    // iOS Safari: a custom accept list greys out .fsh / .zip picked from 文件; the mods screen already opens
    // the picker with no accept on iPhone/iPad. Use the same rule for shader packs.
    const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const inp = makeFileInput(iOS ? '' : '.zip,.fsh,.frag,.fs,.glsl,application/zip', () => { if (screen.game.ui.screen === screen) screen.layout(); });
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      inp.value = '';
      if (f) screen.importShader(f);
    };
    openFilePicker(inp);
  }

  class ShaderPacksScreen extends MenuScreen {
    constructor(game, parent) { super(game, '光影包'); this.parent = parent; this.pauses = game.state === 'play'; this.titleY = 18; this.note = 'Photon v1.4 已内置；导入 .fsh / .frag / .glsl 或 zip 会按 composite / deferred / final 顺序运行（gbuffers 与阴影 pass 跳过）。'; this.busy = false; }
    layout() {
      const u = this.game.ui, W = u.w, bw = Math.min(310, W - 32), x = Math.floor((W - bw) / 2);
      const packs = list(), rows = [];
      let y = 43;
      for (const p of packs.slice(0, 6)) {
        const delW = 38;
        if (p.builtin) {
          rows.push({ x, y, w: bw, h: 20, label: () => p.name + (p.active ? '（当前）' : ''), onClick: () => this.use(p.id) });
        } else {
          rows.push({ x, y, w: bw - delW - 4, h: 20, label: () => p.name + (p.active ? '（当前）' : ''), onClick: () => this.use(p.id) });
          rows.push({ x: x + bw - delW, y, w: delW, h: 20, label: '删除', onClick: () => this.del(p) });
        }
        y += 22;
      }
      const bottom = u.h - 28;
      const useY = Math.max(y + 8, bottom - 66);
      const widgets = [...rows,
        { x, y: useY, w: bw, h: 20, label: '关闭光影（使用原版画面）', onClick: () => this.builtin() },
        { x, y: useY + 22, w: bw, h: 20, label: this.busy ? '正在读取…' : '导入光影包…', enabled: !this.busy, onClick: () => pickFile(this) },
        { x, y: bottom, w: bw, h: 20, label: '完成', onClick: () => this.back() },
      ];
      this.noteY = Math.max(70, useY - 16);
      this.widgets = widgets;
    }
    drawExtra(ui) {
      if (!this.note) return;
      Font.center(ui.ctx, fitText(this.note, ui.w - 20), ui.w / 2, this.noteY || (ui.h - 88), this.noteColor || '#C8C8C8');
    }
    async importShader(f) {
      if (this.busy) return;
      this.busy = true; this.note = '正在读取『' + f.name + '』…'; this.noteColor = '#A0A0A0'; this.layout();
      try {
        const p = await importFile(f, this.game);
        this.busy = false;
        const r = apply(p.id, this.game);
        if (!r.ok) throw new Error(r.error);
        this.note = '已导入并启用：' + p.name; this.noteColor = '#80FF80';
      } catch (e) {
        this.busy = false;
        this.note = '导入失败：' + String(e && e.message || e).split('\n')[0].slice(0, 120);
        this.noteColor = '#FF7070';
        this.layout();
      }
    }
    use(id) {
      const r = apply(id, this.game);
      if (!r.ok) { this.note = r.error; this.noteColor = '#FF7070'; }
      else { this.note = '已启用：' + r.pack.name; this.noteColor = '#80FF80'; }
      this.layout();
    }
    builtin() { useBuiltin(this.game); this.note = '已关闭光影，使用原版画面。'; this.noteColor = '#80FF80'; this.layout(); }
    del(p) { const g = this.game; g.ui.open(new ConfirmScreen(g, '删除光影包', '删除「' + p.name + '」？', '删除', (yes) => { if (yes) { remove(p.id); if (g.renderer && g.renderer.fx) g.renderer.fx.setCustom(''); this.note = '已删除：' + p.name; this.noteColor = '#A0A0A0'; } g.ui.open(this); })); }
    back() { this.game.ui.open(this.parent); }
    onEsc() { this.back(); }
  }

  window.ShaderPacks = { list, current, importFile, apply, useBuiltin, remove, pickFile, fragment, validate, activeId };
  window.ShaderPacksScreen = ShaderPacksScreen;
})();
