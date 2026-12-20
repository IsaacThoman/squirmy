#version 450
#include "common.glsl"

// Liquid Aura: domain-warped fluid silk painted in the album cover's palette.
// Sub-bass gently breathes scale, onset transients send refractive caustic ripples,
// and track energy modulates silk turbulence.

void main() {
  float motionScale = mix(1.0, 0.14, uTime.w);
  float ambient = clamp(uFlags.y, 0.0, 1.0);
  float t = uTime.x * (0.16 + 0.18 * uTrack.x) * motionScale;

  vec2 uv = vUv;
  vec2 aspect = vec2(max(uResolution.w, 0.5), 1.0);
  vec2 p = (uv - 0.5) * aspect;

  // Sub-bass breathing scale + subtle rotational drift
  float breathe = 1.0 - (0.09 * uBands.x + 0.05 * uBeat.y) * motionScale * mix(1.0, 0.5, ambient);
  p *= breathe * 2.15;
  p = rot2(sin(t * 0.42) * 0.25 + uBeat.z * 0.12 * motionScale) * p;

  // Refractive radial ripples spawned by onset & beat transients
  float rCenter = length(p);
  float rippleFreq = 7.5 + 3.5 * uFeatures.w;
  float rippleWave = sin(rCenter * rippleFreq - uTime.x * 4.2 * motionScale);
  float rippleAmp = (uFeatures.z * 0.14 + uBeat.y * 0.07) * exp(-rCenter * 0.85) * motionScale * mix(1.0, 0.45, ambient);
  p += normalize(p + vec2(1e-4)) * rippleWave * rippleAmp;

  // Domain-warped FBM silk
  float turb = (0.75 + 0.85 * uTrack.x + 0.55 * uFeatures.y) * mix(1.0, 0.65, ambient);
  vec2 q = vec2(
    fbm(p + vec2(t * 0.65, -t * 0.42)),
    fbm(p + vec2(-t * 0.51 + 5.2, t * 0.37 + 1.3))
  );
  vec2 r = vec2(
    fbm(p + 2.35 * q * turb + vec2(1.7 + t * 0.28, 9.2 - t * 0.22)),
    fbm(p + 2.35 * q * turb + vec2(8.3 - t * 0.24, 2.8 + t * 0.31))
  );
  float f = fbm(p + 2.6 * r);

  // Sample live spectrum along silk folds for subtle harmonic sheen
  float specLow = sampleSmoothSpec(clamp(q.x * 0.35, 0.0, 0.35));
  float specMid = sampleSmoothSpec(clamp(0.3 + r.y * 0.45, 0.25, 0.75));
  float specHigh = sampleSmoothSpec(clamp(0.65 + f * 0.35, 0.6, 1.0));

  vec3 col = mix(uPalette0.rgb * 0.65, uPalette1.rgb, smoothstep(0.18, 0.78, f));
  col = mix(col, uPalette2.rgb, smoothstep(0.22, 0.85, length(q)) * (0.55 + 0.45 * specMid));
  col = mix(col, uPalette3.rgb, smoothstep(0.45, 0.95, r.x * 0.75 + f * 0.45) * (0.38 + 0.55 * uBands.z + 0.35 * specHigh));

  // Silk specular caustic ridges
  float ridge = pow(clamp(1.0 - abs(f - 0.52) * 3.8, 0.0, 1.0), 3.0);
  float caustic = ridge * (0.28 + 0.65 * uFeatures.z + 0.45 * uBands.w + 0.3 * specLow) * mix(1.0, 0.55, ambient);
  col += mix(uPalette2.rgb, uPalette3.rgb, 0.65) * caustic;

  // Center luminous warmth breathing with bass & vocal presence
  float glow = exp(-dot(p * 0.58, p * 0.58)) * (0.22 + 0.34 * uBands.y + 0.28 * uFeatures.x);
  col += uPalette1.rgb * glow * mix(1.0, 0.6, ambient);

  // Subtle corner vignette for depth
  vec2 vigUv = uv * (1.0 - uv);
  float vig = pow(clamp(vigUv.x * vigUv.y * 16.0, 0.0, 1.0), 0.22);
  col *= mix(0.62, 1.0, vig);

  if (ambient > 0.5) {
    col *= 0.76;
  }

  col = acesToneMap(col * 1.12);
  col = applyLegibility(col);
  fragColor = vec4(col, 1.0);
}
