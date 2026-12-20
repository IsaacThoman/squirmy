#version 450
#include "common.glsl"

// Cover Stage: Real-time radial volumetric god-rays sampled directly from the album cover
// into drifting audio-reactive bokeh dust motes and a vocal-band breathing halo.

vec3 sampleCoverSource(vec2 uv) {
  if (uFlags.x > 0.5) {
    vec2 cUv = clamp(uv, vec2(0.01), vec2(0.99));
    return texture(uCoverTex, imageTexUv(cUv)).rgb;
  }
  // Seamless fallback before cover texture uploads
  float n = fbm(uv * 3.0 + vec2(uTime.x * 0.05));
  return samplePalette(clamp(n * 0.85 + 0.1, 0.0, 1.0));
}

void main() {
  float motionScale = mix(1.0, 0.14, uTime.w);
  float t = uTime.x * motionScale;
  vec2 uv = vUv;
  float aspect = max(uResolution.w, 0.5);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);
  float r = length(p);
  float angle = atan(p.y, p.x);

  // Subtle breathing volumetric center (gently offset slightly upward on wide layouts)
  vec2 center = vec2(0.5, 0.5);
  vec2 rayDelta = (uv - center);

  // 16-tap radial volumetric god-ray march sampling real cover colors outward!
  vec3 rays = vec3(0.0);
  float weight = 0.095;
  float decay = 0.935;
  float rayReach = 0.58 + 0.18 * uBands.y + 0.14 * uFeatures.x + 0.12 * uBeat.y;
  // Angular atmospheric cloud modulation so distinct light shafts carve across the stage
  float shaftMask = 0.55 + 0.45 * fbm(vec2(angle * 2.8 + t * 0.08, r * 1.4 - t * 0.12));

  for (int i = 0; i < 16; i++) {
    float fi = float(i) / 16.0;
    vec2 sampleUv = center + rayDelta * mix(0.18, 0.86, fi * rayReach);
    // Slight angular swirl on outer rays
    vec2 sc = sampleUv - 0.5;
    sc = rot2(sin(t * 0.25 + fi * 1.2) * 0.06 * motionScale) * sc;
    vec3 c = sampleCoverSource(sc + 0.5);
    // Emphasize bright/saturated cover highlights for volumetric shafts
    float luma = dot(c, vec3(0.299, 0.587, 0.114));
    vec3 bright = c * smoothstep(0.16, 0.88, luma + 0.15);
    rays += bright * weight;
    weight *= decay;
  }
  rays *= shaftMask * (1.15 + 0.65 * uFeatures.x + 0.42 * uBands.y);

  // Soft deep atmospheric room wash derived from blurred cover perimeter & dark palette
  vec3 backdropWash = mix(uPalette0.rgb * 0.36, sampleCoverSource(clamp(center + rayDelta * 0.35, 0.02, 0.98)) * 0.34, 0.55);
  vec3 col = backdropWash + rays * (0.85 + 0.35 * uBeat.y);

  // Vocal-band breathing halo framing the cover stage
  float haloRadius = 0.29 + 0.045 * uFeatures.x + 0.03 * uBands.x;
  float specEdge = sampleSmoothSpec(fract(angle / TAU + 0.5));
  float halo = exp(-abs(r - (haloRadius + specEdge * 0.04)) * 16.0);
  vec3 haloCol = mix(uPalette2.rgb, uPalette3.rgb, 0.55);
  col += haloCol * halo * (0.28 + 0.55 * uFeatures.x + 0.35 * uFeatures.z);

  // 3 parallax planes of drifting audio-reactive bokeh dust motes
  for (int layer = 0; layer < 3; layer++) {
    float fl = float(layer);
    float scale = 7.5 + fl * 5.5;
    vec2 drift = vec2(
      sin(t * (0.18 + fl * 0.07) + fl * 2.1) * 0.35,
      -t * (0.09 + fl * 0.05) - uBands.x * 0.08 * motionScale
    );
    vec2 mp = (uv * vec2(aspect, 1.0) + drift) * scale;
    vec2 cell = floor(mp);
    vec2 local = fract(mp) - 0.5;
    vec2 rnd = hash22(cell + fl * 31.7);
    if (rnd.x > 0.58) {
      vec2 jitter = (rnd - 0.5) * 0.58;
      float d = length(local - jitter);
      float moteSize = mix(0.06, 0.16, rnd.y) * (1.0 + 0.35 * uBands.w);
      float bokeh = smoothstep(moteSize, moteSize * 0.25, d);
      float twinkle = 0.45 + 0.55 * sin(t * (2.2 + rnd.y * 3.0) + rnd.x * 30.0);
      vec3 moteCol = mix(uPalette3.rgb, sampleCoverSource(clamp(uv, 0.05, 0.95)) + 0.25, 0.5);
      col += moteCol * bokeh * twinkle * (0.16 + 0.32 * uBands.w + 0.24 * uFeatures.z) * (1.0 - fl * 0.2);
    }
  }

  // Vignette framing
  vec2 vigUv = uv * (1.0 - uv);
  float vig = pow(clamp(vigUv.x * vigUv.y * 16.0, 0.0, 1.0), 0.22);
  col *= mix(0.58, 1.0, vig);

  col = acesToneMap(col * 1.12);
  col = applyLegibility(col);
  fragColor = vec4(col, 1.0);
}
