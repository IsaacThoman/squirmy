#version 300 es
precision highp float;
precision highp sampler2D;

// xy resolution, seconds, dt | mode, dim, history valid, cover valid | four sRGB
// colors | sub, bass, mid, high | onset, centroid, stereo width, vocal band |
// beat phase, continuous beat (-1 unknown), energy, danceability | section, key, L/R RMS | momentary LUFS, dBTP, valid, reserved.
// The first color's alpha marks a remote output, where only summary levels exist.
#ifdef METAL
layout(std140, binding=0) uniform Scene { vec4 u[11]; };
layout(binding=0) uniform sampler2D audioTex;
layout(binding=1) uniform sampler2D previousTex;
layout(binding=2) uniform sampler2D coverTex;
#else
uniform vec4 u[11];
uniform sampler2D audioTex, previousTex, coverTex;
#endif
layout(location=0) out vec4 color;

#define time u[0].z
#define dt u[0].w
#define sub u[6].x
#define bass u[6].y
#define mid u[6].z
#define high u[6].w
#define hit u[7].x
#define brightness u[7].y
#define stereo u[7].z
#define vocal u[7].w
#define beat u[8].y
#define intensity u[8].z
#define dance u[8].w
#define ink u[2].rgb
#define shadowInk u[3].rgb
#define lightInk u[4].rgb
#define accent u[5].rgb

const float tau = 6.28318530718;
float pulse() { return beat < 0. ? hit : exp(-6.*u[8].x); }
float sq(float x) { return x*x; }
float glow(float d, float thickness) { return 1./(1.+sq(d/thickness)); }
mat2 turn(float a) { return mat2(cos(a),sin(a),-sin(a),cos(a)); }
float hash(vec2 p) {
    vec3 h = fract(p.xyx * vec3(.1031,.103,.0973));
    h += dot(h,h.yzx+33.33);
    return fract((h.x+h.y)*h.z);
}
vec3 prior(vec2 uv) {
#ifdef METAL
    uv.y = 1.-uv.y;
#endif
    return texture(previousTex,uv).rgb * u[1].z;
}
vec2 spectrum(float x) { return texture(audioTex, vec2(x,.5/258.)).rg; }
float radius(vec2 p) { return max(.0001,length(p)); }

// Fold a slowly moving sheet into silk. Bands and edges share a domain, so a hit
// displaces the existing folds instead of switching the entire frame's brightness.
vec3 aura(vec2 p) {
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

// Advect the last frame outward. Beat groups change the number and direction
// of the strands being injected, leaving the previous geometry to unravel.
vec3 warp(vec2 p, vec2 uv, vec2 scale) {
    float t=time*.7, r=radius(p), a=atan(p.y,p.x+.00001);
    float phrase=floor((beat<0.?time*1.8:beat)/16.);
    float direction=1.-2.*mod(floor(phrase*.5),2.);
    float k=3.+mod(phrase,5.);
    float spin = direction*(.34+.27*sin(7.*r-1.3*t)+.29*bass);
    vec2 flow = turn(dt*spin)*p * exp(-dt*(.33+.49*bass+(.08+.10*dance)*pulse()));
    flow += .038*dt*sin(flow.yx*11.+t);
    vec2 tex=.5+flow/scale;
    vec2 offset=(tex-.5)*(.001+.003*high+.002*stereo);
    vec3 old=vec3(prior(tex+offset).r,prior(tex).g,prior(tex-offset).b);
    old *= exp(-dt*(.83+.6*r));
    float petals = cos(a*k+direction*t+2.*sin(8.*r-t));
    float ring=.205+.038*sin(t*1.9)+.042*bass+.086*petals+.019*sin(a*13.-t*3.);
    float d=r-ring;
    vec3 dye=mix(ink,accent,.5+.5*sin(3.*a+t*1.3));
    vec3 light = dye*(.40*glow(d,.022)+.42*glow(d+.045,.0035));
    light += mix(lightInk,vec3(1.),.6)*glow(d,.003)*(1.+hit);
    light += shadowInk*.17*glow(d,.115);
    return max(old,light)+.012*light;
}

float grid(vec2 p, float f) {
    vec2 g=abs(fract(p*f+.5)-.5)/f;
    return glow(min(g.x,g.y),.0007);
}
vec3 scope(vec2 uv) {
    vec2 q=uv-.5;
    bool tall=u[0].x<u[0].y;
    vec2 xy=(uv-(tall?vec2(.5,.73):vec2(.295,.62)))*u[0].xy/min(u[0].x,u[0].y);
    xy /= tall?.65:.54;
    vec2 trace=(uv-(tall?vec2(.5,.40):vec2(.72,.62)))/(tall?vec2(.8,.25):vec2(.38,.51));
    bool remote=u[2].w>.5;
    float meter=0., lines=0.;
    float r=length(xy);
    if(r<.50) {
        lines=grid(xy,8.)+.7*glow(abs(xy.x)-abs(xy.y),.002);
        lines+=2.*glow(r-.49,.0025)+glow(r-.25,.0015);
        vec2 lookup=(xy+.5)*256.+vec2(0.,2.);
        if(remote) {
            // A stereo balance and width indicator. We never transmit L/R waveforms.
            float balance=(u[9].w-u[9].z)/max(.0001,u[9].w+u[9].z);
            float angle=atan(xy.x,abs(xy.y)+.001);
            meter=glow(angle-balance,.035)*smoothstep(.0,.1,r);
            meter+=glow(abs(angle-balance)-stereo*1.4,.018)*.7;
        } else meter=texture(audioTex,lookup/vec2(256.,258.)).r;
        if(!remote) meter+=.32*texture(audioTex,(lookup+1.)/vec2(256.,258.)).r;
    }
    if(max(abs(trace.x),abs(trace.y))<.50) {
        lines=grid(trace,8.)+.7*glow(abs(trace.y)-.25,.002);
        vec2 wave=texture(audioTex,vec2(trace.x+.5,1.5/258.)).rg-.5;
        if(remote) wave=spectrum(trace.x+.5)-.5;
        vec2 d=abs(trace.y-vec2(.25,-.25)-wave*.46);
        meter=glow(min(d.x,d.y),.006);
    }
    float x=q.x/.84+.5;
    if(x>=0. && x<1. && uv.y<.24 && uv.y>.075) {
        vec2 values=spectrum((floor(64.*x)+.5)/64.);
        float y=(uv.y-.075)/.16;
        float bar=step(.18,fract(x*64.));
        meter=bar*(.16+.75*y)*step(y,values.x+.012);
        meter+=bar*.85*glow(y-values.y,.010);
        lines=.6*grid(vec2(x,y),4.);
    }
    vec2 side=vec2(abs(q.x)-.455,uv.y-.075);
    if(abs(side.x)<.005 && side.y>0. && side.y<.80) {
        float level=sqrt(q.x<0.?u[9].z:u[9].w);
        if(u[10].z>.5) level=q.x<0.?(u[10].x+60.)/60.:(u[10].y+48.)/51.;
        meter=step(side.y,.8*level)*step(.14,fract(side.y*60.));
        lines=.7;
    }
    vec3 phosphor=mix(lightInk,vec3(.37,1.,.76),.65);
    vec3 paint=(.011+lines*.107)*phosphor+meter*(phosphor+.15);
    if(u[10].z>.5 && side.y>.751 && abs(side.x)<.005 && q.x>0.) paint=meter*vec3(1.,.24,.17);
    return max(paint,prior(uv)*exp(-dt*6.));
}

// The blue channel holds four seconds of measured spectra. Project each row
// into the distance, drawing from front to back until a nearer ridge occludes it.
vec3 ridge(vec2 p) {
    float horizon=.19+.015*pulse();
    vec3 sky=mix(shadowInk*.035,ink*.35,glow(p.y-horizon,.11));
    float sun=length(p-vec2(0.,horizon+.04));
    sky+=mix(accent,lightInk,.5+.5*sin(p.y*20.))*(.68*(1.-smoothstep(.125,.127,sun))+.20*glow(sun,.19));
    sky+=step(.998,hash(floor(p*390.)))*.45*smoothstep(horizon,.45,p.y);
    for(int i=0;i<36;++i) {
        float age=float(i)/35., z=1.-age;
        float x=p.x/(.86+1.67*z)+.5;
        if(x<0. || x>1.) continue;
        float band=texture(audioTex,vec2((x*63.+.5)/256.,(2.5+63.*age)/258.)).b;
        float shape=sin(x*tau*1.5+age*5.+time*.20)+.5*sin(x*37.+age*7.);
        float h=horizon-.82*z*z-.15*z+.032*shape+(.11+.23*z)*band;
        float d=p.y-h;
        vec3 line=mix(lightInk,accent,z)*(.51+band*.56);
        if(d<.004) return line*glow(d,.0018+z*.001)+ink*(.024+.19*glow(d,.007));
        sky+=line*.07*glow(d,.006);
    }
    return sky;
}

vec3 cymatics(vec2 p) {
    float t=time*.28;
    float n=4.+mod(max(0.,u[9].y),6.);
    p=turn(.14*t)*p;
    float r=radius(p), a=atan(p.y,p.x+.00001);
    float path=a*n+.43*sin(2.*t+9.*r);
    float wav=spectrum(clamp(1.8*r,0.,1.)).x;
    float phase=(34.+3.*sub)*r+.65*sin(3.*t)+.78*wav;
    float wave=sin(phase)*cos(path)+(.57+.26*mid)*cos(phase*1.67+t)*sin(path*2.);
    float shell = .39+.049*cos(path)+.026*bass;
    float edge=glow(r-shell,.0016);
    float inside=1.-smoothstep(shell-.06,shell+.025,r);
    float grains=hash(floor(p*700.));
    float nodal=glow(wave,.058+.029*high)*inside;
    vec3 dye=mix(ink,lightInk,.5+.5*cos(phase+path));
    vec3 c=shadowInk*(.037+.14*inside+.16*glow(r-shell,.07));
    c+=dye*(nodal*(.44+grains)+.23*glow(wave,.25)*inside);
    c+=accent*(edge+.66*glow(r-shell-.012,.001)+.60*glow(r-.46,.001));
    c+=lightInk*step(.982,grains)*glow(r-shell,.06);
    return c;
}

vec3 stage(vec2 p) {
    float t=time*.16;
    vec2 face=p;
    // High resolution web covers may bank a little. Native views composite
    // their cached artwork over the same square, lighting it from its ThumbHash.
    if(u[1].w>1.5) {
        face=turn(.023*sin(t))*face;
        face/=1.+.09*face.x*sin(1.4*t);
    }
    vec2 corner=abs(face)-.2585;
    float d=length(max(corner,0.))+min(max(corner.x,corner.y),0.)-.0165;
    vec2 src=face*vec2(1.,-1.)/.55;
    vec3 rays=vec3(0.);
    for(int i=0;i<12;++i) {
        float k=float(i)/12.;
        rays+=texture(coverTex,.5+src*(.22+.78*k)).rgb;
    }
    rays=rays/12.+ink*.21;
    float a=atan(p.y,p.x+.00001);
    float shafts=.75+.11*sin(a*21.+t)+.09*cos(a*43.-t)+.07*sin(a*71.+t*.3);
    vec3 c=rays*shafts*exp(-max(0.,d)*4.2)*(.81+.32*vocal+.18*pulse());
    for(int i=1;i<=3;++i) {
        float k=float(i);
        vec2 dust=p*(6.+5.*k)+vec2(.28*sin(t+k),-t*k);
        float seed=hash(floor(dust));
        float particle=length(fract(dust)-.25-.5*vec2(seed,fract(seed*72.)));
        c+=lightInk*glow(particle,.012*k)*sq(seed)*(.35+high);
    }
    // A host with separate artwork placement asks for the lighting alone.
    if(u[1].w<0.) return c+ink*.18*glow(length(p),.3);
    c+=lightInk*.25*glow(d,.002);
    vec3 cover=texture(coverTex,src+.5).rgb;
    if(u[1].w<.5) cover=aura(p);
    return mix(cover,c,smoothstep(-.001,.001,d));
}

void main() {
    vec2 uv=gl_FragCoord.xy/u[0].xy;
#ifdef METAL
    uv.y=1.-uv.y;
#endif
    vec2 scale=u[0].xy/min(u[0].x,u[0].y);
    vec2 p=(uv-.5)*scale;
    int mode=int(u[1].x);
    vec3 c;
    if(mode==0) c=aura(p);
    else if(mode==1) c=warp(p,uv,scale);
    else if(mode==2) c=scope(uv);
    else if(mode==3) c=ridge(p);
    else if(mode==4) c=cymatics(p);
    else c=stage(p);
    float vignette=1.-.45*dot(uv-.5,uv-.5);
    float grain=(hash(gl_FragCoord.xy)-.5)/65.;
    float section=u[9].x==1.?1.:.84;
    color=vec4(c*vignette*section*(1.-.71*u[1].y)+grain,1.);
}
