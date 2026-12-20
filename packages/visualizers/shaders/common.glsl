// Shared uniforms, textures, and math helpers included by every Squirmy visualizer shader.
// Compiled from single-source GLSL 450 to GLSL ES 3.00 (WebGL2 + Android GLES3) and MSL (iOS + tvOS Metal).

layout(location = 0) in vec2 vUv;
layout(location = 0) out vec4 fragColor;

layout(std140, set = 0, binding = 0) uniform Uniforms {
  vec4 uResolution; // xy = pixels (w, h), z = dpr, w = aspect (w / h)
  vec4 uTime;       // x = timeSec, y = dt, z = playing (0..1), w = reducedMotion (0..1)
  vec4 uBands;      // x = subBass, y = bass, z = mid, w = high
  vec4 uFeatures;   // x = vocal, y = energy, z = onset, w = centroid
  vec4 uStereo;     // x = stereoWidth, y = rmsL, z = rmsR, w = overlayDim (0..1)
  vec4 uBeat;       // x = beatPhase, y = beatPulse, z = barPhase, w = phraseIndex
  vec4 uTrack;      // x = trackEnergy, y = danceability, z = sectionState (0/1/2), w = keyIndex (0..23)
  vec4 uPalette0;   // deep ground color
  vec4 uPalette1;   // primary dominant cover color
  vec4 uPalette2;   // secondary vibrant cover color
  vec4 uPalette3;   // bright accent / highlight color
  vec4 uFlags;      // x = hasCover, y = isAmbient, z = quality, w = lightMode
};

layout(set = 0, binding = 1) uniform sampler2D uAudioTex;   // 128x4: row0=r:spec g:peak, row1=r:waveL g:waveR, row2=r:prevSpec, row3=r:smoothSpec
layout(set = 0, binding = 2) uniform sampler2D uPrevTex;    // ping-pong feedback framebuffer
layout(set = 0, binding = 3) uniform sampler2D uHistoryTex; // 64x64 rolling spectrogram (v=0 newest, v=1 oldest)
layout(set = 0, binding = 4) uniform sampler2D uCoverTex;   // album cover artwork

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

vec2 prevTexUv(vec2 uv) {
#ifdef TARGET_METAL
  return vec2(uv.x, 1.0 - uv.y);
#else
  return uv;
#endif
}

vec2 imageTexUv(vec2 uv) {
  return vec2(uv.x, 1.0 - uv.y);
}

float sampleSpectrum(float x) {
  return texture(uAudioTex, vec2(clamp(x, 0.0, 1.0), 0.125)).r;
}

float samplePeak(float x) {
  return texture(uAudioTex, vec2(clamp(x, 0.0, 1.0), 0.125)).g;
}

float sampleWaveL(float x) {
  return texture(uAudioTex, vec2(clamp(x, 0.0, 1.0), 0.375)).r * 2.0 - 1.0;
}

float sampleWaveR(float x) {
  return texture(uAudioTex, vec2(clamp(x, 0.0, 1.0), 0.375)).g * 2.0 - 1.0;
}

float sampleSmoothSpec(float x) {
  return texture(uAudioTex, vec2(clamp(x, 0.0, 1.0), 0.875)).r;
}

float sampleHistory(float freqX, float ageY) {
  return texture(uHistoryTex, vec2(clamp(freqX, 0.0, 1.0), clamp(ageY, 0.0, 1.0))).r;
}

mat2 rot2(float a) {
  float c = cos(a);
  float s = sin(a);
  return mat2(c, -s, s, c);
}

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += a * valueNoise(p);
    p = m * p * 2.03 + vec2(17.1, 31.7);
    a *= 0.5;
  }
  return v;
}

vec2 curlNoise(vec2 p) {
  float e = 0.025;
  float n1 = fbm(p + vec2(0.0, e));
  float n2 = fbm(p - vec2(0.0, e));
  float n3 = fbm(p + vec2(e, 0.0));
  float n4 = fbm(p - vec2(e, 0.0));
  return vec2(n1 - n2, -(n3 - n4)) / (2.0 * e);
}

vec3 samplePalette(float t) {
  float x = clamp(t, 0.0, 1.0) * 3.0;
  vec3 c0 = uPalette0.rgb;
  vec3 c1 = uPalette1.rgb;
  vec3 c2 = uPalette2.rgb;
  vec3 c3 = uPalette3.rgb;
  if (x < 1.0) return mix(c0, c1, smoothstep(0.0, 1.0, x));
  if (x < 2.0) return mix(c1, c2, smoothstep(0.0, 1.0, x - 1.0));
  return mix(c2, c3, smoothstep(0.0, 1.0, x - 2.0));
}

float segDist(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a;
  vec2 ba = b - a;
  float denom = max(dot(ba, ba), 1e-6);
  float h = clamp(dot(pa, ba) / denom, 0.0, 1.0);
  return length(pa - ba * h);
}

vec3 acesToneMap(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 applyLegibility(vec3 col) {
  float dim = clamp(uStereo.w, 0.0, 1.0);
  float lightMode = clamp(uFlags.w, 0.0, 1.0);
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  if (lightMode > 0.5) {
    // Soft luminous ground for Material 3 Light Mode.
    vec3 pastel = mix(vec3(0.95, 0.94, 0.96), mix(vec3(luma), col, 0.65), 0.42);
    return mix(pastel, vec3(0.96, 0.96, 0.97), dim * 0.48);
  }
  vec3 calmed = mix(col, vec3(luma * 0.85), dim * 0.28);
  float gain = mix(1.0, 0.42, dim);
  return calmed * gain;
}
