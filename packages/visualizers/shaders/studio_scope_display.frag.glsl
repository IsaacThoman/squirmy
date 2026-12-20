#version 450
#include "common.glsl"

// Studio Scope (Pass 1): Calibrated CRT graticule, phosphor glass bloom,
// 1/3-octave RTA spectrum analyzer with falling peak-hold caps, and L/R VU meters.

void main() {
  vec2 uv = vUv;
  float aspect = max(uResolution.w, 0.5);
  bool landscape = aspect >= 1.05;

  // Deep matte instrument charcoal tinted subtly by the album's dark base
  vec3 bg = mix(vec3(0.028, 0.034, 0.038), uPalette0.rgb * 0.24, 0.45);
  vec3 phosphorPrimary = mix(vec3(0.32, 1.0, 0.78), uPalette3.rgb, 0.55);
  vec3 phosphorSecondary = mix(vec3(1.0, 0.68, 0.34), uPalette2.rgb, 0.55);
  vec3 gridCol = mix(vec3(0.18, 0.30, 0.28), uPalette1.rgb * 0.55, 0.35);

  vec3 col = bg;

  // --- Goniometer graticule & circle reticle ---
  vec2 gonioCenter = landscape ? vec2(0.28, 0.62) : vec2(0.50, 0.72);
  float gonioRadius = landscape ? 0.27 : 0.21;
  vec2 gp = (uv - gonioCenter) * vec2(aspect, 1.0) / gonioRadius;
  float gr = length(gp);
  float circle1 = exp(-abs(gr - 0.98) * 120.0);
  float circle2 = exp(-abs(gr - 0.50) * 140.0) * 0.55;
  float crossM = exp(-abs(gp.x) * 160.0) * step(gr, 0.98) * 0.45;
  float crossS = exp(-abs(gp.y) * 160.0) * step(gr, 0.98) * 0.45;
  float diag1 = exp(-abs(gp.x - gp.y) * 120.0) * step(gr, 0.98) * 0.28;
  float diag2 = exp(-abs(gp.x + gp.y) * 120.0) * step(gr, 0.98) * 0.28;
  col += gridCol * (circle1 + circle2 + crossM + crossS + diag1 + diag2) * 0.7;

  // --- Oscilloscope graticule ---
  vec2 oscMin = landscape ? vec2(0.52, 0.41) : vec2(0.07, 0.36);
  vec2 oscMax = landscape ? vec2(0.90, 0.84) : vec2(0.88, 0.50);
  vec2 op = (uv - oscMin) / max(oscMax - oscMin, vec2(1e-4));
  if (op.x >= 0.0 && op.x <= 1.0 && op.y >= 0.0 && op.y <= 1.0) {
    vec2 gx = abs(fract(op * vec2(8.0, 4.0) + 0.5) - 0.5);
    float oGrid = (exp(-gx.x * 55.0) + exp(-gx.y * 55.0)) * 0.24;
    float zeroL = exp(-abs(op.y - 0.68) * 120.0) * 0.42;
    float zeroR = exp(-abs(op.y - 0.32) * 120.0) * 0.42;
    float border = step(0.992, max(abs(op.x - 0.5) * 2.0, abs(op.y - 0.5) * 2.0)) * 0.55;
    col += gridCol * (oGrid + zeroL + zeroR + border);
  }

  // --- 64-band 1/3-octave RTA spectrum with segmented bars & peak-hold caps ---
  vec2 rtaMin = landscape ? vec2(0.07, 0.10) : vec2(0.07, 0.11);
  vec2 rtaMax = landscape ? vec2(0.90, 0.34) : vec2(0.88, 0.31);
  vec2 rp = (uv - rtaMin) / max(rtaMax - rtaMin, vec2(1e-4));
  if (rp.x >= 0.0 && rp.x <= 1.0 && rp.y >= 0.0 && rp.y <= 1.0) {
    float bands = 48.0;
    float bx = rp.x * bands;
    float cellX = fract(bx);
    float bandCenter = (floor(bx) + 0.5) / bands;

    float level = clamp(sampleSpectrum(bandCenter), 0.0, 1.0);
    float peak = clamp(samplePeak(bandCenter), 0.0, 1.0);

    // Subtle horizontal dB scale grid
    float dbGrid = exp(-abs(fract(rp.y * 4.0 + 0.5) - 0.5) * 65.0) * 0.22;
    col += gridCol * dbGrid;

    // Bar body with crisp LED segments
    float barMask = step(0.14, cellX) * step(cellX, 0.86);
    float seg = step(0.20, fract(rp.y * 18.0));
    float fill = step(rp.y, level) * barMask * seg;

    vec3 barCol = mix(phosphorPrimary, phosphorSecondary, smoothstep(0.55, 0.92, rp.y));
    barCol = mix(barCol, vec3(1.0, 0.32, 0.26), smoothstep(0.88, 1.0, rp.y));
    col += barCol * fill * (0.72 + 0.38 * level);

    // Falling peak-hold cap
    float capDist = abs(rp.y - peak);
    float cap = exp(-capDist * 95.0) * barMask * step(0.02, peak);
    col += mix(phosphorPrimary, vec3(1.0, 0.98, 0.92), 0.55) * cap * 1.35;

    // Frame outline
    float rtaBorder = step(0.992, max(abs(rp.x - 0.5) * 2.0, abs(rp.y - 0.5) * 2.0)) * 0.45;
    col += gridCol * rtaBorder;
  }

  // --- Dual L/R RMS VU meter columns on far right ---
  vec2 vuMin = vec2(0.925, landscape ? 0.10 : 0.11);
  vec2 vuMax = vec2(0.968, landscape ? 0.84 : 0.50);
  vec2 vp = (uv - vuMin) / max(vuMax - vuMin, vec2(1e-4));
  if (vp.x >= 0.0 && vp.x <= 1.0 && vp.y >= 0.0 && vp.y <= 1.0) {
    bool isRight = vp.x > 0.52;
    float colMask = isRight ? (step(0.58, vp.x) * step(vp.x, 0.94)) : (step(0.06, vp.x) * step(vp.x, 0.42));
    float vuVal = isRight ? uStereo.z : uStereo.y;
    float seg = step(0.22, fract(vp.y * 28.0));
    float lit = step(vp.y, clamp(vuVal, 0.0, 1.0));
    vec3 vuCol = mix(phosphorPrimary, vec3(1.0, 0.78, 0.24), smoothstep(0.62, 0.84, vp.y));
    vuCol = mix(vuCol, vec3(1.0, 0.26, 0.22), smoothstep(0.84, 0.96, vp.y));
    col += vuCol * colMask * seg * mix(0.08, 1.05, lit);
  }

  // Composite phosphor trace pass + subtle bloom halo
  vec2 texel = 1.0 / max(uResolution.xy, vec2(1.0));
  vec3 trace = texture(uPrevTex, prevTexUv(uv)).rgb;
  vec2 off = texel * 2.8;
  vec3 bloom = 0.25 * (
    texture(uPrevTex, prevTexUv(clamp(uv + vec2(off.x, 0.0), 0.001, 0.999))).rgb +
    texture(uPrevTex, prevTexUv(clamp(uv - vec2(off.x, 0.0), 0.001, 0.999))).rgb +
    texture(uPrevTex, prevTexUv(clamp(uv + vec2(0.0, off.y), 0.001, 0.999))).rgb +
    texture(uPrevTex, prevTexUv(clamp(uv - vec2(0.0, off.y), 0.001, 0.999))).rgb
  );
  col += trace * 1.15 + bloom * 0.42;

  // Faint authentic CRT scanline & glass vignette
  float scan = 0.96 + 0.04 * sin(uv.y * uResolution.y * 1.5);
  col *= scan;
  vec2 vigUv = uv * (1.0 - uv);
  float vig = pow(clamp(vigUv.x * vigUv.y * 16.0, 0.0, 1.0), 0.18);
  col *= mix(0.70, 1.0, vig);

  col = acesToneMap(col * 1.1);
  col = applyLegibility(col);
  fragColor = vec4(col, 1.0);
}
