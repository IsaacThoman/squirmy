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
    float4 u[72];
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
float3 liquid(thread float2& p, constant Scene& _182)
{
    float t = _182.u[0].z * 0.189999997615814208984375;
    float param = 0.36000001430511474609375 + (0.23000000417232513427734375 * sin(0.550000011920928955078125 * t));
    p = (turn(param) * p) * (2.0 - (0.1599999964237213134765625 * _182.u[5].x));
    p += float2((0.0419999994337558746337890625 * _182.u[6].x) * sin((15.0 * length(p)) - (t * 14.0)));
    float2 q = p;
    for (int i = 1; i <= 5; i++)
    {
        float k = float(i);
        q += (cos(((q.yx * k) + float2(t, 1.7000000476837158203125 - t)) + float2(0.89999997615814208984375 * k)) * (((0.7799999713897705078125 + (0.17000000178813934326171875 * _182.u[6].w)) + (0.0900000035762786865234375 * _182.u[5].z)) / k));
        float param_1 = 0.4900000095367431640625 + (0.01200000010430812835693359375 * _182.u[6].y);
        q = turn(param_1) * q;
    }
    float bend = (q.y * 0.730000019073486328125) + (q.x * 0.4099999964237213134765625);
    float a = sin((2.400000095367431640625 * bend) - (0.75 * t));
    float3 dye = mix(_182.u[2].xyz, _182.u[1].xyz, float3(smoothstep(-1.0, 1.0, q.x)));
    dye = mix(dye, _182.u[4].xyz, float3(0.64999997615814208984375 * smoothstep(-0.800000011920928955078125, 0.89999997615814208984375, sin(q.y + t))));
    float fold = powr(0.5 + (0.5 * a), 2.0);
    float3 c = dye * ((0.12999999523162841796875 + (0.63999998569488525390625 * fold)) + (0.100000001490116119384765625 * _182.u[5].y));
    float param_2 = a - 0.87999999523162841796875;
    float param_3 = 0.0949999988079071044921875;
    c += ((_182.u[3].xyz * (0.25 + (0.25 * _182.u[6].z))) * glow(param_2, param_3));
    float param_4 = a - 0.89999997615814208984375;
    float param_5 = 0.02099999971687793731689453125;
    c += ((mix(_182.u[1].xyz, float3(1.0), float3(0.64999997615814208984375)) * (0.2199999988079071044921875 + (0.14000000059604644775390625 * _182.u[5].w))) * glow(param_4, param_5));
    float param_6 = p.y;
    float param_7 = 0.85000002384185791015625;
    return (c * (0.449999988079071044921875 + (0.550000011920928955078125 * glow(param_6, param_7)))) + (_182.u[1].xyz * 0.070000000298023223876953125);
}

static inline __attribute__((always_inline))
float hash(thread const float2& p)
{
    float3 h = fract(p.xyx * float3(0.103100001811981201171875, 0.10300000011920928955078125, 0.097300000488758087158203125));
    h += float3(dot(h, h.yzx + float3(33.3300018310546875)));
    return fract((h.x + h.y) * h.z);
}

static inline __attribute__((always_inline))
float pixel(constant Scene& _182)
{
    return 1.0 / fast::min(_182.u[0].x, _182.u[0].y);
}

static inline __attribute__((always_inline))
float stars(thread const float2& p, thread const float& density, constant Scene& _182)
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
    float w = fast::max(size, (pixel(_182) * density) * 0.4000000059604644775390625);
    float flare = 0.680000007152557373046875 + (0.319999992847442626953125 * sin((_182.u[0].z * (0.5 + (2.0 * n))) + (n * 120.0)));
    float param_3 = d;
    float param_4 = w;
    float param_5 = d;
    float param_6 = 0.119999997317790985107421875;
    return (smoothstep(0.62999999523162841796875, 1.0, n) * flare) * (((size / w) * glow(param_3, param_4)) + (0.07500000298023223876953125 * glow(param_5, param_6)));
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
float band(thread const int& i, constant Scene& _182)
{
    return _182.u[8 + (i / 4)][spvSMod(i, 4)];
}

static inline __attribute__((always_inline))
float history(thread const float& x, thread const int& row, constant Scene& _182)
{
    float k = fast::clamp(x * 63.0, 0.0, 63.0);
    int i = int(k);
    int param = (row * 64) + i;
    int param_1 = (row * 64) + min((i + 1), 63);
    return mix(band(param, _182), band(param_1, _182), smoothstep(0.0, 1.0, fract(k)));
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
float3 nightDrive(thread const float2& p, constant Scene& _182)
{
    float horizon = -0.115000002086162567138671875;
    float sky = p.y - horizon;
    float sun = 0.1940000057220458984375 + (0.01200000010430812835693359375 * _182.u[5].x);
    float r = length(float2(p.x, sky - 0.166999995708465576171875));
    float3 pink = mix(_182.u[3].xyz, float3(1.0, 0.064000003039836883544921875, 0.3499999940395355224609375), float3(0.769999980926513671875));
    float3 blue = mix(_182.u[4].xyz, float3(0.041000001132488250732421875, 0.519999980926513671875, 1.0), float3(0.63999998569488525390625));
    float3 c = mix(_182.u[2].xyz * 0.064999997615814208984375, pink * 0.689999997615814208984375, float3(exp((-5.0) * abs(sky))));
    float param = r;
    float param_1 = 0.2899999916553497314453125;
    float2 param_2 = p + float2(_182.u[0].z * 0.0030000000260770320892333984375, 0.0);
    float param_3 = 33.0;
    c += ((pink * (0.62000000476837158203125 * glow(param, param_1))) + ((_182.u[3].xyz * 0.680000007152557373046875) * stars(param_2, param_3, _182)));
    float stripe = fract((sky * 33.0) - (_182.u[0].z * 0.20999999344348907470703125));
    float gaps = smoothstep(0.0500000007450580596923828125, 0.23999999463558197021484375, sky);
    float disc = (1.0 - smoothstep(sun - pixel(_182), sun + pixel(_182), r)) * smoothstep(0.60000002384185791015625 - (0.660000026226043701171875 * gaps), 0.63999998569488525390625 - (0.660000026226043701171875 * gaps), stripe);
    c = mix(c, mix(float3(1.0, 0.0280000008642673492431640625, 0.3400000035762786865234375), float3(1.0, 0.920000016689300537109375, 0.36000001430511474609375), float3(smoothstep(0.0350000001490116119384765625, 0.3499999940395355224609375, sky))), float3(disc));
    float side = (abs(p.x) * 2.0) * fast::min(1.0, _182.u[0].y / _182.u[0].x);
    float valley = smoothstep(0.0350000001490116119384765625, 0.4000000059604644775390625, side);
    float freq = fast::max(0.0, (side - 0.104999996721744537353515625) / 0.894999980926513671875);
    for (int i = 2; i >= 0; i--)
    {
        float layer = float(i);
        float x = (((side * (0.839999973773956298828125 + (0.0900000035762786865234375 * layer))) - (_182.u[0].z * (0.017999999225139617919921875 - (0.004999999888241291046142578125 * layer)))) + (4.0 * layer)) + (step(0.0, p.x) * 31.0);
        float param_4 = x * 5.0;
        float param_5 = x * 26.0;
        float param_6 = x * 74.0;
        float land = (((0.0240000002086162567138671875 + (0.04500000178813934326171875 * side)) + (0.092000000178813934326171875 * lineNoise(param_4))) + (0.0280000008642673492431640625 * lineNoise(param_5))) + (0.01200000010430812835693359375 * lineNoise(param_6));
        float f = freq + ((layer * (0.02300000004470348358154296875 + (0.02999999932944774627685546875 * sin(6.0 * side)))) * (1.0 - freq));
        float param_7 = f;
        int param_8 = i;
        float amp = history(param_7, param_8, _182);
        float param_9 = f;
        int param_10 = i + 1;
        float release = history(param_9, param_10, _182);
        float attack = fast::max(amp - release, 0.0);
        float param_11 = 1.0 - abs((f * 2.0) - 1.0);
        int param_12 = i;
        float harmonic = history(param_11, param_12, _182);
        float height = (land * (0.4799999892711639404296875 + (0.300000011920928955078125 * layer))) + (0.0579999983310699462890625 * layer);
        height += ((((0.1780000030994415283203125 + (0.0379999987781047821044921875 * layer)) * amp) + (0.125 * attack)) + (0.0390000008046627044677734375 * harmonic));
        float param_13 = x * 156.0;
        height += ((0.008000000379979610443115234375 + (0.014999999664723873138427734375 * amp)) * (lineNoise(param_13) - 0.5));
        float edge = (sky - 0.0170000009238719940185546875) - (valley * height);
        float width = fast::max(0.0010999999940395355224609375, fast::min(0.006000000052154064178466796875, 0.560000002384185791015625 * fwidth(edge)));
        float3 neon = mix(blue, pink, float3(0.5 * layer));
        float3 rock = (_182.u[2].xyz * (0.0900000035762786865234375 + (0.0900000035762786865234375 * layer))) + ((pink * 0.23000000417232513427734375) * exp((-19.0) * abs(sky)));
        float param_14 = edge;
        float param_15 = width;
        float trace = glow(param_14, param_15);
        float param_16 = cos((f * 3.1415927410125732421875) * 63.0);
        float rays = 0.37999999523162841796875 + (0.62000000476837158203125 * sq(param_16));
        rock += (((neon * rays) * ((0.25 + (0.14000000059604644775390625 * amp)) + attack)) * exp((-abs(edge)) * 29.0));
        c = mix(rock, c, float3(smoothstep(-width, width, edge)));
        float param_17 = edge;
        float param_18 = 0.0089999996125698089599609375 + width;
        c += ((neon * ((0.4699999988079071044921875 + (0.86000001430511474609375 * amp)) + (1.2000000476837158203125 * attack))) * (trace + (0.2700000107288360595703125 * glow(param_17, param_18))));
        float param_19 = trace;
        c += ((float3(1.0) * (0.2599999904632568359375 + (0.560000002384185791015625 * attack))) * sq(param_19));
    }
    if (sky < 0.0)
    {
        float z = 0.0670000016689300537109375 / ((-sky) + 0.001000000047497451305389404296875);
        float2 road = float2((p.x * z) * 5.0, (z - (_182.u[0].z * 0.430000007152557373046875)) - (_182.u[1].w * 0.4699999988079071044921875));
        float2 line = abs(fract((road * 6.0) + float2(0.5)) - float2(0.5));
        float fog = exp((-z) * 0.560000002384185791015625);
        float2 param_20 = float2(28.0 * p.x, (220.0 * sky) + (_182.u[0].z * 4.0));
        float reflection = _noise(param_20);
        float param_21 = p.x;
        float param_22 = 0.12999999523162841796875 - (0.17000000178813934326171875 * sky);
        float spec = glow(param_21, param_22) * (0.36000001430511474609375 + (0.579999983310699462890625 * reflection));
        c = ((_182.u[1].xyz * 0.0379999987781047821044921875) + ((pink * spec) * (0.87999999523162841796875 + sky))) + ((pink * 0.439999997615814208984375) * (1.0 - fog));
        float2 footprint = float2(30.0 * (1.0 + ((abs(p.x) * z) / 0.0670000016689300537109375)), (6.0 * z) / 0.0670000016689300537109375) * (pixel(_182) * z);
        float2 width_1 = float2(0.02099999971687793731689453125) + (footprint * 0.36000001430511474609375);
        float2 grid = line / width_1;
        float2 fade = float2(1.0) - smoothstep(float2(0.070000000298023223876953125), float2(0.75), footprint);
        float param_23 = grid.x;
        float param_24 = 1.0;
        float param_25 = grid.y;
        float param_26 = 1.0;
        float neon_1 = (glow(param_23, param_24) * fade.x) + (glow(param_25, param_26) * fade.y);
        c += (((mix(blue, pink, float3(spec)) * fog) * neon_1) * (0.769999980926513671875 + (0.3400000035762786865234375 * _182.u[5].w)));
        float lane = abs(road.x);
        float edge_1 = lane - 0.2599999904632568359375;
        float dash = step(0.4799999892711639404296875, fract(road.y * 3.0));
        c = mix(c, (c * 0.4199999868869781494140625) + (_182.u[1].xyz * 0.070000000298023223876953125), float3(1.0 - smoothstep(-0.0030000000260770320892333984375, 0.0030000000260770320892333984375, edge_1)));
        float param_27 = edge_1;
        float param_28 = 0.02199999988079071044921875;
        float param_29 = edge_1;
        float param_30 = 0.0040000001899898052215576171875;
        float param_31 = lane;
        float param_32 = 0.006000000052154064178466796875;
        c += ((((pink * glow(param_27, param_28)) + (float3(1.0) * glow(param_29, param_30))) + ((blue * dash) * glow(param_31, param_32))) * (fog * (0.87999999523162841796875 + (0.4199999868869781494140625 * _182.u[6].x))));
    }
    return c;
}

static inline __attribute__((always_inline))
float poles(thread float3& n)
{
    n = abs(n);
    for (int i = 0; i < 3; i++)
    {
        n -= (float3(-0.5, -0.809017002582550048828125, 0.309017002582550048828125) * (2.0 * fast::min(dot(n, float3(-0.5, -0.809017002582550048828125, 0.309017002582550048828125)), 0.0)));
        float3 _1314 = n;
        float2 _1316 = abs(_1314.xy);
        n.x = _1316.x;
        n.y = _1316.y;
    }
    float3 face = float3(0.0, 0.3568221032619476318359375, 0.9341723918914794921875);
    float2 v = float2(n.x, (n.y * face.z) - (n.z * face.y)) / float2(dot(n, face));
    v.y += 0.38196599483489990234375;
    v *= 3.02304553985595703125;
    float3 waves = cos(float3(v.x - (v.y * 0.577350318431854248046875), v.x + (v.y * 0.577350318431854248046875), v.y * 1.1547005176544189453125) * 6.283185482025146484375);
    float radius2 = 3.01399993896484375 - dot(waves, float3(1.0));
    float param = 1.17999994754791259765625;
    float param_1 = 1.0 / (1.0 + (radius2 / sq(param)));
    return sq(param_1);
}

static inline __attribute__((always_inline))
float ironField(thread const float3& q, thread const float& t, constant Scene& _182)
{
    float r = length(q);
    float3 n = q / float3(fast::max(9.9999997473787516355514526367188e-05, r));
    float3 wave = sin((n.yzx * float3(4.0, 5.0, 3.0)) + (float3(1.2999999523162841796875, -1.0, 0.64999997615814208984375) * t));
    float swell = dot(n, wave);
    float3 param = fast::normalize(n + (wave * 0.041000001132488250732421875));
    float _1425 = poles(param);
    float field = _1425;
    float crown = (0.2579999864101409912109375 + (0.046999998390674591064453125 * _182.u[5].x)) + (0.0390000008046627044677734375 * swell);
    float spike = (((0.046999998390674591064453125 + (0.08200000226497650146484375 * _182.u[5].y)) + (0.0670000016689300537109375 * _182.u[6].x)) + (0.039999999105930328369140625 * _182.u[5].w)) * (0.810000002384185791015625 + (0.2599999904632568359375 * swell));
    float param_1 = 0.5 + (0.5 * n.y);
    int param_2 = 1;
    spike += (0.0500000007450580596923828125 * history(param_1, param_2, _182));
    return (r - crown) - (spike * field);
}

static inline __attribute__((always_inline))
float3 ironLight(thread const float3& n, thread const float2& p, thread const float& ao, constant Scene& _182)
{
    float3 r = reflect(float3(0.0, 0.0, -1.0), n);
    float top = r.y + (r.x * 0.2199999988079071044921875);
    float param = top - 0.709999978542327880859375;
    float param_1 = 0.12999999523162841796875;
    float key = glow(param, param_1) * smoothstep(-0.89999997615814208984375, 0.20000000298023223876953125, r.z);
    float param_2 = 1.0 - abs(n.z);
    float edge = sq(param_2);
    float3 cold = mix(_182.u[4].xyz, float3(0.14000000059604644775390625, 0.63999998569488525390625, 1.0), float3(0.4799999892711639404296875));
    float3 hot = mix(_182.u[3].xyz, float3(1.0, 0.20000000298023223876953125, 0.0419999994337558746337890625), float3(0.62000000476837158203125));
    float3 c = (_182.u[1].xyz * 0.014999999664723873138427734375) + ((cold * 0.046999998390674591064453125) * (0.5 + (0.5 * n.y)));
    float param_3 = r.z + 0.569999992847442626953125;
    float param_4 = 0.310000002384185791015625;
    c += (mix(cold, hot, float3(smoothstep(-0.23000000417232513427734375, 0.60000002384185791015625, r.x))) * ((0.37999999523162841796875 * glow(param_3, param_4)) + (0.2199999988079071044921875 * edge)));
    float param_5 = r.x + 0.87000000476837158203125;
    float param_6 = 0.12999999523162841796875;
    float param_7 = r.y + 0.64999997615814208984375;
    float param_8 = 0.0540000014007091522216796875;
    c += (cold * ((0.7400000095367431640625 * glow(param_5, param_6)) + (0.9700000286102294921875 * glow(param_7, param_8))));
    float param_9 = r.x - 0.839999973773956298828125;
    float param_10 = 0.0900000035762786865234375;
    float param_11 = r.y + 0.86000001430511474609375;
    float param_12 = 0.06800000369548797607421875;
    c += (hot * ((1.12999999523162841796875 * glow(param_9, param_10)) + (0.920000016689300537109375 * glow(param_11, param_12))));
    float param_13 = top - 0.4799999892711639404296875;
    float param_14 = 0.0500000007450580596923828125;
    float param_15 = glow(param_13, param_14);
    c += (float3(1.0, 0.959999978542327880859375, 0.920000016689300537109375) * ((1.4500000476837158203125 * key) + (0.540000021457672119140625 * sq(param_15))));
    float param_16 = r.x + 0.930000007152557373046875;
    float param_17 = 0.0500000007450580596923828125;
    float param_18 = glow(param_16, param_17);
    c += (float3(0.537599980831146240234375, 0.582400023937225341796875, 0.63999998569488525390625) * sq(param_18));
    return (c * ao) + (mix(cold, hot, float3(smoothstep(-0.20000000298023223876953125, 0.20000000298023223876953125, p.x))) * (0.25 * edge));
}

static inline __attribute__((always_inline))
float spectrum(thread const float& x, constant Scene& _182)
{
    float param = x;
    int param_1 = 0;
    return history(param, param_1, _182);
}

static inline __attribute__((always_inline))
float3 ironDrops(thread const float3& bg, thread const float2& p, thread const float& t, thread const float& count, thread const float& size, constant Scene& _182)
{
    float k = floor(fract((precise::atan2(p.y, p.x) / 6.283185482025146484375) + 0.5) * count);
    float2 param = float2(k, count);
    float seed = hash(param);
    float f = fract(seed * 17.0);
    float a = (((k + 0.5) / count) - 0.5) * 6.283185482025146484375;
    float param_1 = f;
    int param_2 = 1;
    float orbit = (0.4050000011920928955078125 + (0.1940000057220458984375 * sin(((0.709999978542327880859375 * t) + (k * 31.3999996185302734375)) + (5.0 * seed)))) + (0.20999999344348907470703125 * history(param_1, param_2, _182));
    float2 q = p - (float2(cos(a), sin(a)) * orbit);
    float param_3 = seed;
    float param_4 = sq(param_3);
    float param_5 = f;
    float rad = (size * (0.0900000035762786865234375 + (0.829999983310699462890625 * sq(param_4)))) * (0.819999992847442626953125 + (0.5099999904632568359375 * spectrum(param_5, _182)));
    float d = length(q);
    if (d > ((rad * 2.0) + pixel(_182)))
    {
        return bg;
    }
    float param_6 = sin(k * 133.0);
    float blur = pixel(_182) + ((0.20999999344348907470703125 * rad) * sq(param_6));
    float param_7 = d / rad;
    float3 normal = float3(q / float2(rad), sqrt(fast::max(0.0, 1.0 - sq(param_7))));
    float3 param_8 = normal;
    float2 param_9 = p;
    float param_10 = 0.959999978542327880859375;
    float3 reflection = ironLight(param_8, param_9, param_10, _182);
    float param_11 = normal.z;
    float param_12 = 0.23000000417232513427734375;
    reflection += ((mix(_182.u[4].xyz, _182.u[3].xyz, float3(f)) * (0.4600000083446502685546875 + _182.u[5].w)) * glow(param_11, param_12));
    return mix(bg, reflection, float3(1.0 - smoothstep(rad - blur, rad + blur, d)));
}

static inline __attribute__((always_inline))
float3 ferrofluid(thread const float2& p, constant Scene& _182)
{
    float t = (0.310000002384185791015625 * _182.u[0].z) + (0.4099999964237213134765625 * _182.u[1].w);
    float r = length(p);
    float param = p.y + 0.0500000007450580596923828125;
    float param_1 = 0.23000000417232513427734375;
    float3 c = (_182.u[2].xyz * 0.0170000009238719940185546875) + ((_182.u[1].xyz * 0.119999997317790985107421875) * glow(param, param_1));
    float param_2 = r - 0.23000000417232513427734375;
    float param_3 = 0.19599999487400054931640625;
    c += ((mix(_182.u[4].xyz, _182.u[3].xyz, float3(smoothstep(-0.4000000059604644775390625, 0.4000000059604644775390625, p.x))) * 0.689999997615814208984375) * glow(param_2, param_3));
    float bound = (((0.439999997615814208984375 + (0.046999998390674591064453125 * _182.u[5].x)) + (0.10300000011920928955078125 * _182.u[5].y)) + (0.083999998867511749267578125 * _182.u[6].x)) + (0.0500000007450580596923828125 * _182.u[5].w);
    if (r < bound)
    {
        float param_4 = 0.4799999892711639404296875 * t;
        float2x2 orbit = turn(param_4);
        float param_5 = 0.310000002384185791015625 * t;
        float2x2 tilt = turn(param_5);
        float3 q = float3(p, sqrt((bound * bound) - (r * r)));
        float3 _1911 = q;
        float2 _1913 = orbit * _1911.xz;
        q.x = _1913.x;
        q.z = _1913.y;
        float3 _1919 = q;
        float2 _1921 = tilt * _1919.yz;
        q.y = _1921.x;
        q.z = _1921.y;
        float3 ray = float3(0.0, 0.0, -1.0);
        float3 _1928 = ray;
        float2 _1930 = orbit * _1928.xz;
        ray.x = _1930.x;
        ray.z = _1930.y;
        float3 _1936 = ray;
        float2 _1938 = tilt * _1936.yz;
        ray.y = _1938.x;
        ray.z = _1938.y;
        float d = 0.0;
        for (int i = 0; i < 70; i++)
        {
            float3 param_6 = q;
            float param_7 = t;
            d = ironField(param_6, param_7, _182);
            bool _1960 = d < 0.0004499999922700226306915283203125;
            bool _1968;
            if (!_1960)
            {
                _1968 = dot(q, ray) > 0.2199999988079071044921875;
            }
            else
            {
                _1968 = _1960;
            }
            if (_1968)
            {
                break;
            }
            q += (ray * fast::clamp(d * 0.189999997615814208984375, 0.00120000005699694156646728515625, 0.01400000043213367462158203125 + fast::max(0.0, d - 0.2199999988079071044921875)));
        }
        if (d < 0.00150000001303851604461669921875)
        {
            float2 e = float2(0.001000000047497451305389404296875, 0.0);
            float3 param_8 = q + e.xyy;
            float param_9 = t;
            float3 param_10 = q - e.xyy;
            float param_11 = t;
            float3 param_12 = q + e.yxy;
            float param_13 = t;
            float3 param_14 = q - e.yxy;
            float param_15 = t;
            float3 param_16 = q + e.yyx;
            float param_17 = t;
            float3 param_18 = q - e.yyx;
            float param_19 = t;
            float3 n = fast::normalize(float3(ironField(param_8, param_9, _182) - ironField(param_10, param_11, _182), ironField(param_12, param_13, _182) - ironField(param_14, param_15, _182), ironField(param_16, param_17, _182) - ironField(param_18, param_19, _182)));
            float ao = 0.23999999463558197021484375 + (0.7599999904632568359375 * smoothstep(0.20999999344348907470703125, 0.38999998569488525390625, length(q) - (0.039999999105930328369140625 * _182.u[5].x)));
            float3 _2061 = n;
            float2 _2063 = _2061.yz * tilt;
            n.y = _2063.x;
            n.z = _2063.y;
            float3 _2069 = n;
            float2 _2071 = _2069.xz * orbit;
            n.x = _2071.x;
            n.z = _2071.y;
            float3 param_20 = n;
            float2 param_21 = p;
            float param_22 = ao;
            c = mix(ironLight(param_20, param_21, param_22, _182), c, float3(smoothstep(0.039999999105930328369140625, 0.2199999988079071044921875, dot(q, ray))));
        }
    }
    if (r > 0.17000000178813934326171875)
    {
        float param_23 = 0.2199999988079071044921875 * t;
        float3 param_24 = c;
        float2 param_25 = turn(param_23) * p;
        float param_26 = t;
        float param_27 = 37.0;
        float param_28 = 0.026000000536441802978515625;
        c = ironDrops(param_24, param_25, param_26, param_27, param_28, _182);
        float param_29 = (-0.310000002384185791015625) * t;
        float3 param_30 = c;
        float2 param_31 = turn(param_29) * p;
        float param_32 = t;
        float param_33 = 74.0;
        float param_34 = 0.0130000002682209014892578125;
        c = ironDrops(param_30, param_31, param_32, param_33, param_34, _182);
    }
    return c;
}

static inline __attribute__((always_inline))
float3 interference(thread float2& p, constant Scene& _182)
{
    float t = (0.38999998569488525390625 * _182.u[0].z) + (0.519999980926513671875 * _182.u[1].w);
    p *= (1.0299999713897705078125 - (0.092000000178813934326171875 * _182.u[5].x));
    float r = length(p);
    float a = precise::atan2(p.y, p.x + ((r == 0.0) ? 9.9999997473787516355514526367188e-05 : 0.0)) + (t * 0.20999999344348907470703125);
    float w = (r * 12.0) + (0.64999997615814208984375 * sin(t + (r * 4.0)));
    float param = 0.25;
    int param_1 = 2;
    float bend = (cos(6.0 * a) * (0.2800000011920928955078125 + (0.3300000131130218505859375 * history(param, param_1, _182)))) + (0.20999999344348907470703125 * sin((12.0 * a) - (w * 0.4799999892711639404296875)));
    float ang = (a + (0.114000000059604644775390625 * sin(w - t))) + ((0.032999999821186065673828125 + (0.02099999971687793731689453125 * _182.u[5].z)) * sin((6.0 * a) + (0.2199999988079071044921875 * t)));
    float h = 0.5 + (0.5 * sin(6.0 * ang));
    float param_2 = 0.62000000476837158203125;
    int param_3 = 1;
    float param_4 = 0.37999999523162841796875;
    int param_5 = 2;
    float param_6 = 0.7200000286102294921875;
    float f = (((0.550000011920928955078125 * history(param_2, param_3, _182)) * sin((18.0 * ang) + t)) + ((0.36000001430511474609375 * history(param_4, param_5, _182)) * cos((30.0 * ang) - w))) + ((0.17000000178813934326171875 * spectrum(param_6, _182)) * cos((48.0 * ang) + w));
    float b = cos((6.0 * ang) + (0.60000002384185791015625 * cos(w + t))) * (1.07000005245208740234375 + (0.4699999988079071044921875 * _182.u[5].y));
    float c = (cos(((w - t) + b) - (0.5 * bend)) + cos(((w * 1.41999995708465576171875) + (1.230000019073486328125 * b)) + (t * 0.37000000476837158203125))) + (0.25 * cos((18.0 * ang) + (2.0 * w)));
    float d = sin((w + (t * 0.7200000286102294921875)) - (1.60000002384185791015625 * bend)) - sin(((12.0 * ang) - (w * 0.540000021457672119140625)) + (0.25 * t));
    float field = (((c * d) * 0.5) + (0.10999999940395355224609375 * cos((18.0 * a) + w))) + (0.2700000107288360595703125 * f);
    float envelope = abs((((r - 0.310000002384185791015625) - (0.0489999987185001373291015625 * b)) - (0.032999999821186065673828125 * d)) - (0.041000001132488250732421875 * f));
    float phase = ((field * 6.0) + (4.0 * sin(w + (0.87000000476837158203125 * d)))) - (0.800000011920928955078125 * t);
    float3 hue = float3(0.519999980926513671875) + (cos((((float3(0.20000000298023223876953125, 2.400000095367431640625, 4.400000095367431640625) + float3(0.85000002384185791015625 * c)) + float3(1.2000000476837158203125 * d)) + float3(0.5 * _182.u[6].y)) + float3(t * 0.569999992847442626953125)) * 0.4799999892711639404296875);
    float3 dye = mix(hue, mix(_182.u[4].xyz, _182.u[3].xyz, float3(h)), float3(0.23999999463558197021484375));
    float ridge = sin(phase);
    float aa = fwidth(phase);
    float stroke = 0.078000001609325408935546875 + (0.3300000131130218505859375 * aa);
    float param_7 = ridge;
    float param_8 = stroke;
    float param_9 = ridge;
    float param_10 = 0.4000000059604644775390625;
    float lines = ((0.680000007152557373046875 + (0.63999998569488525390625 * _182.u[5].w)) * (glow(param_7, param_8) + (0.180000007152557373046875 * glow(param_9, param_10)))) / (1.0 + (0.800000011920928955078125 * aa));
    float hair = 0.5 + (0.5 * cos((phase * 4.0) + (0.62000000476837158203125 * d)));
    float param_11 = envelope;
    float param_12 = 0.14000000059604644775390625 + (0.046999998390674591064453125 * _182.u[5].z);
    float local = (1.2400000095367431640625 * glow(param_11, param_12)) + 0.14000000059604644775390625;
    float3 col = (_182.u[1].xyz * 0.02099999971687793731689453125) + ((dye * lines) * local);
    float param_13 = hair;
    col += ((((dye * 0.2899999916553497314453125) * sq(param_13)) * local) / float3(1.0 + (4.0 * aa)));
    float loop = sin((((1.60000002384185791015625 * w) + (1.10000002384185791015625 * c)) + (1.41999995708465576171875 * d)) - (0.37999999523162841796875 * t));
    float param_14 = loop;
    float param_15 = 0.25;
    float param_16 = loop;
    float param_17 = 0.054999999701976776123046875;
    float filaments = (0.319999992847442626953125 * glow(param_14, param_15)) + (1.14999997615814208984375 * glow(param_16, param_17));
    float param_18 = field;
    float param_19 = 0.5099999904632568359375;
    col += (((mix(dye, float3(0.910000026226043701171875, 0.949999988079071044921875, 1.0), float3(0.4799999892711639404296875)) * filaments) * local) * (0.5 + (0.4600000083446502685546875 * glow(param_18, param_19))));
    float param_20 = c;
    float param_21 = 0.0570000000298023223876953125;
    float param_22 = d;
    float param_23 = 0.449999988079071044921875;
    col += ((((mix(_182.u[3].xyz, float3(1.0), float3(0.769999980926513671875)) * (0.85000002384185791015625 + _182.u[6].x)) * glow(param_20, param_21)) * glow(param_22, param_23)) * local);
    return col * smoothstep(0.0, fast::max(0.02199999988079071044921875, pixel(_182) * 16.0), r);
}

static inline __attribute__((always_inline))
float3 glassNormal(thread float2& p, thread const float& t)
{
    float2 dx = float2(1.0, 0.0);
    float2 dy = float2(0.0, 1.0);
    float param = 0.839999973773956298828125;
    float2x2 m = turn(param);
    for (int i = 0; i < 4; i++)
    {
        float k = float(i);
        float2 a = (p.yx + float2(t, (-t) * 0.810000002384185791015625)) + float2(0.60000002384185791015625 * k);
        float2 slope = cos(a) * (0.86000001430511474609375 - (0.100000001490116119384765625 * k));
        p += (sin(a) * (0.86000001430511474609375 - (0.100000001490116119384765625 * k)));
        dx += (slope * dx.yx);
        dy += (slope * dy.yx);
        p = (m * p) * 1.309999942779541015625;
        dx = (m * dx) * 1.309999942779541015625;
        dy = (m * dy) * 1.309999942779541015625;
    }
    float2 z = (cos(p + float2(0.63999998569488525390625 * t)) * 0.1640000045299530029296875) + (sin((p * 3.0) + float2(t)) * 0.01899999938905239105224609375);
    return fast::normalize(float3(dot(dx, z), dot(dy, z), 1.0));
}

static inline __attribute__((always_inline))
float3 furnace(thread const float3& r, thread const float& dispersion, constant Scene& _182)
{
    float3 blue = mix(_182.u[4].xyz, float3(0.0500000007450580596923828125, 0.38999998569488525390625, 1.0), float3(0.64999997615814208984375));
    float3 gold = mix(_182.u[3].xyz, float3(1.0, 0.4099999964237213134765625, 0.061999998986721038818359375), float3(0.819999992847442626953125));
    float a = r.y + (0.3499999940395355224609375 * r.x);
    float b = r.x - (0.37000000476837158203125 * r.z);
    float3 split = float3(-0.0460000000894069671630859375, 0.0, 0.06800000369548797607421875) * dispersion;
    float param = a + 0.4000000059604644775390625;
    float param_1 = 0.2199999988079071044921875;
    float param_2 = a - 0.60000002384185791015625;
    float param_3 = 0.25;
    float3 c = ((_182.u[2].xyz * 0.0199999995529651641845703125) + ((gold * 0.25) * glow(param, param_1))) + ((blue * 0.36000001430511474609375) * glow(param_2, param_3));
    float param_4 = a + 0.560000002384185791015625;
    float param_5 = 0.07999999821186065673828125;
    float param_6 = b - 0.62999999523162841796875;
    float param_7 = 0.071000002324581146240234375;
    c += (gold * ((1.14999997615814208984375 * glow(param_4, param_5)) + (0.959999978542327880859375 * glow(param_6, param_7))));
    float param_8 = b + 0.670000016689300537109375;
    float param_9 = 0.07999999821186065673828125;
    c += (blue * glow(param_8, param_9));
    float3 line = (float3(a + 0.430000007152557373046875) + split) / float3(0.0430000014603137969970703125);
    c += (float3(1.37000000476837158203125, 1.2604000568389892578125, 0.93159997463226318359375) / (float3(1.0) + (line * line)));
    line = (float3(b + 0.589999973773956298828125) + split) / float3(0.0309999994933605194091796875);
    c += (float3(0.966000020503997802734375, 1.0924999713897705078125, 1.14999997615814208984375) / (float3(1.0) + (line * line)));
    float param_10 = a - 0.589999973773956298828125;
    float param_11 = 0.0610000006854534149169921875;
    float param_12 = a - 0.4000000059604644775390625;
    float param_13 = 0.01600000075995922088623046875;
    c += (float3(0.839999973773956298828125, 0.949999988079071044921875, 1.0) * ((1.230000019073486328125 * glow(param_10, param_11)) + (0.569999992847442626953125 * glow(param_12, param_13))));
    return c;
}

static inline __attribute__((always_inline))
float3 moltenGlass(thread const float2& p, constant Scene& _182)
{
    float t = (0.20999999344348907470703125 * _182.u[0].z) + (0.319999992847442626953125 * _182.u[1].w);
    float param = 0.4699999988079071044921875 + (0.1599999964237213134765625 * sin(0.4699999988079071044921875 * t));
    float2 q = (turn(param) * p) * (2.9100000858306884765625 - (0.25 * _182.u[5].x));
    float param_1 = 0.62000000476837158203125;
    int param_2 = 1;
    q += (sin((q.yx * 6.0) + float2(t * 2.0)) * ((0.02199999988079071044921875 * _182.u[6].x) + (0.01400000043213367462158203125 * history(param_1, param_2, _182))));
    float param_3 = 0.2700000107288360595703125;
    int param_4 = 2;
    q += (cos(q.yx + float2(t)) * (0.20999999344348907470703125 + (0.0900000035762786865234375 * history(param_3, param_4, _182))));
    float2 param_5 = q;
    float param_6 = t;
    float3 _2874 = glassNormal(param_5, param_6);
    float3 n = _2874;
    float3 ray = fast::normalize(float3(p * 0.430000007152557373046875, -1.0));
    float3 through = refract(ray, n, 0.67599999904632568359375);
    float2 param_7 = ((q * 0.7200000286102294921875) + (through.xy * (0.5299999713897705078125 + (0.14000000059604644775390625 * _182.u[5].z)))) + float2(8.0);
    float param_8 = (-0.7400000095367431640625) * t;
    float3 _2907 = glassNormal(param_7, param_8);
    float3 rear = _2907;
    float3 second = refract(through, rear, 1.2599999904632568359375);
    float rim = 1.0 - abs(dot(n, ray));
    float edge = 1.0 - abs(dot(through, rear));
    float3 param_9 = reflect(ray, n);
    float param_10 = rim;
    float3 c = furnace(param_9, param_10, _182) * (0.3499999940395355224609375 + (0.430000007152557373046875 * rim));
    float3 param_11 = reflect(through, rear);
    float param_12 = edge * 1.39999997615814208984375;
    float3 lit = furnace(param_11, param_12, _182);
    if (dot(second, second) > 0.00999999977648258209228515625)
    {
        float3 param_13 = second;
        float param_14 = (0.7599999904632568359375 + (0.64999997615814208984375 * _182.u[5].w)) * (0.2599999904632568359375 + edge);
        lit = mix(furnace(param_13, param_14, _182), lit, float3(0.12999999523162841796875 + (0.87000000476837158203125 * smoothstep(0.12999999523162841796875, 0.3910000026226043701171875, edge))));
    }
    c += (lit * (0.7200000286102294921875 - (0.430000007152557373046875 * rim)));
    return c * (float3(0.5299999713897705078125) + (c * 0.5));
}

static inline __attribute__((always_inline))
float3 feedback(thread const float2& p, constant Scene& _182)
{
    float t = (_182.u[0].z * 0.1500000059604644775390625) + (_182.u[1].w * 0.2700000107288360595703125);
    float param = 0.310000002384185791015625 * t;
    float2 z = turn(param) * p;
    z *= ((1.34000003337860107421875 - (0.06800000369548797607421875 * _182.u[5].x)) - (0.0350000001490116119384765625 * _182.u[6].x));
    z += (float2(sin(t), cos(0.709999978542327880859375 * t)) * 0.07999999821186065673828125);
    float param_1 = 0.449999988079071044921875 + (0.17499999701976776123046875 * cos(t));
    float2x2 twist = turn(param_1);
    float3 c = float3(0.0);
    float weight = 1.0;
    float footprint = pixel(_182);
    for (int i = 0; i < 13; i++)
    {
        float k = float(i);
        float param_2 = 0.12999999523162841796875 + mod(k * 0.277000010013580322265625, 0.819999992847442626953125);
        int param_3 = min((i / 2), 3);
        float note = history(param_2, param_3, _182);
        z = sqrt((z * z) + float2(0.00028000000747852027416229248046875));
        float zoom = 1.2599999904632568359375 / (0.115000002086162567138671875 + dot(z, z));
        z = ((twist * z) * zoom) - float2(1.11000001430511474609375 + (0.11200000345706939697265625 * sin(t * 0.5099999904632568359375)), 0.769999980926513671875 + (0.2199999988079071044921875 * cos(0.62999999523162841796875 * t)));
        footprint *= zoom;
        float2 q = z + (sin((z.yx * 2.099999904632568359375) + (float2(0.60000002384185791015625, -0.800000011920928955078125) * t)) * 0.2199999988079071044921875);
        float radius = length(q);
        float orbit = (radius - 0.540000021457672119140625) - (0.12999999523162841796875 * note);
        float strand = (q.x + (0.180000007152557373046875 * cos((q.y * 5.0) + t))) - (0.1599999964237213134765625 * note);
        float phase = ((1.10000002384185791015625 * k) + (1.2000000476837158203125 * orbit)) - t;
        float3 hue = mix(mix(_182.u[2].xyz, float3(0.37999999523162841796875, 0.070000000298023223876953125, 1.0), float3(0.680000007152557373046875)), mix(_182.u[4].xyz, float3(0.119999997317790985107421875, 1.0, 0.86000001430511474609375), float3(0.560000002384185791015625)), float3(0.5 + (0.5 * sin(phase))));
        float param_4 = 0.5 + (0.5 * cos((phase * 0.37000000476837158203125) + (0.4000000059604644775390625 * t)));
        hue = mix(hue, float3(1.0, 0.23999999463558197021484375, 0.03599999845027923583984375), float3(0.959999978542327880859375 * sq(param_4)));
        float w = 0.007000000216066837310791015625 + (0.4099999964237213134765625 * footprint);
        float focus = 1.0 / (1.0 + (1.7999999523162841796875 * footprint));
        float param_5 = orbit;
        float param_6 = w;
        float line = (glow(param_5, param_6) * 0.008000000379979610443115234375) / w;
        float param_7 = orbit;
        float param_8 = 0.134000003337860107421875;
        float halo = glow(param_7, param_8);
        float param_9 = sin((orbit * 40.0) + (t * 2.0));
        float param_10 = 0.189999997615814208984375;
        float hair = glow(param_9, param_10) / (1.0 + (38.0 * footprint));
        c += (((((hue + float3(0.300000011920928955078125)) * line) + ((hue * halo) * (0.1599999964237213134765625 + (0.449999988079071044921875 * hair)))) * (weight * focus)) * (0.769999980926513671875 + (0.680000007152557373046875 * note)));
        float param_11 = strand;
        float param_12 = w;
        float param_13 = strand;
        float param_14 = 0.0610000006854534149169921875;
        float flare = (((glow(param_11, param_12) * 0.007000000216066837310791015625) / w) * (0.2800000011920928955078125 + (0.660000026226043701171875 * note))) + (0.092000000178813934326171875 * glow(param_13, param_14));
        c += (((hue * focus) * flare) * (0.4799999892711639404296875 + (0.9900000095367431640625 * halo)));
        weight *= 0.939999997615814208984375;
    }
    return c * (float3(0.62000000476837158203125) + (c * 0.769999980926513671875));
}

static inline __attribute__((always_inline))
float3 silk(thread float2& p, constant Scene& _182)
{
    float t = (0.1369999945163726806640625 * _182.u[0].z) + (0.24500000476837158203125 * _182.u[1].w);
    float param = length(p);
    float param_1 = 0.550000011920928955078125;
    float3 c = (_182.u[2].xyz * 0.0350000001490116119384765625) + ((_182.u[1].xyz * 0.0500000007450580596923828125) * glow(param, param_1));
    if (_182.u[0].x < _182.u[0].y)
    {
        p = float2(p.y, -p.x);
    }
    float param_2 = (0.310000002384185791015625 * cos(0.519999980926513671875 * t)) + 0.119999997317790985107421875;
    float2 q = turn(param_2) * p;
    q += (cos((q.yx * 2.2999999523162841796875) + float2(t, (-0.61000001430511474609375) * t)) * 0.180000007152557373046875);
    q += (sin((q.yx * 4.400000095367431640625) + float2((-1.60000002384185791015625) * t, t)) * 0.07400000095367431640625);
    q += (sin((q.yx * 9.0) - float2(4.0 * t)) * (0.017999999225139617919921875 * _182.u[6].x));
    float _3603;
    float _3658;
    for (int i = 0; i < 2; i++)
    {
        float k = float(i + 1);
        float param_3 = 0.23999999463558197021484375 * k;
        int param_4 = 3 - i;
        float air = history(param_3, param_4, _182);
        float x = q.x + ((0.09399999678134918212890625 + (0.0540000014007091522216796875 * air)) * sin(((5.0 * q.y) + (1.39999997615814208984375 * k)) + t));
        float wave = ((x * 3.599999904632568359375) - (0.829999983310699462890625 * t)) + (k * 2.0);
        float curl = ((2.900000095367431640625 * x) + (0.7400000095367431640625 * t)) + (0.64999997615814208984375 * k);
        float phase = ((4.599999904632568359375 * x) + (1.7000000476837158203125 * t)) + (0.839999973773956298828125 * k);
        float curve = sin(wave);
        float edge = (0.263000011444091796875 + (0.12899999320507049560546875 * cos(curl))) + (0.0540000014007091522216796875 * _182.u[5].x);
        float bulge = 0.1509999930858612060546875 + (0.0529999993741512298583984375 * air);
        float breath = 0.068999998271465301513671875 + (0.0379999987781047821044921875 * _182.u[6].z);
        float center = ((bulge * curve) + (0.1599999964237213134765625 * (k - 1.5))) + (breath * sin(phase));
        float height = q.y - center;
        float orbit = (((2.0 * x) + (1.07000005245208740234375 * curve)) + (t * 0.7200000286102294921875)) - (1.60000002384185791015625 * k);
        float d = abs(height) - edge;
        float aa = fast::max(0.001700000022538006305694580078125, fwidth(d) * 0.769999980926513671875);
        float inside = 1.0 - smoothstep(-aa, aa, d);
        float param_5 = d;
        float param_6 = 0.04500000178813934326171875;
        float param_7 = d;
        float param_8 = 0.008000000379979610443115234375;
        float param_9 = d;
        float param_10 = aa;
        float rim = ((0.2899999916553497314453125 * glow(param_5, param_6)) + (0.4000000059604644775390625 * glow(param_7, param_8))) + (0.23999999463558197021484375 * glow(param_9, param_10));
        float h = fast::clamp(height / edge, -1.0, 1.0);
        float offset = asin(h);
        float2 lamp = float2(cos((0.62999999523162841796875 * t) + k), sin((0.62999999523162841796875 * t) + k));
        float slope = (((bulge * 3.599999904632568359375) * cos(wave)) + ((breath * 4.599999904632568359375) * cos(phase))) - ((0.3740999996662139892578125 * h) * sin(curl));
        float torsion = ((2.0 + (3.8519999980926513671875 * cos(wave))) * edge) * sqrt(fast::max(0.0, 1.0 - (h * h)));
        for (int j = 0; j < 2; j++)
        {
            if (j == 0)
            {
                _3603 = 3.1415927410125732421875 - offset;
            }
            else
            {
                _3603 = offset;
            }
            float theta = _3603;
            float yarn = (theta - orbit) / 6.283185482025146484375;
            float across = fract(yarn + 0.5) - 0.5;
            float coverage = 1.0 - smoothstep(0.14000000059604644775390625, 0.4900000095367431640625, abs(across));
            float param_11 = 0.5 + across;
            int param_12 = 1 - i;
            float detail = history(param_11, param_12, _182);
            float ripple = sin(((19.0 * across) + (1.230000019073486328125 * curve)) - t);
            float fiber = (across * 135.0) + (1.2599999904632568359375 * ripple);
            float footprint = fwidth(fiber);
            if (j == 0)
            {
                _3658 = -torsion;
            }
            else
            {
                _3658 = torsion;
            }
            float2 tangent = fast::normalize(float2(1.0, slope + _3658));
            float param_13 = dot(tangent, lamp);
            float param_14 = 0.2599999904632568359375;
            float shine = glow(param_13, param_14);
            detail = mix(detail, air, smoothstep(0.699999988079071044921875, 2.0, footprint));
            float focus = (1.0 - smoothstep(0.319999992847442626953125, 0.819999992847442626953125, footprint)) * (0.5 + (0.5 * float(j)));
            float param_15 = fiber;
            float strand = lineNoise(param_15);
            float sheen = 0.5 + (0.5 * sin((((8.3999996185302734375 * x) - (2.2999999523162841796875 * t)) + (16.0 * across)) + k));
            float param_16 = 0.5099999904632568359375 * footprint;
            float width = sqrt(0.0089999996125698089599609375 + sq(param_16));
            float param_17 = strand;
            float param_18 = fract(fiber + 0.5) - 0.5;
            float param_19 = width;
            float streak = ((sq(param_17) * strand) * glow(param_18, param_19)) * fast::min(1.0, 0.14000000059604644775390625 / width);
            float luster = (0.3300000131130218505859375 + (0.7200000286102294921875 * detail)) * (0.5299999713897705078125 + (0.3400000035762786865234375 * ripple));
            float gleam = (shine * (0.0900000035762786865234375 + (0.769999980926513671875 * sheen))) * ((0.4000000059604644775390625 + (0.430000007152557373046875 * _182.u[5].w)) + (0.4199999868869781494140625 * detail));
            float3 dye = mix(_182.u[1].xyz, _182.u[4].xyz, float3(0.5 + (0.5 * sin((k + (7.80000019073486328125 * across)) - (0.64999997615814208984375 * t)))));
            float param_20 = 0.5 + (0.5 * curve);
            dye = mix(dye, _182.u[3].xyz, float3(0.62999999523162841796875 * sq(param_20)));
            dye *= (float3(0.829999983310699462890625) + (cos(float3(((1.28999996185302734375 * k) + (3.099999904632568359375 * across)) + (0.5299999713897705078125 * t)) + float3(0.4699999988079071044921875, 2.2999999523162841796875, 4.5799999237060546875)) * 0.3300000131130218505859375));
            float3 sheet = (dye * ((0.189999997615814208984375 + luster) + ((0.4600000083446502685546875 * (strand - 0.5)) * focus))) * ((0.7200000286102294921875 + (0.12999999523162841796875 * k)) + (0.2199999988079071044921875 * float(j)));
            sheet += ((float3(0.2899999916553497314453125) + dye) * gleam);
            sheet += (((((dye + float3(0.63999998569488525390625)) * ((0.319999992847442626953125 + (0.5099999904632568359375 * _182.u[5].w)) + (0.550000011920928955078125 * detail))) * focus) * streak) * (0.4799999892711639404296875 + sheen));
            c *= (1.0 - ((0.680000007152557373046875 * coverage) * inside));
            c += ((((sheet * inside) * 0.7200000286102294921875) + (((dye + float3(0.1599999964237213134765625)) * rim) * ((0.61000001430511474609375 + (0.430000007152557373046875 * sheen)) + (0.569999992847442626953125 * gleam)))) * coverage);
        }
    }
    return c;
}

fragment main0_out main0(constant Scene& _182 [[buffer(0)]], float4 gl_FragCoord [[position]])
{
    main0_out out = {};
    float2 uv = (gl_FragCoord.xy - _182.u[7].zw) / _182.u[0].xy;
    uv.y = 1.0 - uv.y;
    float2 scale = _182.u[0].xy / float2(fast::min(_182.u[0].x, _182.u[0].y));
    float2 p = (uv - float2(0.5)) * scale;
    int scene = int(_182.u[7].y);
    float3 c;
    switch (scene)
    {
        case 1:
        {
            float2 param = p;
            c = nightDrive(param, _182);
            break;
        }
        case 2:
        {
            float2 param_1 = p;
            c = ferrofluid(param_1, _182);
            break;
        }
        case 3:
        {
            float2 param_2 = p;
            float3 _3951 = interference(param_2, _182);
            c = _3951;
            break;
        }
        case 4:
        {
            float2 param_3 = p;
            c = moltenGlass(param_3, _182);
            break;
        }
        case 5:
        {
            float2 param_4 = p;
            c = feedback(param_4, _182);
            break;
        }
        case 6:
        {
            float2 param_5 = p;
            float3 _3963 = silk(param_5, _182);
            c = _3963;
            break;
        }
        default:
        {
            float2 param_6 = p;
            float3 _3967 = liquid(param_6, _182);
            c = _3967;
            break;
        }
    }
    float vignette = 1.0 - (0.449999988079071044921875 * dot(uv - float2(0.5), uv - float2(0.5)));
    float2 param_7 = gl_FragCoord.xy;
    float grain = (hash(param_7) - 0.5) / 65.0;
    float section = (_182.u[7].x == 1.0) ? 1.0 : 0.839999973773956298828125;
    out.color = float4((((c * vignette) * section) * (1.0 - (0.709999978542327880859375 * _182.u[0].w))) + float3(grain), 1.0);
    return out;
}
"""#
}
