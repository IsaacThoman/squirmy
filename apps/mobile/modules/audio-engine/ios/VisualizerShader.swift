// Generated from packages/visualizers/visualizer.frag by build.mjs.
enum VisualizerShader {
    static let source = #"""
#pragma clang diagnostic ignored "-Wmissing-prototypes"

#include <metal_stdlib>
#include <simd/simd.h>

using namespace metal;

// Implementation of the GLSL mod() function, which is slightly different than Metal fmod()
template<typename Tx, typename Ty>
inline Tx mod(Tx x, Ty y)
{
    return x - y * floor(x / y);
}

// Implementation of signed integer mod accurate to SPIR-V specification
template<typename Tx, typename Ty>
inline Tx spvSMod(Tx x, Ty y)
{
    Tx remainder = x - y * (x / y);
    return select(Tx(remainder + y), remainder, remainder == 0 || (x >= 0) == (y >= 0));
}

struct Scene
{
    float4 u[16];
};

struct main0_out
{
    float4 color [[color(0)]];
};

static inline __attribute__((always_inline))
float2x2 turn(thread const float& a)
{
    return float2x2(float2(cos(a), sin(a)), float2(-sin(a), cos(a)));
}

static inline __attribute__((always_inline))
float sq(thread const float& x)
{
    return x * x;
}

static inline __attribute__((always_inline))
float glow(thread const float& d, thread const float& thickness)
{
    float param = d / thickness;
    return 1.0 / (1.0 + sq(param));
}

static inline __attribute__((always_inline))
float3 liquid(thread float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.189999997615814208984375;
    float param = 0.36000001430511474609375 + (0.23000000417232513427734375 * sin(0.550000011920928955078125 * t));
    p = (turn(param) * p) * (2.0 - (0.1599999964237213134765625 * _215.u[5].x));
    p += float2((0.0419999994337558746337890625 * _215.u[6].x) * sin((15.0 * length(p)) - (t * 14.0)));
    float2 q = p;
    for (int i = 1; i <= 5; i++)
    {
        float k = float(i);
        q += (cos(((q.yx * k) + float2(t, 1.7000000476837158203125 - t)) + float2(0.89999997615814208984375 * k)) * (((0.7799999713897705078125 + (0.17000000178813934326171875 * _215.u[6].w)) + (0.0900000035762786865234375 * _215.u[5].z)) / k));
        float param_1 = 0.4900000095367431640625 + (0.01200000010430812835693359375 * _215.u[6].y);
        q = turn(param_1) * q;
    }
    float bend = (q.y * 0.730000019073486328125) + (q.x * 0.4099999964237213134765625);
    float a = sin((2.400000095367431640625 * bend) - (0.75 * t));
    float3 dye = mix(_215.u[2].xyz, _215.u[1].xyz, float3(smoothstep(-1.0, 1.0, q.x)));
    dye = mix(dye, _215.u[4].xyz, float3(0.64999997615814208984375 * smoothstep(-0.800000011920928955078125, 0.89999997615814208984375, sin(q.y + t))));
    float fold = powr(0.5 + (0.5 * a), 2.0);
    float3 c = dye * ((0.12999999523162841796875 + (0.63999998569488525390625 * fold)) + (0.100000001490116119384765625 * _215.u[5].y));
    float param_2 = a - 0.87999999523162841796875;
    float param_3 = 0.0949999988079071044921875;
    c += ((_215.u[3].xyz * (0.25 + (0.25 * _215.u[6].z))) * glow(param_2, param_3));
    float param_4 = a - 0.89999997615814208984375;
    float param_5 = 0.02099999971687793731689453125;
    c += ((mix(_215.u[1].xyz, float3(1.0), float3(0.64999997615814208984375)) * (0.2199999988079071044921875 + (0.14000000059604644775390625 * _215.u[5].w))) * glow(param_4, param_5));
    float param_6 = p.y;
    float param_7 = 0.85000002384185791015625;
    return (c * (0.449999988079071044921875 + (0.550000011920928955078125 * glow(param_6, param_7)))) + (_215.u[1].xyz * 0.070000000298023223876953125);
}

static inline __attribute__((always_inline))
float hash(thread const float2& p)
{
    float3 h = fract(p.xyx * float3(0.103100001811981201171875, 0.10300000011920928955078125, 0.097300000488758087158203125));
    h += float3(dot(h, h.yzx + float3(33.3300018310546875)));
    return fract((h.x + h.y) * h.z);
}

static inline __attribute__((always_inline))
float pixel(constant Scene& _215)
{
    return 1.0 / fast::min(_215.u[0].x, _215.u[0].y);
}

static inline __attribute__((always_inline))
float stars(thread const float2& p, thread const float& density, constant Scene& _215)
{
    float2 q = p * density;
    float2 cell = floor(q);
    float2 param = cell;
    float n = hash(param);
    float2 param_1 = cell + float2(9.0);
    float2 param_2 = cell - float2(14.0);
    float2 center = float2(0.20000000298023223876953125) + (float2(hash(param_1), hash(param_2)) * 0.60000002384185791015625);
    float d = length(fract(q) - center);
    float size = 0.01200000010430812835693359375 + ((0.0240000002086162567138671875 * n) * n);
    float w = fast::max(size, (pixel(_215) * density) * 0.4000000059604644775390625);
    float flare = 0.680000007152557373046875 + (0.319999992847442626953125 * sin((_215.u[0].z * (0.5 + (2.0 * n))) + (n * 120.0)));
    float param_3 = d;
    float param_4 = w;
    float param_5 = d;
    float param_6 = 0.119999997317790985107421875;
    return (smoothstep(0.62999999523162841796875, 1.0, n) * flare) * (((size / w) * glow(param_3, param_4)) + (0.07500000298023223876953125 * glow(param_5, param_6)));
}

static inline __attribute__((always_inline))
float _noise(thread const float2& p)
{
    float2 i = floor(p);
    float2 f = fract(p);
    f = (f * f) * (float2(3.0) - (f * 2.0));
    float2 param = i;
    float2 param_1 = i + float2(1.0, 0.0);
    float2 param_2 = i + float2(0.0, 1.0);
    float2 param_3 = i + float2(1.0);
    return mix(mix(hash(param), hash(param_1), f.x), mix(hash(param_2), hash(param_3), f.x), f.y);
}

static inline __attribute__((always_inline))
float fbm(thread float2& p)
{
    float2x2 m = float2x2(float2(1.60000002384185791015625, 1.2000000476837158203125), float2(-1.2000000476837158203125, 1.60000002384185791015625));
    float2 param = p;
    float f = 0.540000021457672119140625 * _noise(param);
    p = (m * p) + float2(7.0);
    float2 param_1 = p;
    f += (0.2599999904632568359375 * _noise(param_1));
    p = (m * p) + float2(7.0);
    float2 param_2 = p;
    float2 param_3 = m * p;
    return (f + (0.12999999523162841796875 * _noise(param_2))) + (0.070000000298023223876953125 * _noise(param_3));
}

static inline __attribute__((always_inline))
float plasma(thread const float& r, thread const float& angle, constant Scene& _215)
{
    float a = ((angle + (_215.u[0].z * 0.709999978542327880859375)) + (1.2999999523162841796875 * sin((4.0 * r) + (_215.u[0].z * 0.3499999940395355224609375)))) - (4.69999980926513671875 * r);
    float2 q = float2(cos(a), sin(a)) * 3.599999904632568359375;
    float2 param = q + float2(0.0, r * 32.0);
    float2 param_1 = (q * 2.0) + float2(22.0, r * 124.0);
    return (0.2700000107288360595703125 + (0.87999999523162841796875 * _noise(param))) + (0.430000007152557373046875 * _noise(param_1));
}

static inline __attribute__((always_inline))
float3 singularity(thread float2& p, constant Scene& _215)
{
    float param = (-0.180000007152557373046875) + (0.14000000059604644775390625 * sin(_215.u[0].z * 0.180000007152557373046875));
    p = (turn(param) * p) / float2(1.0499999523162841796875 + (0.05200000107288360595703125 * _215.u[5].x));
    float r = fast::max(length(p), 9.9999997473787516355514526367188e-05);
    float2 n = p / float2(r);
    float angle = precise::atan2(p.y, p.x + 9.9999997473787516355514526367188e-06);
    float radius = 0.1459999978542327880859375 + (0.0030000000260770320892333984375 * _215.u[6].x);
    float d = r - radius;
    float2 sky = (p * (1.0 - (0.02099999971687793731689453125 / (r * r)))) + float2(0.01200000010430812835693359375 * _215.u[0].z);
    float3 ice = mix(_215.u[1].xyz, float3(0.4799999892711639404296875, 0.7200000286102294921875, 1.0), float3(0.4199999868869781494140625));
    float3 fire = mix(_215.u[3].xyz, float3(1.0, 0.4900000095367431640625, 0.14000000059604644775390625), float3(0.790000021457672119140625));
    float2 param_1 = sky;
    float param_2 = 40.0;
    float2 param_3 = sky * 0.63999998569488525390625;
    float param_4 = 31.0;
    float3 c = ice * ((0.01899999938905239105224609375 + stars(param_1, param_2, _215)) + (0.7400000095367431640625 * stars(param_3, param_4, _215)));
    float2 param_5 = sky * 3.0;
    float _937 = fbm(param_5);
    float param_6 = _937;
    float param_7 = p.y;
    float param_8 = 0.2899999916553497314453125;
    c += (((_215.u[2].xyz * 0.319999992847442626953125) * sq(param_6)) * glow(param_7, param_8));
    float side = 1.0 - (0.4699999988079071044921875 * n.x);
    float arc = (d * (1.0 + (2.900000095367431640625 * fast::max(-n.y, 0.0)))) / (0.0199999995529651641845703125 + (0.04500000178813934326171875 * abs(n.y)));
    float param_9 = arc - 1.0;
    float param_10 = 0.579999983310699462890625;
    float disc = glow(param_9, param_10) * smoothstep(0.0, 0.63999998569488525390625, arc);
    float3 tint = mix(fire, ice, float3(smoothstep(0.4000000059604644775390625, 2.2999999523162841796875, arc)));
    float param_11 = fast::max(0.0, arc) * 0.189999997615814208984375;
    float param_12 = angle;
    c += (((tint * side) * plasma(param_11, param_12, _215)) * disc);
    float param_13 = d;
    float param_14 = 0.0570000000298023223876953125;
    float param_15 = d;
    float param_16 = 0.008000000379979610443115234375;
    c += ((fire * side) * ((0.23000000417232513427734375 * glow(param_13, param_14)) + (0.699999988079071044921875 * glow(param_15, param_16))));
    c *= smoothstep(-0.007000000216066837310791015625, 0.001000000047497451305389404296875, d);
    float param_17 = d;
    float param_18 = 0.00150000001303851604461669921875 + (pixel(_215) * 0.5);
    c += ((float3(1.0, 0.86000001430511474609375, 0.699999988079071044921875) * (0.800000011920928955078125 + (0.4000000059604644775390625 * _215.u[5].w))) * glow(param_17, param_18));
    float param_19 = p.x;
    float param_20 = 0.189999997615814208984375;
    float y = (p.y + 0.01200000010430812835693359375) + (0.046999998390674591064453125 * glow(param_19, param_20));
    float plane = length(float2(p.x, y * 5.19999980926513671875));
    float h = y / (0.02199999988079071044921875 + (0.02300000004470348358154296875 * abs(p.x)));
    float param_21 = h;
    float param_22 = 0.560000002384185791015625 + (0.07999999821186065673828125 * _215.u[5].y);
    float width = glow(param_21, param_22);
    float param_23 = plane - 0.20000000298023223876953125;
    float param_24 = 0.2899999916553497314453125;
    float discLight = (width * (1.13999998569488525390625 - (0.4199999868869781494140625 * n.x))) * glow(param_23, param_24);
    float spiral = 0.0240000002086162567138671875 * sin(((12.0 * plane) + (3.0 * angle)) - (_215.u[0].z * 0.800000011920928955078125));
    float param_25 = (plane + (0.05200000107288360595703125 * h)) + spiral;
    float param_26 = angle;
    float streak = plasma(param_25, param_26, _215);
    c *= (1.0 - (0.829999983310699462890625 * width));
    float param_27 = h;
    float param_28 = 0.20000000298023223876953125;
    c += ((mix(fire, ice, float3(0.7200000286102294921875 * smoothstep(0.23999999463558197021484375, 0.680000007152557373046875, plane))) * discLight) * (streak + (0.579999983310699462890625 * glow(param_27, param_28))));
    float param_29 = y;
    float param_30 = 0.14000000059604644775390625;
    float param_31 = p.x;
    float param_32 = 0.569999992847442626953125;
    c += (((fire * (0.07999999821186065673828125 + (0.119999997317790985107421875 * _215.u[5].z))) * glow(param_29, param_30)) * glow(param_31, param_32));
    return c;
}

static inline __attribute__((always_inline))
float motes(thread const float2& p, thread const float& speed, thread const float& blur)
{
    float2 q = p - (float2(0.4000000059604644775390625, 1.0) * speed);
    float2 param = floor(q);
    float seed = hash(param);
    float d = length((fract(q) - float2(0.5)) + (sin((float2(8.0, 31.0) * seed) + float2(speed * 0.60000002384185791015625)) * 0.310000002384185791015625));
    float param_1 = seed;
    float r = 0.01200000010430812835693359375 + (0.02500000037252902984619140625 * sq(param_1));
    float param_2 = seed;
    float param_3 = d;
    float param_4 = r + blur;
    float param_5 = glow(param_3, param_4);
    float param_6 = d;
    float param_7 = 0.0900000035762786865234375 + blur;
    return ((1.0 - smoothstep(0.0900000035762786865234375, 0.189999997615814208984375, d)) * sq(param_2)) * (sq(param_5) + (0.119999997317790985107421875 * glow(param_6, param_7)));
}

static inline __attribute__((always_inline))
float band(thread const int& i, constant Scene& _215)
{
    return _215.u[8 + (i / 4)][spvSMod(i, 4)];
}

static inline __attribute__((always_inline))
float3 bloom(thread const float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.23000000417232513427734375;
    float r = length(p);
    float a = precise::atan2(p.y, p.x + 9.9999997473787516355514526367188e-06) + (t * 0.310000002384185791015625);
    float param = r;
    float param_1 = 0.449999988079071044921875;
    float3 c = _215.u[2].xyz * (0.0350000001490116119384765625 + (0.20999999344348907470703125 * glow(param, param_1)));
    float param_2 = r - 0.3400000035762786865234375;
    float param_3 = 0.1599999964237213134765625;
    c += ((_215.u[1].xyz * (0.2199999988079071044921875 + (0.119999997317790985107421875 * sin((8.0 * a) - (6.0 * r))))) * glow(param_2, param_3));
    float2 param_4 = p * 9.0;
    float param_5 = t * 0.36000001430511474609375;
    float param_6 = 0.0280000008642673492431640625;
    c += ((mix(_215.u[1].xyz, _215.u[3].xyz, float3(0.37999999523162841796875)) * motes(param_4, param_5, param_6)) * 0.579999983310699462890625);
    float2 param_7 = p * 7.0;
    float param_8 = t * 0.519999980926513671875;
    float param_9 = 0.064999997615814208984375;
    c += ((_215.u[4].xyz * motes(param_7, param_8, param_9)) * 0.37999999523162841796875);
    for (int i = 0; i < 5; i++)
    {
        float k = float(i);
        float pulse = sin((2.599999904632568359375 * t) - (0.930000007152557373046875 * k));
        int param_10 = 3 + (i * 5);
        float h = (((0.439999997615814208984375 - (0.0719999969005584716796875 * k)) + (0.02199999988079071044921875 * _215.u[5].x)) + (0.02500000037252902984619140625 * pulse)) + (0.0170000009238719940185546875 * band(param_10, _215));
        float twist = ((a + (k * 0.486000001430511474609375)) + (0.14000000059604644775390625 * sin(t + k))) + (r * (0.699999988079071044921875 + (0.5299999713897705078125 * sin(t + (2.0 * r)))));
        float theta = (twist * (8.0 - k)) + (0.310000002384185791015625 * sin((3.0 * a) - (0.5 * t)));
        float pleat = sin(((3.0 * theta) + (4.0 * r)) - t) + (0.3499999940395355224609375 * sin((9.0 * theta) - (7.0 * r)));
        float lobe = 0.519999980926513671875 + (0.4799999892711639404296875 * cos(theta));
        float d = r - (h * (((0.4799999892711639404296875 + (0.5 * sqrt(lobe))) + (0.0280000008642673492431640625 * pleat)) + (0.04500000178813934326171875 * cos((5.0 * a) + t))));
        float edge = fast::max(0.001599999959580600261688232421875, pixel(_215) * 1.39999997615814208984375);
        float veil = 1.0 - smoothstep(-edge, edge, d);
        float x = r / h;
        float vein = sin(((11.0 * theta) + (13.0 * x)) + pleat);
        float param_11 = 0.5 + (0.5 * vein);
        float param_12 = sq(param_11);
        float fibers = sq(param_12) * smoothstep(0.0599999986588954925537109375, 0.20000000298023223876953125, r);
        float param_13 = d;
        float param_14 = 0.037000000476837158203125;
        float param_15 = d;
        float param_16 = 0.0089999996125698089599609375;
        float luminous = glow(param_13, param_14) + (0.699999988079071044921875 * glow(param_15, param_16));
        float3 dye = mix(_215.u[1].xyz, _215.u[4].xyz, float3(0.5 + (0.4600000083446502685546875 * cos((theta + (1.39999997615814208984375 * k)) + t))));
        float param_17 = lobe;
        dye = mix(dye, _215.u[3].xyz, float3(0.64999997615814208984375 * sq(param_17)));
        c *= (1.0 - (veil * 0.589999973773956298828125));
        c += (dye * (((veil * x) * ((0.36000001430511474609375 + (0.1500000059604644775390625 * pleat)) + (0.25 * fibers))) + (0.25 * luminous)));
        float param_18 = d;
        float param_19 = edge;
        c += ((mix(dye, float3(1.0), float3(0.569999992847442626953125)) * (0.64999997615814208984375 + (0.3499999940395355224609375 * _215.u[5].w))) * glow(param_18, param_19));
    }
    float angle = ((a - (r * 3.0)) * 38.0) / 6.283185482025146484375;
    float2 param_20 = float2(mod(floor(angle), 38.0), 3.0);
    float tip = (0.05099999904632568359375 + (0.0320000015199184417724609375 * hash(param_20))) + (0.01200000010430812835693359375 * _215.u[5].y);
    float width = (((fract(angle) - 0.5) * r) * 6.283185482025146484375) / 38.0;
    float bead = length(float2(width, r - tip));
    float3 pollen = mix(float3(1.0, 0.670000016689300537109375, 0.2700000107288360595703125), _215.u[3].xyz, float3(0.2700000107288360595703125));
    float param_21 = bead;
    float param_22 = 0.00289999996311962604522705078125;
    float param_23 = width;
    float param_24 = 0.000899999984540045261383056640625;
    c += (pollen * ((1.25 * glow(param_21, param_22)) + ((0.4199999868869781494140625 * glow(param_23, param_24)) * (1.0 - smoothstep(tip - 0.0040000001899898052215576171875, tip, r)))));
    float param_25 = r;
    float param_26 = 0.0309999994933605194091796875;
    c += ((float3(1.0, 0.839999973773956298828125, 0.579999983310699462890625) * (1.7999999523162841796875 + (0.449999988079071044921875 * _215.u[6].x))) * glow(param_25, param_26));
    float2 param_27 = p * 5.0;
    float param_28 = t * 0.569999992847442626953125;
    float param_29 = 0.006000000052154064178466796875;
    return c + ((pollen * motes(param_27, param_28, param_29)) * (0.38999998569488525390625 + (0.38999998569488525390625 * _215.u[5].w)));
}

static inline __attribute__((always_inline))
float lineNoise(thread const float& x)
{
    float i = floor(x);
    float f = fract(x);
    float2 h = fract(float2(i, i + 1.0) * 0.103100001811981201171875);
    h *= (h + float2(33.3300018310546875));
    h = fract(h * (h + h));
    return mix(h.x, h.y, (f * f) * (3.0 - (2.0 * f)));
}

static inline __attribute__((always_inline))
float spectrum(thread const float& x, constant Scene& _215)
{
    float k = fast::clamp(x * 31.0, 0.0, 31.0);
    int i = int(k);
    int param = i;
    int param_1 = min((i + 1), 31);
    return mix(band(param, _215), band(param_1, _215), smoothstep(0.0, 1.0, fract(k)));
}

static inline __attribute__((always_inline))
float3 nightDrive(thread const float2& p, constant Scene& _215)
{
    float horizon = -0.115000002086162567138671875;
    float sky = p.y - horizon;
    float sun = 0.1940000057220458984375 + (0.01200000010430812835693359375 * _215.u[5].x);
    float r = length(float2(p.x, sky - 0.166999995708465576171875));
    float3 pink = mix(_215.u[3].xyz, float3(1.0, 0.064000003039836883544921875, 0.3499999940395355224609375), float3(0.769999980926513671875));
    float3 blue = mix(_215.u[4].xyz, float3(0.041000001132488250732421875, 0.519999980926513671875, 1.0), float3(0.63999998569488525390625));
    float3 c = mix(_215.u[2].xyz * 0.064999997615814208984375, pink * 0.689999997615814208984375, float3(exp((-5.0) * abs(sky))));
    float param = r;
    float param_1 = 0.2899999916553497314453125;
    float2 param_2 = p + float2(_215.u[0].z * 0.0030000000260770320892333984375, 0.0);
    float param_3 = 33.0;
    c += ((pink * (0.62000000476837158203125 * glow(param, param_1))) + ((_215.u[3].xyz * 0.680000007152557373046875) * stars(param_2, param_3, _215)));
    float stripe = fract((sky * 33.0) - (_215.u[0].z * 0.20999999344348907470703125));
    float gaps = smoothstep(0.0500000007450580596923828125, 0.23999999463558197021484375, sky);
    float disc = (1.0 - smoothstep(sun - pixel(_215), sun + pixel(_215), r)) * smoothstep(0.60000002384185791015625 - (0.660000026226043701171875 * gaps), 0.63999998569488525390625 - (0.660000026226043701171875 * gaps), stripe);
    c = mix(c, mix(float3(1.0, 0.0280000008642673492431640625, 0.3400000035762786865234375), float3(1.0, 0.920000016689300537109375, 0.36000001430511474609375), float3(smoothstep(0.0350000001490116119384765625, 0.3499999940395355224609375, sky))), float3(disc));
    for (int i = 0; i < 3; i++)
    {
        float layer = float(i);
        float x = (((abs(p.x) * (1.0 - (layer * 0.12999999523162841796875))) + (_215.u[0].z * (0.0240000002086162567138671875 + (0.010999999940395355224609375 * layer)))) + (4.0 * layer)) + (step(0.0, p.x) * 31.0);
        float param_4 = x * 55.0;
        float param_5 = x * 6.0;
        float param_6 = x * 21.0;
        float ridge = (((0.25 * abs(p.x)) + (0.014999999664723873138427734375 * lineNoise(param_4))) + (0.2599999904632568359375 * lineNoise(param_5))) + (0.070000000298023223876953125 * lineNoise(param_6));
        ridge *= smoothstep(0.014999999664723873138427734375, 0.4199999868869781494140625, abs(p.x));
        float param_7 = abs(p.x) * 1.35000002384185791015625;
        float edge = ((sky - 0.0170000009238719940185546875) - (ridge * (0.89999997615814208984375 - (0.23999999463558197021484375 * layer)))) - (0.010999999940395355224609375 * spectrum(param_7, _215));
        c = mix((_215.u[2].xyz * (0.2599999904632568359375 - (0.10999999940395355224609375 * layer))) + ((pink * 0.23999999463558197021484375) * exp((-19.0) * abs(sky))), c, float3(smoothstep(-pixel(_215), pixel(_215), edge)));
        float param_8 = edge;
        float param_9 = 0.00150000001303851604461669921875;
        c += ((mix(pink, blue, float3(layer * 0.4000000059604644775390625)) * 0.60000002384185791015625) * glow(param_8, param_9));
    }
    if (sky < 0.0)
    {
        float z = 0.0670000016689300537109375 / ((-sky) + 0.001000000047497451305389404296875);
        float2 road = float2((p.x * z) * 5.0, z - (_215.u[0].z * 0.64999997615814208984375));
        float2 line = abs(fract((road * 6.0) + float2(0.5)) - float2(0.5));
        float fog = exp((-z) * 0.560000002384185791015625);
        float2 param_10 = float2(28.0 * p.x, (220.0 * sky) + (_215.u[0].z * 4.0));
        float reflection = _noise(param_10);
        float param_11 = p.x;
        float param_12 = 0.12999999523162841796875 - (0.17000000178813934326171875 * sky);
        float spec = glow(param_11, param_12) * (0.36000001430511474609375 + (0.579999983310699462890625 * reflection));
        c = ((_215.u[1].xyz * 0.0379999987781047821044921875) + ((pink * spec) * (0.87999999523162841796875 + sky))) + ((pink * 0.439999997615814208984375) * (1.0 - fog));
        float2 footprint = float2(30.0 * (1.0 + ((abs(p.x) * z) / 0.0670000016689300537109375)), (6.0 * z) / 0.0670000016689300537109375) * (pixel(_215) * z);
        float2 width = float2(0.02099999971687793731689453125) + (footprint * 0.36000001430511474609375);
        float2 grid = line / width;
        float2 fade = float2(1.0) - smoothstep(float2(0.070000000298023223876953125), float2(0.75), footprint);
        float param_13 = grid.x;
        float param_14 = 1.0;
        float param_15 = grid.y;
        float param_16 = 1.0;
        float neon = (glow(param_13, param_14) * fade.x) + (glow(param_15, param_16) * fade.y);
        c += (((mix(blue, pink, float3(spec)) * fog) * neon) * (0.769999980926513671875 + (0.3400000035762786865234375 * _215.u[5].w)));
        float lane = abs(road.x);
        float edge_1 = lane - 0.2599999904632568359375;
        float dash = step(0.4799999892711639404296875, fract(road.y * 3.0));
        c = mix(c, (c * 0.4199999868869781494140625) + (_215.u[1].xyz * 0.070000000298023223876953125), float3(1.0 - smoothstep(-0.0030000000260770320892333984375, 0.0030000000260770320892333984375, edge_1)));
        float param_17 = edge_1;
        float param_18 = 0.02199999988079071044921875;
        float param_19 = edge_1;
        float param_20 = 0.0040000001899898052215576171875;
        float param_21 = lane;
        float param_22 = 0.006000000052154064178466796875;
        c += ((((pink * glow(param_17, param_18)) + (float3(1.0) * glow(param_19, param_20))) + ((blue * dash) * glow(param_21, param_22))) * (fog * (0.87999999523162841796875 + (0.4199999868869781494140625 * _215.u[6].x))));
    }
    return c;
}

static inline __attribute__((always_inline))
float3 equalizer(thread const float2& p, constant Scene& _215)
{
    float2 scale = _215.u[0].xy * pixel(_215);
    float x = (p.x / scale.x) + 0.5;
    float y = p.y + 0.189999997615814208984375;
    float depth = fast::max(-y, 0.0);
    float2 param = float2(x * 22.0, (_215.u[0].z * 1.5) + (y * 410.0));
    float ripple = _noise(param);
    float column = ((x - 0.5) * 36.0) + 16.0;
    float k = column + ((depth * (ripple - 0.5)) * 1.2999999523162841796875);
    int i = int(fast::clamp(floor(k), 0.0, 31.0));
    int param_1 = i;
    float level0 = band(param_1, _215);
    float idle = 0.070000000298023223876953125 + (0.0500000007450580596923828125 * cos((_215.u[0].z * 1.60000002384185791015625) + (float(i) * 0.4699999988079071044921875)));
    float h = 0.02500000037252902984619140625 + (0.5299999713897705078125 * (level0 + (idle * (1.0 - level0))));
    float tint = smoothstep(0.0500000007450580596923828125, 0.7599999904632568359375, x);
    float3 hue = mix(mix(_215.u[4].xyz, _215.u[1].xyz, float3(tint)), _215.u[3].xyz, float3(smoothstep(0.540000021457672119140625, 0.939999997615814208984375, x)));
    float param_2 = y;
    float param_3 = 0.36000001430511474609375;
    float3 c = (hue * 0.02199999988079071044921875) + ((_215.u[2].xyz * 0.180000007152557373046875) * glow(param_2, param_3));
    float param_4 = y;
    float param_5 = 0.14000000059604644775390625;
    float2 param_6 = float2(k * 0.4000000059604644775390625, _215.u[0].z * 0.540000021457672119140625);
    c += (((hue * 0.0599999986588954925537109375) * glow(param_4, param_5)) * (1.0 + (_noise(param_6) * 2.0)));
    float altitude = abs(y) + (depth * (0.449999988079071044921875 + (0.439999997615814208984375 * ripple)));
    float edge = altitude - h;
    float tube = abs(fract(k) - 0.5);
    float on = step(0.0, k) * (1.0 - step(32.0, k));
    float w = (pixel(_215) * 36.0) / scale.x;
    float tile = abs(fract(altitude * 45.0) - 0.5);
    float leds = (1.0 - smoothstep(0.37999999523162841796875 - (w * 0.5), 0.37999999523162841796875 + (w * 0.5), tube)) * (1.0 - smoothstep(0.3400000035762786865234375, 0.4699999988079071044921875, tile));
    float param_7 = edge;
    float param_8 = 0.09600000083446502685546875;
    float param_9 = tube;
    float param_10 = 0.4199999868869781494140625;
    float3 light = hue * ((0.3400000035762786865234375 * glow(param_7, param_8)) + (0.189999997615814208984375 * glow(param_9, param_10)));
    light += ((mix(hue, float3(1.0), float3(0.100000001490116119384765625 + (0.2599999904632568359375 * altitude))) * leds) * (0.680000007152557373046875 + (0.4000000059604644775390625 * altitude)));
    light *= (1.0 - smoothstep(-pixel(_215), pixel(_215), edge));
    float param_11 = edge - 0.01200000010430812835693359375;
    float param_12 = 0.0040000001899898052215576171875;
    light += ((((hue + float3(0.4600000083446502685546875)) * glow(param_11, param_12)) * (0.930000007152557373046875 + (0.36000001430511474609375 * _215.u[6].x))) * (1.0 - smoothstep(0.3499999940395355224609375, 0.4600000083446502685546875, tube)));
    float _2330;
    if (y > 0.0)
    {
        _2330 = 1.0;
    }
    else
    {
        _2330 = (0.61000001430511474609375 * exp((-depth) * 6.0)) * (0.4000000059604644775390625 + (0.60000002384185791015625 * ripple));
    }
    c += ((light * on) * _2330);
    float param_13 = y;
    float param_14 = 0.0030000000260770320892333984375;
    c += ((hue * (0.3499999940395355224609375 + (0.3499999940395355224609375 * _215.u[5].y))) * glow(param_13, param_14));
    return c;
}

static inline __attribute__((always_inline))
float3 aurora(thread float2& p, constant Scene& _215)
{
    float water = -0.20499999821186065673828125;
    float depth = fast::max(water - p.y, 0.0);
    float2 param = float2(p.x * 31.0, (p.y * 340.0) - (_215.u[0].z * 1.60000002384185791015625));
    float ripple = _noise(param);
    p.y += ((depth * 2.0) + (((0.0500000007450580596923828125 * ripple) - 0.02300000004470348358154296875) * smoothstep(0.0, 0.119999997317790985107421875, depth)));
    float3 mint = mix(_215.u[4].xyz, float3(0.07999999821186065673828125, 1.0, 0.660000026226043701171875), float3(0.769999980926513671875));
    float3 night = mix(_215.u[2].xyz, float3(0.085000000894069671630859375, 0.1599999964237213134765625, 0.4199999868869781494140625), float3(0.63999998569488525390625));
    float param_1 = p.y + 0.119999997317790985107421875;
    float param_2 = 0.2700000107288360595703125;
    float3 c = (night * (0.14000000059604644775390625 + (0.660000026226043701171875 * glow(param_1, param_2)))) + (_215.u[1].xyz * 0.0900000035762786865234375);
    float2 param_3 = p;
    float param_4 = 34.0;
    float2 param_5 = p;
    float param_6 = 68.0;
    c += (float3(0.7799999713897705078125, 0.910000026226043701171875, 1.0) * (stars(param_3, param_4, _215) + (0.519999980926513671875 * stars(param_5, param_6, _215))));
    float t = _215.u[0].z * 0.180000007152557373046875;
    for (int i = 0; i < 8; i++)
    {
        float k = float(i) / 7.0;
        float x = ((p.x * (2.0 + k)) + (k * 2.099999904632568359375)) + (t * 0.550000011920928955078125);
        float bend = ((0.093000002205371856689453125 * sin((x * 2.099999904632568359375) + t)) + (0.037000000476837158203125 * cos((x * 4.69999980926513671875) - t))) + (0.0240000002086162567138671875 * sin((9.0 * x) + (2.0 * t)));
        float h = (((p.y - 0.1500000059604644775390625) + (0.20999999344348907470703125 * k)) - bend) - (0.02999999932944774627685546875 * _215.u[5].y);
        float param_7 = (x * 32.0) + t;
        float param_8 = (x * 107.0) - t;
        float ray = lineNoise(param_7) + (0.2800000011920928955078125 * lineNoise(param_8));
        float w = (0.0670000016689300537109375 + (0.119999997317790985107421875 * ray)) + (0.02199999988079071044921875 * _215.u[6].z);
        float curtain = smoothstep(-0.02300000004470348358154296875, 0.01400000043213367462158203125, h) * exp((-abs(h)) / w);
        float3 dye = mix(mint, _215.u[3].xyz, float3(smoothstep(0.0, 0.3400000035762786865234375, h)));
        float param_9 = sin(x * 2.599999904632568359375);
        float param_10 = h;
        float param_11 = 0.026000000536441802978515625;
        c += ((((dye * (0.2150000035762786865234375 + (0.119999997317790985107421875 * _215.u[5].w))) * ray) * curtain) * ((0.2800000011920928955078125 + sq(param_9)) + (0.62000000476837158203125 * glow(param_10, param_11))));
    }
    for (int i_1 = 0; i_1 < 3; i_1++)
    {
        float k_1 = float(i_1);
        if (p.y > ((water + 0.2899999916553497314453125) - (0.0500000007450580596923828125 * k_1)))
        {
            break;
        }
        float x_1 = ((p.x * 5.0) + (17.0 * k_1)) + (_215.u[0].z * 0.007000000216066837310791015625);
        float param_12 = x_1;
        float param_13 = x_1 * 3.0;
        float ridge = (0.14000000059604644775390625 * lineNoise(param_12)) + (0.04500000178813934326171875 * lineNoise(param_13));
        float param_14 = x_1 * 13.0;
        float param_15 = x_1 * 32.0;
        ridge += ((0.010999999940395355224609375 * lineNoise(param_14)) + (0.006000000052154064178466796875 * lineNoise(param_15)));
        float y = (((p.y - water) - ridge) - 0.064000003039836883544921875) + (0.0500000007450580596923828125 * k_1);
        float3 mountain = (night * (0.20999999344348907470703125 - (0.092000000178813934326171875 * k_1))) + ((mint * 0.0500000007450580596923828125) * (1.0 - (0.5 * k_1)));
        float param_16 = y;
        float param_17 = 0.010999999940395355224609375;
        float2 param_18 = float2(x_1 * 21.0, p.y * 55.0);
        mountain += (((_215.u[3].xyz * 0.23999999463558197021484375) * glow(param_16, param_17)) * _noise(param_18));
        c = mix(mountain, c, float3(smoothstep(-pixel(_215), pixel(_215), y)));
    }
    float param_19 = depth;
    float param_20 = 0.004999999888241291046142578125;
    return (c * (1.0 - (step(9.9999997473787516355514526367188e-05, depth) * (0.579999983310699462890625 - (0.2899999916553497314453125 * ripple))))) + (((mint * 0.056000001728534698486328125) * glow(param_19, param_20)) * step(9.9999997473787516355514526367188e-05, depth));
}

static inline __attribute__((always_inline))
float3 helix(thread float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.7799999713897705078125;
    float param = (0.12999999523162841796875 * sin(t * 0.439999997615814208984375)) + ((_215.u[0].y > _215.u[0].x) ? 1.2799999713897705078125 : (-0.2700000107288360595703125));
    p = turn(param) * p;
    float pitch = 7.80000019073486328125 + (0.839999973773956298828125 * cos(t * 0.439999997615814208984375));
    p.y -= (0.063000001013278961181640625 * sin((p.x * 4.599999904632568359375) - (t * 0.5)));
    float a = (p.x * pitch) + t;
    float radius = 0.16599999368190765380859375 + (0.02300000004470348358154296875 * _215.u[5].y);
    float col = p.x * 48.0;
    float at = (((floor(col) + 0.5) * pitch) / 48.0) + t;
    float k = 0.5 + (0.5 * sin((floor(col) + 0.5) * 0.12800000607967376708984375));
    float h = sin(at) * radius;
    float3 aqua = mix(_215.u[4].xyz, float3(0.10999999940395355224609375, 0.920000016689300537109375, 0.839999973773956298828125), float3(0.5));
    float3 rose = mix(_215.u[3].xyz, float3(1.0, 0.310000002384185791015625, 0.25), float3(0.5));
    float param_1 = p.y;
    float param_2 = 0.23000000417232513427734375;
    float3 c = ((_215.u[1].xyz * 0.2800000011920928955078125) * glow(param_1, param_2)) + (_215.u[2].xyz * 0.0599999986588954925537109375);
    float2 param_3 = (p * 0.589999973773956298828125) + float2(t * 0.01400000043213367462158203125, 0.0);
    float param_4 = 37.0;
    c += (_215.u[1].xyz * stars(param_3, param_4, _215));
    float3 rung = mix(aqua, rose, float3(smoothstep(-0.017999999225139617919921875, 0.017999999225139617919921875, p.y * h)));
    float param_5 = fract(col) - 0.5;
    float param_6 = 0.070000000298023223876953125;
    int param_7 = int(k * 31.0);
    c += (((rung * glow(param_5, param_6)) * (0.2700000107288360595703125 + (0.86000001430511474609375 * band(param_7, _215)))) * (1.0 - smoothstep(0.0, 0.007000000216066837310791015625, abs(p.y) - abs(h))));
    for (int i = 0; i < 2; i++)
    {
        float s = (i == 0) ? 1.0 : (-1.0);
        float z = 0.5 + ((0.5 * s) * cos(a));
        float3 dye = select(aqua, rose, bool3(i == 0));
        float spine = (p.y - ((s * radius) * sin(a))) / length(float2(1.0, (pitch * radius) * cos(a)));
        float d = length(float2((fract(col) - 0.5) / 48.0, p.y - (s * h)));
        float bead = (0.0040000001899898052215576171875 + (0.004999999888241291046142578125 * z)) + (0.00150000001303851604461669921875 * _215.u[5].w);
        float param_8 = spine;
        float param_9 = 0.0280000008642673492431640625;
        c += ((dye * (0.0900000035762786865234375 + (0.3499999940395355224609375 * z))) * glow(param_8, param_9));
        float param_10 = spine;
        float param_11 = 0.00200000009499490261077880859375 + (0.00150000001303851604461669921875 * z);
        c += ((dye * (0.2599999904632568359375 + (0.5099999904632568359375 * z))) * glow(param_10, param_11));
        float param_12 = d;
        float param_13 = bead * 0.730000019073486328125;
        c += ((mix(dye, float3(1.0), float3(0.540000021457672119140625)) * (0.4000000059604644775390625 + (0.86000001430511474609375 * z))) * glow(param_12, param_13));
    }
    return c;
}

static inline __attribute__((always_inline))
float3 opalShell(thread const float2& q, thread const float3& bg, thread const float& seed, thread const float& blur, constant Scene& _215)
{
    float r = length(q);
    if (r > 1.25)
    {
        return bg;
    }
    float z = sqrt(fast::max(0.0, 1.0 - (r * r)));
    float grazing = 1.0 - z;
    float t = (_215.u[0].z * 0.2700000107288360595703125) + (26.0 * seed);
    float param = 0.60000002384185791015625 * sin(0.5 * t);
    float2 sheet = turn(param) * q;
    for (int i = 1; i < 4; i++)
    {
        float frequency = float(i * i);
        sheet += (sin(((sheet.yx * frequency) * 3.0) + float2(t, -t)) * (0.37000000476837158203125 / frequency));
    }
    float wave = ((((28.0 + (15.0 * seed)) + (10.69999980926513671875 * sheet.y)) + (2.599999904632568359375 * sheet.x)) + (0.519999980926513671875 * _215.u[5].z)) * (0.689999997615814208984375 + (0.310000002384185791015625 * z));
    float3 film = float3(0.560000002384185791015625) + (cos(float3(1.0, 1.15999996662139892578125, 1.35000002384185791015625) * wave) * 0.439999997615814208984375);
    film = mix(film, _215.u[3].xyz, float3(0.180000007152557373046875));
    float3 glass = (bg * (0.75 - (0.4000000059604644775390625 * grazing))) + (film * (0.08699999749660491943359375 + (0.949999988079071044921875 * grazing)));
    float3 ray = float3(q * (2.0 * z), ((2.0 * z) * z) - 1.0);
    float param_1 = ray.y - 0.680000007152557373046875;
    float param_2 = 0.0900000035762786865234375 + blur;
    float sky = glow(param_1, param_2);
    float param_3 = ray.y + 0.4799999892711639404296875;
    float param_4 = 0.039999999105930328369140625 + blur;
    glass += (film * ((0.63999998569488525390625 * sky) + (0.310000002384185791015625 * glow(param_3, param_4))));
    float shine = length(ray - float3(-0.5, 0.7799999713897705078125, 0.36000001430511474609375));
    float softbox = fast::max(abs(ray.x + 0.439999997615814208984375) - 0.2199999988079071044921875, abs(ray.y - 0.665000021457672119140625) - 0.0610000006854534149169921875);
    glass += (((float3(0.87999999523162841796875, 0.939999997615814208984375, 1.0) * (0.4199999868869781494140625 + (0.14000000059604644775390625 * _215.u[5].w))) * (1.0 - smoothstep((-0.02500000037252902984619140625) - blur, 0.02500000037252902984619140625 + blur, softbox))) * smoothstep(0.0, 0.300000011920928955078125, ray.z));
    float param_5 = ray.x + 0.89999997615814208984375;
    float param_6 = 0.01899999938905239105224609375 + blur;
    float param_7 = ray.y;
    float param_8 = 0.2800000011920928955078125;
    glass += ((float3(0.4489000141620635986328125, 0.576200008392333984375, 0.670000016689300537109375) * glow(param_5, param_6)) * glow(param_7, param_8));
    float param_9 = shine;
    float param_10 = 0.23999999463558197021484375;
    float param_11 = shine;
    float param_12 = 0.0419999994337558746337890625 + blur;
    glass += (float3(0.87000000476837158203125, 0.9700000286102294921875, 1.0) * ((0.319999992847442626953125 * glow(param_9, param_10)) + (1.0499999523162841796875 * glow(param_11, param_12))));
    float param_13 = length(ray - float3(0.689999997615814208984375, -0.62000000476837158203125, -0.37000000476837158203125));
    float param_14 = 0.0529999993741512298583984375 + blur;
    glass += (float3(1.0, 0.87999999523162841796875, 0.7200000286102294921875) * glow(param_13, param_14));
    float param_15 = r - 1.0;
    float param_16 = 0.006000000052154064178466796875 + blur;
    float edge = glow(param_15, param_16);
    float param_17 = r - 0.939999997615814208984375;
    float param_18 = 0.0089999996125698089599609375 + blur;
    float param_19 = q.x;
    glass += ((mix(_215.u[4].xyz, float3(1.0), float3(0.64999997615814208984375)) * glow(param_17, param_18)) * sq(param_19));
    float3 c = mix(bg, glass, float3(1.0 - smoothstep(1.0 - blur, 1.0 + blur, r)));
    c += (((film + float3(0.449999988079071044921875)) * (0.4000000059604644775390625 + (0.23999999463558197021484375 * _215.u[5].w))) * edge);
    float param_20 = r - 1.0;
    float param_21 = 0.054999999701976776123046875 + blur;
    return mix(c + ((film * 0.20000000298023223876953125) * glow(param_20, param_21)), bg, float3(smoothstep(1.0499999523162841796875, 1.25, r)));
}

static inline __attribute__((always_inline))
float3 opal(thread const float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.25;
    float2 center = float2(0.180000007152557373046875 * sin(0.7400000095367431640625 * t), 0.104999996721744537353515625 * cos(t));
    float2 hero = (p - center) / float2((0.273999989032745361328125 + (0.0170000009238719940185546875 * sin(2.0 * t))) + (0.017999999225139617919921875 * _215.u[5].x));
    hero *= (float2(1.0) + (float2(1.0, -1.0) * ((0.0419999994337558746337890625 * sin(t * 2.2000000476837158203125)) + (0.014999999664723873138427734375 * _215.u[6].x))));
    float2 uv = p - ((hero * 0.104999996721744537353515625) * sqrt(fast::max(0.0, 1.0 - dot(hero, hero))));
    float3 c = float3(0.01200000010430812835693359375, 0.01400000043213367462158203125, 0.03599999845027923583984375) + (_215.u[2].xyz * (0.100000001490116119384765625 + ((0.119999997317790985107421875 * sin((p.x * 4.0) + t)) * sin((3.0 * p.y) - (0.60000002384185791015625 * t)))));
    float param = length(p - float2(-0.439999997615814208984375, 0.4000000059604644775390625));
    float param_1 = 0.38999998569488525390625;
    c += ((_215.u[3].xyz * 0.3499999940395355224609375) * glow(param, param_1));
    float param_2 = length(p - float2(0.560000002384185791015625, -0.36000001430511474609375));
    float param_3 = 0.3499999940395355224609375;
    c += ((_215.u[4].xyz * 0.2800000011920928955078125) * glow(param_2, param_3));
    float2 param_4 = p * 4.80000019073486328125;
    float param_5 = t * 0.310000002384185791015625;
    float param_6 = 0.075999997556209564208984375;
    c += ((_215.u[3].xyz * 0.3400000035762786865234375) * motes(param_4, param_5, param_6));
    for (int i = 0; i < 3; i++)
    {
        float k = float(i);
        float size = 0.20999999344348907470703125 + (k * 0.23999999463558197021484375);
        float2 q = (uv / float2(size)) - float2(0.23000000417232513427734375 * sin((t * 0.569999992847442626953125) + k), (t * 0.38999998569488525390625) + (5.0 * k));
        float2 param_7 = float2(floor(q.x), k);
        q.y -= (hash(param_7) * (1.0 + (0.25 * t)));
        float2 param_8 = floor(q);
        float seed = hash(param_8);
        float param_9 = seed;
        float radius = (0.054999999701976776123046875 + (0.23499999940395355224609375 * sq(param_9))) + (0.0130000002682209014892578125 * _215.u[5].y);
        float2 wobble = (float2(3.0, 12.0) * seed) + float2(0.550000011920928955078125 * t);
        q = ((fract(q) - float2(0.5)) + (sin(wobble) * (0.4900000095367431640625 - (1.25 * radius)))) / float2(radius);
        float blur = fast::min(0.1500000059604644775390625, fast::max(pixel(_215) / (size * radius), 0.114000000059604644775390625 - (0.054999999701976776123046875 * k)));
        float2 param_10 = q;
        float3 param_11 = c;
        float param_12 = seed;
        float param_13 = blur;
        c = mix(c, opalShell(param_10, param_11, param_12, param_13, _215), float3((0.119999997317790985107421875 + (0.3300000131130218505859375 * k)) * smoothstep(0.20999999344348907470703125, 0.63999998569488525390625, seed)));
    }
    float2 param_14 = hero;
    float3 param_15 = c;
    float param_16 = 0.63999998569488525390625;
    float param_17 = fast::max(0.00200000009499490261077880859375, pixel(_215) * 3.5);
    c = opalShell(param_14, param_15, param_16, param_17, _215);
    float2 param_18 = p * 3.2999999523162841796875;
    float param_19 = t * 0.63999998569488525390625;
    float param_20 = 0.01600000075995922088623046875;
    return c + ((mix(_215.u[3].xyz, float3(1.0), float3(0.569999992847442626953125)) * motes(param_18, param_19, param_20)) * (0.4000000059604644775390625 + (0.4199999868869781494140625 * _215.u[5].w)));
}

static inline __attribute__((always_inline))
float2 pleat(thread const float& a, thread const float& r, thread const float& n)
{
    float wedge = 6.283185482025146484375 / n;
    float phi = abs(mod(a + (wedge * 0.5), wedge) - (wedge * 0.5));
    return float2(cos(phi), sin(phi)) * r;
}

static inline __attribute__((always_inline))
float3 cathedral(thread const float2& p, constant Scene& _215)
{
    float a = precise::atan2(p.y, p.x + 9.9999997473787516355514526367188e-06);
    float r = length(p);
    float t = 0.14000000059604644775390625 * _215.u[0].z;
    float swell = 0.2599999904632568359375 + (0.0240000002086162567138671875 * _215.u[5].x);
    float param = a + (t * 0.319999992847442626953125);
    float param_1 = r;
    float param_2 = 12.0;
    float2 q = pleat(param, param_1, param_2);
    float param_3 = a - (t * 0.17000000178813934326171875);
    float param_4 = r;
    float param_5 = 8.0;
    float2 s = pleat(param_3, param_4, param_5);
    float u1 = length(q - float2(swell, -0.054999999701976776123046875));
    float u2 = length(q - float2(swell * 1.5099999904632568359375, -0.054999999701976776123046875));
    float v = length(s - float2(0.25 + (0.0500000007450580596923828125 * cos(t * 2.0)), -0.056000001728534698486328125));
    float a1 = u1 - 0.1089999973773956298828125;
    float a2 = u2 - 0.1480000019073486328125;
    float b = v - 0.14300000667572021484375;
    float window = length((q - float2(0.2389999926090240478515625, 0.0)) * float2(0.3770000040531158447265625, 1.0)) - 0.037000000476837158203125;
    float outer = length((s - float2(0.439999997615814208984375, 0.098999999463558197021484375)) * float2(0.2949999868869781494140625, 1.0)) - 0.0320000015199184417724609375;
    float pane = fast::min(fast::min(abs(a1), abs(a2)), abs(b));
    pane = fast::min(pane, abs(r - 0.4189999997615814208984375));
    pane = fast::min(pane, fast::min(abs(window), abs(outer)));
    float bead = length(q - float2(0.375, 0.0)) - 0.026000000536441802978515625;
    pane = fast::min(pane, abs(bead));
    float detail = fast::min(abs(u1 - 0.093000002205371856689453125), abs(v - 0.13099999725818634033203125));
    detail = fast::min(detail, abs(window + 0.0089999996125698089599609375));
    float2 param_6 = float2(u1 * 82.0, v * 44.0);
    float2 param_7 = q * 240.0;
    float light = (0.4199999868869781494140625 + (0.4799999892711639404296875 * _noise(param_6))) + (0.23999999463558197021484375 * _noise(param_7));
    float3 gold = mix(float3(1.0, 0.660000026226043701171875, 0.23000000417232513427734375), _215.u[3].xyz, float3(0.23999999463558197021484375));
    float3 c = mix(_215.u[2].xyz, _215.u[1].xyz, float3(0.62000000476837158203125 * step(a1, 0.0)));
    c = mix(c, _215.u[4].xyz, float3(0.790000021457672119140625 * step(b, 0.0)));
    c = mix(c, _215.u[3].xyz, float3((0.7400000095367431640625 * step(a2, 0.0)) * step(0.0, a1)));
    c = mix(c, _215.u[1].xyz, float3(0.7799999713897705078125 * step(window, 0.0)));
    c = mix(c, _215.u[4].xyz, float3(0.810000002384185791015625 * step(outer, 0.0)));
    c = mix(c, gold, float3(0.87000000476837158203125 * step(bead, 0.0)));
    float param_8 = r - 0.23000000417232513427734375;
    float param_9 = 0.2599999904632568359375;
    c *= ((light * (0.4699999988079071044921875 + (0.5299999713897705078125 * glow(param_8, param_9)))) * (0.829999983310699462890625 + (0.2199999988079071044921875 * _215.u[5].z)));
    c *= (0.180000007152557373046875 + (0.819999992847442626953125 * smoothstep(0.001000000047497451305389404296875, 0.006000000052154064178466796875, pane)));
    float param_10 = pane - 0.006000000052154064178466796875;
    float param_11 = 0.001599999959580600261688232421875;
    float param_12 = detail;
    float param_13 = 0.00179999996908009052276611328125;
    c += ((gold * (0.4799999892711639404296875 + (0.2800000011920928955078125 * _215.u[5].w))) * (glow(param_10, param_11) + (0.680000007152557373046875 * glow(param_12, param_13))));
    c *= (1.0 - (0.769999980926513671875 * smoothstep(0.449999988079071044921875, 0.7599999904632568359375, r)));
    float core = length(s - float2(0.083999998867511749267578125, -0.0170000009238719940185546875)) - (0.032999999821186065673828125 + (0.006000000052154064178466796875 * _215.u[6].z));
    float3 center = mix(gold, _215.u[3].xyz, float3(step(0.0, core))) * (0.23999999463558197021484375 + (0.550000011920928955078125 * light));
    c = mix(center, c, float3(smoothstep(0.1180000007152557373046875, 0.1270000040531158447265625, r)));
    float param_14 = core;
    float param_15 = 0.00200000009499490261077880859375;
    float param_16 = r - 0.1270000040531158447265625;
    float param_17 = 0.00200000009499490261077880859375;
    float param_18 = r;
    float param_19 = 0.041000001132488250732421875;
    c += (gold * (((0.61000001430511474609375 * glow(param_14, param_15)) + (0.87999999523162841796875 * glow(param_16, param_17))) + (0.7400000095367431640625 * glow(param_18, param_19))));
    return c;
}

static inline __attribute__((always_inline))
float3 hyperdrive(thread float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.62000000476837158203125;
    p -= float2(0.1599999964237213134765625 * cos(t * 0.430000007152557373046875), 0.10999999940395355224609375 * sin(t * 0.60000002384185791015625));
    float r = fast::max(0.001000000047497451305389404296875, length(p));
    float z = 0.23000000417232513427734375 / (r + 0.0089999996125698089599609375);
    float angle = (precise::atan2(p.y, p.x + 9.9999997473787516355514526367188e-06) / 6.283185482025146484375) + 0.5;
    float twist = (angle + (0.083999998867511749267578125 * sin((0.5299999713897705078125 * z) + (t * 0.5)))) + (0.0240000002086162567138671875 * t);
    float3 ice = mix(_215.u[4].xyz, float3(0.10999999940395355224609375, 0.670000016689300537109375, 1.0), float3(0.560000002384185791015625));
    float3 heat = mix(_215.u[3].xyz, float3(1.0, 0.2800000011920928955078125, 0.100000001490116119384765625), float3(0.5299999713897705078125));
    float param = r;
    float param_1 = 0.2899999916553497314453125;
    float3 c = (_215.u[2].xyz * 0.10999999940395355224609375) + ((_215.u[1].xyz * 0.310000002384185791015625) * glow(param, param_1));
    for (int i = 0; i < 3; i++)
    {
        float k = float(i);
        float sectors = 36.0 + (k * 47.0);
        float x = fract(twist + (0.23999999463558197021484375 * k)) * sectors;
        float id = floor(x);
        float2 param_2 = float2(id, 3.0 + k);
        float n = hash(param_2);
        float along = ((z * (0.540000021457672119140625 + (0.4099999964237213134765625 * k))) + (t * (1.0 + (0.3300000131130218505859375 * k)))) + (n * 35.0);
        float v = abs(fract(along) - 0.5);
        float d = ((abs(fract(x) - 0.5) * r) * 6.283185482025146484375) / sectors;
        float param_3 = v;
        float param_4 = (0.041000001132488250732421875 + (0.0900000035762786865234375 * _215.u[6].x)) + (0.17000000178813934326171875 * n);
        float tail = glow(param_3, param_4);
        float narrow = fast::max(pixel(_215) * 0.62000000476837158203125, 0.00209999992512166500091552734375 / (1.0 + k));
        float3 light = mix(ice, heat, float3(smoothstep(0.560000002384185791015625, 0.62999999523162841796875, n)));
        float param_5 = d;
        float param_6 = narrow;
        float param_7 = d;
        float param_8 = narrow * 4.0;
        c += ((((light * (0.63999998569488525390625 + (0.4199999868869781494140625 * _215.u[5].w))) * tail) * (glow(param_5, param_6) + (0.2599999904632568359375 * glow(param_7, param_8)))) * (0.36000001430511474609375 + n));
    }
    float gate = abs(fract((z * 0.5299999713897705078125) + (t * 0.980000019073486328125)) - 0.5) * r;
    float rail = abs(fract((twist * 12.0) + 0.5) - 0.5) * r;
    float param_9 = gate;
    float param_10 = 0.00209999992512166500091552734375;
    float param_11 = rail;
    float param_12 = 0.0030000000260770320892333984375;
    c += ((((_215.u[1].xyz * 0.439999997615814208984375) + (ice * 0.1599999964237213134765625)) * (glow(param_9, param_10) + (0.25 * glow(param_11, param_12)))) * (0.89999997615814208984375 + (0.519999980926513671875 * _215.u[5].y)));
    c *= smoothstep(0.02199999988079071044921875, 0.13500000536441802978515625, r);
    float param_13 = r;
    float param_14 = 0.10999999940395355224609375;
    float param_15 = r;
    float param_16 = 0.041000001132488250732421875 + (0.0089999996125698089599609375 * _215.u[5].x);
    return (c + ((ice * 0.4600000083446502685546875) * glow(param_13, param_14))) + (float3(0.949999988079071044921875, 0.980000019073486328125, 1.0) * glow(param_15, param_16));
}

static inline __attribute__((always_inline))
float3 tides(thread const float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.3400000035762786865234375;
    float x = p.x + (0.07299999892711639404296875 * sin(_215.u[0].z * 0.20000000298023223876953125));
    float param = p.y - 0.100000001490116119384765625;
    float param_1 = 0.2599999904632568359375;
    float3 c = (_215.u[2].xyz * 0.0670000016689300537109375) + ((_215.u[1].xyz * 0.180000007152557373046875) * glow(param, param_1));
    float param_2 = abs(sin(x * 2.2000000476837158203125));
    float level0 = spectrum(param_2, _215);
    float slope = sin((x * 5.0) + t);
    for (int i = 0; i < 24; i++)
    {
        float k = (float(i) + fract(t)) / 24.0;
        if (p.y > (0.62999999523162841796875 - (0.5099999904632568359375 * k)))
        {
            break;
        }
        float wave = (sin(((k * 9.0) - (t * 2.0)) + (slope * 2.0)) * 0.0529999993741512298583984375) + (0.0280000008642673492431640625 * cos(((x * 14.0) + (k * 13.0)) + t));
        float param_3 = x - (0.20999999344348907470703125 * sin((k * 6.0) + t));
        float param_4 = 0.2700000107288360595703125;
        float peak = glow(param_3, param_4);
        float h = ((0.17000000178813934326171875 - (0.5099999904632568359375 * k)) + wave) + (peak * ((0.07999999821186065673828125 + (0.0949999988079071044921875 * _215.u[5].y)) + (0.0610000006854534149169921875 * sin((k * 17.0) + (x * 19.0)))));
        h += (level0 * (0.02099999971687793731689453125 + (0.0430000014603137969970703125 * peak)));
        float d = p.y - h;
        float mask = smoothstep(0.0, 0.1599999964237213134765625, k) * (1.0 - smoothstep(0.829999983310699462890625, 1.0, k));
        float param_5 = k;
        float3 hue = mix(mix(_215.u[3].xyz, _215.u[1].xyz, float3(k)), _215.u[4].xyz, float3(sq(param_5)));
        c = mix(c, hue * 0.017999999225139617919921875, float3(mask * (1.0 - smoothstep(-pixel(_215), pixel(_215), d))));
        float param_6 = d;
        float param_7 = 0.001300000003539025783538818359375 + (pixel(_215) * 0.540000021457672119140625);
        float param_8 = d;
        float param_9 = 0.014999999664723873138427734375;
        c += ((hue * mask) * ((glow(param_6, param_7) * (0.64999997615814208984375 + (0.5 * level0))) + (0.2899999916553497314453125 * glow(param_8, param_9))));
    }
    return c;
}

static inline __attribute__((always_inline))
float4 mercury(thread const float3& p, thread const float& size)
{
    float d = length(p);
    return float4(p / float3(fast::max(d, 9.9999997473787516355514526367188e-06)), d - size);
}

static inline __attribute__((always_inline))
float4 fuse(thread const float4& a, thread const float4& b)
{
    float k = 0.10999999940395355224609375;
    float h = fast::clamp(0.5 + ((0.5 * (b.w - a.w)) / k), 0.0, 1.0);
    return mix(b, a, float4(h)) - float4(0.0, 0.0, 0.0, (k * h) * (1.0 - h));
}

static inline __attribute__((always_inline))
float3 chrome(thread const float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.569999992847442626953125;
    float3 a = float3(0.3499999940395355224609375 * sin(t), 0.23000000417232513427734375 * cos(1.309999942779541015625 * t), 0.0900000035762786865234375);
    float3 b = float3(0.319999992847442626953125 * cos(1.2999999523162841796875 * t), 0.310000002384185791015625 * sin(0.839999973773956298828125 * t), -0.0599999986588954925537109375);
    float3 c = float3(0.5299999713897705078125 * cos(0.790000021457672119140625 * t), (-0.1459999978542327880859375) * sin(t * 1.46000003814697265625), 0.13500000536441802978515625);
    float3 d = float3(0.61000001430511474609375 * sin(t * 0.680000007152557373046875), 0.319999992847442626953125 * sin(t), 0.02999999932944774627685546875);
    float3 floorTint = mix(_215.u[1].xyz, float3(0.449999988079071044921875, 0.2700000107288360595703125, 0.800000011920928955078125), float3(0.36000001430511474609375));
    float3 bg = mix(_215.u[4].xyz * 0.0430000014603137969970703125, floorTint * 0.20000000298023223876953125, float3(1.0 - smoothstep(-0.4699999988079071044921875, 0.4099999964237213134765625, p.y)));
    float param = p.y + 0.23999999463558197021484375;
    float param_1 = 0.1599999964237213134765625;
    bg += ((mix(_215.u[3].xyz, _215.u[4].xyz, float3(0.5 + (0.5 * p.x))) * 0.189999997615814208984375) * glow(param, param_1));
    float3 ray = float3(p, 0.519999980926513671875);
    float4 field = float4(0.0);
    float nearest = 1.0;
    for (int i = 0; i < 21; i++)
    {
        float3 param_2 = ray;
        float param_3 = 0.2249999940395355224609375 + (0.026000000536441802978515625 * _215.u[5].x);
        field = mercury(param_2, param_3);
        float3 param_4 = ray - a;
        float param_5 = 0.15299999713897705078125 + (0.0170000009238719940185546875 * _215.u[5].y);
        float4 param_6 = field;
        float4 param_7 = mercury(param_4, param_5);
        field = fuse(param_6, param_7);
        float3 param_8 = ray - b;
        float param_9 = 0.1180000007152557373046875 + (0.02300000004470348358154296875 * _215.u[5].z);
        float4 param_10 = field;
        float4 param_11 = mercury(param_8, param_9);
        field = fuse(param_10, param_11);
        float3 param_12 = ray - c;
        float param_13 = 0.075999997556209564208984375 + (0.010999999940395355224609375 * _215.u[5].w);
        float4 param_14 = field;
        float4 param_15 = mercury(param_12, param_13);
        field = fuse(param_14, param_15);
        float3 param_16 = ray - d;
        float param_17 = 0.04500000178813934326171875 + (0.008000000379979610443115234375 * _215.u[6].z);
        float4 param_18 = field;
        float4 param_19 = mercury(param_16, param_17);
        field = fuse(param_18, param_19);
        nearest = fast::min(nearest, field.w);
        bool _4680 = field.w < 0.000600000028498470783233642578125;
        bool _4688;
        if (!_4680)
        {
            _4688 = ray.z < (-0.319999992847442626953125);
        }
        else
        {
            _4688 = _4680;
        }
        if (_4688)
        {
            break;
        }
        ray.z -= field.w;
    }
    float param_20 = nearest;
    float param_21 = 0.034000001847743988037109375;
    bg += ((_215.u[4].xyz * 0.300000011920928955078125) * glow(param_20, param_21));
    if (field.w > 0.006000000052154064178466796875)
    {
        return bg;
    }
    float3 n = fast::normalize(field.xyz);
    float3 r = reflect(float3(0.0, 0.0, -1.0), n);
    float param_22 = 0.310000002384185791015625 * t;
    float3 _4731 = r;
    float2 _4733 = turn(param_22) * _4731.xz;
    r.x = _4733.x;
    r.z = _4733.y;
    r.y += ((0.17000000178813934326171875 * sin((4.0 * r.x) + t)) + (0.20999999344348907470703125 * cos((3.0 * r.z) - t)));
    float param_23 = 1.0 - fast::max(0.0, n.z);
    float fresnel = sq(param_23);
    float3 metal = mix(_215.u[2].xyz * 0.070000000298023223876953125, float3(0.056000001728534698486328125, 0.06800000369548797607421875, 0.14499999582767486572265625), float3(smoothstep(-0.699999988079071044921875, 0.87000000476837158203125, r.y)));
    metal += ((floorTint * 0.430000007152557373046875) * smoothstep(0.100000001490116119384765625, 0.660000026226043701171875, -r.y));
    float param_24 = r.y + 0.20999999344348907470703125;
    float param_25 = 0.104999996721744537353515625;
    metal += (mix(_215.u[4].xyz, _215.u[3].xyz, float3(0.5 + (0.5 * r.x))) * glow(param_24, param_25));
    metal += ((mix(_215.u[3].xyz, float3(1.0), float3(0.7200000286102294921875)) * 0.769999980926513671875) * smoothstep(0.540000021457672119140625, 0.980000019073486328125, r.y));
    float param_26 = r.y - 0.85000002384185791015625;
    float param_27 = 0.0489999987185001373291015625;
    metal += ((mix(_215.u[4].xyz, float3(1.0), float3(0.839999973773956298828125)) * 0.5099999904632568359375) * glow(param_26, param_27));
    float param_28 = r.y - 0.519999980926513671875;
    float param_29 = 0.037000000476837158203125;
    metal += ((float3(1.0) * (0.87999999523162841796875 + (0.300000011920928955078125 * _215.u[5].w))) * glow(param_28, param_29));
    float param_30 = r.y + 0.7400000095367431640625;
    float param_31 = 0.026000000536441802978515625;
    metal += (float3(1.0, 0.939999997615814208984375, 0.85000002384185791015625) * glow(param_30, param_31));
    float param_32 = r.x + 0.680000007152557373046875;
    float param_33 = 0.0949999988079071044921875;
    metal += (((_215.u[3].xyz * 1.13999998569488525390625) * glow(param_32, param_33)) * smoothstep(-0.4600000083446502685546875, 0.100000001490116119384765625, r.z));
    float param_34 = r.z + 0.5299999713897705078125;
    float param_35 = 0.0240000002086162567138671875;
    metal += (((_215.u[4].xyz + float3(0.64999997615814208984375)) * glow(param_34, param_35)) * smoothstep(-0.62999999523162841796875, 0.20000000298023223876953125, r.y));
    metal += ((_215.u[3].xyz + float3(0.3400000035762786865234375)) * fresnel);
    metal /= (float3(0.930000007152557373046875) + (metal * 0.310000002384185791015625));
    return mix(metal, bg, float3(smoothstep(0.0007999999797903001308441162109375, 0.006000000052154064178466796875, field.w)));
}

static inline __attribute__((always_inline))
float3 lanternPaper(thread const float2& p, thread const float& size, thread const float& seed, thread const float3& bg, constant Scene& _215)
{
    float r = length(p);
    if (r > 1.85000002384185791015625)
    {
        return bg;
    }
    float t = (_215.u[0].z * 0.5099999904632568359375) + (seed * 31.0);
    int param = int(30.0 * seed);
    float note = band(param, _215);
    float flame = ((0.790000021457672119140625 + (0.2899999916553497314453125 * note)) + (0.06800000369548797607421875 * sin(t * 9.0))) + (0.093000002205371856689453125 * _215.u[6].x);
    float3 fire = mix(float3(1.0, 0.3499999940395355224609375, 0.0599999986588954925537109375), _215.u[3].xyz, float3(0.085000000894069671630859375));
    float param_1 = length(p + float2(0.0, 0.36000001430511474609375));
    float param_2 = 0.61000001430511474609375;
    float3 c = bg + (((fire * (0.5 + (0.310000002384185791015625 * note))) * glow(param_1, param_2)) * (1.0 - smoothstep(0.959999978542327880859375, 1.85000002384185791015625, r)));
    if (r > 1.10000002384185791015625)
    {
        return c;
    }
    float edge = fast::min(0.17000000178813934326171875, (0.85000002384185791015625 * pixel(_215)) / size);
    float param_3 = (0.14000000059604644775390625 * sin(t)) + (0.054999999701976776123046875 * sin(2.400000095367431640625 * t));
    float2 q = turn(param_3) * p;
    q.x += (0.0130000002682209014892578125 * sin((q.y * 10.0) + (91.0 * seed)));
    float w = (0.4900000095367431640625 + (0.1089999973773956298828125 * q.y)) - ((0.097999997437000274658203125 * q.y) * q.y);
    float panel = q.x / w;
    float side = abs(q.x) - w;
    float param_4 = panel;
    float top = ((q.y - 0.75499999523162841796875) + (0.11200000345706939697265625 * sq(param_4))) + ((0.01400000043213367462158203125 * panel) * sin(23.0 * seed));
    float param_5 = panel;
    float bottom = ((-0.689999997615814208984375) - q.y) + (0.0570000000298023223876953125 * sq(param_5));
    float d = fast::max(side, fast::max(top, bottom));
    float hoop = length((q + float2(0.0, 0.635999977588653564453125)) * float2(2.6099998950958251953125, 11.30000019073486328125));
    float param_6 = abs(panel) - 0.579999983310699462890625;
    float param_7 = 0.02500000037252902984619140625 + edge;
    float crease = glow(param_6, param_7);
    float2 param_8 = q * float2(24.0, 11.0);
    float wrinkles = (_noise(param_8) - 0.5) * (1.0 - smoothstep(0.01400000043213367462158203125, 0.05200000107288360595703125, edge));
    float wick = length((q + float2(0.0280000008642673492431640625 * sin(t * 9.0), 0.540000021457672119140625)) * float2(1.64999997615814208984375, 0.930000007152557373046875));
    float param_9 = wick;
    float param_10 = 0.62000000476837158203125;
    float param_11 = wick;
    float param_12 = 0.25;
    float heat = flame * ((0.540000021457672119140625 * glow(param_9, param_10)) + (0.939999997615814208984375 * glow(param_11, param_12)));
    float3 paper = mix(float3(0.540000021457672119140625, 0.0529999993741512298583984375, 0.01400000043213367462158203125), _215.u[1].xyz, float3(0.1500000059604644775390625 * (1.0 - seed)));
    paper += ((float3(1.66999995708465576171875, 1.059999942779541015625, 0.37000000476837158203125) * heat) + (fire * (0.119999997317790985107421875 + (0.20000000298023223876953125 * wrinkles))));
    float param_13 = top + 0.0719999969005584716796875;
    float param_14 = 0.02300000004470348358154296875;
    float param_15 = side;
    float param_16 = 0.056000001728534698486328125;
    paper *= (((1.0 - (0.37999999523162841796875 * crease)) - (0.36000001430511474609375 * glow(param_13, param_14))) - (0.189999997615814208984375 * glow(param_15, param_16)));
    float param_17 = hoop - 1.0;
    float param_18 = 0.100000001490116119384765625 + edge;
    paper *= (1.0 - (0.439999997615814208984375 * glow(param_17, param_18)));
    float param_19 = wick;
    float param_20 = 0.119999997317790985107421875;
    paper += ((float3(1.0, 0.86000001430511474609375, 0.430000007152557373046875) * glow(param_19, param_20)) * flame);
    float param_21 = q.y + 0.63999998569488525390625;
    float param_22 = 0.0089999996125698089599609375;
    float param_23 = hoop;
    float param_24 = 0.839999973773956298828125;
    paper *= (1.0 - ((0.75 * glow(param_21, param_22)) * glow(param_23, param_24)));
    return mix(c, paper, float3(1.0 - smoothstep(-edge, edge, fast::min(d, (hoop - 1.0) * 0.0949999988079071044921875))));
}

static inline __attribute__((always_inline))
float3 lanterns(thread const float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.0900000035762786865234375;
    float y = p.y * fast::min(1.0, _215.u[0].x / _215.u[0].y);
    float2 cloud = float2(p.x - (0.0900000035762786865234375 * t), p.y * 3.0);
    float2 param = cloud * 3.0;
    float2 param_1 = cloud * 7.0;
    float2 param_2 = cloud * 17.0;
    float mist = ((0.62000000476837158203125 * _noise(param)) + (0.2599999904632568359375 * _noise(param_1))) + (0.119999997317790985107421875 * _noise(param_2));
    float3 sky = mix(float3(0.01400000043213367462158203125, 0.017999999225139617919921875, 0.090999998152256011962890625), _215.u[2].xyz, float3(0.041000001132488250732421875));
    float3 sunset = mix(float3(1.0, 0.439999997615814208984375, 0.20000000298023223876953125), _215.u[1].xyz, float3(0.2700000107288360595703125));
    float3 c = sky + (float3(0.026000000536441802978515625, 0.157000005245208740234375, 0.23999999463558197021484375) * smoothstep(-0.2700000107288360595703125, 0.2899999916553497314453125, -y));
    float param_3 = y + 0.37000000476837158203125;
    float param_4 = 0.14200000464916229248046875;
    c += ((sunset * glow(param_3, param_4)) * (0.4799999892711639404296875 + (0.550000011920928955078125 * mist)));
    float param_5 = mist;
    c += ((_215.u[3].xyz * 0.098999999463558197021484375) * sq(param_5));
    float2 param_6 = p * 17.0;
    float param_7 = 0.008000000379979610443115234375 * t;
    float param_8 = 0.0030000000260770320892333984375;
    c += ((float3(0.920000016689300537109375, 0.930000007152557373046875, 1.0) * motes(param_6, param_7, param_8)) * (0.4799999892711639404296875 + (0.3400000035762786865234375 * _215.u[5].w)));
    float2 moon = p - float2(0.2849999964237213134765625, 0.263000011444091796875);
    float arc = fast::max(length(moon) - 0.0570000000298023223876953125, 0.0540000014007091522216796875 - length(moon - float2(0.01600000075995922088623046875, 0.0130000002682209014892578125)));
    float param_9 = length(moon);
    float param_10 = 0.1040000021457672119140625;
    c += (float3(1.0, 0.87000000476837158203125, 0.62000000476837158203125) * ((0.180000007152557373046875 * glow(param_9, param_10)) + (0.709999978542327880859375 * (1.0 - smoothstep(-pixel(_215), pixel(_215), arc)))));
    for (int i = 0; i < 3; i++)
    {
        float k = float(i);
        float2 ridge = float2((5.0 * p.x) - ((k * 0.026000000536441802978515625) * t), 31.0 * k);
        float height = ((-0.3030000030994415283203125) - (0.06800000369548797607421875 * k)) + (0.063000001013278961181640625 * abs(p.x));
        if (y > (height + 0.24400000274181365966796875))
        {
            break;
        }
        float2 param_11 = ridge;
        float2 param_12 = ridge * 2.599999904632568359375;
        float2 param_13 = ridge * 9.0;
        float2 param_14 = ridge * 36.0;
        height += ((((0.13099999725818634033203125 * _noise(param_11)) + (0.06599999964237213134765625 * _noise(param_12))) + (0.0280000008642673492431640625 * _noise(param_13))) + (0.01600000075995922088623046875 * _noise(param_14)));
        float3 mountain = mix(float3(0.0309999994933605194091796875, 0.0240000002086162567138671875, 0.06800000369548797607421875), _215.u[2].xyz, float3(0.086000002920627593994140625));
        mountain += ((sunset * 0.104999996721744537353515625) * (2.0 - k));
        float param_15 = y + 0.4149999916553497314453125;
        float param_16 = 0.09399999678134918212890625;
        mountain += ((sunset * (glow(param_15, param_16) * 0.1599999964237213134765625)) * (2.0 - k));
        c = mix(c, mountain, float3(1.0 - smoothstep(height - 0.00200000009499490261077880859375, height + 0.00200000009499490261077880859375, y)));
    }
    float3 ember = float3(1.0, 0.4900000095367431640625, 0.1599999964237213134765625);
    float2 param_17 = p * 24.0;
    float param_18 = t * 1.60000002384185791015625;
    float param_19 = 0.0350000001490116119384765625;
    float param_20 = y + 0.25;
    float param_21 = 0.300000011920928955078125;
    c += (((ember * motes(param_17, param_18, param_19)) * (0.2899999916553497314453125 + (0.2700000107288360595703125 * _215.u[5].y))) * glow(param_20, param_21));
    float2 param_22 = p * 9.0;
    float param_23 = t * 1.7000000476837158203125;
    float param_24 = 0.02199999988079071044921875;
    c += ((ember * motes(param_22, param_23, param_24)) * (0.439999997615814208984375 + (0.430000007152557373046875 * _215.u[5].w)));
    for (int i_1 = 0; i_1 < 4; i_1++)
    {
        float k_1 = float(i_1);
        float cell = 0.13300000131130218505859375 + ((0.07299999892711639404296875 * k_1) * k_1);
        float2 q = (p / float2(cell)) - float2(0.300000011920928955078125 * sin(t + k_1), (t * (1.53999996185302734375 - (0.2899999916553497314453125 * k_1))) + (3.0 * k_1));
        float2 param_25 = float2(floor(q.x), k_1 + 8.0);
        q.y -= (hash(param_25) * (1.0 + (t * 0.36000001430511474609375)));
        float2 param_26 = floor(q) + float2(k_1);
        float seed = hash(param_26);
        float h = (0.0460000000894069671630859375 + (0.1180000007152557373046875 * seed)) + ((0.0089999996125698089599609375 * k_1) * k_1);
        float2 sway = sin((float2(28.0, 71.0) * seed) + float2(t));
        float2 local = ((fract(q) - float2(0.5)) + (sway * (0.5 - (1.87000000476837158203125 * h)))) / float2(h);
        float density = smoothstep(0.4099999964237213134765625 - (0.104999996721744537353515625 * k_1), 0.63999998569488525390625 - (0.10999999940395355224609375 * k_1), seed) * (0.310000002384185791015625 + (0.23000000417232513427734375 * k_1));
        float2 param_27 = local;
        float param_28 = h * cell;
        float param_29 = seed;
        float3 param_30 = c;
        c = mix(c, lanternPaper(param_27, param_28, param_29, param_30, _215), float3(density));
    }
    return c;
}

static inline __attribute__((always_inline))
float3 monolith(thread float2& p, constant Scene& _215)
{
    float t = _215.u[0].z * 0.319999992847442626953125;
    float floorY = -0.323000013828277587890625;
    float depth = fast::max(0.0, floorY - p.y);
    float2 param = float2(p.x * 45.0, (depth * 420.0) + (t * 4.0));
    float ripples = _noise(param);
    p.y += ((2.0 * depth) + (((ripples - 0.5) * 0.034000001847743988037109375) * smoothstep(0.0, 0.0599999986588954925537109375, depth)));
    float3 sun = mix(float3(1.0, 0.4900000095367431640625, 0.1500000059604644775390625), _215.u[3].xyz, float3(0.2800000011920928955078125));
    float3 mist = mix(_215.u[2].xyz, float3(0.3300000131130218505859375, 0.25, 0.439999997615814208984375), float3(0.62000000476837158203125));
    float r = length(p - float2(0.0, 0.07999999821186065673828125));
    float2 param_1 = (p * float2(2.0, 5.0)) - float2(0.12999999523162841796875 * t, 0.0);
    float _5724 = fbm(param_1);
    float clouds = _5724;
    float param_2 = r;
    float param_3 = 0.2599999904632568359375;
    float param_4 = p.y + 0.14000000059604644775390625;
    float param_5 = 0.189999997615814208984375;
    float3 sky = (mist * (0.20000000298023223876953125 + (0.62999999523162841796875 * clouds))) + (sun * ((0.839999973773956298828125 * glow(param_2, param_3)) + (0.23999999463558197021484375 * glow(param_4, param_5))));
    float param_6 = r - 0.319999992847442626953125;
    float param_7 = 0.0810000002384185791015625;
    float param_8 = r - 0.319999992847442626953125;
    float param_9 = 0.004999999888241291046142578125;
    sky += (sun * ((0.3400000035762786865234375 * glow(param_6, param_7)) + (0.560000002384185791015625 * glow(param_8, param_9))));
    sky += (float3(0.550000011920928955078125, 0.439999997615814208984375, 0.2700000107288360595703125) * (1.0 - smoothstep(0.3170000016689300537109375, 0.319999992847442626953125, r)));
    float2 param_10 = p;
    float param_11 = 35.0;
    sky += float3((stars(param_10, param_11, _215) * 0.579999983310699462890625) * smoothstep(0.3179999887943267822265625, 0.3219999969005584716796875, r));
    float height = (p.y - 0.0379999987781047821044921875) - (0.02300000004470348358154296875 * sin(t * 2.0));
    float3 c = sky;
    float nearest = 4.0;
    float tilt = 0.310000002384185791015625 + (0.0439999997615814208984375 * sin(t));
    float stepY = (0.143999993801116943359375 + (0.037000000476837158203125 * _215.u[5].x)) + (0.010999999940395355224609375 * _215.u[6].x);
    float param_12 = tilt;
    float2 eye = turn(param_12) * float2(height, 1.0);
    float param_13 = tilt;
    float2 dir = turn(param_13) * float2(0.0, -1.0);
    for (int i = -1; i <= 1; i++)
    {
        float k = float(i);
        float param_14 = (t * 0.800000011920928955078125) + (k * (0.4600000083446502685546875 + (0.7599999904632568359375 * sin(t))));
        float2x2 spin = turn(param_14);
        float2 xz = spin * float2(p.x, eye.y);
        float2 look = spin * float2(0.0, dir.y);
        float3 origin = float3(xz.x, eye.x - (k * stepY), xz.y);
        float3 inv = float3(1.0) / (float3(look.x, dir.x, look.y) + float3(9.9999997473787516355514526367188e-06));
        float3 size = float3(0.16799999773502349853515625, 0.0540000014007091522216796875, 0.16799999773502349853515625);
        float3 center = (-origin) * inv;
        float3 box = size * abs(inv);
        float3 front = center - box;
        float3 back = center + box;
        float start = fast::max(front.x, fast::max(front.y, front.z));
        float end = fast::min(back.x, fast::min(back.y, back.z));
        if ((end < start) || (start >= nearest))
        {
            continue;
        }
        nearest = start;
        float3 h = origin + (float3(start) / inv);
        float3 edge = size - abs(h);
        float rim = fast::min(fast::max(edge.x, edge.z), fast::min(fast::max(edge.x, edge.y), fast::max(edge.y, edge.z)));
        float top = step(start, front.y);
        float light = (step(start, front.x) * 0.560000002384185791015625) + (0.23000000417232513427734375 * top);
        float2 param_15 = (h.xz * 150.0) + float2(h.y * 100.0);
        float stone = _noise(param_15);
        c = (mix(mist, float3(0.21199999749660491943359375, 0.18400000035762786865234375, 0.23000000417232513427734375), float3(0.60000002384185791015625)) * (0.10999999940395355224609375 + light)) * (0.660000026226043701171875 + (0.3400000035762786865234375 * stone));
        if (i < 1)
        {
            float param_16 = h.y - 0.0540000014007091522216796875;
            float param_17 = 0.0089999996125698089599609375;
            c += ((sun + float3(0.12999999523162841796875)) * ((glow(param_16, param_17) * 0.579999983310699462890625) + (0.3499999940395355224609375 * top)));
        }
        if (i > (-1))
        {
            float param_18 = h.y + 0.0540000014007091522216796875;
            float param_19 = 0.02199999988079071044921875;
            c += ((sun * 0.4000000059604644775390625) * glow(param_18, param_19));
        }
        float param_20 = rim;
        float param_21 = 0.00150000001303851604461669921875;
        c += ((sun * 0.4000000059604644775390625) * glow(param_20, param_21));
    }
    float param_22 = abs(height) - (stepY * 0.4799999892711639404296875);
    float param_23 = 0.014999999664723873138427734375;
    float shaft = glow(param_22, param_23);
    float param_24 = p.x;
    float param_25 = 0.310000002384185791015625;
    c += (((sun * (0.2899999916553497314453125 + (0.36000001430511474609375 * _215.u[5].y))) * shaft) * glow(param_24, param_25));
    float param_26 = p.y + 0.2899999916553497314453125;
    float param_27 = 0.07999999821186065673828125;
    c += ((mist * 0.560000002384185791015625) * glow(param_26, param_27));
    float param_28 = p.y - floorY;
    float param_29 = 0.00200000009499490261077880859375;
    return (c * (1.0 - (step(9.9999997473787516355514526367188e-05, depth) * (0.7599999904632568359375 - (0.4699999988079071044921875 * ripples))))) + ((sun * 0.12999999523162841796875) * glow(param_28, param_29));
}

static inline __attribute__((always_inline))
float3 phosphor(thread const float2& p, constant Scene& _215, thread float4& gl_FragCoord)
{
    float r = length(p);
    float a = precise::atan2(p.y, p.x + 9.9999997473787516355514526367188e-06);
    float t = 0.7200000286102294921875 * _215.u[0].z;
    float3 mint = mix(_215.u[4].xyz, float3(0.14000000059604644775390625, 1.0, 0.5099999904632568359375), float3(0.75));
    float3 blue = mix(_215.u[1].xyz, float3(0.0599999986588954925537109375, 0.670000016689300537109375, 1.0), float3(0.569999992847442626953125));
    float2 graticule = abs(fract((p * 10.0) + float2(0.5)) - float2(0.5));
    float param = fast::min(graticule.x, graticule.y);
    float param_1 = 0.014999999664723873138427734375;
    float param_2 = fast::min(abs(p.x), abs(p.y));
    float param_3 = 0.00150000001303851604461669921875;
    float3 c = mint * ((0.0240000002086162567138671875 + (0.02700000070035457611083984375 * glow(param, param_1))) + (0.02999999932944774627685546875 * glow(param_2, param_3)));
    float param_4 = r;
    float param_5 = 0.439999997615814208984375;
    c += ((mint * 0.0610000006854534149169921875) * glow(param_4, param_5));
    float param_6 = 0.5 + (0.5 * cos(a * 3.0));
    float note = spectrum(param_6, _215);
    for (int i = 0; i < 16; i++)
    {
        float k = float(i) / 16.0;
        float phase = t - (0.87000000476837158203125 * k);
        float lobe = 0.092000000178813934326171875 * sin((3.0 * a) - (1.13999998569488525390625 * phase));
        float curve = ((0.24899999797344207763671875 + lobe) + ((0.064000003039836883544921875 + (0.01899999938905239105224609375 * _215.u[5].z)) * sin((5.0 * a) + phase))) + (0.0390000008046627044677734375 * sin((9.0 * a) - (1.7999999523162841796875 * phase)));
        float edge = ((r - curve) - (0.01600000075995922088623046875 * _215.u[5].x)) - (0.01400000043213367462158203125 * note);
        float param_7 = sin(a + phase);
        float3 pen = mix(mint, blue, float3(sq(param_7) * 0.88999998569488525390625));
        float param_8 = edge;
        float param_9 = 0.001700000022538006305694580078125 + (0.769999980926513671875 * pixel(_215));
        float param_10 = edge;
        float param_11 = 0.01400000043213367462158203125;
        c += ((pen * (1.0 - k)) * ((0.61000001430511474609375 * glow(param_8, param_9)) + (0.054999999701976776123046875 * glow(param_10, param_11))));
        float param_12 = edge;
        float param_13 = 0.0030000000260770320892333984375;
        float param_14 = sin((a * 0.5) - (2.0 * t));
        float param_15 = 0.119999997317790985107421875;
        c += (((float3(0.7599999904632568359375, 1.0, 0.87000000476837158203125) * glow(param_12, param_13)) * glow(param_14, param_15)) * (1.0 - k));
    }
    return c * (0.939999997615814208984375 + (0.0599999986588954925537109375 * cos((gl_FragCoord.y * 3.1415927410125732421875) * 0.819999992847442626953125)));
}

static inline __attribute__((always_inline))
float3 supernova(thread float2& p, constant Scene& _215)
{
    float t = 0.10999999940395355224609375 * _215.u[0].z;
    float param = 0.4099999964237213134765625 + (0.1599999964237213134765625 * sin(0.699999988079071044921875 * t));
    p = turn(param) * p;
    p.y *= 1.519999980926513671875;
    float r = length(p);
    float param_1 = (0.930000007152557373046875 / (r + 0.16300000250339508056640625)) - t;
    float2 q = turn(param_1) * p;
    float2 param_2 = (q * 3.7999999523162841796875) + float2(t, 0.0);
    float _6367 = fbm(param_2);
    float2 param_3 = (q * 4.099999904632568359375) - float2(0.0, t);
    float _6375 = fbm(param_3);
    float2 flow = float2(_6367, _6375);
    float2 cloud = ((q * 4.30000019073486328125) + (flow * 1.2799999713897705078125)) - float2(0.63999998569488525390625);
    float2 param_4 = cloud;
    float _6389 = fbm(param_4);
    float dust = _6389;
    float2 param_5 = (cloud * 3.2999999523162841796875) + float2(dust * 2.7999999523162841796875);
    float _6399 = fbm(param_5);
    float thread0 = _6399;
    float gas = (0.680000007152557373046875 * dust) + (0.319999992847442626953125 * thread0);
    float param_6 = q.y;
    float param_7 = 0.20999999344348907470703125 + (0.2700000107288360595703125 * gas);
    float arm = glow(param_6, param_7);
    float param_8 = r;
    float param_9 = 0.63999998569488525390625;
    float den = (arm * (0.25 + (0.920000016689300537109375 * gas))) * glow(param_8, param_9);
    float3 cool = mix(_215.u[2].xyz, float3(0.070000000298023223876953125, 0.2700000107288360595703125, 0.939999997615814208984375), float3(0.38999998569488525390625));
    float3 hot = mix(_215.u[3].xyz, float3(1.0, 0.3300000131130218505859375, 0.092000000178813934326171875), float3(0.60000002384185791015625));
    float3 c = (cool * 0.0430000014603137969970703125) + ((cool * (0.3300000131130218505859375 + (0.439999997615814208984375 * _215.u[5].z))) * den);
    float param_10 = gas;
    c += (((_215.u[1].xyz * 2.2999999523162841796875) * den) * sq(param_10));
    float param_11 = gas - 0.61000001430511474609375;
    float param_12 = 0.08699999749660491943359375;
    c += (((mix(_215.u[4].xyz, hot, float3(smoothstep(-0.449999988079071044921875, 0.38999998569488525390625, q.x))) * (0.319999992847442626953125 + (0.85000002384185791015625 * gas))) * den) * glow(param_11, param_12));
    float param_13 = dust - 0.60000002384185791015625;
    float param_14 = 0.017999999225139617919921875;
    c += (((hot * arm) * (0.0900000035762786865234375 + (0.2899999916553497314453125 * _215.u[6].z))) * glow(param_13, param_14));
    float shell = ((0.3400000035762786865234375 + (0.064000003039836883544921875 * _215.u[5].y)) + (0.12999999523162841796875 * (dust - 0.5))) + (0.0570000000298023223876953125 * thread0);
    float param_15 = r - shell;
    float param_16 = 0.034000001847743988037109375;
    float param_17 = r - shell;
    float param_18 = 0.006000000052154064178466796875;
    c += ((mix(_215.u[1].xyz, _215.u[3].xyz, float3(thread0)) * ((0.3400000035762786865234375 * glow(param_15, param_16)) + (0.449999988079071044921875 * glow(param_17, param_18)))) * dust);
    float2 sky = (p * float2(1.0, 0.660000026226043701171875)) + float2(0.0, t * 0.02300000004470348358154296875);
    float2 param_19 = sky;
    float param_20 = 61.0;
    float2 param_21 = sky;
    float param_22 = 38.0;
    c += (mix(_215.u[3].xyz, float3(1.0), float3(0.680000007152557373046875)) * ((stars(param_19, param_20, _215) + stars(param_21, param_22, _215)) * (0.540000021457672119140625 + (1.2000000476837158203125 * gas))));
    float param_23 = r;
    float param_24 = 0.15899999439716339111328125;
    float param_25 = r;
    float param_26 = 0.07400000095367431640625;
    c += (((hot * (0.87999999523162841796875 + (0.439999997615814208984375 * _215.u[5].w))) * glow(param_23, param_24)) + (float3(1.0, 0.910000026226043701171875, 0.75) * glow(param_25, param_26)));
    float param_27 = p.y;
    float param_28 = 0.004999999888241291046142578125;
    float param_29 = p.x;
    float param_30 = 0.2199999988079071044921875;
    c += (((float3(1.0, 0.86000001430511474609375, 0.709999978542327880859375) * glow(param_27, param_28)) * glow(param_29, param_30)) * (0.7599999904632568359375 + (0.62000000476837158203125 * _215.u[6].x)));
    return c;
}

fragment main0_out main0(constant Scene& _215 [[buffer(0)]], float4 gl_FragCoord [[position]])
{
    main0_out out = {};
    float2 uv = (gl_FragCoord.xy - _215.u[7].zw) / _215.u[0].xy;
    uv.y = 1.0 - uv.y;
    float2 scale = _215.u[0].xy / float2(fast::min(_215.u[0].x, _215.u[0].y));
    float2 p = (uv - float2(0.5)) * scale;
    int scene = int(_215.u[7].y);
    float3 c;
    switch (scene)
    {
        case 1:
        {
            float2 param = p;
            float3 _6678 = singularity(param, _215);
            c = _6678;
            break;
        }
        case 2:
        {
            float2 param_1 = p;
            c = bloom(param_1, _215);
            break;
        }
        case 3:
        {
            float2 param_2 = p;
            c = nightDrive(param_2, _215);
            break;
        }
        case 4:
        {
            float2 param_3 = p;
            c = equalizer(param_3, _215);
            break;
        }
        case 5:
        {
            float2 param_4 = p;
            float3 _6694 = aurora(param_4, _215);
            c = _6694;
            break;
        }
        case 6:
        {
            float2 param_5 = p;
            float3 _6698 = helix(param_5, _215);
            c = _6698;
            break;
        }
        case 7:
        {
            float2 param_6 = p;
            c = opal(param_6, _215);
            break;
        }
        case 8:
        {
            float2 param_7 = p;
            c = cathedral(param_7, _215);
            break;
        }
        case 9:
        {
            float2 param_8 = p;
            float3 _6710 = hyperdrive(param_8, _215);
            c = _6710;
            break;
        }
        case 10:
        {
            float2 param_9 = p;
            c = tides(param_9, _215);
            break;
        }
        case 11:
        {
            float2 param_10 = p;
            c = chrome(param_10, _215);
            break;
        }
        case 12:
        {
            float2 param_11 = p;
            c = lanterns(param_11, _215);
            break;
        }
        case 13:
        {
            float2 param_12 = p;
            float3 _6726 = monolith(param_12, _215);
            c = _6726;
            break;
        }
        case 14:
        {
            float2 param_13 = p;
            c = phosphor(param_13, _215, gl_FragCoord);
            break;
        }
        case 15:
        {
            float2 param_14 = p;
            float3 _6734 = supernova(param_14, _215);
            c = _6734;
            break;
        }
        default:
        {
            float2 param_15 = p;
            float3 _6738 = liquid(param_15, _215);
            c = _6738;
            break;
        }
    }
    float vignette = 1.0 - (0.449999988079071044921875 * dot(uv - float2(0.5), uv - float2(0.5)));
    float2 param_16 = gl_FragCoord.xy;
    float grain = (hash(param_16) - 0.5) / 65.0;
    float section = (_215.u[7].x == 1.0) ? 1.0 : 0.839999973773956298828125;
    out.color = float4((((c * vignette) * section) * (1.0 - (0.709999978542327880859375 * _215.u[0].w))) + float3(grain), 1.0);
    return out;
}
"""#
}
