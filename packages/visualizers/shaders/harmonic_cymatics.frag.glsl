#version 450
#include "common.glsl"

// Harmonic Cymatics: Chladni plate standing-wave interference & polar harmonic mandalas
// whose symmetry and nodal modes respond to the track's Camelot musical key and live spectrum.

void main() {
  float motionScale = mix(1.0, 0.15, uTime.w);
  float t = uTime.x * motionScale;
  vec2 uv = vUv;
  vec2 aspect = vec2(max(uResolution.w, 0.5), 1.0);
  vec2 p = (uv - 0.5) * aspect * 2.15;

  // Derive Chladni mode indices (n, m) and polar symmetry from Camelot / musical key (0..23)
  float keyIdx = floor(clamp(uTrack.w, 0.0, 23.0));
  float wheelPos = mod(keyIdx, 12.0);        // 0..11 around circle of fifths
  float isMajor = step(12.0, keyIdx);        // 0 = minor (A), 1 = major (B)
  float nMode = 2.0 + mod(wheelPos, 5.0) + floor(uBands.z * 2.0) * 0.35;
  float mMode = 3.0 + mod(wheelPos * 2.0 + 1.0 + isMajor, 6.0) + uBands.w * 0.6;
  float polarSym = 4.0 + mod(wheelPos + isMajor * 2.0, 6.0);

  // Subtle slow rotation + sub-bass plate resonance breathing
  float rotAngle = t * (0.14 + 0.12 * uTrack.y) + uBeat.z * 0.35 * motionScale;
  vec2 q = rot2(rotAngle) * p;
  q *= 1.0 - (0.08 * uBands.x + 0.05 * uBeat.y) * motionScale;

  float r = length(q);
  float theta = atan(q.y, q.x);

  // 1. Classical Chladni plate standing wave: cos(n*pi*x)*cos(m*pi*y) - cos(m*pi*x)*cos(n*pi*y)
  vec2 plate = q * 0.82;
  float chladniA = cos(nMode * PI * plate.x) * cos(mMode * PI * plate.y)
                 - cos(mMode * PI * plate.x) * cos(nMode * PI * plate.y);
  // Secondary harmonic detuned slightly by barPhase + vocal energy
  float phaseShift = t * 0.55 + uFeatures.x * 1.4;
  float chladniB = cos((nMode + 1.0) * PI * plate.x + phaseShift * 0.3) * cos((mMode - 1.0) * PI * plate.y)
                 - cos((mMode - 1.0) * PI * plate.x) * cos((nMode + 1.0) * PI * plate.y - phaseShift * 0.3);
  float chladni = mix(chladniA, chladniB, 0.35 + 0.25 * sin(t * 0.4 + uBeat.z * TAU));

  // 2. Polar Bessel-inspired interference field driven by live spectrum
  float specAtR = sampleSmoothSpec(clamp(r * 0.55, 0.0, 1.0));
  float specAtAngle = sampleSpectrum(fract(theta / TAU + 0.5));
  float polarField = cos(r * (8.0 + 4.0 * uFeatures.w) - t * 1.8) * cos(polarSym * theta + sin(t * 0.45) * 0.8);
  polarField += 0.55 * sin(r * 13.0 + t * 1.2) * cos((polarSym + 2.0) * theta - t * 0.35);

  // Blend circular plate membrane (natural fade past radius 1.15)
  float membrane = smoothstep(1.42, 0.25, r);
  float field = mix(chladni, polarField, 0.42 + 0.18 * isMajor) + (specAtR - 0.35) * 0.45;

  // Fine sand-grain nodal filaments gather where standing-wave amplitude crosses zero!
  float sharpness = 13.5 + 8.0 * uBands.w + 6.0 * uFeatures.z;
  float nodalCore = exp(-abs(field) * sharpness) * membrane;
  float nodalHalo = exp(-abs(field) * 3.8) * membrane;

  // Concentric live spectrum resonance rings orbiting the cymatic plate
  float ringR = 0.68 + 0.22 * specAtAngle + 0.06 * uBands.y;
  float ring = exp(-abs(r - ringR) * 42.0) * (0.45 + 0.75 * specAtAngle);
  float innerRing = exp(-abs(r - (0.28 + 0.09 * uBands.x)) * 48.0) * (0.35 + 0.65 * uBeat.y);

  // Color synthesis from cover palette
  vec3 bg = mix(uPalette0.rgb * 0.24, uPalette1.rgb * 0.16, exp(-r * 1.2));
  vec3 col = bg;

  vec3 nodeCol = samplePalette(clamp(0.28 + 0.45 * r + 0.25 * specAtR, 0.0, 1.0));
  col += nodeCol * nodalHalo * (0.42 + 0.48 * uFeatures.y);
  col += mix(nodeCol, uPalette3.rgb, 0.65) * nodalCore * (0.95 + 0.75 * uFeatures.z + 0.45 * uBeat.y);
  col += mix(uPalette2.rgb, uPalette3.rgb, 0.5) * ring * 0.85;
  col += uPalette3.rgb * innerRing * 0.75;

  // Center harmonic sparkle on onset transients
  float sparkle = exp(-r * 6.5) * (0.18 + 0.65 * uFeatures.z + 0.38 * uBeat.y);
  col += uPalette3.rgb * sparkle;

  vec2 vigUv = uv * (1.0 - uv);
  float vig = pow(clamp(vigUv.x * vigUv.y * 16.0, 0.0, 1.0), 0.2);
  col *= mix(0.65, 1.0, vig);

  col = acesToneMap(col * 1.15);
  col = applyLegibility(col);
  fragColor = vec4(col, 1.0);
}
