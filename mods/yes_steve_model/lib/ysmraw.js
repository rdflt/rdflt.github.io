/* =============================================================================
 * YSM legacy raw v1 / v2 解密
 *
 * 出处：YesSteveModel-Native（Apache-2.0）
 *   modules/legacy/src/bundle.cc   LegacyBundle / DecodeFile / DecodeFile2
 *
 * 文件结构（全部大端）：
 *   "YSGP" + u32be(version) + 16B MD5(其后全部字节)
 *   ├ v1: 16B key + 16B iv + AES-128-CBC(zlib(zip))
 *   └ v2: u32 密码长度 + 加密密码 + 16B iv + AES-128-CBC(zlib(zip))
 *         密码的 key 由 JavaRandom(MD5(密文)转 long) 派生
 *
 * 解出来是 **zlib 压缩的 zip** —— 不需要 ysmbinary 那套二进制解析，
 * 直接当 zip 解包就是标准的 ysm.json + models/ + textures/。
 * ========================================================================== */
'use strict';
(function (root) {
  const MAGIC = [0x59, 0x53, 0x47, 0x50];   // "YSGP"

  function be32(b, o) {
    return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  }

  /* ── JavaRandom（java.util.Random 的 48 位 LCG）── */
  const MUL = 0x5DEECE66Dn, ADD = 0xBn, MASK = (1n << 48n) - 1n;

  class JavaRandom {
    constructor(seed) { this.seed = (BigInt(seed) ^ MUL) & MASK; }
    next(bits) {
      this.seed = (this.seed * MUL + ADD) & MASK;
      return Number(this.seed >> BigInt(48 - bits)) >>> 0;
    }
    nextInt() { return this.next(32); }
    nextBytes(n) {
      const out = new Uint8Array(n);
      for (let i = 0; i < n;) {
        let rnd = this.nextInt();
        let cnt = Math.min(4, n - i);
        while (cnt-- > 0) { out[i++] = rnd & 0xff; rnd >>>= 8; }
      }
      return out;
    }
  }

  /* ── MD5（raw 格式的校验与 v2 的 key 派生都要它）──
   * 优先用 WebCrypto（异步），没有就退回纯 JS 实现。 */
  function md5Js(bytes) {
    // 纯 JS MD5（RFC 1321），返回 16 字节
    const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
      5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
      4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
      6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;

    const len = bytes.length;
    const bitLen = len * 8;
    const padLen = (((len + 8) >> 6) + 1) << 6;
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[len] = 0x80;
    // 长度小端 64 位
    const dv = new DataView(buf.buffer);
    dv.setUint32(padLen - 8, bitLen >>> 0, true);
    dv.setUint32(padLen - 4, Math.floor(bitLen / 4294967296) >>> 0, true);

    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const M = new Uint32Array(16);
    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) & 15; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) & 15; }
        else { F = C ^ (B | ~D); g = (7 * i) & 15; }
        const tmp = D;
        D = C; C = B;
        const sum = (A + F + K[i] + M[g]) >>> 0;
        B = (B + ((sum << S[i]) | (sum >>> (32 - S[i])))) >>> 0;
        A = tmp;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0;
      c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    const out = new Uint8Array(16);
    const odv = new DataView(out.buffer);
    odv.setUint32(0, a0, true); odv.setUint32(4, b0, true);
    odv.setUint32(8, c0, true); odv.setUint32(12, d0, true);
    return out;
  }

  /* ── AES-128-CBC 解密（PKCS#7）──
   * 浏览器 WebCrypto 是异步的，这里统一返回 Promise。 */
  async function aesCbcDecrypt(key, iv, cipher) {
    const subtle = (root.crypto && root.crypto.subtle) || null;
    if (subtle) {
      const k = await subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['decrypt']);
      const plain = await subtle.decrypt({ name: 'AES-CBC', iv }, k, cipher);
      return new Uint8Array(plain);
    }
    throw new Error('这个环境没有 WebCrypto，无法解密 raw v1/v2');
  }

  /* ── zlib 解压（DecompressionStream 原生支持 deflate）── */
  async function zlibInflate(data) {
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('deflate');
      const stream = new Blob([data]).stream().pipeThrough(ds);
      const ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    }
    throw new Error('这个环境没有 DecompressionStream，无法解 zlib');
  }

  /* ── 格式判定 ── */
  function isRaw(buf) {
    if (buf.length < 24) return false;
    for (let i = 0; i < 4; i++) if (buf[i] !== MAGIC[i]) return false;
    const v = be32(buf, 4);
    return v === 1 || v === 2;
  }

  /* ── base64 字符串（v2 的文件名）── */
  function readBase64String(buf, st) {
    const n = be32(buf, st.p); st.p += 4;
    const b64 = buf.subarray(st.p, st.p + n); st.p += n;
    let s2 = '';
    for (let i = 0; i < b64.length; i++) s2 += String.fromCharCode(b64[i]);
    const bin = atob(s2);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function readU32String(buf, st) {
    const n = be32(buf, st.p); st.p += 4;
    const b = buf.subarray(st.p, st.p + n); st.p += n;
    let s2 = '';
    for (let i = 0; i < b.length; i++) s2 += String.fromCharCode(b[i]);
    return s2;
  }

  /**
   * 解密 raw v1/v2 → 返回文件列表 [{name, bytes}]
   *
   * 注意这是**多文件容器**，不是单个 zip：
   *   v2 每条: base64名 + u32文件大小 + u32密码长 + 加密密码 + 16B iv + 加密文件
   *   v1 每条: 名字 + u32文件大小 + 16B key + 16B iv + 加密文件
   * 每个文件独立 AES-CBC 解密 + zlib 解压。
   */
  async function decryptRaw(buf) {
    if (!isRaw(buf)) throw new Error('不是 raw v1/v2 格式');
    const version = be32(buf, 4);

    // 校验：MD5(24 字节之后全部) 应等于头部 16 字节
    const storedMd5 = buf.subarray(8, 24);
    const actual = md5Js(buf.subarray(24));
    let md5Ok = true;
    for (let i = 0; i < 16; i++) if (storedMd5[i] !== actual[i]) { md5Ok = false; break; }

    const st = { p: 24 };
    const files = [];
    while (st.p < buf.length) {
      let name, fileSize, segStart;
      if (version === 2) {
        name = utf8Decode(readBase64String(buf, st));
        fileSize = be32(buf, st.p); st.p += 4;
        const pwSize = be32(buf, st.p); st.p += 4;
        segStart = st.p;                       // 密码从这里开始
        const encPw = buf.subarray(st.p, st.p + pwSize); st.p += pwSize;
        const iv = buf.subarray(st.p, st.p + 16); st.p += 16;
        const cipher = buf.subarray(st.p, st.p + fileSize); st.p += fileSize;

        /* key = JavaRandom( ToLong(MD5(cipher)) ).nextBytes(16)
         * ⚠ ToLong 遍历**全部 16 字节**做 `v = (v<<8) | b`，但返回值是 uint64_t，
         *   溢出后实际只保留**最后 8 字节**。所以 seed 要取 h[8..16]，不是 h[0..8]。
         *   取错的话 AES 能解出垃圾数据但不报错，zlib 才会炸（incorrect header check）。 */
        const h = md5Js(cipher);
        let seed = 0n;
        for (let i = 8; i < 16; i++) seed = (seed << 8n) | BigInt(h[i]);
        const pwKey = new JavaRandom(seed).nextBytes(16);
        const pwPlain = await aesCbcDecrypt(pwKey, iv, encPw);
        const key = pwPlain.subarray(0, 16);
        const plain = await aesCbcDecrypt(key, iv, cipher);
        files.push({ name, bytes: await zlibInflate(plain) });
      } else {
        name = readU32String(buf, st);
        fileSize = be32(buf, st.p); st.p += 4;
        const key = buf.subarray(st.p, st.p + 16); st.p += 16;
        const iv = buf.subarray(st.p, st.p + 16); st.p += 16;
        const cipher = buf.subarray(st.p, st.p + fileSize); st.p += fileSize;
        const plain = await aesCbcDecrypt(key, iv, cipher);
        files.push({ name, bytes: await zlibInflate(plain) });
      }
      if (files.length > 5000) throw new Error('文件数异常，可能解析错位');
    }
    return { files, version, md5Ok };
  }

  /** UTF-8 解码（优先 TextDecoder） */
  const TD = (typeof TextDecoder !== 'undefined') ? new TextDecoder('utf-8') : null;
  function utf8Decode(bytes) {
    if (TD) { try { return TD.decode(bytes); } catch (e) { } }
    let s2 = '';
    for (let i = 0; i < bytes.length; i++) s2 += String.fromCharCode(bytes[i]);
    try { return decodeURIComponent(escape(s2)); } catch (e) { return s2; }
  }

  root.YSMRaw = {
    isRaw,
    decryptRaw,
    _md5: md5Js,
    _JavaRandom: JavaRandom,
  };
})(typeof window !== 'undefined' ? window : globalThis);
