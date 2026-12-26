/* =============================================================================
 * YSM legacy v3 容器解密（纯 JS）
 *
 * 出处：YesSteveModel/YesSteveModel-Native（Apache-2.0）
 *   modules/legacy/src/v3/codec/{envelope,chacha,deobfuscator,dirty_zstd,
 *                                 modified_city_hash}.cc
 *
 * 算法链：
 *   文件尾 64 字节 = password(56) + ModifiedCityHash64 校验(8)
 *     password ─┬─ ModifiedCityHash64WithSeed(11973692811708214211) → ChaCha 参数
 *               └─ ModifiedCityHash64WithSeed(14994677486147417374) → MT19937_64 种子
 *   内容区 → ChaCha20 解密 → Deobfuscator(XOR) → dirty-zstd 还原 → fzstd 解压 → 明文
 *
 * 明文是官方自有二进制格式，见 ysmbin 解析（main.js 侧）。
 * ========================================================================== */
'use strict';
(function (root) {
  const M64 = (1n << 64n) - 1n;
  const u64 = (v) => BigInt.asUintN(64, v);

  /* ─────────────── ModifiedCityHash64 ─────────────── */
  const k0 = 0xE4986A230E5AAA17n;
  const k1 = 0x91AF10802CAB25A5n;
  const k2 = 0xAF29CE778879D9C7n;
  const kMul = 16001129912037256081n;

  const dv = new DataView(new ArrayBuffer(8));

  function fetch64(b, o) {
    let v = 0n;
    for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[o + i]);
    return v;
  }
  function fetch32(b, o) {
    return BigInt((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0);
  }
  function rot(v, s) {
    if (s === 0) return u64(v);
    return u64((v >> BigInt(s)) | (v << BigInt(64 - s)));
  }
  function shiftMix(v) { return u64(v ^ (v >> 47n)); }
  function bswap64(v) {
    v = u64(v);
    let r = 0n;
    for (let i = 0; i < 8; i++) { r = (r << 8n) | ((v >> BigInt(i * 8)) & 0xffn); }
    return r;
  }
  function hl16(hi, lo, mul) {
    mul = mul === undefined ? kMul : mul;
    let a = u64(u64(lo ^ hi) * mul);
    a = u64(a ^ (a >> 47n));
    let b = u64(u64(hi ^ a) * mul);
    b = u64(b ^ (b >> 47n));
    return u64(b * mul);
  }
  function hl16_3(u, v, mul) {
    let a = u64(u64(u ^ v) * mul);
    a = u64(a ^ (a >> 47n));
    let b = u64(u64(v ^ a) * mul);
    b = u64(b ^ (b >> 47n));
    return u64(b * mul);
  }
  function len0to16(d, n) {
    if (n >= 8) {
      const mul = u64(k2 + BigInt(n) * 2n);
      const a = u64(fetch64(d, 0) + k2);
      const b = fetch64(d, n - 8);
      const c = u64(u64(rot(b, 37) * mul) + a);
      const e = u64(u64(rot(a, 25) + b) * mul);
      return hl16_3(c, e, mul);
    }
    if (n >= 4) {
      const mul = u64(k2 + BigInt(n) * 2n);
      const a = fetch32(d, 0);
      return hl16_3(u64(BigInt(n) + (a << 3n)), fetch32(d, n - 4), mul);
    }
    if (n !== 0) {
      const a = BigInt(d[0]);
      const b = BigInt(d[n >> 1]);
      const c = BigInt(d[n - 1]);
      const y = (a + (b << 8n)) & 0xFFFFFFFFn;
      const z = (BigInt(n) + (c << 2n)) & 0xFFFFFFFFn;
      return u64(shiftMix(u64((y * k2) ^ (z * k0))) * k2);
    }
    return k2;
  }
  function len17to32(d, n) {
    const mul = u64(k2 + BigInt(n) * 2n);
    const a = u64(fetch64(d, 0) * k1);
    const b = fetch64(d, 8);
    const c = u64(fetch64(d, n - 8) * mul);
    const e = u64(fetch64(d, n - 16) * k2);
    return hl16_3(
      u64(rot(u64(a + b), 43) + rot(c, 30) + e),
      u64(a + rot(u64(b + k2), 18) + c),
      mul);
  }
  function weak(w, x, y, z, a, b) {
    a = u64(a + w);
    b = rot(u64(b + a + z), 21);
    const c = a;
    a = u64(a + x + y);
    b = u64(b + rot(a, 44));
    return [u64(a + z), u64(b + c)];
  }
  function weakp(d, o, a, b) {
    return weak(fetch64(d, o), fetch64(d, o + 8), fetch64(d, o + 16), fetch64(d, o + 24), a, b);
  }
  function len33to64(d, n) {
    const mul = u64(k2 + BigInt(n) * 2n);
    let a = u64(fetch64(d, 0) * k2);
    const b = fetch64(d, 8);
    const c = fetch64(d, n - 24);
    const dd = fetch64(d, n - 32);
    const e = u64(fetch64(d, 16) * k2);
    const f = u64(fetch64(d, 24) * 9n);
    const g = fetch64(d, n - 8);
    const h = u64(fetch64(d, n - 16) * mul);
    const u = u64(rot(u64(a + g), 43) + u64(u64(rot(b, 30) + c) * 9n));
    const v = u64(u64(u64(a + g) ^ dd) + f + 1n);
    const w = u64(bswap64(u64(u64(u + v) * mul)) + h);
    const x = u64(rot(u64(e + f), 42) + c);
    const y = u64(u64(bswap64(u64(u64(v + w) * mul)) + g) * mul);
    const z = u64(e + f + c);
    a = u64(bswap64(u64(u64(u64(x + z) * mul) + y)) + b);
    const bb = u64(shiftMix(u64(u64(u64(z + a) * mul) + dd + h)) * mul);
    return u64(bb + x);
  }
  function mch64(data) {
    const d = data, n = d.length;
    if (n <= 16) return len0to16(d, n);
    if (n <= 32) return len17to32(d, n);
    if (n <= 64) return len33to64(d, n);
    const tail = d.subarray(n - 64);
    let x = fetch64(tail, 24);
    let y = u64(fetch64(tail, 48) + fetch64(tail, 8));
    let z = hl16(u64(fetch64(tail, 16) + BigInt(n)), fetch64(tail, 40));
    let v = weakp(tail, 0, BigInt(n), z);
    let w = weakp(tail, 32, u64(y + k1), x);
    const loop = (n - 1) & ~63;
    for (let off = 0; off < loop; off += 64) {
      if (off === 0) x = u64(x * k1 + fetch64(d, off));
      x = u64(rot(u64(x + y + v[0] + fetch64(d, off + 8)), 37) * k1);
      y = u64(rot(u64(y + v[1] + fetch64(d, off + 48)), 42) * k1);
      x = u64(x ^ w[1]);
      y = u64(y + v[0] + fetch64(d, off + 40));
      z = u64(rot(u64(z + w[0]), 33) * k1);
      v = weakp(d, off, u64(v[1] * k1), u64(x + w[0]));
      w = weakp(d, off + 32, u64(z + w[1]), u64(y + fetch64(d, off + 16)));
      const t = z; z = x; x = t;
    }
    // 注意用 hl16(hi, lo) 而不是 hl16_3 —— 两者参数语义交叉，换错就全错
    return hl16(u64(hl16(v[0], w[0]) + u64(shiftMix(y) * k1) + z), u64(hl16(v[1], w[1]) + x));
  }
  function mch64Seed(data, seed) {
    // ModifiedCityHash64WithSeed = HashLen16(high, low) 两参数版：
    //   high = ModifiedCityHash64(bytes) - k2,  low = seed
    // 注意两参数版最后还要再乘一次 kMul（三参数版没有这步）——
    // 漏了这一步算出来的 key 全错，但 hash 校验又是对的，很难发现。
    const high = u64(mch64(data) - k2);
    const low = u64(seed);
    let a = u64(u64(low ^ high) * kMul);
    a = u64(a ^ (a >> 47n));
    let b = u64(u64(high ^ a) * kMul);
    b = u64(b ^ (b >> 47n));
    return u64(b * kMul);
  }

  /* ─────────────── MT19937-64 ─────────────── */
  const MT_NN = 312, MT_MM = 156;
  const MT_MATRIX_A = 0xB5026F5AA96619E9n;
  const MT_UM = 0xFFFFFFFF80000000n, MT_LM = 0x7FFFFFFFn;

  class MT19937_64 {
    constructor(seed) {
      this.mt = new Array(MT_NN).fill(0n);
      this.mt[0] = u64(seed);
      for (let i = 1; i < MT_NN; i++) {
        this.mt[i] = u64(6364136223846793005n * u64(this.mt[i - 1] ^ (this.mt[i - 1] >> 62n)) + BigInt(i));
      }
      this.mti = MT_NN;
    }
    next() {
      if (this.mti >= MT_NN) {
        let i;
        for (i = 0; i < MT_NN - MT_MM; i++) {
          const x = u64((this.mt[i] & MT_UM) | (this.mt[i + 1] & MT_LM));
          this.mt[i] = u64(this.mt[i + MT_MM] ^ (x >> 1n) ^ ((x & 1n) ? MT_MATRIX_A : 0n));
        }
        for (; i < MT_NN - 1; i++) {
          const x = u64((this.mt[i] & MT_UM) | (this.mt[i + 1] & MT_LM));
          this.mt[i] = u64(this.mt[i + (MT_MM - MT_NN)] ^ (x >> 1n) ^ ((x & 1n) ? MT_MATRIX_A : 0n));
        }
        const x = u64((this.mt[MT_NN - 1] & MT_UM) | (this.mt[0] & MT_LM));
        this.mt[MT_NN - 1] = u64(this.mt[MT_MM - 1] ^ (x >> 1n) ^ ((x & 1n) ? MT_MATRIX_A : 0n));
        this.mti = 0;
      }
      let x = this.mt[this.mti++];
      x = u64(x ^ ((x >> 29n) & 0x5555555555555555n));
      x = u64(x ^ ((x << 17n) & 0x71D67FFFEDA60000n));
      x = u64(x ^ ((x << 37n) & 0xFFF7EEE000000000n));
      x = u64(x ^ (x >> 43n));
      return x;
    }
  }

  /* ─────────────── Deobfuscator ─────────────── */
  const XOR_SEED = 14994677486147417473n;

  class Deobfuscator {
    constructor(password) {
      this.rng = new MT19937_64(mch64Seed(password, XOR_SEED));
      this.random = 0n;
      this.available = 0;
      this.saltHeader = new Uint8Array(2);
      this.saltHeaderSize = 0;
      this.saltRemaining = 0;
    }
    apply(bytes) {
      const b = bytes;
      const n = b.length;
      let off = 0;
      while (off < n && this.available !== 0) {
        b[off] ^= Number(this.random & 0xffn);
        this.random >>= 8n; this.available--; off++;
      }
      const bulkEnd = off + Math.floor((n - off) / 8) * 8;
      while (off !== bulkEnd) {
        let mask = this.rng.next();
        for (let i = 0; i < 8; i++) { b[off + i] ^= Number(mask & 0xffn); mask >>= 8n; }
        off += 8;
      }
      while (off < n) {
        if (this.available === 0) { this.random = this.rng.next(); this.available = 8; }
        b[off] ^= Number(this.random & 0xffn);
        this.random >>= 8n; this.available--; off++;
      }
      off = 0;
      if (this.saltHeaderSize !== 2) {
        const cnt = Math.min(2 - this.saltHeaderSize, n);
        for (let i = 0; i < cnt; i++) this.saltHeader[this.saltHeaderSize + i] = b[i];
        this.saltHeaderSize += cnt; off += cnt;
        if (this.saltHeaderSize === 2) {
          this.saltRemaining = (this.saltHeader[0] | (this.saltHeader[1] << 8)) & 0x3FF;
        }
      }
      if (this.saltHeaderSize === 2 && this.saltRemaining !== 0) {
        const skip = Math.min(this.saltRemaining, n - off);
        this.saltRemaining -= skip; off += skip;
      }
      return b.subarray(off);
    }
  }

  /* ─────────────── ChaCha20（含 HChaCha20 派生） ─────────────── */
  const PARAM_SEED = 11973692811708214211n;
  const M32 = 0xFFFFFFFF;

  function rotl32(x, n) { return ((x << n) | (x >>> (32 - n))) >>> 0; }
  function qr(s, a, b, c, d) {
    s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 16);
    s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 12);
    s[a] = (s[a] + s[b]) >>> 0; s[d] = rotl32(s[d] ^ s[a], 8);
    s[c] = (s[c] + s[d]) >>> 0; s[b] = rotl32(s[b] ^ s[c], 7);
  }
  function roundsFn(s, n) {
    const st = s.slice();
    for (let i = 0; i < n; i += 2) {
      qr(st, 0, 4, 8, 12); qr(st, 1, 5, 9, 13); qr(st, 2, 6, 10, 14); qr(st, 3, 7, 11, 15);
      qr(st, 0, 5, 10, 15); qr(st, 1, 6, 11, 12); qr(st, 2, 7, 8, 13); qr(st, 3, 4, 9, 14);
    }
    return st;
  }
  function le32(b, o) {
    return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  }

  class YsmChaCha {
    constructor(password) {
      const p = mch64Seed(password, PARAM_SEED);
      this.blockCount = Number(p % 64n) + 64;
      this.rounds = (Number(p % 3n) + 1) * 10;
      const h = [0x61707865, 0x3320646e, 0x79622d32, 0x6b206574];
      for (let i = 0; i < 8; i++) h.push(le32(password, i * 4));
      for (let i = 0; i < 4; i++) h.push(le32(password, 32 + i * 4));
      const hh = roundsFn(h, this.rounds);
      this.state = [
        0x61707865, 0x3320646e, 0x79622d32, 0x6b206574,
        hh[0], hh[1], hh[2], hh[3], hh[12], hh[13], hh[14], hh[15],
        0, 0, le32(password, 48), le32(password, 52),
      ];
    }
    nextChunkSize() { return this.blockCount * 64; }
    _xor(data) {
      const out = new Uint8Array(data.length);
      const st = this.state.slice();
      let off = 0;
      while (off < data.length) {
        const w = roundsFn(st, this.rounds);
        for (let i = 0; i < 16; i++) w[i] = (w[i] + st[i]) >>> 0;
        const cnt = Math.min(64, data.length - off);
        for (let i = 0; i < cnt; i++) {
          out[off + i] = data[off + i] ^ ((w[i >> 2] >>> ((i & 3) * 8)) & 0xff);
        }
        off += cnt;
        // ⚠ 必须用 BigInt 累加：Number 超过 2^53 会丢精度
        //   （counter 是 64 位，一块左右就超过，之后所有块全错）
        const c = (BigInt(st[12] >>> 0) | (BigInt(st[13] >>> 0) << 32n)) + 1n;
        st[12] = Number(c & 0xFFFFFFFFn);
        st[13] = Number((c >> 32n) & 0xFFFFFFFFn);
      }
      for (let i = 0; i < 16; i++) this.state[i] = st[i];
      return out;
    }
    decrypt(data, completeChunk) {
      const out = this._xor(data);
      if (!completeChunk) return out;
      const p = mch64Seed(out, PARAM_SEED);
      this.blockCount = Number(p % 64n) + 64;
      this.rounds = (Number(p % 3n) + 1) * 10;
      // 用解密后的字节重写 state[4..15]：先取小端，再逐字节 XOR parameters
      const mut = new Uint8Array(48);
      for (let i = 0; i < 12; i++) {
        const v = this.state[i + 4];
        mut[i * 4] = v & 0xff; mut[i * 4 + 1] = (v >>> 8) & 0xff;
        mut[i * 4 + 2] = (v >>> 16) & 0xff; mut[i * 4 + 3] = (v >>> 24) & 0xff;
      }
      for (let i = 0; i < 48; i++) {
        mut[i] ^= Number((p >> BigInt((i % 8) * 8)) & 0xffn);
      }
      for (let i = 0; i < 12; i++) this.state[i + 4] = le32(mut, i * 4);
      return out;
    }
  }

  /* ─────────────── dirty-zstd → 标准 zstd ─────────────── */
  const HEADER_SALT = 0xD4E9;

  function rebuildZstd(z) {
    const desc = z[4];
    const single = (desc >> 5) & 1;
    const did = [0, 1, 2, 4][desc & 3];
    const cf = desc >> 6;
    const cs = (cf === 0) ? (single ? 1 : 0) : (1 << cf);
    const hdr = 5 + (single ? 0 : 1) + did + cs;
    const checksum = (desc & 0x04) !== 0;

    const chunks = [z.subarray(0, hdr)];
    let pos = hdr;
    let total = hdr;
    while (pos + 3 <= z.length) {
      const d0 = z[pos], d1 = z[pos + 1], d2 = z[pos + 2];
      const v = d0 | (d1 << 8) | (d2 << 16);
      const last = (v & 0x80) !== 0;
      const dt = (v >> 5) & 3;
      if (dt === 2) break;                       // 保留类型：数据异常，停止
      const size = (((v & 0x1F) << 16) | (((v >> 8) ^ HEADER_SALT) & 0xffff)) >>> 0;
      const stdType = dt === 0 ? 2 : (dt === 1 ? 1 : 0);
      const std = ((last ? 1 : 0) | (stdType << 1) | (size << 3)) >>> 0;
      const pay = dt === 1 ? 1 : size;
      if (pos + 3 + pay > z.length) break;       // 尾部不完整，停止
      chunks.push(new Uint8Array([std & 0xff, (std >>> 8) & 0xff, (std >>> 16) & 0xff]));
      chunks.push(z.subarray(pos + 3, pos + 3 + pay));
      total += 3 + pay;
      pos += 3 + pay;
      if (last) {
        if (checksum && pos + 4 <= z.length) {
          chunks.push(z.subarray(pos, pos + 4));
          total += 4;
        }
        break;
      }
    }
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }

  /* ─────────────── 顶层：解密 .ysm ─────────────── */
  const V3_MAGIC = [0xEF, 0xBB, 0xBF, 0x59, 0x53, 0x47, 0x50];  // BOM + "YSGP"
  const KFOOTER = 64;

  function isV3(buf) {
    if (buf.length < 12) return false;
    for (let i = 0; i < 7; i++) if (buf[i] !== V3_MAGIC[i]) return false;
    return true;
  }
  /** 判断 .ysm 是 zip 还是 YSGP 容器 */
  function kindOf(buf) {
    if (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4B) return 'zip';
    if (isV3(buf)) return 'ysgp';
    // 有些包不带 BOM，直接 "YSGP"
    if (buf.length >= 4 && buf[0] === 0x59 && buf[1] === 0x53 && buf[2] === 0x47 && buf[3] === 0x50) return 'ysgp';
    return 'unknown';
  }

  /** 从头部文本里抠出 <crypto> / <format>（明文段，用于提示） */
  function headerInfo(buf) {
    const n = Math.min(buf.length, 8192);
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(buf[i]);
    const g = (k) => {
      const m = new RegExp('<' + k + '>\\s*([^\\r\\n]+)').exec(s);
      return m ? m[1].trim() : '';
    };
    return { crypto: g('crypto'), format: g('format'), name: g('name') };
  }

  /** 解密整个 .ysm，返回标准 zstd 流（调用方再用 fzstd 解压） */
  function decryptToZstd(buf) {
    if (!isV3(buf) && kindOf(buf) !== 'ysgp') {
      throw new Error('不是 YSGP v3 容器');
    }
    // 摘要区：从 magic 之后找第一个 0x00
    let term = -1;
    const limit = Math.min(buf.length, 7 + 16777217);
    for (let i = 7; i < limit; i++) { if (buf[i] === 0) { term = i; break; } }
    if (term < 0) throw new Error('摘要区未结束');
    const contentOff = term + 1 + 4;               // +1 跳过 0x00，+4 跳过 version
    if (contentOff + KFOOTER >= buf.length) throw new Error('容器正文被截断');
    const contentSize = buf.length - KFOOTER - contentOff;

    const password = buf.subarray(buf.length - KFOOTER, buf.length - 8);

    // 校验（可选，失败只警告）
    let hashOk = true;
    try {
      const expect = fetch64(buf, buf.length - 8);
      const actual = mch64Seed(buf.subarray(0, buf.length - 8), 11409194399050398761n);
      hashOk = (expect === actual);
    } catch (e) { hashOk = false; }

    const ch = new YsmChaCha(password);
    const de = new Deobfuscator(password);
    const out = [];
    let consumed = 0;
    while (consumed < contentSize) {
      const need = ch.nextChunkSize();
      const cnt = Math.min(need, contentSize - consumed);
      const chunk = buf.slice(contentOff + consumed, contentOff + consumed + cnt);
      consumed += cnt;
      const dec = ch.decrypt(chunk, cnt === need);
      out.push(de.apply(dec));
    }
    const total = out.reduce((n, c) => n + c.length, 0);
    const z = new Uint8Array(total);
    let o = 0;
    for (const c of out) { z.set(c, o); o += c.length; }
    return { zstd: rebuildZstd(z), hashOk };
  }

  root.YSMV3 = {
    kindOf,
    headerInfo,
    isV3,
    decryptToZstd,
    rebuildZstd,
    // 小工具：给自测用
    _mch64: mch64,
    _mch64Seed: mch64Seed,
    _YsmChaCha: YsmChaCha,
    _Deobfuscator: Deobfuscator,
    _MT: MT19937_64,
  };
})(typeof window !== 'undefined' ? window : globalThis);
