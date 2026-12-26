'use strict';
// ---------------------------------------------------------------------------
// Photon v1.4 built-in compatibility shader.
// Photon is a complete Iris pack (gbuffers + deferred + shadow + composite + final).
// A browser WebGL2 canvas has no gbuffer/shadow stage, so this is the part that can
// be reproduced faithfully in a single screen-space pass: Photon's ACES-style input
// grade, Lottes tone curve, output grade, vignette, CAS-style sharpen and dither.
// It is intentionally stored inside the game, so no file picker is needed.
// ---------------------------------------------------------------------------
(function () {
  const SOURCE = `
uniform sampler2D u_src;
uniform vec2 u_texel;
uniform vec2 u_res;
uniform float u_time;
uniform float u_frame;

const vec3 luminance_weights = vec3(0.2126, 0.7152, 0.0722);

vec3 srgb_eotf(vec3 linear) {
    return 1.14374 * (-0.126893 * linear + sqrt(max(linear, vec3(0.0))));
}
vec3 srgb_eotf_inv(vec3 srgb) {
    return srgb * (srgb * (srgb * 0.305306011 + 0.682171111) + 0.012522878);
}

vec3 rgb_to_hsl(vec3 c) {
    const vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x - min(q.w, q.y);
    float e = 1e-6;
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}
vec3 hsl_to_rgb(vec3 c) {
    const vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    c.yz = clamp(c.yz, 0.0, 1.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

vec3 grade_input(vec3 rgb) {
    float brightness = 0.83;
    float contrast = 1.00;
    float saturation = 0.98;
    rgb *= brightness;
    const float log_midpoint = log2(0.18);
    rgb = log2(max(rgb, vec3(0.0001)));
    rgb = contrast * (rgb - log_midpoint) + log_midpoint;
    rgb = max(exp2(rgb) - 0.0001, 0.0);
    float lum = dot(rgb, luminance_weights);
    rgb = max(mix(vec3(lum), rgb, saturation), 0.0);
    return rgb;
}

vec3 tonemap_lottes(vec3 rgb) {
    const vec3 a = vec3(1.5);
    const vec3 d = vec3(0.91);
    const vec3 hdr_max = vec3(8.0);
    const vec3 mid_in = vec3(0.26);
    const vec3 mid_out = vec3(0.32);
    const vec3 b = (-pow(mid_in, a) + pow(hdr_max, a) * mid_out) /
        ((pow(hdr_max, a * d) - pow(mid_in, a * d)) * mid_out);
    const vec3 c = (pow(hdr_max, a * d) * pow(mid_in, a)
        - pow(hdr_max, a) * pow(mid_in, a * d) * mid_out) /
        ((pow(hdr_max, a * d) - pow(mid_in, a * d)) * mid_out);
    return pow(max(rgb, vec3(0.0)), a) /
        (pow(max(rgb, vec3(0.0)), a * d) * b + c);
}

float isolate_hue(vec3 hsl, float center, float width) {
    float d = abs(hsl.x * 360.0 - center);
    d = min(d, 360.0 - d);
    return clamp(1.0 - d / width, 0.0, 1.0);
}

vec3 grade_output(vec3 rgb) {
    rgb = sqrt(clamp(rgb, 0.0, 1.0));
    vec3 hsl = rgb_to_hsl(rgb);
    float orange = isolate_hue(hsl, 30.0, 20.0);
    hsl.y *= 1.0 + 0.08 * orange;
    float teal = isolate_hue(hsl, 210.0, 20.0);
    hsl.y *= 1.0 + 0.05 * teal;
    float green = isolate_hue(hsl, 90.0, 44.0);
    hsl.x += 0.008 * green;
    hsl.y *= 1.0 + 0.06 * green;
    rgb = hsl_to_rgb(hsl);
    rgb = clamp(rgb, 0.0, 1.0);
    rgb = rgb * rgb;
    return rgb;
}

float vignette_factor(vec2 uv) {
    float d = length((uv - 0.5) * vec2(1.0, 0.72));
    return clamp(1.0 - 0.22 * d * d, 0.0, 1.0);
}

vec3 sample_bloom(vec2 uv) {
    vec3 b = vec3(0.0);
    float r = 9.0;
    b += max(texture(u_src, uv + vec2(-r, 0.0) * u_texel).rgb - 0.62, 0.0);
    b += max(texture(u_src, uv + vec2( r, 0.0) * u_texel).rgb - 0.62, 0.0);
    b += max(texture(u_src, uv + vec2(0.0, -r) * u_texel).rgb - 0.62, 0.0);
    b += max(texture(u_src, uv + vec2(0.0,  r) * u_texel).rgb - 0.62, 0.0);
    b += max(texture(u_src, uv + vec2(-r, -r) * u_texel).rgb - 0.62, 0.0) * 0.7;
    b += max(texture(u_src, uv + vec2( r, -r) * u_texel).rgb - 0.62, 0.0) * 0.7;
    b += max(texture(u_src, uv + vec2(-r,  r) * u_texel).rgb - 0.62, 0.0) * 0.7;
    b += max(texture(u_src, uv + vec2( r,  r) * u_texel).rgb - 0.62, 0.0) * 0.7;
    return b * 0.125;
}

vec3 cas_sharpen(vec3 c, vec2 uv) {
    vec3 n = texture(u_src, uv + vec2(0.0, -1.0) * u_texel).rgb;
    vec3 s = texture(u_src, uv + vec2(0.0,  1.0) * u_texel).rgb;
    vec3 w = texture(u_src, uv + vec2(-1.0, 0.0) * u_texel).rgb;
    vec3 e = texture(u_src, uv + vec2( 1.0, 0.0) * u_texel).rgb;
    vec3 blur = (n + s + w + e) * 0.25;
    return clamp(c + (c - blur) * 0.28, 0.0, 1.0);
}

float bayer16(vec2 p) {
    int x = int(mod(p.x, 4.0));
    int y = int(mod(p.y, 4.0));
    const float m[16] = float[16](
        0.0, 8.0, 2.0, 10.0,
        12.0, 4.0, 14.0, 6.0,
        3.0, 11.0, 1.0, 9.0,
        15.0, 7.0, 13.0, 5.0
    );
    return m[y * 4 + x] / 16.0 - 0.5;
}

void main() {
    vec2 uv = v_uv;
    vec3 scene = texture(u_src, uv).rgb;
    scene = cas_sharpen(scene, uv);
    vec3 bloom = sample_bloom(uv);
    scene = srgb_eotf_inv(scene);
    bloom = srgb_eotf_inv(bloom);
    scene = mix(scene, bloom, 0.10);
    scene *= 1.65;
    scene = grade_input(scene);
    scene = tonemap_lottes(scene);
    scene = clamp(scene, 0.0, 1.0);
    scene = grade_output(scene);
    scene *= vignette_factor(uv);
    scene += bayer16(gl_FragCoord.xy) * (1.0 / 255.0);
    o = vec4(srgb_eotf(max(scene, 0.0)), 1.0);
}
`;
  window.PHOTON_BUILTIN_SOURCE = SOURCE;
})();
