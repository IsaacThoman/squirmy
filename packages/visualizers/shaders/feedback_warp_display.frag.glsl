#version 450
#include "common.glsl"

// Feedback Warp (Pass 1): Filmic composite with soft cross-bloom and legibility dimming.

void main() {
  vec2 uv = vUv;
  vec2 texel = 1.0 / max(uResolution.xy, vec2(1.0));
  vec3 center = texture(uPrevTex, prevTexUv(uv)).rgb;

  // Soft 4-tap bloom around bright trails
  vec2 off = texel * 3.5;
  vec3 bloom = 0.25 * (
    texture(uPrevTex, prevTexUv(clamp(uv + vec2(off.x, off.y), 0.001, 0.999))).rgb +
    texture(uPrevTex, prevTexUv(clamp(uv + vec2(-off.x, off.y), 0.001, 0.999))).rgb +
    texture(uPrevTex, prevTexUv(clamp(uv + vec2(off.x, -off.y), 0.001, 0.999))).rgb +
    texture(uPrevTex, prevTexUv(clamp(uv + vec2(-off.x, -off.y), 0.001, 0.999))).rgb
  );

  vec3 col = center + max(bloom - 0.35, vec3(0.0)) * 0.55;
  vec2 vigUv = uv * (1.0 - uv);
  float vig = pow(clamp(vigUv.x * vigUv.y * 16.0, 0.0, 1.0), 0.2);
  col *= mix(0.68, 1.0, vig);

  col = acesToneMap(col * 1.18);
  col = applyLegibility(col);
  fragColor = vec4(col, 1.0);
}
