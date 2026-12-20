#version 450
#include "common.glsl"

// Feedback Warp (Pass 0): Ping-pong framebuffer advection with curl-noise swirl,
// chromatic dispersion, 4- and 8-bar phrase symmetry shifts, and audio-reactive light splines.

void main() {
  float motionScale = mix(1.0, 0.2, uTime.w);
  float dtScale = clamp(uTime.y * 60.0, 0.35, 1.8);
  float stepScale = motionScale * dtScale;
  float t = uTime.x * motionScale;
  vec2 uv = vUv;
  vec2 aspect = vec2(max(uResolution.w, 0.5), 1.0);
  vec2 p = (uv - 0.5) * aspect;
  float r = length(p);
  float a = atan(p.y, p.x);

  // Frame the vortex cleanly in both portrait phones and widescreen displays
  float minSpan = min(aspect.x, aspect.y);
  float stageScale = mix(0.62, 1.0, smoothstep(0.48, 1.0, minSpan));

  // Smooth symmetry regime shifts on 4-bar phrase boundaries
  float phrase = floor(uBeat.w);
  float regime = mod(phrase, 4.0);
  float twistDir = (mod(phrase, 2.0) < 0.5) ? 1.0 : -1.0;

  // Frame-rate-independent radial zoom + twist advection velocity
  float zoom = 1.0 - (0.014 + 0.022 * uBands.y + 0.016 * uBeat.y) * stepScale;
  float twist = (0.012 + 0.024 * uBands.z + 0.018 * uFeatures.z) * twistDir * stepScale;

  vec2 warpedP = rot2(twist * (0.6 + r)) * (p * zoom);
  vec2 curl = curlNoise(p * 1.85 + vec2(t * 0.22, -t * 0.17));
  warpedP += curl * (0.006 + 0.011 * uFeatures.y) * stepScale;

  // Subtle mirror/kaleidoscope fold on alternating phrases
  if (regime >= 2.0) {
    float folds = (regime < 3.0) ? 4.0 : 6.0;
    float sector = TAU / folds;
    float ka = mod(atan(warpedP.y, warpedP.x) + PI, sector);
    ka = abs(ka - sector * 0.5) + sin(t * 0.3) * 0.15;
    float kr = length(warpedP);
    vec2 kP = vec2(cos(ka), sin(ka)) * kr;
    warpedP = mix(warpedP, kP, 0.16 * stepScale);
  }

  vec2 prevUv = warpedP / aspect + 0.5;
  vec2 chromaDir = normalize(p + vec2(1e-4)) * (0.003 + 0.0055 * uFeatures.z + 0.0038 * uBands.w) * stepScale;

  // Chromatic dispersion sample from previous ping-pong frame
  vec3 prev;
  prev.r = texture(uPrevTex, prevTexUv(clamp(prevUv + chromaDir, 0.001, 0.999))).r;
  prev.g = texture(uPrevTex, prevTexUv(clamp(prevUv, 0.001, 0.999))).g;
  prev.b = texture(uPrevTex, prevTexUv(clamp(prevUv - chromaDir, 0.001, 0.999))).b;

  // Frame-rate-independent decay + gentle radial fade so trails dissolve into deep dark edges
  float baseDecay = mix(0.84, 0.905, clamp(0.4 + 0.35 * uTrack.x + 0.25 * uTime.z, 0.0, 1.0));
  float decay = pow(baseDecay, dtScale);
  float edgeFade = smoothstep(1.32, 0.26, r / max(stageScale, 0.5));
  vec3 col = prev * decay * mix(0.86, 1.0, edgeFade);

  // Paint fresh audio-reactive radial spectrum aurora ring
  float angleNorm = fract(a / TAU + t * 0.05 * twistDir);
  float specVal = sampleSpectrum(abs(angleNorm * 2.0 - 1.0));
  float ringRadius = (0.14 + 0.16 * specVal + 0.06 * uBands.y + 0.045 * uBeat.y) * stageScale;
  float ringDist = abs(r - ringRadius);
  float ringGlow = exp(-ringDist * (54.0 - 14.0 * uFeatures.z) / max(stageScale, 0.5));
  vec3 ringColor = samplePalette(fract(angleNorm * 1.5 + uBeat.z * 0.5 + 0.25));
  vec3 fresh = ringColor * ringGlow * (0.30 + 0.54 * specVal + 0.34 * uFeatures.z);

  // Dual stereo waveform splines painting ribbons across the vortex
  float xNorm = clamp(uv.x, 0.0, 1.0);
  float wL = sampleWaveL(xNorm) * (0.20 + 0.12 * uBands.y) * stageScale;
  float wR = sampleWaveR(xNorm) * (0.20 + 0.12 * uBands.z) * stageScale;
  vec2 waveP = rot2(sin(t * 0.65) * 0.55) * p;
  float dL = abs(waveP.y - wL * cos(waveP.x * 2.4 / max(stageScale, 0.5) + t));
  float dR = abs(waveP.y + wR * sin(waveP.x * 2.4 / max(stageScale, 0.5) - t * 1.1));
  float ribbonL = exp(-dL * 84.0) * (0.32 + 0.68 * uStereo.y);
  float ribbonR = exp(-dR * 84.0) * (0.32 + 0.68 * uStereo.z);
  fresh += uPalette3.rgb * ribbonL * 0.58 + uPalette2.rgb * ribbonR * 0.54;

  // Beat-locked orbiting spark emitters
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float oa = t * (0.9 + fi * 0.37) * twistDir + fi * TAU / 3.0;
    float orad = (0.12 + 0.13 * sin(t * 0.7 + fi * 2.1) + 0.07 * uBands.x) * stageScale;
    vec2 orb = vec2(cos(oa), sin(oa)) * orad;
    float dOrb = length(p - orb);
    fresh += samplePalette(0.45 + fi * 0.25) * exp(-dOrb * 34.0 / max(stageScale, 0.5)) * (0.20 + 0.42 * uBeat.y);
  }

  // Hue-preserving soft shoulder so saturated cover hues never clip to white/grey fog
  col += fresh * min(dtScale, 1.15);
  float peak = max(col.r, max(col.g, col.b));
  if (peak > 0.72) {
    float compressed = peak / (1.0 + (peak - 0.72) * 1.25);
    col *= compressed / max(peak, 1e-4);
  }

  // Keep deep ground color alive on silent edges
  col = max(col, uPalette0.rgb * 0.03);
  fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
