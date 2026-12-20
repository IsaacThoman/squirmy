#version 450
#include "common.glsl"

// Sonic Ridge: Scrolling 3D spectrogram contour ridgelines receding toward a beat-locked
// horizon sun/aurora, painted in the album cover's palette.

void main() {
  float motionScale = mix(1.0, 0.15, uTime.w);
  float t = uTime.x * motionScale;
  vec2 uv = vUv;
  float aspect = max(uResolution.w, 0.5);
  float horizonY = 0.60;

  // Sky gradient + atmospheric starfield above horizon
  vec3 skyBottom = mix(uPalette0.rgb * 0.55, uPalette1.rgb * 0.72, 0.55);
  vec3 skyTop = uPalette0.rgb * 0.18;
  vec3 col = mix(skyBottom, skyTop, smoothstep(horizonY - 0.06, 1.0, uv.y));

  // Beat-pulsing horizon sun / aurora disc
  vec2 sunP = vec2((uv.x - 0.5) * aspect, uv.y - (horizonY + 0.06));
  float sunDist = length(sunP);
  float sunRadius = 0.13 + 0.028 * uBands.x + 0.022 * uBeat.y;
  float sunDisc = smoothstep(sunRadius + 0.008, sunRadius - 0.006, sunDist);
  // Retro horizontal louver slices on lower half of sun
  float louver = 1.0 - smoothstep(0.0, 0.35, sin((uv.y - horizonY) * 145.0 - t * 2.2)) * smoothstep(horizonY + 0.14, horizonY, uv.y);
  vec3 sunCol = mix(uPalette2.rgb, uPalette3.rgb, smoothstep(horizonY, horizonY + 0.22, uv.y));
  col += sunCol * sunDisc * louver * (0.95 + 0.45 * uBeat.y);
  col += mix(uPalette1.rgb, uPalette2.rgb, 0.5) * exp(-sunDist * 5.2) * (0.48 + 0.45 * uBands.y + 0.32 * uBeat.y);

  // Horizon haze glow
  float hGlow = exp(-abs(uv.y - horizonY) * 15.0);
  col += mix(uPalette2.rgb, uPalette3.rgb, 0.45) * hGlow * (0.35 + 0.4 * uFeatures.y);

  // Subtle high-frequency shimmering stars in upper sky
  if (uv.y > horizonY + 0.02) {
    vec2 starGrid = floor(vec2(uv.x * aspect, uv.y) * 58.0);
    float starHash = hash21(starGrid);
    if (starHash > 0.965) {
      vec2 cellUv = fract(vec2(uv.x * aspect, uv.y) * 58.0) - 0.5;
      float twinkle = 0.55 + 0.45 * sin(t * 3.5 + starHash * 120.0);
      float star = exp(-dot(cellUv, cellUv) * 65.0) * twinkle * (0.5 + 0.8 * uBands.w);
      col += mix(vec3(1.0), uPalette3.rgb, 0.4) * star * smoothstep(horizonY, horizonY + 0.16, uv.y);
    }
  }

  // 30 layered spectrogram contour ridgelines (painted back-to-front for crisp occlusion!)
  const int LAYERS = 30;
  for (int i = LAYERS - 1; i >= 0; i--) {
    float frac = float(i) / float(LAYERS - 1); // 0 = nearest front, 1 = farthest horizon
    // Perspective depth curve: pack ridges tightly near horizon, spacious near foreground
    float depth = pow(frac, 1.55);
    float baseY = mix(0.06, horizonY, depth);

    // Perspective horizontal contraction toward center vanishing point
    float perspScale = mix(1.0, 0.46, depth);
    float centeredX = (uv.x - 0.5) / perspScale + 0.5;

    if (centeredX >= -0.05 && centeredX <= 1.05) {
      // Mirror frequency axis symmetrically (Unknown Pleasures mountain silhouette)
      // Center = lush bass/mids, flanks = crisp highs, tapering smoothly to edges
      float symX = abs(centeredX - 0.5) * 2.0;
      float edgeWindow = pow(clamp(1.0 - symX * symX, 0.0, 1.0), 1.35);
      float freqCoord = pow(clamp(symX, 0.0, 1.0), 1.25);

      float amp = sampleHistory(freqCoord, depth);
      // Add subtle live ripple along the nearest ridges
      float liveBoost = mix(sampleSpectrum(freqCoord) * 0.25, 0.0, depth);
      float ridgeHeight = (amp * 0.85 + liveBoost) * edgeWindow * mix(0.24, 0.075, depth);
      // Slight organic terrain contour variation
      ridgeHeight += (fbm(vec2(centeredX * 6.0, depth * 8.0 - t * 0.25)) - 0.35) * 0.025 * edgeWindow * mix(1.0, 0.35, depth);

      float yLine = baseY + max(ridgeHeight, 0.0);
      float distBelow = yLine - uv.y;

      if (distBelow >= -0.012) {
        vec3 ridgeTint = samplePalette(clamp(0.18 + (1.0 - depth) * 0.45 + amp * 0.45, 0.0, 1.0));
        // Solid dark silhouette fill occluding farther mountains
        if (distBelow > 0.0) {
          float fillShade = exp(-distBelow * mix(14.0, 32.0, depth));
          vec3 mountainBody = mix(uPalette0.rgb * 0.16, ridgeTint * 0.38, fillShade * 0.72);
          col = mountainBody;
        }
        // Luminous glowing crest line
        float lineWidth = mix(260.0, 420.0, depth);
        float crest = exp(-abs(distBelow) * lineWidth);
        float crestHalo = exp(-abs(distBelow) * (lineWidth * 0.22)) * 0.26;
        float depthFade = mix(1.15, 0.55, depth);
        col += ridgeTint * (crest * 1.15 + crestHalo) * depthFade * (0.72 + 0.65 * amp + 0.35 * uBeat.y);
      }
    }
  }

  // Subtle corner vignette
  vec2 vigUv = uv * (1.0 - uv);
  float vig = pow(clamp(vigUv.x * vigUv.y * 16.0, 0.0, 1.0), 0.18);
  col *= mix(0.68, 1.0, vig);

  col = acesToneMap(col * 1.15);
  col = applyLegibility(col);
  fragColor = vec4(col, 1.0);
}
