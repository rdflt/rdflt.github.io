'use strict';
// ---------------------------------------------------------------------------
// TACZ 1.20.1 的 3D 枪模（Bedrock 几何 + UV 贴图）接入第一人称。
// 资源取自 tacz-1.20.1-1.0.0-beta.jar 的 tacz_default_gun 枪包：
//   - 13 把枪用 models/gun/lod 低模，RPG-7 没有低模，使用完整几何
//   - 纹理在 mods/tacz/textures，槽位图标在 mods/guns/textures
// 不运行 TACZ 的 Java 脚本：射击、弹匣、换弹仍由 js/modguns.js 的通用枪械层处理。
// ---------------------------------------------------------------------------
(function () {
  const IDS = ['ai_awp', 'ak47', 'db_long', 'db_short', 'deagle', 'glock_17', 'hk_g3', 'hk_mp5a5', 'm249', 'm4a1', 'm95', 'rpg7', 'uzi', 'vector45'];
  // 现有「战术枪械」的 9 把枪按外形接近的 TACZ 枪模显示
  const MAP = {
    car15: 'm4a1', m16: 'm4a1', l85: 'm4a1', mp5: 'hk_mp5a5', m9: 'glock_17',
    g3: 'hk_g3', tabukar: 'ak47', tabuksr: 'm95', pkm: 'm249',
  };
  const state = { r: null, cache: {}, loading: {}, warm: false };
  const D = Math.PI / 180;

  function modelId(def) {
    const g = def && def.gun; if (!g) return null;
    if (g.tacz && IDS.includes(g.tacz)) return g.tacz;
    return MAP[g.kind] || null;
  }

  // ---- Bedrock geometry -> vertex quads --------------------------------------
  function boneWorld(bones, name, memo) {
    if (memo[name]) return memo[name];
    const b = bones[name], pivot = b.pivot || [0, 0, 0], rot = b.rotation || [0, 0, 0];
    const local = M4.create();
    M4.translate(local, pivot[0], pivot[1], pivot[2]);
    if (rot[2]) M4.rotZ(local, rot[2] * D);
    if (rot[1]) M4.rotY(local, rot[1] * D);
    if (rot[0]) M4.rotX(local, rot[0] * D);
    M4.translate(local, -pivot[0], -pivot[1], -pivot[2]);
    const parent = b.parent ? boneWorld(bones, b.parent, memo) : M4.create();
    return (memo[name] = M4.mul(M4.create(), parent, local));
  }
  function xf(m, x, y, z) {
    // Bedrock geometry is in 1/16 block units; render.js's model VAO is in blocks
    return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / 16, (m[1] * x + m[5] * y + m[9] * z + m[13]) / 16,
      (m[2] * x + m[6] * y + m[10] * z + m[14]) / 16];
  }
  function xfn(m, x, y, z) {
    return [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];
  }
  function cubeMatrix(bone, c) {
    const p = c.pivot || c.origin || [0, 0, 0], rot = c.rotation || [0, 0, 0];
    if (!rot[0] && !rot[1] && !rot[2]) return bone;
    const m = M4.create();
    M4.translate(m, p[0], p[1], p[2]);
    if (rot[2]) M4.rotZ(m, rot[2] * D);
    if (rot[1]) M4.rotY(m, rot[1] * D);
    if (rot[0]) M4.rotX(m, rot[0] * D);
    M4.translate(m, -p[0], -p[1], -p[2]);
    return M4.mul(M4.create(), bone, m);
  }

  // [BL, BR, TR, TL] for each face, like render.js boxGeom's order
  const FACES = [
    { n: 'north', v: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]], nn: [0, 0, -1], axis: 'z0' },
    { n: 'south', v: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]], nn: [0, 0, 1], axis: 'z1' },
    { n: 'east', v: [[1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1]], nn: [1, 0, 0], axis: 'x1' },
    { n: 'west', v: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]], nn: [-1, 0, 0], axis: 'x0' },
    { n: 'up', v: [[1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]], nn: [0, 1, 0], axis: 'y1' },
    { n: 'down', v: [[1, 0, 1], [0, 0, 1], [0, 0, 0], [1, 0, 0]], nn: [0, -1, 0], axis: 'y0' },
  ];

  // default box UV (only used when a cube has uv: [u,v])
  function boxUV(u, v, w, h, d, face) {
    if (face === 'north') return [u + d, v + d, w, h];
    if (face === 'south') return [u + 2 * d + w, v + d, w, h];
    if (face === 'east') return [u, v + d, d, h];
    if (face === 'west') return [u + d + w, v + d, d, h];
    if (face === 'up') return [u + d, v, w, d];
    return [u + d + w, v, w, d];
  }

  function build(geo, twOverride, thOverride) {
    const g = geo['minecraft:geometry'][0] || geo;
    const desc = g.description || {}, tw = twOverride || desc.texture_width || 64, th = thOverride || desc.texture_height || 64;
    const bones = {};
    for (const b of g.bones || []) bones[b.name] = b;
    const memo = {}, data = [];
    let nq = 0;
    const pushFace = (a, b, c, d, uv, normal, mirror) => {
      let q = uv;
      if (mirror) q = [q[1], q[0], q[3], q[2]];
      const P = [a, b, c, d];
      const U = q;
      for (let i = 0; i < 4; i++) data.push(P[i][0], P[i][1], P[i][2], U[i][0], U[i][1], normal[0], normal[1], normal[2]);
      nq++;
    };
    const hide = (n) => /hand|positioning|camera|ground|fixed|muzzle|shell|idle_view|iron_view|refit_view|thirdperson/.test(n) ||
      (/^(rocket|mag_hand|group[3-6])$/.test(n) && g._id === 'rpg7');
    for (const b of g.bones || []) {
      if (!b.cubes || !b.cubes.length || hide(b.name || '') || (state.only && b.name !== state.only)) continue;
      const bw = boneWorld(bones, b.name, memo);
      for (const cube of b.cubes) {
        const inf = cube.inflate || 0, size = cube.size, org = cube.origin;
        const x0 = org[0] - inf, y0 = org[1] - inf, z0 = org[2] - inf;
        const x1 = org[0] + size[0] + inf, y1 = org[1] + size[1] + inf, z1 = org[2] + size[2] + inf;
        const cm = cubeMatrix(bw, cube);
        // local box corners; cube rotation has already been applied by cm
        for (const f of FACES) {
          const corners = f.v.map((v) => xf(cm, v[0] ? x1 : x0, v[1] ? y1 : y0, v[2] ? z1 : z0));
          const nrm = xfn(cm, f.nn[0], f.nn[1], f.nn[2]);
          let uv;
          if (Array.isArray(cube.uv)) {
            const r = boxUV(cube.uv[0] || 0, cube.uv[1] || 0, size[0], size[1], size[2], f.n);
            uv = [r[0] + r[2], r[1] + r[3], r[0], r[1]]; // boxUV gives [u,v,w,h]; make BL,BR,TR,TL in v-bottom order
          } else {
            const e = cube.uv && cube.uv[f.n];
            if (!e) continue;
            const u = (e.uv || [0, 0])[0], v = (e.uv || [0, 0])[1];
            const sz = e.uv_size || [size[0], f.n === 'up' || f.n === 'down' ? size[2] : size[1]];
            const u0 = u / tw, v0 = v / th, u1 = (u + (sz[0] || 0)) / tw, v1 = (v + (sz[1] || 0)) / th;
            uv = [[u0, v1], [u1, v1], [u1, v0], [u0, v0]];
          }
          const rot = eRot(cube, f.n);
          pushFace(corners[0], corners[1], corners[2], corners[3], uv, nrm, false);
        }
      }
    }
    return { data, nq };
  }
  // face uv rotation (rare; 0/90/180/270)
  function eRot(cube, face) {
    const e = cube.uv && !Array.isArray(cube.uv) ? cube.uv[face] : null;
    return e && e.rotation ? (e.rotation | 0) : 0;
  }

  async function load(id) {
    if (state.cache[id] || state.loading[id]) return state.loading[id];
    const p = (async () => {
      try {
        const r = state.r;
        const res = await fetch('mods/tacz/models/' + id + '.json');
        if (!res.ok) throw new Error('模型 ' + id + '：' + res.status);
        const geo = await res.json();
        geo._id = id;
        const im = await loadImage('mods/tacz/textures/' + id + '.png');
        // TACZ 的 128/256 px 贴图常配 64/128 的 texture_width：按真实图片尺寸归一化 UV，
        // 否则枪托、握把这些 UV 会落到透明区域，看起来只有枪管
        const mesh = build(geo, im.width || im.naturalWidth, im.height || im.naturalHeight);
        const tex = r.tex2D(im, false);
        r.gl.texParameteri(r.gl.TEXTURE_2D, r.gl.TEXTURE_MIN_FILTER, r.gl.LINEAR);
        r.gl.texParameteri(r.gl.TEXTURE_2D, r.gl.TEXTURE_MAG_FILTER, r.gl.LINEAR);
        const vao = r.modelVao(mesh.data);
        const b = { x0: 1e9, y0: 1e9, z0: 1e9, x1: -1e9, y1: -1e9, z1: -1e9 };
        for (let i = 0; i < mesh.data.length; i += 8) {
          const x = mesh.data[i], y = mesh.data[i + 1], z = mesh.data[i + 2];
          if (x < b.x0) b.x0 = x; if (y < b.y0) b.y0 = y; if (z < b.z0) b.z0 = z;
          if (x > b.x1) b.x1 = x; if (y > b.y1) b.y1 = y; if (z > b.z1) b.z1 = z;
        }
        state.cache[id] = { vao, n: mesh.data.length / 8, tex, b };
        return state.cache[id];
      } catch (e) {
        console.warn('[TACZ] 枪模加载失败', id, e);
        state.loading[id] = null;
        return null;
      }
    })();
    state.loading[id] = p;
    return p;
  }

  function ensure(id) {
    if (!id || state.cache[id] || state.loading[id]) return;
    load(id);
  }
  function ready(id) { return !!(id && state.cache[id]); }

  // ---- first-person placement -------------------------------------------------
  // The model's own origin is its stock/body; center it, scale by the model's height
  // to a held length, then put it before the right eye.
  function place(m, id, game, p, a, def) {
    const c = state.cache[id]; if (!c) return false;
    const b = c.b, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, cz = (b.z0 + b.z1) / 2;
    // keep the hand's view bob / swing rotations, drop the flat item's own placement
    M4.translate(m, -0.56, 0.52, 0.72);
    const zl = b.z1 - b.z0;
    const scale = id === 'rpg7' ? 0.50 : Math.max(0.38, Math.min(0.95, 1.25 / Math.max(zl, 0.6)));
    M4.translate(m, 0.32, -0.27, -1.62);
    M4.rotY(m, 30 * D);
    M4.rotX(m, -4 * D);
    M4.rotZ(m, -8 * D);
    M4.scale(m, scale, scale, scale);
    M4.translate(m, -cx, -cy, -cz);
    // recoil (one tick), reload lower, walking bob already in m
    if (p._gunKick && game.tickCount - p._gunKick < 5) {
      const k = 1 - (game.tickCount - p._gunKick) / 5;
      M4.translate(m, 0, 0, 0.055 * k);
      M4.rotX(m, -4 * k * D);
    }
    if (p._gunReload && p._gunReload.prof && p._gunReload.prof.baseKey === p._gunReload.prof.baseKey) {
      const left = Math.max(0, p._gunReload.until - game.tickCount);
      if (left > 0) { M4.translate(m, 0, -0.06, 0.02); M4.rotX(m, -14 * D); }
    }
    state.lastM = new Float32Array(m);
    return true;
  }

  function draw(r, id, m, env, light, vp) {
    const c = state.cache[id]; if (!c) return false;
    const name = 'tacz_' + id;
    if (!r.models[name]) r.models[name] = { parts: [{ name: 'gun', pivot: [0, 0, 0], mesh: { vao: c.vao, n: c.n } }] };
    if (r.entityTex[name] !== c.tex) r.entityTex[name] = c.tex;
    const gl = r.gl, cull = gl.isEnabled(gl.CULL_FACE), dep = gl.isEnabled(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE); gl.disable(gl.DEPTH_TEST); // 第一人称枪模：不让近处地形遮住枪身
    r.drawModel(name, name, m, null, light, env, { vp });
    if (typeof Skins !== 'undefined' && window.TaczGuns._game) {
      const am = M4.create();
      M4.translate(am, 1.18, -0.68, -2.0);
      M4.rotZ(am, -72 * D); M4.rotX(am, -8 * D);
      M4.scale(am, 0.34, 0.34, 0.34);
      r.drawModel('arm', 'steve', am, null, light, env, { vp });
    }
    if (dep) gl.enable(gl.DEPTH_TEST); if (cull) gl.enable(gl.CULL_FACE);
    return true;
  }

  function drawArm(r, game, p, env, light, vp) {
    if (typeof Skins === 'undefined') return;
    // same vanilla first-person arm as the empty hand (game.js drawHand, no held item)
    const am = M4.create();
    M4.translate(am, 0.64, -0.6, -0.72);
    M4.rotY(am, 45 * D);
    M4.translate(am, -1, 3.6, 3.5);
    M4.rotZ(am, 120 * D); M4.rotX(am, 200 * D); M4.rotY(am, -135 * D);
    M4.translate(am, 5.6, 0, 0);
    M4.translate(am, -6 / 16, 2 / 16, 0);
    M4.rotZ(am, Math.PI);
    M4.scale(am, 0.55, 0.55, 0.55);
    r.drawModel(Skins.armOf(game, false), Skins.texOf(game, p), am, null, light, env, { vp });
  }
  // 第一人称 3D 枪模用正交投影单独合成：不参与世界深度/近裁剪，枪托、握把不会被地形或相机裁掉
  function drawOverlay(r, id, env, light, aspect) {
    const c = state.cache[id]; if (!c) return false;
    const name = 'tacz_' + id;
    if (!r.models[name]) r.models[name] = { parts: [{ name: 'gun', pivot: [0, 0, 0], mesh: { vao: c.vao, n: c.n } }] };
    const b = c.b, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, cz = (b.z0 + b.z1) / 2;
    const zl = b.z1 - b.z0;
    const P = window.TACZ_POSE || {};
    const scale = P.scale || (id === 'rpg7' ? 0.46 : Math.max(0.30, Math.min(0.46, 0.9 / Math.max(zl, 0.6))));
    // 屏幕空间的 roll 要作用在投影矩阵上：对模型本身 rotZ 只会转枪的截面，枪身仍然横着，
    // 这正是之前“怎么调都像一根枪管”的根因。
    const o = M4.create();
    M4.ortho(o, -aspect, aspect, -1, 1, -10, 10);
    const vp = M4.create();
    const rz = M4.create();
    M4.rotZ(rz, (P.roll !== undefined ? P.roll : -38) * D);
    M4.mul(vp, rz, o);
    const m = M4.create();
    M4.translate(m, P.x !== undefined ? P.x : 0.66, P.y !== undefined ? P.y : -0.32, P.z !== undefined ? P.z : -2.0);
    M4.rotY(m, (P.yaw !== undefined ? P.yaw : 90) * D);
    M4.rotX(m, (P.pitch !== undefined ? P.pitch : -5) * D);
    M4.scale(m, scale, scale, scale);
    M4.translate(m, -cx, -cy, -cz);
    state.lastM = new Float32Array(m); state.lastOrtho = aspect;
    const gl = r.gl, dep = gl.isEnabled(gl.DEPTH_TEST), cull = gl.isEnabled(gl.CULL_FACE);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    r.drawModel(name, name, m, null, light, env, { vp });
    // 手：枪托处的右手 + 护木处的左手（皮肤模型，正交合成，和枪同一个屏幕空间）
    if (P.arms && typeof Skins !== 'undefined' && window.TaczGuns._game) {
      const g = window.TaczGuns._game, p = g.player;
      const tex = Skins.texOf(g, p);
      const arm = (left, ax, ay, az, az2) => {
        const am = M4.create();
        M4.translate(am, ax, ay, az);
        M4.rotZ(am, az2 * D); M4.rotX(am, -10 * D); M4.rotY(am, left ? 40 * D : -40 * D);
        M4.scale(am, 0.42, 0.42, 0.42);
        r.drawModel(Skins.armOf(g, left), tex, am, null, light, env, { vp });
      };
      // 右手在枪托（右下），左手在护木（靠准星），袖子方向沿枪身对角线
      arm(false, P.rx !== undefined ? P.rx : 0.78, P.ry !== undefined ? P.ry : -0.72, -2.0, P.rr !== undefined ? P.rr : -70);
      arm(true, P.lx !== undefined ? P.lx : 0.28, P.ly !== undefined ? P.ly : -0.33, -2.0, P.lr !== undefined ? P.lr : -20);
    }
    if (dep) gl.enable(gl.DEPTH_TEST); if (cull) gl.enable(gl.CULL_FACE);
    return true;
  }

  function debugOnly(id, only) {
    state.only = only || null; delete state.cache[id]; delete state.loading[id]; state.cache[id] = null; delete state.cache[id];
    load(id); return true;
  }

  function debugOrtho(points) {
    const m = state.lastM, aspect = state.lastOrtho; if (!m || !aspect) return null;
    const out = [];
    for (const q of points) {
      const x = m[0]*q[0]+m[4]*q[1]+m[8]*q[2]+m[12];
      const y = m[1]*q[0]+m[5]*q[1]+m[9]*q[2]+m[13];
      out.push({ x: ((x / aspect) * 0.5 + 0.5) * 1280, y: (0.5 - y * 0.5) * 720 });
    }
    return out;
  }

  function debugWhite(id, c) {
    const cache = state.cache[id], gl = state.r && state.r.gl;
    if (!cache || !gl) return false;
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(c || [255, 0, 255, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    cache.tex = t; return true;
  }

  function debugScreen(points) {
    const m = state.lastM; if (!m) return null;
    const aspect = (state.r.canvas.width / state.r.canvas.height);
    const f = 1 / Math.tan(35 * Math.PI / 180);
    const out = [];
    for (const q of points) {
      const x = m[0] * q[0] + m[4] * q[1] + m[8] * q[2] + m[12];
      const y = m[1] * q[0] + m[5] * q[1] + m[9] * q[2] + m[13];
      const z = m[2] * q[0] + m[6] * q[1] + m[10] * q[2] + m[14];
      out.push({ x: (x * f / aspect / -z * 0.5 + 0.5) * 1280, y: (0.5 - y * f / -z * 0.5) * 720, z, w: -z });
    }
    return out;
  }

  const api = window.TaczGuns = {
    IDS, MAP, modelId, drawArm, debugScreen, debugWhite, debugOnly, debugOrtho, drawOverlay, init(r) { if (!state.r) state.r = r; }, ensure, ready, load, draw, place,
    get(id) { return state.cache[id]; },
    debug(id) { return state.cache[id] ? { n: state.cache[id].n, b: state.cache[id].b } : null; },
    warm() { api.init(window.game && window.game.renderer); if (state.warm) return; state.warm = true; ['m4a1', 'ak47', 'glock_17', 'hk_mp5a5'].forEach((id) => load(id)); },
  };
})();
