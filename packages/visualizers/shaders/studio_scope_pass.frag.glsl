#version 450
#include "common.glsl"

// Studio Scope (Pass 0): Phosphor-persistence buffer for stereo X-Y Lissajous goniometer
// and dual-trace L/R oscilloscope, modeled after vintage Tektronix CRT instruments.

void main() {
  vec2 uv = vUv;
  float aspect = max(uResolution.w, 0.5);

  // Frame-rate-independent phosphor persistence decay (slightly faster in reduced-motion mode)
  float dtScale = clamp(uTime.y * 60.0, 0.35, 1.8);
  float decay = pow(mix(0.84, 0.65, uTime.w), dtScale);
  vec3 prev = texture(uPrevTex, prevTexUv(uv)).rgb * decay;
  vec3 col = prev;

  // Phosphor tint harmonizing classic CRT emerald/cyan with the album cover accent
  vec3 phosphorPrimary = mix(vec3(0.32, 1.0, 0.78), uPalette3.rgb, 0.55);
  vec3 phosphorSecondary = mix(vec3(1.0, 0.68, 0.34), uPalette2.rgb, 0.55);

  // Layout splits cleanly between landscape and portrait viewports
  bool landscape = aspect >= 1.05;
  vec2 gonioCenter = landscape ? vec2(0.28, 0.62) : vec2(0.50, 0.72);
  float gonioRadius = landscape ? 0.27 : 0.21;

  // 1. Stereo X-Y Goniometer (rotated 45 deg: vertical = Mid/Mono, horizontal = Side/Stereo)
  vec2 gp = (uv - gonioCenter) * vec2(aspect, 1.0) / gonioRadius;
  if (dot(gp, gp) < 1.9) {
    float beamAcc = 0.0;
    const int SEGMENTS = 48;
    float invN = 1.0 / float(SEGMENTS);
    float l0 = sampleWaveL(0.0);
    float r0 = sampleWaveR(0.0);
    vec2 prevPt = vec2(l0 - r0, l0 + r0) * 0.7071 * 0.88;
    for (int i = 1; i <= SEGMENTS; i++) {
      float u = float(i) * invN;
      float l1 = sampleWaveL(u);
      float r1 = sampleWaveR(u);
      vec2 nextPt = vec2(l1 - r1, l1 + r1) * 0.7071 * 0.88;
      float d = segDist(gp, prevPt, nextPt);
      // Faster beam velocity -> slightly dimmer line, authentic analog CRT physics
      float vel = length(nextPt - prevPt);
      float weight = 1.0 / (1.0 + vel * 2.2);
      beamAcc += exp(-d * 48.0) * weight * 0.62 + exp(-d * 14.0) * weight * 0.09;
      prevPt = nextPt;
    }
    col += phosphorPrimary * min(beamAcc, 2.4);
  }

  // 2. Dual-Trace Oscilloscope (L and R traces)
  vec2 oscMin = landscape ? vec2(0.52, 0.41) : vec2(0.07, 0.36);
  vec2 oscMax = landscape ? vec2(0.90, 0.84) : vec2(0.88, 0.50);
  if (uv.x >= oscMin.x - 0.02 && uv.x <= oscMax.x + 0.02 && uv.y >= oscMin.y - 0.02 && uv.y <= oscMax.y + 0.02) {
    vec2 op = (uv - oscMin) / max(oscMax - oscMin, vec2(1e-4));
    if (op.x >= 0.0 && op.x <= 1.0 && op.y >= 0.0 && op.y <= 1.0) {
      float dx = 1.0 / 64.0;
      float x0 = clamp(op.x - dx, 0.0, 1.0);
      float x1 = clamp(op.x + dx, 0.0, 1.0);

      // Left channel trace centered at y = 0.68
      float yL0 = 0.68 + sampleWaveL(x0) * 0.24;
      float yLm = 0.68 + sampleWaveL(op.x) * 0.24;
      float yL1 = 0.68 + sampleWaveL(x1) * 0.24;
      float dL = min(segDist(op, vec2(x0, yL0), vec2(op.x, yLm)), segDist(op, vec2(op.x, yLm), vec2(x1, yL1)));
      col += phosphorPrimary * (exp(-dL * 115.0) * 1.15 + exp(-dL * 28.0) * 0.24);

      // Right channel trace centered at y = 0.32
      float yR0 = 0.32 + sampleWaveR(x0) * 0.24;
      float yRm = 0.32 + sampleWaveR(op.x) * 0.24;
      float yR1 = 0.32 + sampleWaveR(x1) * 0.24;
      float dR = min(segDist(op, vec2(x0, yR0), vec2(op.x, yRm)), segDist(op, vec2(op.x, yRm), vec2(x1, yR1)));
      col += phosphorSecondary * (exp(-dR * 115.0) * 1.15 + exp(-dR * 28.0) * 0.24);
    }
  }

  fragColor = vec4(clamp(col, 0.0, 3.0), 1.0);
}
