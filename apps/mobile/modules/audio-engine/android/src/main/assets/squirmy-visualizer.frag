#version 300 es
precision highp float;

// Resolution, seconds, dim | four sRGB colors | sub, bass, mid, high |
// onset, centroid, vocal band, energy | section, padding.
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

float sq(float x) { return x*x; }
float glow(float d, float thickness) { return 1./(1.+sq(d/thickness)); }
mat2 turn(float a) { return mat2(cos(a),sin(a),-sin(a),cos(a)); }
float hash(vec2 p) {
    vec3 h = fract(p.xyx * vec3(.1031,.103,.0973));
    h += dot(h,h.yzx+33.33);
    return fract((h.x+h.y)*h.z);
}

// Fold a slowly moving sheet into silk. Bands and edges share a domain, so a hit
// displaces the existing folds instead of switching the entire frame's brightness.
vec3 liquid(vec2 p) {
    float t = time*.19;
    p = turn(.36+.23*sin(.55*t))*p*(2.-.16*sub);
    p += .042*hit*sin(15.*length(p)-t*14.);
    vec2 q = p;
    for(int i=1;i<=5;++i) {
        float k = float(i);
        q += (.78+.17*intensity+.09*mid)/k * cos(k*q.yx + vec2(t,1.7-t) + .9*k);
        q = turn(.49+.012*brightness)*q;
    }
    float bend = q.y*.73+q.x*.41;
    float a = sin(2.4*bend-.75*t);
    vec3 dye = mix(shadowInk,ink,smoothstep(-1.,1.,q.x));
    dye = mix(dye,accent,.65*smoothstep(-.8,.9,sin(q.y+t)));
    float fold = pow(.5+.5*a, 2.);
    vec3 c = dye*(.13+.64*fold+.10*bass);
    c += lightInk*(.25+.25*vocal)*glow(a-.88,.095);
    c += (.22+.14*high)*mix(ink,vec3(1.),.65)*glow(a-.90,.021);
    return c*(.45+.55*glow(p.y,.85)) + ink*.07;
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
