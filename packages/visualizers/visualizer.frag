#version 300 es
precision highp float;

// Resolution, seconds, dim | four sRGB colors | sub, bass, mid, high |
// onset, centroid, vocal band, energy | section, stereoWidth, beatPulse, flowPhase.
#ifdef METAL
layout(std140, binding=0) uniform Scene { vec4 u[8]; };
#else
uniform vec4 u[8];
#endif
layout(location=0) out vec4 color;

#define time u[0].z
#define ink u[1].rgb
#define shadowInk u[2].rgb
#define lightInk u[3].rgb
#define accent u[4].rgb
#define sub u[5].x
#define bass u[5].y
#define mid u[5].z
#define high u[5].w
#define hit u[6].x
#define brightness u[6].y
#define vocal u[6].z
#define intensity u[6].w
#define stereoWidth u[7].y
#define beatPulse u[7].z
#define flowPhase u[7].w

float sq(float x) { return x*x; }
float glow(float d, float thickness) { return 1./(1.+sq(d/thickness)); }
mat2 turn(float a) { return mat2(cos(a),sin(a),-sin(a),cos(a)); }
float hash(vec2 p) {
    vec3 h = fract(p.xyx * vec3(.1031,.103,.0973));
    h += dot(h,h.yzx+33.33);
    return fract((h.x+h.y)*h.z);
}

// Fold a living sheet of silk driven by smoothed envelopes, stereo width and beat phase.
// Bands and transients warp the shared fold domain so kicks breathe and surge organically
// without strobing or washing out foreground lyrics.
vec3 liquid(vec2 p) {
    float t = flowPhase + time*.06;
    float breathe = 2.0 - .28*sub - .14*beatPulse;
    p.x *= 1.0 - .14*stereoWidth;
    p = turn(.36 + .23*sin(.55*t) + .06*stereoWidth)*p*breathe;
    float r = length(p);
    p += (.095*hit + .035*beatPulse)*sin(12.*r - t*11.)*(p/max(r, .15));
    vec2 q = p;
    for(int i=1;i<=5;++i) {
        float k = float(i);
        q += (.74 + .20*intensity + .19*mid)/k * cos(k*q.yx + vec2(t, 1.7-t) + .9*k);
        q = turn(.49 + .028*brightness + .018*bass)*q;
    }
    float bend = q.y*.73 + q.x*.41;
    float a = sin(2.4*bend - .75*t - .28*beatPulse);
    vec3 dye = mix(shadowInk, ink, smoothstep(-1., 1., q.x));
    dye = mix(dye, accent, (.58 + .24*stereoWidth)*smoothstep(-.8, .9, sin(q.y + t)));
    float fold = pow(.5 + .5*a, 2.);
    vec3 c = dye*(.12 + .62*fold + .22*bass + .10*beatPulse);
    c += lightInk*(.22 + .48*vocal + .16*hit)*glow(a - .87, .095 + .03*vocal);
    c += (.18 + .34*high + .12*brightness)*mix(ink, vec3(1.), .68)*glow(a - .90, .022 + .012*high);
    return c*(.44 + .56*glow(p.y, .85 + .12*sub)) + ink*(.06 + .05*beatPulse);
}

void main() {
    vec2 uv=gl_FragCoord.xy/u[0].xy;
#ifdef METAL
    uv.y=1.-uv.y;
#endif
    vec2 scale=u[0].xy/min(u[0].x,u[0].y);
    vec2 p=(uv-.5)*scale;
    vec3 c=liquid(p);
    float vignette=1.-.45*dot(uv-.5,uv-.5);
    float grain=(hash(gl_FragCoord.xy)-.5)/65.;
    float section=u[7].x==1.?1.:.84;
    color=vec4(c*vignette*section*(1.-.71*u[0].w)+grain,1.);
}
