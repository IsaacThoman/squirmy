#version 300 es
precision highp float;

// Resolution, seconds, dim | four sRGB colors (first alpha stores integrated beat motion) | sub, bass, mid,
// high | onset, centroid, vocal band, energy | section, scene, viewport origin | 64 log bands and three
// filtered copies.
#ifdef METAL
layout(std140, binding = 0) uniform Scene { vec4 u[72]; };
#else
uniform vec4 u[72];
#endif
layout(location = 0) out vec4 color;

#define time u[0].z
#define pulseTime u[1].w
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

float sq(float x) { return x * x; }
float glow(float d, float thickness) { return 1. / (1. + sq(d / thickness)); }
mat2 turn(float a) { return mat2(cos(a), sin(a), -sin(a), cos(a)); }
float hash(vec2 p) {
    vec3 h = fract(p.xyx * vec3(.1031, .103, .0973));
    h += dot(h, h.yzx + 33.33);
    return fract((h.x + h.y) * h.z);
}

const float PI = 3.14159265;
const float TAU = 6.28318531;
float pixel() { return 1. / min(u[0].x, u[0].y); }
float band(int i) { return u[8 + i / 4][i % 4]; }

float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}

// Stars stay put within their cells. A narrow core and a much softer halo
// keep them visible from a small scene preview to a TV.
float stars(vec2 p, float density) {
    vec2 q = p * density;
    vec2 cell = floor(q);
    float n = hash(cell);
    vec2 center = .2 + .6 * vec2(hash(cell + 9.), hash(cell - 14.));
    float d = length(fract(q) - center);
    float size = .012 + .024 * n * n;
    float w = max(size, pixel() * density * .4);
    float flare = .68 + .32 * sin(time * (.5 + 2. * n) + n * 120.);
    return smoothstep(.63, 1., n) * flare * (size / w * glow(d, w) + .075 * glow(d, .12));
}

float lineNoise(float x) {
    float i = floor(x), f = fract(x);
    vec2 h = fract(vec2(i, i + 1.) * .1031);
    h *= h + 33.33;
    h = fract(h * (h + h));
    return mix(h.x, h.y, f * f * (3. - 2. * f));
}

// Row zero responds immediately. Each subsequent row follows the preceding
// one with more inertia, so separate folds can carry the same note over time.
float history(float x, int row) {
    float k = clamp(x * 63., 0., 63.);
    int i = int(k);
    return mix(band(row * 64 + i), band(row * 64 + min(i + 1, 63)), smoothstep(0., 1., fract(k)));
}
float spectrum(float x) { return history(x, 0); }

// Fold a slowly moving sheet into silk. Bands and edges share a domain, so a hit
// displaces the existing folds instead of switching the entire frame's brightness.
vec3 liquid(vec2 p) {
    float t = time * .19;
    p = turn(.36 + .23 * sin(.55 * t)) * p * (2. - .16 * sub);
    p += .042 * hit * sin(15. * length(p) - t * 14.);
    vec2 q = p;
    for (int i = 1; i <= 5; ++i) {
        float k = float(i);
        q += (.78 + .17 * intensity + .09 * mid) / k * cos(k * q.yx + vec2(t, 1.7 - t) + .9 * k);
        q = turn(.49 + .012 * brightness) * q;
    }
    float bend = q.y * .73 + q.x * .41;
    float a = sin(2.4 * bend - .75 * t);
    vec3 dye = mix(shadowInk, ink, smoothstep(-1., 1., q.x));
    dye = mix(dye, accent, .65 * smoothstep(-.8, .9, sin(q.y + t)));
    float fold = pow(.5 + .5 * a, 2.);
    vec3 c = dye * (.13 + .64 * fold + .10 * bass);
    c += lightInk * (.25 + .25 * vocal) * glow(a - .88, .095);
    c += (.22 + .14 * high) * mix(ink, vec3(1.), .65) * glow(a - .90, .021);
    return c * (.45 + .55 * glow(p.y, .85)) + ink * .07;
}

vec3 nightDrive(vec2 p) {
    float horizon = -.115;
    float sky = p.y - horizon;
    float sun = .194 + .012 * sub;
    float r = length(vec2(p.x, sky - .167));
    vec3 pink = mix(lightInk, vec3(1., .064, .35), .77);
    vec3 blue = mix(accent, vec3(.041, .52, 1.), .64);
    vec3 c = mix(.065 * shadowInk, pink * .69, exp(-5. * abs(sky)));
    c += pink * (.62 * glow(r, .29)) + .68 * lightInk * stars(p + vec2(time * .003, 0), 33.);
    float stripe = fract(sky * 33. - time * .21);
    float gaps = smoothstep(.05, .24, sky);
    float disc = (1. - smoothstep(sun - pixel(), sun + pixel(), r)) *
                 smoothstep(.6 - .66 * gaps, .64 - .66 * gaps, stripe);
    c = mix(c, mix(vec3(1., .028, .34), vec3(1., .92, .36), smoothstep(.035, .35, sky)), disc);

    // Mirror the spectrum on either side of the sun. The front range traces
    // fast attacks, the two more distant ranges carry the note into its decay.
    float side = abs(p.x) * 2. * min(1., u[0].y / u[0].x);
    float valley = smoothstep(.035, .4, side);
    float freq = max(0., (side - .105) / .895);
    for (int i = 2; i >= 0; --i) {
        float layer = float(i);
        float x =
            side * (.84 + .09 * layer) - time * (.018 - .005 * layer) + 4. * layer + step(0., p.x) * 31.;
        float land = .024 + .045 * side + .092 * lineNoise(x * 5.) + .028 * lineNoise(x * 26.) +
                     .012 * lineNoise(x * 74.);
        float f = freq + layer * (.023 + .03 * sin(6. * side)) * (1. - freq);
        float amp = history(f, i);
        float release = history(f, i + 1);
        float attack = max(amp - release, 0.);
        float harmonic = history(1. - abs(f * 2. - 1.), i);
        float height = land * (.48 + .30 * layer) + .058 * layer;
        height += (.178 + .038 * layer) * amp + .125 * attack + .039 * harmonic;
        height += (.008 + .015 * amp) * (lineNoise(x * 156.) - .5);
        float edge = sky - .017 - valley * height;
        float width = max(.0011, min(.006, .56 * fwidth(edge)));
        vec3 neon = mix(blue, pink, .5 * layer);
        vec3 rock = (.09 + .09 * layer) * shadowInk + pink * .23 * exp(-19. * abs(sky));
        float trace = glow(edge, width);
        float rays = .38 + .62 * sq(cos(f * PI * 63.));
        rock += neon * rays * (.25 + .14 * amp + attack) * exp(-abs(edge) * 29.);
        c = mix(rock, c, smoothstep(-width, width, edge));
        c += neon * (.47 + .86 * amp + 1.2 * attack) * (trace + .27 * glow(edge, .009 + width));
        c += vec3(1.) * (.26 + .56 * attack) * sq(trace);
    }
    if (sky < 0.) {
        float z = .067 / (-sky + .001);
        vec2 road = vec2(p.x * z * 5., z - time * .43 - pulseTime * .47);
        vec2 line = abs(fract(road * 6. + .5) - .5);
        float fog = exp(-z * .56);
        float reflection = noise(vec2(28. * p.x, 220. * sky + time * 4.));
        float spec = glow(p.x, .13 - .17 * sky) * (.36 + .58 * reflection);
        c = .038 * ink + pink * spec * (.88 + sky) + .44 * pink * (1. - fog);
        // The vanishing point can compress several grid lines into a pixel.
        vec2 footprint = pixel() * z * vec2(30. * (1. + abs(p.x) * z / .067), 6. * z / .067);
        vec2 width = vec2(.021) + .36 * footprint;
        vec2 grid = line / width;
        vec2 fade = 1. - smoothstep(vec2(.07), vec2(.75), footprint);
        float neon = glow(grid.x, 1.) * fade.x + glow(grid.y, 1.) * fade.y;
        c += mix(blue, pink, spec) * fog * neon * (.77 + .34 * high);
        float lane = abs(road.x);
        float edge = lane - .26;
        float dash = step(.48, fract(road.y * 3.));
        c = mix(c, c * .42 + .07 * ink, 1. - smoothstep(-.003, .003, edge));
        c += fog * (.88 + .42 * hit) *
             (pink * glow(edge, .022) + vec3(1.) * glow(edge, .004) + blue * dash * glow(lane, .006));
    }
    return c;
}

// Reflect into an icosahedron's symmetry cell, then project onto one
// triangular face. Spikes meet across edges without a seam or polar pinch.
float poles(vec3 n) {
    const vec3 mirror = vec3(-.5, -.80901699, .30901699);
    n = abs(n);
    for (int i = 0; i < 3; ++i) {
        n -= 2. * min(dot(n, mirror), 0.) * mirror;
        n.xy = abs(n.xy);
    }
    vec3 face = vec3(0., .3568221, .9341724);
    vec2 v = vec2(n.x, n.y * face.z - n.z * face.y) / dot(n, face);
    v.y += .381966;
    v *= 4. / 1.323169;
    vec3 waves = cos(TAU * vec3(v.x - v.y * .5773503, v.x + v.y * .5773503, v.y * 1.1547005));
    float radius2 = 3.014 - dot(waves, vec3(1.));
    return sq(1. / (1. + radius2 / sq(1.18)));
}

float ironField(vec3 q, float t) {
    float r = length(q);
    vec3 n = q / max(.0001, r);
    vec3 wave = sin(n.yzx * vec3(4., 5., 3.) + vec3(1.3, -1., .65) * t);
    float swell = dot(n, wave);
    float field = poles(normalize(n + .041 * wave));
    float crown = .258 + .047 * sub + .039 * swell;
    float spike = (.047 + .082 * bass + .067 * hit + .04 * high) * (.81 + .26 * swell);
    spike += .05 * history(.5 + .5 * n.y, 1);
    return r - crown - spike * field;
}

// Colored strip lights reflected in a dark, polished surface.
vec3 ironLight(vec3 n, vec2 p, float ao) {
    vec3 r = reflect(vec3(0., 0., -1.), n);
    float top = r.y + r.x * .22;
    float key = glow(top - .71, .13) * smoothstep(-.9, .2, r.z);
    float edge = sq(1. - abs(n.z));
    vec3 cold = mix(accent, vec3(.14, .64, 1.), .48);
    vec3 hot = mix(lightInk, vec3(1., .2, .042), .62);
    vec3 c = .015 * ink + .047 * cold * (.5 + .5 * n.y);
    c += mix(cold, hot, smoothstep(-.23, .6, r.x)) * (.38 * glow(r.z + .57, .31) + .22 * edge);
    c += cold * (.74 * glow(r.x + .87, .13) + .97 * glow(r.y + .65, .054));
    c += hot * (1.13 * glow(r.x - .84, .09) + .92 * glow(r.y + .86, .068));
    c += vec3(1., .96, .92) * (1.45 * key + .54 * sq(glow(top - .48, .05)));
    c += vec3(.84, .91, 1.) * .64 * sq(glow(r.x + .93, .05));
    return c * ao + .25 * edge * mix(cold, hot, smoothstep(-.2, .2, p.x));
}

// A note pulls a bead away from the pole. Its slower echo keeps the bead
// suspended before it falls back towards the fluid.
vec3 ironDrops(vec3 bg, vec2 p, float t, float count, float size) {
    float k = floor(fract(atan(p.y, p.x) / TAU + .5) * count);
    float seed = hash(vec2(k, count));
    float f = fract(seed * 17.);
    float a = ((k + .5) / count - .5) * TAU;
    float orbit = .405 + .194 * sin(.71 * t + k * 31.4 + 5. * seed) + .21 * history(f, 1);
    vec2 q = p - orbit * vec2(cos(a), sin(a));
    float rad = size * (.09 + .83 * sq(sq(seed))) * (.82 + .51 * spectrum(f));
    float d = length(q);
    if (d > rad * 2. + pixel())
        return bg;
    float blur = pixel() + .21 * rad * sq(sin(k * 133.));
    vec3 normal = vec3(q / rad, sqrt(max(0., 1. - sq(d / rad))));
    vec3 reflection = ironLight(normal, p, .96);
    reflection += mix(accent, lightInk, f) * (.46 + high) * glow(normal.z, .23);
    return mix(bg, reflection, 1. - smoothstep(rad - blur, rad + blur, d));
}

vec3 ferrofluid(vec2 p) {
    float t = .31 * time + .41 * pulseTime;
    float r = length(p);
    vec3 c = .017 * shadowInk + .12 * ink * glow(p.y + .05, .23);
    c += mix(accent, lightInk, smoothstep(-.4, .4, p.x)) * .69 * glow(r - .23, .196);
    float bound = .44 + .047 * sub + .103 * bass + .084 * hit + .05 * high;
    if (r < bound) {
        mat2 orbit = turn(.48 * t);
        mat2 tilt = turn(.31 * t);
        vec3 q = vec3(p, sqrt(bound * bound - r * r));
        q.xz = orbit * q.xz;
        q.yz = tilt * q.yz;
        vec3 ray = vec3(0., 0., -1.);
        ray.xz = orbit * ray.xz;
        ray.yz = tilt * ray.yz;
        float d = 0.;
        for (int i = 0; i < 70; ++i) {
            d = ironField(q, t);
            if (d < .00045 || dot(q, ray) > .22)
                break;
            // Short steps near the tips keep grazing rays from crossing thin spikes.
            q += ray * clamp(d * .19, .0012, .014 + max(0., d - .22));
        }
        if (d < .0015) {
            vec2 e = vec2(.001, 0.);
            vec3 n = normalize(vec3(ironField(q + e.xyy, t) - ironField(q - e.xyy, t),
                                    ironField(q + e.yxy, t) - ironField(q - e.yxy, t),
                                    ironField(q + e.yyx, t) - ironField(q - e.yyx, t)));
            float ao = .24 + .76 * smoothstep(.21, .39, length(q) - .04 * sub);
            n.yz *= tilt;
            n.xz *= orbit;
            c = mix(ironLight(n, p, ao), c, smoothstep(.04, .22, dot(q, ray)));
        }
    }

    if (r > .17) {
        c = ironDrops(c, turn(.22 * t) * p, t, 37., .026);
        c = ironDrops(c, turn(-.31 * t) * p, t, 74., .013);
    }
    return c;
}

// Intersect two sets of standing waves on a membrane. Higher harmonics
// add fine ripples to the moving nodes of the bass wave.
vec3 interference(vec2 p) {
    float t = .39 * time + .52 * pulseTime;
    p *= 1.03 - .092 * sub;
    float r = length(p);
    float a = atan(p.y, p.x + (r == 0. ? .0001 : 0.)) + t * .21;
    float w = r * 12. + .65 * sin(t + r * 4.);
    float bend = cos(6. * a) * (.28 + .33 * history(.25, 2)) + .21 * sin(12. * a - w * .48);
    float ang = a + .114 * sin(w - t) + (.033 + .021 * mid) * sin(6. * a + .22 * t);
    float h = .5 + .5 * sin(6. * ang);
    float f = .55 * history(.62, 1) * sin(18. * ang + t) + .36 * history(.38, 2) * cos(30. * ang - w) +
              .17 * spectrum(.72) * cos(48. * ang + w);
    float b = cos(6. * ang + .6 * cos(w + t)) * (1.07 + .47 * bass);
    float c = cos(w - t + b - .5 * bend) + cos(w * 1.42 + 1.23 * b + t * .37) + .25 * cos(18. * ang + 2. * w);
    float d = sin(w + t * .72 - 1.6 * bend) - sin(12. * ang - w * .54 + .25 * t);
    float field = c * d * .5 + .11 * cos(18. * a + w) + .27 * f;
    float envelope = abs(r - .31 - .049 * b - .033 * d - .041 * f);
    float phase = field * 6. + 4. * sin(w + .87 * d) - .8 * t;
    vec3 hue = .52 + .48 * cos(vec3(.2, 2.4, 4.4) + .85 * c + 1.2 * d + .5 * brightness + t * .57);
    vec3 dye = mix(hue, mix(accent, lightInk, h), .24);
    float ridge = sin(phase);
    float aa = fwidth(phase);
    float stroke = .078 + .33 * aa;
    float lines = (.68 + .64 * high) * (glow(ridge, stroke) + .18 * glow(ridge, .4)) / (1. + .8 * aa);
    float hair = .5 + .5 * cos(phase * 4. + .62 * d);
    float local = 1.24 * glow(envelope, .14 + .047 * mid) + .14;
    vec3 col = .021 * ink + dye * lines * local;
    col += dye * .29 * sq(hair) * local / (1. + 4. * aa);
    float loop = sin(1.6 * w + 1.1 * c + 1.42 * d - .38 * t);
    float filaments = .32 * glow(loop, .25) + 1.15 * glow(loop, .055);
    col += mix(dye, vec3(.91, .95, 1.), .48) * filaments * local * (.5 + .46 * glow(field, .51));
    col += mix(lightInk, vec3(1.), .77) * (.85 + hit) * glow(c, .057) * glow(d, .45) * local;
    return col * smoothstep(0., max(.022, pixel() * 16.), r);
}

// Advect the surface and its two tangents together, so both interfaces
// of the glass have smooth normals even on very tight curls.
vec3 glassNormal(vec2 p, float t) {
    vec2 dx = vec2(1., 0.);
    vec2 dy = vec2(0., 1.);
    mat2 m = turn(.84);
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        vec2 a = p.yx + vec2(t, -t * .81) + .6 * k;
        vec2 slope = (.86 - .1 * k) * cos(a);
        p += (.86 - .1 * k) * sin(a);
        dx += slope * dx.yx;
        dy += slope * dy.yx;
        p = m * p * 1.31;
        dx = m * dx * 1.31;
        dy = m * dy * 1.31;
    }
    vec2 z = .164 * cos(p + .64 * t) + .019 * sin(p * 3. + t);
    return normalize(vec3(dot(dx, z), dot(dy, z), 1.));
}

// The thin highlights split into separate wavelengths at oblique angles.
vec3 furnace(vec3 r, float dispersion) {
    vec3 blue = mix(accent, vec3(.05, .39, 1.), .65);
    vec3 gold = mix(lightInk, vec3(1., .41, .062), .82);
    float a = r.y + .35 * r.x;
    float b = r.x - .37 * r.z;
    vec3 split = vec3(-.046, 0., .068) * dispersion;
    vec3 c = .02 * shadowInk + .25 * gold * glow(a + .4, .22) + .36 * blue * glow(a - .6, .25);
    c += gold * (1.15 * glow(a + .56, .08) + .96 * glow(b - .63, .071));
    c += blue * glow(b + .67, .08);
    vec3 line = (a + .43 + split) / .043;
    c += vec3(1., .92, .68) * 1.37 / (1. + line * line);
    line = (b + .59 + split) / .031;
    c += vec3(.84, .95, 1.) * 1.15 / (1. + line * line);
    c += vec3(.84, .95, 1.) * (1.23 * glow(a - .59, .061) + .57 * glow(a - .4, .016));
    return c;
}

vec3 moltenGlass(vec2 p) {
    float t = .21 * time + .32 * pulseTime;
    vec2 q = turn(.47 + .16 * sin(.47 * t)) * p * (2.91 - .25 * sub);
    q += (.022 * hit + .014 * history(.62, 1)) * sin(q.yx * 6. + t * 2.);
    q += (.21 + .09 * history(.27, 2)) * cos(q.yx + t);
    vec3 n = glassNormal(q, t);
    vec3 ray = normalize(vec3(p * .43, -1.));
    vec3 through = refract(ray, n, .676);
    vec3 rear = glassNormal(q * .72 + (.53 + .14 * mid) * through.xy + 8., -.74 * t);
    vec3 second = refract(through, rear, 1.26);
    float rim = 1. - abs(dot(n, ray));
    float edge = 1. - abs(dot(through, rear));
    vec3 c = furnace(reflect(ray, n), rim) * (.35 + .43 * rim);
    vec3 lit = furnace(reflect(through, rear), edge * 1.4);
    if (dot(second, second) > .01)
        lit = mix(furnace(second, (.76 + .65 * high) * (.26 + edge)), lit,
                  .13 + .87 * smoothstep(.13, .391, edge));
    c += lit * (.72 - .43 * rim);
    return c * (.53 + .50 * c);
}

// Feed each twisted inversion into the next at a smaller scale. Successive
// echoes of the same sound arrive at progressively deeper folds.
vec3 feedback(vec2 p) {
    float t = time * .15 + pulseTime * .27;
    vec2 z = turn(.31 * t) * p;
    z *= 1.34 - .068 * sub - .035 * hit;
    z += .08 * vec2(sin(t), cos(.71 * t));
    mat2 twist = turn(.45 + .175 * cos(t));
    vec3 c = vec3(0.);
    float weight = 1.;
    float footprint = pixel();
    for (int i = 0; i < 13; i++) {
        float k = float(i);
        float note = history(.13 + mod(k * .277, .82), min(i / 2, 3));
        z = sqrt(z * z + .00028);
        float zoom = 1.26 / (.115 + dot(z, z));
        z = twist * z * zoom - vec2(1.11 + .112 * sin(t * .51), .77 + .22 * cos(.63 * t));
        footprint *= zoom;
        vec2 q = z + .22 * sin(z.yx * 2.1 + vec2(.6, -.8) * t);
        float radius = length(q);
        float orbit = radius - .54 - .13 * note;
        float strand = q.x + .18 * cos(q.y * 5. + t) - .16 * note;
        float phase = 1.1 * k + 1.2 * orbit - t;
        vec3 hue = mix(mix(shadowInk, vec3(.38, .07, 1.), .68), mix(accent, vec3(.12, 1., .86), .56),
                       .5 + .5 * sin(phase));
        hue = mix(hue, vec3(1., .24, .036), .96 * sq(.5 + .5 * cos(phase * .37 + .4 * t)));
        float w = .007 + .41 * footprint;
        float focus = 1. / (1. + 1.8 * footprint);
        float line = glow(orbit, w) * .008 / w;
        float halo = glow(orbit, .134);
        float hair = glow(sin(orbit * 40. + t * 2.), .19) / (1. + 38. * footprint);
        c += weight * focus * ((hue + .3) * line + halo * hue * (.16 + .45 * hair)) * (.77 + .68 * note);
        float flare = glow(strand, w) * .007 / w * (.28 + .66 * note) + .092 * glow(strand, .061);
        c += focus * hue * flare * (.48 + .99 * halo);
        weight *= .94;
    }
    return c * (.62 + .77 * c);
}
// Two curling sheets with circular cross sections. Each ray through the cloth
// has a near and a far intersection that we can solve without ray marching.
vec3 silk(vec2 p) {
    float t = .137 * time + .245 * pulseTime;
    vec3 c = shadowInk * .035 + ink * .05 * glow(length(p), .55);
    if (u[0].x < u[0].y)
        p = vec2(p.y, -p.x);
    vec2 q = turn(.31 * cos(.52 * t) + .12) * p;
    q += .18 * cos(2.3 * q.yx + vec2(t, -.61 * t));
    q += .074 * sin(4.4 * q.yx + vec2(-1.6 * t, t));
    q += .018 * hit * sin(9. * q.yx - 4. * t);

    // Slower echoes lift the cloth, while new impulses ripple through the threads.
    for (int i = 0; i < 2; ++i) {
        float k = float(i + 1);
        float air = history(.24 * k, 3 - i);
        float x = q.x + (.094 + .054 * air) * sin(5. * q.y + 1.4 * k + t);
        float wave = x * 3.6 - .83 * t + k * 2.;
        float curl = 2.9 * x + .74 * t + .65 * k;
        float phase = 4.6 * x + 1.7 * t + .84 * k;
        float curve = sin(wave);
        float edge = .263 + .129 * cos(curl) + .054 * sub;
        float bulge = .151 + .053 * air;
        float breath = .069 + .038 * vocal;
        float center = bulge * curve + .16 * (k - 1.5) + breath * sin(phase);
        float height = q.y - center;

        float orbit = 2. * x + 1.07 * curve + t * .72 - 1.6 * k;
        float d = abs(height) - edge;
        float aa = max(.0017, fwidth(d) * .77);
        float inside = 1. - smoothstep(-aa, aa, d);
        float rim = .29 * glow(d, .045) + .4 * glow(d, .008) + .24 * glow(d, aa);
        float h = clamp(height / edge, -1., 1.);
        float offset = asin(h);
        vec2 lamp = vec2(cos(.63 * t + k), sin(.63 * t + k));

        // Along a strand, dy/dx includes both the curve of its spine and its twist.
        float slope = bulge * 3.6 * cos(wave) + breath * 4.6 * cos(phase) - .129 * 2.9 * h * sin(curl);
        float torsion = (2. + 1.07 * 3.6 * cos(wave)) * edge * sqrt(max(0., 1. - h * h));
        for (int j = 0; j < 2; ++j) {
            float theta = j == 0 ? PI - offset : offset;
            float yarn = (theta - orbit) / TAU;
            float across = fract(yarn + .5) - .5;
            float coverage = 1. - smoothstep(.14, .49, abs(across));
            float detail = history(.5 + across, 1 - i);
            float ripple = sin(19. * across + 1.23 * curve - t);
            float fiber = across * 135. + 1.26 * ripple;
            float footprint = fwidth(fiber);
            vec2 tangent = normalize(vec2(1., slope + (j == 0 ? -torsion : torsion)));
            float shine = glow(dot(tangent, lamp), .26);
            detail = mix(detail, air, smoothstep(.7, 2., footprint));
            float focus = (1. - smoothstep(.32, .82, footprint)) * (.5 + .5 * float(j));
            float strand = lineNoise(fiber);
            float sheen = .5 + .5 * sin(8.4 * x - 2.3 * t + 16. * across + k);
            // Spread the highlights where several fibers cross a pixel at a fold.
            float width = sqrt(.009 + sq(.51 * footprint));
            float streak = sq(strand) * strand * glow(fract(fiber + .5) - .5, width) * min(1., .14 / width);
            float luster = (.33 + .72 * detail) * (.53 + .34 * ripple);
            float gleam = shine * (.09 + .77 * sheen) * (.4 + .43 * high + .42 * detail);
            vec3 dye = mix(ink, accent, .5 + .5 * sin(k + 7.8 * across - .65 * t));
            dye = mix(dye, lightInk, .63 * sq(.5 + .5 * curve));
            dye *= .83 + .33 * cos(1.29 * k + 3.1 * across + .53 * t + vec3(.47, 2.3, 4.58));
            vec3 sheet =
                dye * (.19 + luster + .46 * (strand - .5) * focus) * (.72 + .13 * k + .22 * float(j));
            sheet += (.29 + dye) * gleam;
            sheet += (dye + .64) * (.32 + .51 * high + .55 * detail) * focus * streak * (.48 + sheen);
            c *= 1. - .68 * coverage * inside;
            c += coverage * (sheet * inside * .72 + (dye + .16) * rim * (.61 + .43 * sheen + .57 * gleam));
        }
    }
    return c;
}
void main() {
    vec2 uv = (gl_FragCoord.xy - u[7].zw) / u[0].xy;
#ifdef METAL
    uv.y = 1. - uv.y;
#endif
    vec2 scale = u[0].xy / min(u[0].x, u[0].y);
    vec2 p = (uv - .5) * scale;
    int scene = int(u[7].y);
    vec3 c;
    // Keep these indices in sync with VISUALIZER_SCENES in client-core.
    switch (scene) {
        case 1: c = nightDrive(p); break;
        case 2: c = ferrofluid(p); break;
        case 3: c = interference(p); break;
        case 4: c = moltenGlass(p); break;
        case 5: c = feedback(p); break;
        case 6: c = silk(p); break;
        default: c = liquid(p); break;
    }
    float vignette = 1. - .45 * dot(uv - .5, uv - .5);
    float grain = (hash(gl_FragCoord.xy) - .5) / 65.;
    float section = u[7].x == 1. ? 1. : .84;
    color = vec4(c * vignette * section * (1. - .71 * u[0].w) + grain, 1.);
}
