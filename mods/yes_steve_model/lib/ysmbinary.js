/* =============================================================================
 * YSM legacy v3 二进制模型解析器
 *
 * 出处：YesSteveModel/YesSteveModel-Native（Apache-2.0）
 *   modules/legacy/src/v3/container/{model.h, decoder.cc}
 *
 * 明文格式（version < 19 的 legacy family）：
 *   u32 fixed version
 *   vector<u32> features
 *   map<u32, optional<GeoModel>>        geos      (key: 1=主 2=手臂 3=?)
 *   map<u32, optional<AnimationFile>>   anims     (key: 1=主 2=? 3=表情 4=tac 5=? 6=carryon)
 *   [v>=10] vector<optional<Controller>> + hashes
 *   [v>=3]  map<string, LegacyTexture>  textures
 *   [v>=11] sounds + hashes
 *
 * 输出：Bedrock geometry + animation JSON（ysm_lite 能直接吃的格式）
 * ========================================================================== */
'use strict';
(function (root) {
  class Reader {
    constructor(data) { this.d = data; this.p = 0; }
    get left() { return this.d.length - this.p; }
    u8() { return this.d[this.p++]; }
    fixedU32() {
      const v = (this.d[this.p] | (this.d[this.p + 1] << 8) |
        (this.d[this.p + 2] << 16) | (this.d[this.p + 3] << 24)) >>> 0;
      this.p += 4; return v;
    }
    varU32() {
      let v = 0;
      for (let i = 0; i < 5; i++) {
        const b = this.u8();
        v |= (b & 0x7F) << (i * 7);
        if (!(b & 0x80)) return v >>> 0;
      }
      throw new Error('varint 溢出');
    }
    bool() {
      const b = this.u8();
      if (b > 1) throw new Error('非法 bool: ' + b);
      return b !== 0;
    }
    f32() {
      const dv = new DataView(this.d.buffer, this.d.byteOffset + this.p, 4);
      const v = dv.getFloat32(0, true);
      this.p += 4; return v;
    }
    raw(n) { const v = this.d.subarray(this.p, this.p + n); this.p += n; return v; }
    /** 字符串：varint 长度 + UTF-8 */
    string() {
      const n = this.varU32();
      const s = this.d.subarray(this.p, this.p + n);
      this.p += n;
      return utf8Decode(s);
    }
    vector(fn) { const n = this.varU32(); const o = []; for (let i = 0; i < n; i++) o.push(fn()); return o; }
    mapV(kfn, vfn) { const n = this.varU32(); const o = {}; for (let i = 0; i < n; i++) { const k = kfn(); o[k] = vfn(); } return o; }
    optional(fn) { const t = this.varU32(); if (t > 1) throw new Error('非法 optional'); return t === 1 ? fn() : null; }
  }

  /* 优先用 TextDecoder；老 WebView 退回手写 */
  const TD = (typeof TextDecoder !== 'undefined') ? new TextDecoder('utf-8') : null;
  function utf8Decode(bytes) {
    if (TD) { try { return TD.decode(bytes); } catch (e) { } }
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    try { return decodeURIComponent(escape(s)); } catch (e) { return s; }
  }

  const vec3 = (r) => [r.f32(), r.f32(), r.f32()];
  const vertex = (r) => ({ pos: vec3(r), uv: [r.f32(), r.f32()] });
  const quad = (r) => ({ normal: vec3(r), vertices: [vertex(r), vertex(r), vertex(r), vertex(r)] });
  const cube = (r) => ({ quads: r.vector(() => quad(r)), zero: [r.bool(), r.bool(), r.bool()] });

  function extraInfo(r) {
    return {
      name: r.string(), tips: r.string(),
      extraAnimNames: r.vector(() => r.string()),
      authors: r.vector(() => r.string()),
      license: r.string(), free: r.bool(),
    };
  }
  const stringMap = (r) => r.mapV(() => r.string(), () => r.string());
  const stringVec = (r) => r.vector(() => r.string());

  function modelScript(r) {
    return { variables: stringMap(r), initialize: stringVec(r), preAnimation: stringVec(r) };
  }

  function geoProperties(r) {
    return {
      identifier: r.string(),
      textureHeight: r.f32(), textureWidth: r.f32(),
      visibleBoundsHeight: r.f32(), visibleBoundsWidth: r.f32(),
      visibleBoundsOffset: r.vector(() => r.f32()),
      heightScale: r.f32(), widthScale: r.f32(),
      extraInfo: r.optional(() => extraInfo(r)),
      script: modelScript(r),
    };
  }

  function bone(r) {
    const b = { parent: r.string() };
    b.cubes = r.vector(() => cube(r));
    b.name = r.string();
    b.dontRender = r.bool(); b.hidden = r.bool();
    b.cubesHidden = r.bool(); b.hideChildren = r.bool(); b.reset = r.bool();
    b.pivot = vec3(r); b.rotation = vec3(r);
    return b;
  }

  function geoModel(r) {
    const bones = r.vector(() => bone(r));
    const props = geoProperties(r);
    return { bones, properties: props };
  }

  /* 动画 */
  function molangValue(r) {
    const t = r.varU32();
    if (t === 2) return { type: 'string', v: r.string() };
    if (t === 1) return { type: 'double', v: r.f32() };
    return { type: 'none' };
  }
  const molangVec3 = (r) => [molangValue(r), molangValue(r), molangValue(r)];
  function boneKeyframe(r) {
    return { tick: r.f32(), easing: r.varU32(), pre: molangVec3(r), post: r.optional(() => molangVec3(r)) };
  }
  function boneAnimation(r) {
    return {
      bone: r.string(),
      rot: r.vector(() => boneKeyframe(r)),
      pos: r.vector(() => boneKeyframe(r)),
      scale: r.vector(() => boneKeyframe(r)),
    };
  }
  function instructionKf(r) { return { data: stringVec(r), tick: r.f32() }; }

  function animation(r, version) {
    const a = { name: r.string(), length: r.f32(), loop: r.varU32() };
    if (version >= 10) {
      a.startDelay = r.optional(() => molangValue(r));
      a.loopDelay = r.optional(() => molangValue(r));
      a.blendWeight = r.optional(() => molangValue(r));
      a.overridePrevious = r.optional(() => r.bool());
    }
    a.bones = r.vector(() => boneAnimation(r));
    a.instructions = r.vector(() => instructionKf(r));
    // v>=11 还有一段 sound_effects（EventKeyFrame = string + f32）。
    // 漏读会让下一个动画的字段全部错位 → 「非法 optional」。
    if (version >= 11) {
      a.sounds = r.vector(() => ({ data: r.string(), tick: r.f32() }));
    }
    return a;
  }
  const animationFile = (r, version) => r.vector(() => animation(r, version));

  /* 贴图：ReadBytes(varint 长度) + width + height（legacy_png 时无 encoding 字段） */
  /* ParseImage(r, legacyPng, version)
   *   legacyPng=true  → 老格式（player.textures 走这条），没有 encoding 字段
   *   legacyPng=false → current family 的贴图，v>=23 还要读 encoding + frame_count
   * 漏读这两个字段会让后面所有段整体错位（几何读成 0 个、meta 变 null）。 */
  function image(r, legacyPng, version) {
    const n = r.varU32();
    const bytes = r.raw(n);
    const width = r.varU32(), height = r.varU32();
    let encoding = 1, frameCount = 1;
    if (!legacyPng && version >= 23) {
      encoding = r.varU32();      // 1=RGBA 2=PNG 3=JPEG 4=WebP 5=AVIF
      frameCount = r.varU32();
    }
    return { bytes, width, height, encoding, frameCount };
  }
  function legacyTexture(r) {
    const uv = image(r, true, 0);
    const pbr = {};
    const n = r.varU32();
    for (let i = 0; i < n; i++) {
      const k = r.varU32();
      pbr[k] = image(r);
    }
    return { uv, pbr };
  }

  /* ── 转 Bedrock ── */
  const BONE_ROUND = (v) => Math.round(v * 10000) / 10000;

  /* 顶点法线 → Bedrock 面名 */
  function faceName(n) {
    const [x, y, z] = n;
    if (y > 0.5) return 'up';
    if (y < -0.5) return 'down';
    if (z < -0.5) return 'north';
    if (z > 0.5) return 'south';
    if (x < -0.5) return 'west';
    if (x > 0.5) return 'east';
    return null;
  }

  function geoToBedrock(geo, name) {
    const out = [];
    const p = geo.properties;
    const tw = p.textureWidth || 64, th = p.textureHeight || 64;
    const R = (v) => Math.round(v * 10000) / 10000;

    for (const b of geo.bones) {
      const cubes = [];
      for (const c of b.cubes) {
        if (!c.quads.length) continue;
        let mnx = Infinity, mny = Infinity, mnz = Infinity;
        let mxx = -Infinity, mxy = -Infinity, mxz = -Infinity;
        for (const q of c.quads) {
          for (const v of q.vertices) {
            if (v.pos[0] < mnx) mnx = v.pos[0];
            if (v.pos[1] < mny) mny = v.pos[1];
            if (v.pos[2] < mnz) mnz = v.pos[2];
            if (v.pos[0] > mxx) mxx = v.pos[0];
            if (v.pos[1] > mxy) mxy = v.pos[1];
            if (v.pos[2] > mxz) mxz = v.pos[2];
          }
        }
        // 顶点是「格」单位，Bedrock 的 origin/size 是 1/16 格
        const origin = [R(mnx * 16), R(mny * 16), R(mnz * 16)];
        const size = [R((mxx - mnx) * 16), R((mxy - mny) * 16), R((mxz - mnz) * 16)];

        /* ── 逐面 UV ────────────────────────────────────────────────
         * 这是关键：YSM 的每个面有**各自独立**的 UV 矩形，
         * 不能只取一个角点交给 Bedrock 自动展开 —— 那样每个面都会
         * 采样到错误区域，人变成一地彩色碎片（用户实测「纹理有问题」）。
         * 这里按 normal 认出是哪个面，取该面 4 个顶点的 u/v 包围盒，
         * 输出 Bedrock 1.12 的逐面格式 {uv:[u,v], uv_size:[w,h]}。 */
        const faceUV = {};
        let hasFace = false;
        for (const q of c.quads) {
          const fn = faceName(q.normal);
          if (!fn) continue;
          let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
          for (const v of q.vertices) {
            const uu = v.uv[0] * tw, vv = v.uv[1] * th;
            if (uu < u0) u0 = uu;
            if (uu > u1) u1 = uu;
            if (vv < v0) v0 = vv;
            if (vv > v1) v1 = vv;
          }
          if (!isFinite(u0)) continue;
          faceUV[fn] = { uv: [R(u0), R(v0)], uv_size: [R(u1 - u0), R(v1 - v0)] };
          hasFace = true;
        }

        const box = { origin, size };
        if (hasFace) box.uv = faceUV;
        else {
          // 兜底：没有可识别面时退回单点 UV
          const uv0 = c.quads[0].vertices[0].uv;
          box.uv = [R(uv0[0] * tw), R(uv0[1] * th)];
        }
        cubes.push(box);
      }
      const bo = { name: b.name };
      if (b.parent) bo.parent = b.parent;
      // pivot 原生就是 1/16 格单位
      bo.pivot = [R(b.pivot[0]), R(b.pivot[1]), R(b.pivot[2])];
      if (Math.abs(b.rotation[0]) > 1e-9 || Math.abs(b.rotation[1]) > 1e-9 || Math.abs(b.rotation[2]) > 1e-9) {
        bo.rotation = [R(b.rotation[0]), R(b.rotation[1]), R(b.rotation[2])];
      }
      if (cubes.length) bo.cubes = cubes;
      out.push(bo);
    }
    return {
      format_version: '1.12.0',
      'minecraft:geometry': [{
        description: {
          identifier: 'geometry.ysm_lite.' + name,
          texture_width: Math.round(tw), texture_height: Math.round(th),
          visible_bounds_width: p.visibleBoundsWidth,
          visible_bounds_height: p.visibleBoundsHeight,
          visible_bounds_offset: p.visibleBoundsOffset,
        },
        bones: out,
      }],
    };
  }

  const molangOut = (mv) => (mv.type === 'double' || mv.type === 'string') ? mv.v : 0;

  function keyframes(frames) {
    const out = {};
    for (const f of frames) {
      const t = String(Math.round(f.tick * 10000) / 10000);
      const pre = f.pre.map(molangOut);
      if (f.post) out[t] = { pre, post: f.post.map(molangOut) };
      else out[t] = pre;
    }
    return out;
  }

  function animToBedrock(list) {
    const anims = {};
    for (const a of list) {
      const bones = {};
      for (const ba of a.bones) {
        const ch = {};
        if (ba.rot.length) ch.rotation = keyframes(ba.rot);
        if (ba.pos.length) ch.position = keyframes(ba.pos);
        if (ba.scale.length) ch.scale = keyframes(ba.scale);
        if (Object.keys(ch).length) bones[ba.bone] = ch;
      }
      if (!Object.keys(bones).length) continue;   // 没有骨骼轨的 clip 模组会丢
      // Infinity 写进 JSON 会让 JSON.parse 整个失败
      let len = a.length;
      if (!isFinite(len)) len = 0;
      const clip = { animation_length: len, loop: a.loop === 1, bones };
      if (a.instructions.length) {
        const tl = {};
        for (const ins of a.instructions) tl[String(Math.round(ins.tick * 10000) / 10000)] = ins.data.slice();
        if (Object.keys(tl).length) clip.timeline = tl;
      }
      anims[a.name] = clip;
    }
    return { format_version: '1.8.0', animations: anims };
  }

  /* ExtraAnimationButton 结构（v>=12），本模组不用，尽力跳过 */
  function skipExtraButton(r, version) {
    r.string();            // id
    r.string();            // name
    r.string();            // sound
    const nf = r.varU32(); // forms
    for (let i = 0; i < nf; i++) {
      r.string(); r.string(); r.string(); r.string();   // type/title/desc/value
      r.f32(); r.f32(); r.f32();                        // step/min/max
      stringMap(r);                                     // labels
    }
  }

  /* ── 动画控制器（本模组暂不使用，但必须正确跳过）──
   * v>=10 的模型在动画段之后紧跟 controller 段，
   * 结构：vector<optional<AnimationControllerFile>> + stringSourceHashMap。
   * 不解析它就读不到后面的贴图和元数据（会 truncated）。 */
  function blendTransition(r, version) {
    if (version < 15) { r.f32(); return; }
    const lin = r.optional(() => r.f32());
    if (lin === null) {
      const n = r.varU32();
      for (let i = 0; i < n; i++) { r.f32(); r.f32(); }
    }
  }
  function controllerState(r, version) {
    r.vector(() => { r.string(); r.string(); });          // animations
    r.vector(() => { r.string(); r.string(); });          // transitions
    r.vector(() => r.string());                            // on_entry
    r.vector(() => r.string());                            // on_exit
    blendTransition(r, version);
    r.bool();                                              // blend_via_shortest_path
    if (version >= 28) r.vector(() => r.string());         // sound_effects
  }
  function animationController(r, version) {
    r.string();                                            // initial_state
    const n = r.varU32();                                  // states map
    for (let i = 0; i < n; i++) { r.string(); controllerState(r, version); }
  }
  function animationControllerFile(r, version) {
    const n = r.varU32();                                  // controllers map
    for (let i = 0; i < n; i++) { r.string(); animationController(r, version); }
  }

  /* ═══════════════════════════════════════════════════════════════════
   * version >= 19 的「current family」结构（官方 ParseCurrentFamily）
   *
   * 和 legacy family 完全不同：每个资源前面多一个 source_hash，
   * 而且顺序是 common → vehicles/projectiles → player → info。
   *
   *   ParseCommonAssets   sounds / user_functions / languages
   *   [v>=27] vehicles vec / projectiles vec
   *   [v<27]  projectiles map / [v>=21] vehicles map
   *   player              animations / controllers / textures / geo_models
   *   info                hash + optional metadata + properties + ...
   * ═══════════════════════════════════════════════════════════════════ */

  /** WithSourceHash<T>：先一个 hash 字符串，再是值 */
  function withHash(r, readValue) {
    r.string();          // source_hash（我们不用，但要跳过）
    return readValue();
  }

  /** 声音表。注意 current family 里是 WithSourceHash<LegacySound>：
   *   key + source_hash + 声音字节串 —— 比 legacy family 多一个 hash 前缀，
   *   漏读会让后面的 functions 计数直接读飞（实测读出 311756）。 */
  function skipSoundMap(r) {
    const n = r.varU32();
    for (let i = 0; i < n; i++) {
      r.string();          // key
      r.string();          // source_hash
      r.raw(r.varU32());   // 声音字节
    }
  }

  function parseCommonAssets(r) {
    skipSoundMap(r);                                  // sounds
    // user_functions: map<string, WithSourceHash<string>>
    let n = r.varU32();
    for (let i = 0; i < n; i++) { r.string(); withHash(r, () => r.string()); }
    // languages: map<string, WithSourceHash<LanguageFile>>
    n = r.varU32();
    for (let i = 0; i < n; i++) {
      r.string();
      withHash(r, () => { const m = r.varU32(); for (let k = 0; k < m; k++) { r.string(); r.string(); } });
    }
  }

  /** TextureSet = WithSourceHash<Image> + pbr map */
  function parseTextureSet(r, version) {
    const img = withHash(r, () => image(r, false, version));
    const np = r.varU32();
    for (let i = 0; i < np; i++) { r.varU32(); withHash(r, () => image(r, false, version)); }
    return img;
  }

  /** ReplaceModel（载具/投射物替换）：optional 各段 + texture + geo */
  function skipReplaceModel(r, version) {
    r.optional(() => withHash(r, () => animationFile(r, version)));     // animation
    if (version >= 22) r.optional(() => withHash(r, () => animationControllerFile(r, version)));
    parseTextureSet(r, version);                                         // texture
    withHash(r, () => geoModel(r));                                      // geo
    const nm = r.varU32();                                               // match 列表
    for (let i = 0; i < nm; i++) r.string();
  }

  function parseCurrentFamily(r, version) {
    parseCommonAssets(r);

    if (version >= 27) {
      let n = r.varU32(); for (let i = 0; i < n; i++) skipReplaceModel(r, version);   // vehicles
      n = r.varU32(); for (let i = 0; i < n; i++) skipReplaceModel(r, version);       // projectiles
    } else {
      let n = r.varU32(); for (let i = 0; i < n; i++) { r.string(); skipReplaceModel(r, version); }  // projectiles
      if (version >= 21) { n = r.varU32(); for (let i = 0; i < n; i++) { r.string(); skipReplaceModel(r, version); } }
    }

    // ── player ──
    const geos = {}, anims = {}, textures = {};
    const hasPlayer = r.varU32();
    if (hasPlayer) {
      // animations: map<PlayerAnimationType, WithSourceHash<AnimationFile>>
      let n = r.varU32();
      for (let i = 0; i < n; i++) {
        const k = r.varU32();
        anims[k] = withHash(r, () => animationFile(r, version));
      }
      // controllers
      n = r.varU32();
      for (let i = 0; i < n; i++) { r.string(); withHash(r, () => animationControllerFile(r, version)); }
      // textures: map<string, TextureSet>
      n = r.varU32();
      for (let i = 0; i < n; i++) {
        const nm = r.string();
        textures[nm] = { uv: parseTextureSet(r, version), pbr: {} };
      }
      // geo_models: map<PlayerModelType, WithSourceHash<GeoModel>>
      n = r.varU32();
      for (let i = 0; i < n; i++) {
        const k = r.varU32();
        geos[k] = withHash(r, () => geoModel(r));
      }
    }

    // ── info ──
    let meta = null;
    try {
      r.string();                                        // info.hash
      meta = r.optional(() => {
        const m = {};
        m.name = r.string();
        m.tips = r.string();
        m.license = { type: r.string(), description: r.string() };
        m.authors = r.vector(() => ({
          name: r.string(), role: r.string(),
          contact: stringMap(r), comment: r.string(),
        }));
        m.links = stringMap(r);
        return m;
      });
      // properties（跳过）
      r.f32(); r.f32();
      stringMap(r);
      if (version >= 12) { const nb = r.varU32(); for (let i = 0; i < nb; i++) skipExtraButton(r, version); }
    } catch (e) {
      console.warn('[ysmbinary] current-family 元数据解析失败（不影响模型）:', e && e.message);
    }

    return { version, geos, anims, textures, meta, truncated: false };
  }

  /* ── 顶层解析 ── */
  function parseModel(data) {
    const r = new Reader(data);
    const version = r.fixedU32();
    if (version < 1 || version > 32) throw new Error('不支持的模型版本: ' + version);
    // v>=19 是完全不同的结构（current family），单独走
    if (version >= 19) return parseCurrentFamily(r, version);
    r.vector(() => r.varU32());                    // features

    const geos = {};
    const ng = r.varU32();
    for (let i = 0; i < ng; i++) {
      const k = r.varU32();
      const opt = r.varU32();
      if (opt) geos[k] = geoModel(r);
    }
    const anims = {};
    const na = r.varU32();
    for (let i = 0; i < na; i++) {
      const k = r.varU32();
      const t = r.varU32();
      if (!t) continue;
      try {
        anims[k] = animationFile(r, version);
      } catch (e) {
        // 某个动画组解析失败不该让整个模型报废：
        // 记下来，后面的段（贴图/元数据）还能继续读就继续。
        console.warn('[ysmbinary] 动画组 ' + k + ' 解析失败（v' + version + '）:', e && e.message);
        throw e;
      }
    }
    // v>=10：controller 段（本模组不用，但必须正确跳过，否则后面全错位）
    const controllers = [];
    if (version >= 10) {
      const nc = r.varU32();
      for (let i = 0; i < nc; i++) {
        const t = r.varU32();
        if (!t) { controllers.push(null); continue; }
        try { animationControllerFile(r, version); controllers.push(1); }
        catch (e) {
          console.warn('[ysmbinary] controller 段解析失败（v' + version + '），后续资源可能缺失:', e && e.message);
          return { version, geos, anims, textures: {}, meta: null, controllers, truncated: true };
        }
      }
      r.mapV(() => r.string(), () => r.string());   // controller hashes
    }
    const textures = {};
    if (version >= 3) {
      const nt = r.varU32();
      for (let i = 0; i < nt; i++) {
        const nm = r.string();
        textures[nm] = legacyTexture(r);
      }
    }

    /* ── 模型信息（名称/作者/许可/tips）──────────────────────────────
     * 这些**不在几何里**（geos[1].properties.extraInfo 通常是 null），
     * 而在 textures 之后的一大段里。顺序（legacy family, version<19）：
     *   [v>=11] sounds + hashes
     *   [v>=16] functions + hashes
     *   [v>=18] languages + hashes
     *   [v>=4]  author_avatars
     *           geo_hashes / animation_hashes / texture_hashes
     *           info.hash → optional info{ optional metadata, properties }
     *           [v>=6] optional export_info
     * 全段容错：解析失败只是拿不到元数据，模型照常能用。 */
    let meta = null;
    try {
      // 声音 / 函数 / 语言（都跳过，本模组不用）
      if (version >= 11) {
        const ns = r.varU32();
        for (let i = 0; i < ns; i++) { r.string(); r.raw(r.varU32()); }
        stringMap(r);                                  // sound hashes
      }
      if (version >= 16) { stringMap(r); stringMap(r); }   // functions + hashes
      if (version >= 18) { const nl = r.varU32(); for (let i = 0; i < nl; i++) { r.string(); stringMap(r); } stringMap(r); }

      // 作者头像
      if (version >= 4) {
        const na = r.varU32();
        for (let i = 0; i < na; i++) { r.string(); image(r); }
      }
      // 几何 / 动画 / 贴图 的 hash 表（跳过）
      let n = r.varU32(); for (let i = 0; i < n; i++) { r.varU32(); r.string(); }
      n = r.varU32(); for (let i = 0; i < n; i++) { r.varU32(); r.string(); }
      if (version >= 3) {
        n = r.varU32();
        for (let i = 0; i < n; i++) { r.string(); r.string(); const np = r.varU32(); for (let k = 0; k < np; k++) { r.varU32(); r.string(); } }
      } else {
        stringMap(r);
      }

      // info.hash + optional info
      r.string();
      if (version >= 2) {
        meta = r.optional(() => {
          // LegacyInfo = { optional metadata, properties }
          const md = r.optional(() => {
            const m = {};
            m.name = r.string();
            m.tips = r.string();
            m.license = { type: r.string(), description: r.string() };
            m.authors = r.vector(() => ({
              name: r.string(), role: r.string(),
              contact: stringMap(r), comment: r.string(),
            }));
            m.links = stringMap(r);
            return m;
          });
          // properties（跳过）
          r.f32(); r.f32();
          stringMap(r);
          if (version >= 12) { const nb = r.varU32(); for (let i = 0; i < nb; i++) skipExtraButton(r, version); }
          return md;
        });
      }
    } catch (e) {
      console.warn('[ysmbinary] metadata 解析失败（不影响模型）:', e && e.message);
    }

    return { version, geos, anims, textures, meta, truncated: false };
  }

  root.YSMBin = { Reader, parseModel, geoToBedrock, animToBedrock };
})(typeof window !== 'undefined' ? window : globalThis);
