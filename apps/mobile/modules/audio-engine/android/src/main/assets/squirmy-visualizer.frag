#version 300 es
precision highp float;

// Resolution, seconds, dim | four sRGB colors | sub, bass, mid, high |
// onset, centroid, vocal band, energy | section, scene, viewport origin | 32 frequency bands.
#ifdef METAL
layout(std140, binding = 0) uniform Scene { vec4 u[16]; };
#else
uniform vec4 u[16];
#endif
layout(location = 0) out vec4 color;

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

float fbm(vec2 p) {
    mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
    float f = .54 * noise(p);
    p = m * p + 7.;
    f += .26 * noise(p);
    p = m * p + 7.;
    return f + .13 * noise(p) + .07 * noise(m * p);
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

// Interpolate the logarithmic spectrum when a continuous surface follows it.
float spectrum(float x) {
    float k = clamp(x * 31., 0., 31.);
    int i = int(k);
    return mix(band(i), band(min(i + 1, 31)), smoothstep(0., 1., fract(k)));
}

// Particles stay inside their own moving cells, even with the small crosswind.
float motes(vec2 p, float speed, float blur) {
    vec2 q = p - vec2(.4, 1.) * speed;
    float seed = hash(floor(q));
    float d = length(fract(q) - .5 + .31 * sin(vec2(8., 31.) * seed + speed * .6));
    float r = .012 + .025 * sq(seed);
    return (1. - smoothstep(.09, .19, d)) * sq(seed) * (sq(glow(d, r + blur)) + .12 * glow(d, .09 + blur));
}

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

// Bound the shear between orbits. A different angular velocity at each radius
// would wind up the texture until it shimmers on longer tracks.
float plasma(float r, float angle) {
    float a = angle + time * .71 + 1.3 * sin(4. * r + time * .35) - 4.7 * r;
    vec2 q = vec2(cos(a), sin(a)) * 3.6;
    return .27 + .88 * noise(q + vec2(0., r * 32.)) + .43 * noise(2. * q + vec2(22., r * 124.));
}

vec3 singularity(vec2 p) {
    p = turn(-.18 + .14 * sin(time * .18)) * p / (1.05 + .052 * sub);
    float r = max(length(p), .0001);
    vec2 n = p / r;
    float angle = atan(p.y, p.x + .00001);
    float radius = .146 + .003 * hit;
    float d = r - radius;
    vec2 sky = p * (1. - .021 / (r * r)) + .012 * time;
    vec3 ice = mix(ink, vec3(.48, .72, 1.), .42);
    vec3 fire = mix(lightInk, vec3(1., .49, .14), .79);
    vec3 c = ice * (.019 + stars(sky, 40.) + .74 * stars(sky * .64, 31.));
    c += shadowInk * .32 * sq(fbm(sky * 3.)) * glow(p.y, .29);

    // Light from the far side wraps over and under the event horizon.
    float side = 1. - .47 * n.x;
    float arc = d * (1. + 2.9 * max(-n.y, 0.)) / (.02 + .045 * abs(n.y));
    float disc = glow(arc - 1., .58) * smoothstep(0., .64, arc);
    vec3 tint = mix(fire, ice, smoothstep(.4, 2.3, arc));
    c += side * tint * plasma(max(0., arc) * .19, angle) * disc;
    c += fire * side * (.23 * glow(d, .057) + .7 * glow(d, .008));
    c *= smoothstep(-.007, .001, d);
    c += vec3(1., .86, .7) * (.8 + .4 * high) * glow(d, .0015 + pixel() * .5);

    // Nearby gas crosses in front of the shadow and hides part of the lower arc.
    float y = p.y + .012 + .047 * glow(p.x, .19);
    float plane = length(vec2(p.x, y * 5.2));
    float h = y / (.022 + .023 * abs(p.x));
    float width = glow(h, .56 + .08 * bass);
    float discLight = width * (1.14 - .42 * n.x) * glow(plane - .2, .29);
    float spiral = .024 * sin(12. * plane + 3. * angle - time * .8);
    float streak = plasma(plane + .052 * h + spiral, angle);
    c *= 1. - .83 * width;
    c += mix(fire, ice, .72 * smoothstep(.24, .68, plane)) * discLight * (streak + .58 * glow(h, .2));
    c += fire * (.08 + .12 * mid) * glow(y, .14) * glow(p.x, .57);
    return c;
}

vec3 bloom(vec2 p) {
    float t = time * .23;
    float r = length(p);
    float a = atan(p.y, p.x + .00001) + t * .31;
    vec3 c = shadowInk * (.035 + .21 * glow(r, .45));
    c += ink * (.22 + .12 * sin(8. * a - 6. * r)) * glow(r - .34, .16);
    c += mix(ink, lightInk, .38) * motes(p * 9., t * .36, .028) * .58;
    c += accent * motes(7. * p, t * .52, .065) * .38;

    // Spiral the silk from the center out. Each ring opens in a slightly later phase.
    for (int i = 0; i < 5; ++i) {
        float k = float(i);
        float pulse = sin(2.6 * t - .93 * k);
        float h = .44 - .072 * k + .022 * sub + .025 * pulse + .017 * band(3 + i * 5);
        float twist = a + k * .486 + .14 * sin(t + k) + r * (.7 + .53 * sin(t + 2. * r));
        float theta = twist * (8. - k) + .31 * sin(3. * a - .5 * t);
        float pleat = sin(3. * theta + 4. * r - t) + .35 * sin(9. * theta - 7. * r);
        float lobe = .52 + .48 * cos(theta);
        float d = r - h * (.48 + .5 * sqrt(lobe) + .028 * pleat + .045 * cos(5. * a + t));
        float edge = max(.0016, pixel() * 1.4);
        float veil = 1. - smoothstep(-edge, edge, d);
        float x = r / h;
        float vein = sin(11. * theta + 13. * x + pleat);
        float fibers = sq(sq(.5 + .5 * vein)) * smoothstep(.06, .2, r);
        float luminous = glow(d, .037) + .7 * glow(d, .009);
        vec3 dye = mix(ink, accent, .5 + .46 * cos(theta + 1.4 * k + t));
        dye = mix(dye, lightInk, .65 * sq(lobe));
        c *= 1. - veil * .59;
        c += dye * (veil * x * (.36 + .15 * pleat + .25 * fibers) + .25 * luminous);
        c += (.65 + .35 * high) * mix(dye, vec3(1.), .57) * glow(d, edge);
    }

    // Each filament carries a grain of pollen on the end.
    float angle = (a - r * 3.) * 38. / TAU;
    float tip = .051 + .032 * hash(vec2(mod(floor(angle), 38.), 3.)) + .012 * bass;
    float width = (fract(angle) - .5) * r * TAU / 38.;
    float bead = length(vec2(width, r - tip));
    vec3 pollen = mix(vec3(1., .67, .27), lightInk, .27);
    c += pollen *
         (1.25 * glow(bead, .0029) + .42 * glow(width, .0009) * (1. - smoothstep(tip - .004, tip, r)));
    c += vec3(1., .84, .58) * (1.8 + .45 * hit) * glow(r, .031);
    return c + pollen * motes(p * 5., t * .57, .006) * (.39 + .39 * high);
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

    for (int i = 0; i < 3; i++) {
        float layer = float(i);
        float x =
            abs(p.x) * (1. - layer * .13) + time * (.024 + .011 * layer) + 4. * layer + step(0., p.x) * 31.;
        float ridge =
            .25 * abs(p.x) + .015 * lineNoise(x * 55.) + .26 * lineNoise(x * 6.) + .07 * lineNoise(x * 21.);
        ridge *= smoothstep(.015, .42, abs(p.x));
        float edge = sky - .017 - ridge * (.9 - .24 * layer) - .011 * spectrum(abs(p.x) * 1.35);
        c = mix(shadowInk * (.26 - .11 * layer) + pink * .24 * exp(-19. * abs(sky)), c,
                smoothstep(-pixel(), pixel(), edge));
        c += mix(pink, blue, layer * .4) * .6 * glow(edge, .0015);
    }
    if (sky < 0.) {
        float z = .067 / (-sky + .001);
        vec2 road = vec2(p.x * z * 5., z - time * .65);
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

// The loudest tile of each column lights its own pool on the floor.
vec3 equalizer(vec2 p) {
    vec2 scale = u[0].xy * pixel();
    float x = p.x / scale.x + .5;
    float y = p.y + .19;
    float depth = max(-y, 0.);
    float ripple = noise(vec2(x * 22., time * 1.5 + y * 410.));
    float column = (x - .5) * 36. + 16.;
    float k = column + depth * (ripple - .5) * 1.3;
    int i = int(clamp(floor(k), 0., 31.));
    float level = band(i);
    float idle = .07 + .05 * cos(time * 1.6 + float(i) * .47);
    float h = .025 + .53 * (level + idle * (1. - level));
    float tint = smoothstep(.05, .76, x);
    vec3 hue = mix(mix(accent, ink, tint), lightInk, smoothstep(.54, .94, x));
    vec3 c = .022 * hue + shadowInk * .18 * glow(y, .36);
    c += .06 * hue * glow(y, .14) * (1. + noise(vec2(k * .4, time * .54)) * 2.);
    float altitude = abs(y) + depth * (.45 + .44 * ripple);
    float edge = altitude - h;
    float tube = abs(fract(k) - .5);
    float on = step(0., k) * (1. - step(32., k));
    float w = pixel() * 36. / scale.x;
    float tile = abs(fract(altitude * 45.) - .5);
    float leds = (1. - smoothstep(.38 - w * .5, .38 + w * .5, tube)) * (1. - smoothstep(.34, .47, tile));
    vec3 light = hue * (.34 * glow(edge, .096) + .19 * glow(tube, .42));
    light += mix(hue, vec3(1.), .1 + .26 * altitude) * leds * (.68 + .4 * altitude);
    light *= 1. - smoothstep(-pixel(), pixel(), edge);
    light += (hue + .46) * glow(edge - .012, .004) * (.93 + .36 * hit) * (1. - smoothstep(.35, .46, tube));
    c += on * light * (y > 0. ? 1. : .61 * exp(-depth * 6.) * (.4 + .6 * ripple));
    c += hue * (.35 + .35 * bass) * glow(y, .003);
    return c;
}

vec3 aurora(vec2 p) {
    float water = -.205;
    float depth = max(water - p.y, 0.);
    float ripple = noise(vec2(p.x * 31., p.y * 340. - time * 1.6));
    p.y += depth * 2. + (.05 * ripple - .023) * smoothstep(0., .12, depth);
    vec3 mint = mix(accent, vec3(.08, 1., .66), .77);
    vec3 night = mix(shadowInk, vec3(.085, .16, .42), .64);
    vec3 c = night * (.14 + .66 * glow(p.y + .12, .27)) + .09 * ink;
    c += vec3(.78, .91, 1.) * (stars(p, 34.) + .52 * stars(p, 68.));
    float t = time * .18;
    // Composite thin, pleated curtains from back to front. Oxygen greens
    // collect at the lower edge and dissolve into violet overhead.
    for (int i = 0; i < 8; i++) {
        float k = float(i) / 7.;
        float x = p.x * (2. + k) + k * 2.1 + t * .55;
        float bend = .093 * sin(x * 2.1 + t) + .037 * cos(x * 4.7 - t) + .024 * sin(9. * x + 2. * t);
        float h = p.y - .15 + .21 * k - bend - .03 * bass;
        float ray = lineNoise(x * 32. + t) + .28 * lineNoise(x * 107. - t);
        float w = .067 + .12 * ray + .022 * vocal;
        float curtain = smoothstep(-.023, .014, h) * exp(-abs(h) / w);
        vec3 dye = mix(mint, lightInk, smoothstep(.0, .34, h));
        c += dye * (.215 + .12 * high) * ray * curtain * (.28 + sq(sin(x * 2.6)) + .62 * glow(h, .026));
    }
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        if (p.y > water + .29 - .05 * k)
            break;
        float x = p.x * 5. + 17. * k + time * .007;
        float ridge = .14 * lineNoise(x) + .045 * lineNoise(x * 3.);
        ridge += .011 * lineNoise(x * 13.) + .006 * lineNoise(x * 32.);
        float y = p.y - water - ridge - .064 + .05 * k;
        vec3 mountain = night * (.21 - .092 * k) + .05 * mint * (1. - .5 * k);
        mountain += .24 * lightInk * glow(y, .011) * noise(vec2(x * 21., p.y * 55.));
        c = mix(mountain, c, smoothstep(-pixel(), pixel(), y));
    }
    return c * (1. - step(.0001, depth) * (.58 - .29 * ripple)) +
           .056 * mint * glow(depth, .005) * step(.0001, depth);
}

// The alternating backbones and their rungs all use the same traveling phase,
// so the front strand occludes the far one at each crossing.
vec3 helix(vec2 p) {
    float t = time * .78;
    p = turn(.13 * sin(t * .44) + (u[0].y > u[0].x ? 1.28 : -.27)) * p;
    float pitch = 7.8 + .84 * cos(t * .44);
    p.y -= .063 * sin(p.x * 4.6 - t * .5);
    float a = p.x * pitch + t;
    float radius = .166 + .023 * bass;
    float col = p.x * 48.;
    float at = (floor(col) + .5) * pitch / 48. + t;
    float k = .5 + .5 * sin((floor(col) + .5) * .128);
    float h = sin(at) * radius;
    vec3 aqua = mix(accent, vec3(.11, .92, .84), .5);
    vec3 rose = mix(lightInk, vec3(1., .31, .25), .5);
    vec3 c = ink * .28 * glow(p.y, .23) + shadowInk * .06;
    c += stars(p * .59 + vec2(t * .014, 0.), 37.) * ink;
    vec3 rung = mix(aqua, rose, smoothstep(-.018, .018, p.y * h));
    c += rung * glow(fract(col) - .5, .07) * (.27 + .86 * band(int(k * 31.))) *
         (1. - smoothstep(0., .007, abs(p.y) - abs(h)));
    for (int i = 0; i < 2; i++) {
        float s = i == 0 ? 1. : -1.;
        float z = .5 + .5 * s * cos(a);
        vec3 dye = i == 0 ? rose : aqua;
        float spine = (p.y - s * radius * sin(a)) / length(vec2(1., pitch * radius * cos(a)));
        float d = length(vec2((fract(col) - .5) / 48., p.y - s * h));
        float bead = .004 + .005 * z + .0015 * high;
        c += dye * (.09 + .35 * z) * glow(spine, .028);
        c += dye * (.26 + .51 * z) * glow(spine, .002 + .0015 * z);
        c += mix(dye, vec3(1.), .54) * (.4 + .86 * z) * glow(d, bead * .73);
    }
    return c;
}

// Film thickness varies over the surface. The RGB wavelengths peak at different
// thicknesses and the reflected light strengthens at grazing angles.
vec3 opalShell(vec2 q, vec3 bg, float seed, float blur) {
    float r = length(q);
    if (r > 1.25)
        return bg;
    float z = sqrt(max(0., 1. - r * r));
    float grazing = 1. - z;
    float t = time * .27 + 26. * seed;
    vec2 sheet = turn(.6 * sin(.5 * t)) * q;
    for (int i = 1; i < 4; ++i) {
        float frequency = float(i * i);
        sheet += .37 / frequency * sin(frequency * sheet.yx * 3. + vec2(t, -t));
    }
    float wave = (28. + 15. * seed + 10.7 * sheet.y + 2.6 * sheet.x + .52 * mid) * (.69 + .31 * z);
    vec3 film = .56 + .44 * cos(wave * vec3(1., 1.16, 1.35));
    film = mix(film, lightInk, .18);
    vec3 glass = bg * (.75 - .4 * grazing) + film * (.087 + .95 * grazing);
    vec3 ray = vec3(2. * z * q, 2. * z * z - 1.);
    float sky = glow(ray.y - .68, .09 + blur);
    glass += film * (.64 * sky + .31 * glow(ray.y + .48, .04 + blur));

    // White softbox and a second, smaller reflection on the opposite wall.
    float shine = length(ray - vec3(-.5, .78, .36));
    float softbox = max(abs(ray.x + .44) - .22, abs(ray.y - .665) - .061);
    glass += vec3(.88, .94, 1.) * (.42 + .14 * high) * (1. - smoothstep(-.025 - blur, .025 + blur, softbox)) *
             smoothstep(.0, .3, ray.z);
    glass += .67 * vec3(.67, .86, 1.) * glow(ray.x + .9, .019 + blur) * glow(ray.y, .28);
    glass += vec3(.87, .97, 1.) * (.32 * glow(shine, .24) + 1.05 * glow(shine, .042 + blur));
    glass += vec3(1., .88, .72) * glow(length(ray - vec3(.69, -.62, -.37)), .053 + blur);
    float edge = glow(r - 1., .006 + blur);
    glass += mix(accent, vec3(1.), .65) * glow(r - .94, .009 + blur) * sq(q.x);
    vec3 c = mix(bg, glass, 1. - smoothstep(1. - blur, 1. + blur, r));
    c += (.4 + .24 * high) * (film + vec3(.45)) * edge;
    return mix(c + film * .2 * glow(r - 1., .055 + blur), bg, smoothstep(1.05, 1.25, r));
}

vec3 opal(vec2 p) {
    float t = time * .25;
    vec2 center = vec2(.18 * sin(.74 * t), .105 * cos(t));
    vec2 hero = (p - center) / (.274 + .017 * sin(2. * t) + .018 * sub);
    hero *= 1. + vec2(1., -1.) * (.042 * sin(t * 2.2) + .015 * hit);
    vec2 uv = p - .105 * hero * sqrt(max(0., 1. - dot(hero, hero)));
    vec3 c = vec3(.012, .014, .036) + shadowInk * (.10 + .12 * sin(p.x * 4. + t) * sin(3. * p.y - .6 * t));
    c += lightInk * .35 * glow(length(p - vec2(-.44, .4)), .39);
    c += accent * .28 * glow(length(p - vec2(.56, -.36)), .35);
    c += lightInk * .34 * motes(p * 4.8, t * .31, .076);

    for (int i = 0; i < 3; ++i) {
        float k = float(i);
        float size = .21 + k * .24;
        vec2 q = uv / size - vec2(.23 * sin(t * .57 + k), t * .39 + 5. * k);
        q.y -= hash(vec2(floor(q.x), k)) * (1. + .25 * t);
        float seed = hash(floor(q));
        float radius = .055 + .235 * sq(seed) + .013 * bass;
        vec2 wobble = vec2(3., 12.) * seed + .55 * t;
        q = (fract(q) - .5 + (.49 - 1.25 * radius) * sin(wobble)) / radius;
        float blur = min(.15, max(pixel() / (size * radius), .114 - .055 * k));
        c = mix(c, opalShell(q, c, seed, blur), (.12 + .33 * k) * smoothstep(.21, .64, seed));
    }

    c = opalShell(hero, c, .64, max(.002, pixel() * 3.5));
    return c + mix(lightInk, vec3(1.), .57) * motes(p * 3.3, t * .64, .016) * (.4 + .42 * high);
}

vec2 pleat(float a, float r, float n) {
    float wedge = TAU / n;
    float phi = abs(mod(a + wedge * .5, wedge) - wedge * .5);
    return r * vec2(cos(phi), sin(phi));
}

// Leaded glass. Rotating two concentric tracery patterns in opposite
// directions opens and closes the small panes between them.
vec3 cathedral(vec2 p) {
    float a = atan(p.y, p.x + .00001);
    float r = length(p);
    float t = .14 * time;
    float swell = .26 + .024 * sub;
    vec2 q = pleat(a + t * .32, r, 12.);
    vec2 s = pleat(a - t * .17, r, 8.);
    float u1 = length(q - vec2(swell, -.055));
    float u2 = length(q - vec2(swell * 1.51, -.055));
    float v = length(s - vec2(.25 + .05 * cos(t * 2.), -.056));
    float a1 = u1 - .109;
    float a2 = u2 - .148;
    float b = v - .143;
    float window = length((q - vec2(.239, 0.)) * vec2(.377, 1.)) - .037;
    float outer = length((s - vec2(.44, .099)) * vec2(.295, 1.)) - .032;
    float pane = min(min(abs(a1), abs(a2)), abs(b));
    pane = min(pane, abs(r - .419));
    pane = min(pane, min(abs(window), abs(outer)));
    float bead = length(q - vec2(.375, 0.)) - .026;
    pane = min(pane, abs(bead));
    float detail = min(abs(u1 - .093), abs(v - .131));
    detail = min(detail, abs(window + .009));
    float light = .42 + .48 * noise(vec2(u1 * 82., v * 44.)) + .24 * noise(q * 240.);
    vec3 gold = mix(vec3(1., .66, .23), lightInk, .24);
    vec3 c = mix(shadowInk, ink, .62 * step(a1, 0.));
    c = mix(c, accent, .79 * step(b, 0.));
    c = mix(c, lightInk, .74 * step(a2, 0.) * step(0., a1));
    c = mix(c, ink, .78 * step(window, 0.));
    c = mix(c, accent, .81 * step(outer, 0.));
    c = mix(c, gold, .87 * step(bead, 0.));
    c *= light * (.47 + .53 * glow(r - .23, .26)) * (.83 + .22 * mid);
    c *= .18 + .82 * smoothstep(.001, .006, pane);
    c += gold * (.48 + .28 * high) * (glow(pane - .006, .0016) + .68 * glow(detail, .0018));
    c *= 1. - .77 * smoothstep(.45, .76, r);
    float core = length(s - vec2(.084, -.017)) - (.033 + .006 * vocal);
    vec3 center = mix(gold, lightInk, step(0., core)) * (.24 + .55 * light);
    c = mix(center, c, smoothstep(.118, .127, r));
    c += gold * (.61 * glow(core, .002) + .88 * glow(r - .127, .002) + .74 * glow(r, .041));
    return c;
}

// Inverse distance spaces the lights like sleepers on a track. The nearest
// ones stretch across the screen while the far end appears almost stationary.
vec3 hyperdrive(vec2 p) {
    float t = time * .62;
    p -= vec2(.16 * cos(t * .43), .11 * sin(t * .6));
    float r = max(.001, length(p));
    float z = .23 / (r + .009);
    float angle = atan(p.y, p.x + .00001) / TAU + .5;
    float twist = angle + .084 * sin(.53 * z + t * .5) + .024 * t;
    vec3 ice = mix(accent, vec3(.11, .67, 1.), .56);
    vec3 heat = mix(lightInk, vec3(1., .28, .1), .53);
    vec3 c = shadowInk * .11 + ink * .31 * glow(r, .29);
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float sectors = 36. + k * 47.;
        float x = fract(twist + .24 * k) * sectors;
        float id = floor(x);
        float n = hash(vec2(id, 3. + k));
        float along = z * (.54 + .41 * k) + t * (1. + .33 * k) + n * 35.;
        float v = abs(fract(along) - .5);
        float d = abs(fract(x) - .5) * r * TAU / sectors;
        float tail = glow(v, (.041 + .09 * hit + .17 * n));
        float narrow = max(pixel() * .62, .0021 / (1. + k));
        vec3 light = mix(ice, heat, smoothstep(.56, .63, n));
        c += light * (.64 + .42 * high) * tail * (glow(d, narrow) + .26 * glow(d, narrow * 4.)) * (.36 + n);
    }
    float gate = abs(fract(z * .53 + t * .98) - .5) * r;
    float rail = abs(fract(twist * 12. + .5) - .5) * r;
    c += (ink * .44 + ice * .16) * (glow(gate, .0021) + .25 * glow(rail, .003)) * (.9 + .52 * bass);
    c *= smoothstep(.022, .135, r);
    return c + ice * .46 * glow(r, .11) + vec3(.95, .98, 1.) * glow(r, .041 + .009 * sub);
}

// Each ridge masks the lines behind it. Rows carry the spectrum towards
// the viewer on a rolling swell.
vec3 tides(vec2 p) {
    float t = time * .34;
    float x = p.x + .073 * sin(time * .2);
    vec3 c = shadowInk * .067 + ink * .18 * glow(p.y - .1, .26);
    float level = spectrum(abs(sin(x * 2.2)));
    float slope = sin(x * 5. + t);
    for (int i = 0; i < 24; i++) {
        float k = (float(i) + fract(t)) / 24.;
        if (p.y > .63 - .51 * k)
            break;
        float wave = sin(k * 9. - t * 2. + slope * 2.) * .053 + .028 * cos(x * 14. + k * 13. + t);
        float peak = glow(x - .21 * sin(k * 6. + t), .27);
        float h = .17 - .51 * k + wave + peak * (.08 + .095 * bass + .061 * sin(k * 17. + x * 19.));
        h += level * (.021 + .043 * peak);
        float d = p.y - h;
        float mask = smoothstep(0., .16, k) * (1. - smoothstep(.83, 1., k));
        vec3 hue = mix(mix(lightInk, ink, k), accent, sq(k));
        c = mix(c, .018 * hue, mask * (1. - smoothstep(-pixel(), pixel(), d)));
        c += mask * hue * (glow(d, .0013 + pixel() * .54) * (.65 + .5 * level) + .29 * glow(d, .015));
    }
    return c;
}

// Smooth unions let droplets stretch a neck between them before separating.
// Carry the gradient with the distance to get a normal in the same pass.
vec4 mercury(vec3 p, float size) {
    float d = length(p);
    return vec4(p / max(d, .00001), d - size);
}
vec4 fuse(vec4 a, vec4 b) {
    float k = .11;
    float h = clamp(.5 + .5 * (b.w - a.w) / k, 0., 1.);
    return mix(b, a, h) - vec4(0., 0., 0., k * h * (1. - h));
}
vec3 chrome(vec2 p) {
    float t = time * .57;
    vec3 a = vec3(.35 * sin(t), .23 * cos(1.31 * t), .09);
    vec3 b = vec3(.32 * cos(1.3 * t), .31 * sin(.84 * t), -.06);
    vec3 c = vec3(.53 * cos(.79 * t), -.146 * sin(t * 1.46), .135);
    vec3 d = vec3(.61 * sin(t * .68), .32 * sin(t), .03);
    vec3 floorTint = mix(ink, vec3(.45, .27, .8), .36);
    vec3 bg = mix(.043 * accent, .2 * floorTint, 1. - smoothstep(-.47, .41, p.y));
    bg += mix(lightInk, accent, .5 + .5 * p.x) * .19 * glow(p.y + .24, .16);
    vec3 ray = vec3(p, .52);
    vec4 field = vec4(0.);
    float nearest = 1.;
    for (int i = 0; i < 21; i++) {
        field = mercury(ray, .225 + .026 * sub);
        field = fuse(field, mercury(ray - a, .153 + .017 * bass));
        field = fuse(field, mercury(ray - b, .118 + .023 * mid));
        field = fuse(field, mercury(ray - c, .076 + .011 * high));
        field = fuse(field, mercury(ray - d, .045 + .008 * vocal));
        nearest = min(nearest, field.w);
        if (field.w < .0006 || ray.z < -.32)
            break;
        ray.z -= field.w;
    }
    bg += accent * .3 * glow(nearest, .034);
    if (field.w > .006)
        return bg;
    vec3 n = normalize(field.xyz);
    vec3 r = reflect(vec3(0, 0, -1), n);
    r.xz = turn(.31 * t) * r.xz;
    r.y += .17 * sin(4. * r.x + t) + .21 * cos(3. * r.z - t);
    float fresnel = sq(1. - max(0., n.z));
    vec3 metal = mix(shadowInk * .07, vec3(.056, .068, .145), smoothstep(-.7, .87, r.y));
    metal += floorTint * .43 * smoothstep(.1, .66, -r.y);
    metal += mix(accent, lightInk, .5 + .5 * r.x) * glow(r.y + .21, .105);
    metal += mix(lightInk, vec3(1.), .72) * .77 * smoothstep(.54, .98, r.y);
    metal += mix(accent, vec3(1.), .84) * .51 * glow(r.y - .85, .049);
    metal += (.88 + .3 * high) * vec3(1.) * glow(r.y - .52, .037);
    metal += vec3(1., .94, .85) * glow(r.y + .74, .026);
    metal += lightInk * 1.14 * glow(r.x + .68, .095) * smoothstep(-.46, .1, r.z);
    metal += (accent + .65) * glow(r.z + .53, .024) * smoothstep(-.63, .2, r.y);
    metal += fresnel * (lightInk + .34);
    metal = metal / (.93 + .31 * metal);
    return mix(metal, bg, smoothstep(.0008, .006, field.w));
}

// Each light has its own wind, wick and frequency band. Faraway paper folds
// disappear into the light while the wire hoop stays in silhouette.
vec3 lanternPaper(vec2 p, float size, float seed, vec3 bg) {
    float r = length(p);
    if (r > 1.85)
        return bg;
    float t = time * .51 + seed * 31.;
    float note = band(int(30. * seed));
    float flame = .79 + .29 * note + .068 * sin(t * 9.) + .093 * hit;
    vec3 fire = mix(vec3(1., .35, .06), lightInk, .085);
    vec3 c = bg + fire * (.5 + .31 * note) * glow(length(p + vec2(0., .36)), .61) *
                      (1. - smoothstep(.96, 1.85, r));
    if (r > 1.1)
        return c;

    float edge = min(.17, .85 * pixel() / size);
    vec2 q = turn(.14 * sin(t) + .055 * sin(2.4 * t)) * p;
    q.x += .013 * sin(q.y * 10. + 91. * seed);
    float w = .49 + .109 * q.y - .098 * q.y * q.y;
    float panel = q.x / w;
    float side = abs(q.x) - w;
    float top = q.y - .755 + .112 * sq(panel) + .014 * panel * sin(23. * seed);
    float bottom = -.69 - q.y + .057 * sq(panel);
    float d = max(side, max(top, bottom));
    float hoop = length((q + vec2(0., .636)) * vec2(2.61, 11.3));
    float crease = glow(abs(panel) - .58, .025 + edge);
    float wrinkles = (noise(q * vec2(24., 11.)) - .5) * (1. - smoothstep(.014, .052, edge));
    float wick = length((q + vec2(.028 * sin(t * 9.), .54)) * vec2(1.65, .93));
    float heat = flame * (.54 * glow(wick, .62) + .94 * glow(wick, .25));
    vec3 paper = mix(vec3(.54, .053, .014), ink, .15 * (1. - seed));
    paper += heat * vec3(1.67, 1.06, .37) + fire * (.12 + .2 * wrinkles);
    paper *= 1. - .38 * crease - .36 * glow(top + .072, .023) - .19 * glow(side, .056);
    paper *= 1. - .44 * glow(hoop - 1., .1 + edge);
    paper += vec3(1., .86, .43) * glow(wick, .12) * flame;
    paper *= 1. - .75 * glow(q.y + .64, .009) * glow(hoop, .84);
    return mix(c, paper, 1. - smoothstep(-edge, edge, min(d, (hoop - 1.) * .095)));
}

vec3 lanterns(vec2 p) {
    float t = time * .09;
    float y = p.y * min(1., u[0].x / u[0].y);
    vec2 cloud = vec2(p.x - .09 * t, p.y * 3.);
    float mist = .62 * noise(3. * cloud) + .26 * noise(7. * cloud) + .12 * noise(17. * cloud);
    vec3 sky = mix(vec3(.014, .018, .091), shadowInk, .041);
    vec3 sunset = mix(vec3(1., .44, .2), ink, .27);
    vec3 c = sky + vec3(.026, .157, .24) * smoothstep(-.27, .29, -y);
    c += sunset * glow(y + .37, .142) * (.48 + .55 * mist);
    c += lightInk * .099 * sq(mist);
    c += vec3(.92, .93, 1.) * motes(p * 17., .008 * t, .003) * (.48 + .34 * high);
    vec2 moon = p - vec2(.285, .263);
    float arc = max(length(moon) - .057, .054 - length(moon - vec2(.016, .013)));
    c += vec3(1., .87, .62) *
         (.18 * glow(length(moon), .104) + .71 * (1. - smoothstep(-pixel(), pixel(), arc)));

    for (int i = 0; i < 3; ++i) {
        float k = float(i);
        vec2 ridge = vec2(5. * p.x - k * .026 * t, 31. * k);
        float height = -.303 - .068 * k + .063 * abs(p.x);
        if (y > height + .244)
            break;
        height += .131 * noise(ridge) + .066 * noise(2.6 * ridge) + .028 * noise(9. * ridge) +
                  .016 * noise(36. * ridge);
        vec3 mountain = mix(vec3(.031, .024, .068), shadowInk, .086);
        mountain += .105 * sunset * (2. - k);
        mountain += glow(y + .415, .094) * .16 * sunset * (2. - k);
        c = mix(c, mountain, 1. - smoothstep(height - .002, height + .002, y));
    }

    vec3 ember = vec3(1., .49, .16);
    c += ember * motes(p * 24., t * 1.6, .035) * (.29 + .27 * bass) * glow(y + .25, .3);
    c += ember * motes(p * 9., t * 1.7, .022) * (.44 + .43 * high);
    for (int i = 0; i < 4; ++i) {
        float k = float(i);
        float cell = .133 + .073 * k * k;
        vec2 q = p / cell - vec2(.3 * sin(t + k), t * (1.54 - .29 * k) + 3. * k);
        q.y -= hash(vec2(floor(q.x), k + 8.)) * (1. + t * .36);
        float seed = hash(floor(q) + k);
        float h = .046 + .118 * seed + .009 * k * k;
        vec2 sway = sin(vec2(28., 71.) * seed + t);
        vec2 local = (fract(q) - .5 + (.5 - 1.87 * h) * sway) / h;
        float density = smoothstep(.41 - .105 * k, .64 - .11 * k, seed) * (.31 + .23 * k);
        c = mix(c, lanternPaper(local, h * cell, seed, c), density);
    }
    return c;
}

// Intersect a stack of independently turning stone slabs. Their undersides
// catch the light from the seams, even in the water below.
vec3 monolith(vec2 p) {
    float t = time * .32;
    float floorY = -.323;
    float depth = max(0., floorY - p.y);
    float ripples = noise(vec2(p.x * 45., depth * 420. + t * 4.));
    p.y += 2. * depth + (ripples - .5) * .034 * smoothstep(0., .06, depth);
    vec3 sun = mix(vec3(1., .49, .15), lightInk, .28);
    vec3 mist = mix(shadowInk, vec3(.33, .25, .44), .62);
    float r = length(p - vec2(.0, .08));
    float clouds = fbm(p * vec2(2., 5.) - vec2(.13 * t, 0.));
    vec3 sky = mist * (.2 + .63 * clouds) + sun * (.84 * glow(r, .26) + .24 * glow(p.y + .14, .19));
    sky += sun * (.34 * glow(r - .32, .081) + .56 * glow(r - .32, .005));
    sky += vec3(.55, .44, .27) * (1. - smoothstep(.317, .32, r));
    sky += stars(p, 35.) * .58 * smoothstep(.318, .322, r);
    float height = p.y - .038 - .023 * sin(t * 2.);
    vec3 c = sky;
    float nearest = 4.;
    float tilt = .31 + .044 * sin(t);
    float stepY = .144 + .037 * sub + .011 * hit;
    vec2 eye = turn(tilt) * vec2(height, 1.);
    vec2 dir = turn(tilt) * vec2(0., -1.);
    for (int i = -1; i <= 1; i++) {
        float k = float(i);
        mat2 spin = turn(t * .8 + k * (.46 + .76 * sin(t)));
        vec2 xz = spin * vec2(p.x, eye.y);
        vec2 look = spin * vec2(.0, dir.y);
        vec3 origin = vec3(xz.x, eye.x - k * stepY, xz.y);
        vec3 inv = 1. / (vec3(look.x, dir.x, look.y) + .00001);
        vec3 size = vec3(.168, .054, .168);
        vec3 center = -origin * inv;
        vec3 box = size * abs(inv);
        vec3 front = center - box;
        vec3 back = center + box;
        float start = max(front.x, max(front.y, front.z));
        float end = min(back.x, min(back.y, back.z));
        if (end < start || start >= nearest)
            continue;
        nearest = start;
        vec3 h = origin + start / inv;
        vec3 edge = size - abs(h);
        float rim = min(max(edge.x, edge.z), min(max(edge.x, edge.y), max(edge.y, edge.z)));
        float top = step(start, front.y);
        float light = step(start, front.x) * .56 + .23 * top;
        float stone = noise(h.xz * 150. + h.y * 100.);
        c = mix(mist, vec3(.212, .184, .23), .6) * (.11 + light) * (.66 + .34 * stone);
        if (i < 1)
            c += (sun + .13) * (glow(h.y - .054, .009) * .58 + .35 * top);
        if (i > -1)
            c += sun * .4 * glow(h.y + .054, .022);
        c += sun * .4 * glow(rim, .0015);
    }
    float shaft = glow(abs(height) - stepY * .48, .015);
    c += sun * (.29 + .36 * bass) * shaft * glow(p.x, .31);
    c += mist * .56 * glow(p.y + .29, .08);
    return c * (1. - step(.0001, depth) * (.76 - .47 * ripples)) + .13 * sun * glow(p.y - floorY, .002);
}

// A harmonograph on a phosphor screen. The tail traces earlier phases of
// the same curve. A moving point supplies the white-hot tip.
vec3 phosphor(vec2 p) {
    float r = length(p);
    float a = atan(p.y, p.x + .00001);
    float t = .72 * time;
    vec3 mint = mix(accent, vec3(.14, 1., .51), .75);
    vec3 blue = mix(ink, vec3(.06, .67, 1.), .57);
    vec2 graticule = abs(fract(p * 10. + .5) - .5);
    vec3 c = mint * (.024 + .027 * glow(min(graticule.x, graticule.y), .015) +
                     .03 * glow(min(abs(p.x), abs(p.y)), .0015));
    c += mint * .061 * glow(r, .44);
    float note = spectrum(.5 + .5 * cos(a * 3.));
    for (int i = 0; i < 16; i++) {
        float k = float(i) / 16.;
        float phase = t - .87 * k;
        float lobe = .092 * sin(3. * a - 1.14 * phase);
        float curve =
            .249 + lobe + (.064 + .019 * mid) * sin(5. * a + phase) + .039 * sin(9. * a - 1.8 * phase);
        float edge = r - curve - .016 * sub - .014 * note;
        vec3 pen = mix(mint, blue, sq(sin(a + phase)) * .89);
        c += pen * (1. - k) * (.61 * glow(edge, .0017 + .77 * pixel()) + .055 * glow(edge, .014));
        c += vec3(.76, 1., .87) * glow(edge, .003) * glow(sin(a * .5 - 2. * t), .12) * (1. - k);
    }
    return c * (.94 + .06 * cos(gl_FragCoord.y * PI * .82));
}

// Spiral dust and the expanding shock front share a warped field, with
// thin hot filaments wherever the density changes abruptly.
vec3 supernova(vec2 p) {
    float t = .11 * time;
    p = turn(.41 + .16 * sin(.7 * t)) * p;
    p.y *= 1.52;
    float r = length(p);
    vec2 q = turn(.93 / (r + .163) - t) * p;
    vec2 flow = vec2(fbm(q * 3.8 + vec2(t, .0)), fbm(q * 4.1 - vec2(.0, t)));
    vec2 cloud = q * 4.3 + 1.28 * flow - .64;
    float dust = fbm(cloud);
    float thread = fbm(cloud * 3.3 + dust * 2.8);
    float gas = .68 * dust + .32 * thread;
    float arm = glow(q.y, .21 + .27 * gas);
    float den = arm * (.25 + .92 * gas) * glow(r, .64);
    vec3 cool = mix(shadowInk, vec3(.07, .27, .94), .39);
    vec3 hot = mix(lightInk, vec3(1., .33, .092), .6);
    vec3 c = cool * .043 + cool * (.33 + .44 * mid) * den;
    c += ink * 2.3 * den * sq(gas);
    c += mix(accent, hot, smoothstep(-.45, .39, q.x)) * (.32 + .85 * gas) * den * glow(gas - .61, .087);
    c += hot * arm * (.09 + .29 * vocal) * glow(dust - .6, .018);
    float shell = .34 + .064 * bass + .13 * (dust - .5) + .057 * thread;
    c += mix(ink, lightInk, thread) * (.34 * glow(r - shell, .034) + .45 * glow(r - shell, .006)) * dust;
    vec2 sky = p * vec2(1., .66) + vec2(.0, t * .023);
    c += (stars(sky, 61.) + stars(sky, 38.)) * (.54 + 1.2 * gas) * mix(lightInk, vec3(1.), .68);
    c += hot * (.88 + .44 * high) * glow(r, .159) + vec3(1., .91, .75) * glow(r, .074);
    c += vec3(1., .86, .71) * glow(p.y, .005) * glow(p.x, .22) * (.76 + .62 * hit);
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
        case 1: c = singularity(p); break;
        case 2: c = bloom(p); break;
        case 3: c = nightDrive(p); break;
        case 4: c = equalizer(p); break;
        case 5: c = aurora(p); break;
        case 6: c = helix(p); break;
        case 7: c = opal(p); break;
        case 8: c = cathedral(p); break;
        case 9: c = hyperdrive(p); break;
        case 10: c = tides(p); break;
        case 11: c = chrome(p); break;
        case 12: c = lanterns(p); break;
        case 13: c = monolith(p); break;
        case 14: c = phosphor(p); break;
        case 15: c = supernova(p); break;
        default: c = liquid(p); break;
    }
    float vignette = 1. - .45 * dot(uv - .5, uv - .5);
    float grain = (hash(gl_FragCoord.xy) - .5) / 65.;
    float section = u[7].x == 1. ? 1. : .84;
    color = vec4(c * vignette * section * (1. - .71 * u[0].w) + grain, 1.);
}
