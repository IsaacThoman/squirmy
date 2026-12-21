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

struct Scene
{
    float4 u[11];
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
float3 aura(thread float2& p, constant Scene& _75)
{
    float t = _75.u[0].z * 0.189999997615814208984375;
    float param = 0.36000001430511474609375 + (0.23000000417232513427734375 * sin(0.550000011920928955078125 * t));
    p = (turn(param) * p) * (2.0 - (0.1599999964237213134765625 * _75.u[6].x));
    p += float2((0.0419999994337558746337890625 * _75.u[7].x) * sin((15.0 * length(p)) - (t * 14.0)));
    float2 q = p;
    for (int i = 1; i <= 5; i++)
    {
        float k = float(i);
        q += (cos(((q.yx * k) + float2(t, 1.7000000476837158203125 - t)) + float2(0.89999997615814208984375 * k)) * (((0.7799999713897705078125 + (0.17000000178813934326171875 * _75.u[8].z)) + (0.0900000035762786865234375 * _75.u[6].z)) / k));
        float param_1 = 0.4900000095367431640625 + (0.01200000010430812835693359375 * _75.u[7].y);
        q = turn(param_1) * q;
    }
    float bend = (q.y * 0.730000019073486328125) + (q.x * 0.4099999964237213134765625);
    float a = sin((2.400000095367431640625 * bend) - (0.75 * t));
    float3 dye = mix(_75.u[3].xyz, _75.u[2].xyz, float3(smoothstep(-1.0, 1.0, q.x)));
    dye = mix(dye, _75.u[5].xyz, float3(0.64999997615814208984375 * smoothstep(-0.800000011920928955078125, 0.89999997615814208984375, sin(q.y + t))));
    float fold = powr(0.5 + (0.5 * a), 2.0);
    float3 c = dye * ((0.12999999523162841796875 + (0.63999998569488525390625 * fold)) + (0.100000001490116119384765625 * _75.u[6].y));
    float param_2 = a - 0.87999999523162841796875;
    float param_3 = 0.0949999988079071044921875;
    c += ((_75.u[4].xyz * (0.25 + (0.25 * _75.u[7].w))) * glow(param_2, param_3));
    float param_4 = a - 0.89999997615814208984375;
    float param_5 = 0.02099999971687793731689453125;
    c += ((mix(_75.u[2].xyz, float3(1.0), float3(0.64999997615814208984375)) * (0.2199999988079071044921875 + (0.14000000059604644775390625 * _75.u[6].w))) * glow(param_4, param_5));
    float param_6 = p.y;
    float param_7 = 0.85000002384185791015625;
    return (c * (0.449999988079071044921875 + (0.550000011920928955078125 * glow(param_6, param_7)))) + (_75.u[2].xyz * 0.070000000298023223876953125);
}

static inline __attribute__((always_inline))
float radius(thread const float2& p)
{
    return fast::max(9.9999997473787516355514526367188e-05, length(p));
}

static inline __attribute__((always_inline))
float pulse(constant Scene& _75)
{
    float _86;
    if (_75.u[8].y < 0.0)
    {
        _86 = _75.u[7].x;
    }
    else
    {
        _86 = exp((-6.0) * _75.u[8].x);
    }
    return _86;
}

static inline __attribute__((always_inline))
float3 prior(thread float2& uv, constant Scene& _75, texture2d<float> previousTex, sampler previousTexSmplr)
{
    uv.y = 1.0 - uv.y;
    return previousTex.sample(previousTexSmplr, uv).xyz * _75.u[1].z;
}

static inline __attribute__((always_inline))
float3 warp(thread const float2& p, thread const float2& uv, thread const float2& scale, constant Scene& _75, texture2d<float> previousTex, sampler previousTexSmplr)
{
    float t = _75.u[0].z * 0.699999988079071044921875;
    float2 param = p;
    float r = radius(param);
    float a = precise::atan2(p.y, p.x + 9.9999997473787516355514526367188e-06);
    float _449;
    if (_75.u[8].y < 0.0)
    {
        _449 = _75.u[0].z * 1.7999999523162841796875;
    }
    else
    {
        _449 = _75.u[8].y;
    }
    float phrase = floor(_449 / 16.0);
    float direction = 1.0 - (2.0 * mod(floor(phrase * 0.5), 2.0));
    float k = 3.0 + mod(phrase, 5.0);
    float spin = direction * ((0.3400000035762786865234375 + (0.2700000107288360595703125 * sin((7.0 * r) - (1.2999999523162841796875 * t)))) + (0.2899999916553497314453125 * _75.u[6].y));
    float param_1 = _75.u[0].w * spin;
    float2 flow = (turn(param_1) * p) * exp((-_75.u[0].w) * ((0.3300000131130218505859375 + (0.4900000095367431640625 * _75.u[6].y)) + ((0.07999999821186065673828125 + (0.100000001490116119384765625 * _75.u[8].w)) * pulse(_75))));
    flow += (sin((flow.yx * 11.0) + float2(t)) * (0.0379999987781047821044921875 * _75.u[0].w));
    float2 tex = float2(0.5) + (flow / scale);
    float2 offset = (tex - float2(0.5)) * ((0.001000000047497451305389404296875 + (0.0030000000260770320892333984375 * _75.u[6].w)) + (0.00200000009499490261077880859375 * _75.u[7].z));
    float2 param_2 = tex + offset;
    float3 _566 = prior(param_2, _75, previousTex, previousTexSmplr);
    float2 param_3 = tex;
    float3 _570 = prior(param_3, _75, previousTex, previousTexSmplr);
    float2 param_4 = tex - offset;
    float3 _576 = prior(param_4, _75, previousTex, previousTexSmplr);
    float3 old = float3(_566.x, _570.y, _576.z);
    old *= exp((-_75.u[0].w) * (0.829999983310699462890625 + (0.60000002384185791015625 * r)));
    float petals = cos(((a * k) + (direction * t)) + (2.0 * sin((8.0 * r) - t)));
    float ring = (((0.20499999821186065673828125 + (0.0379999987781047821044921875 * sin(t * 1.89999997615814208984375))) + (0.0419999994337558746337890625 * _75.u[6].y)) + (0.086000002920627593994140625 * petals)) + (0.01899999938905239105224609375 * sin((a * 13.0) - (t * 3.0)));
    float d = r - ring;
    float3 dye = mix(_75.u[2].xyz, _75.u[5].xyz, float3(0.5 + (0.5 * sin((3.0 * a) + (t * 1.2999999523162841796875)))));
    float param_5 = d;
    float param_6 = 0.02199999988079071044921875;
    float param_7 = d + 0.04500000178813934326171875;
    float param_8 = 0.0035000001080334186553955078125;
    float3 light = dye * ((0.4000000059604644775390625 * glow(param_5, param_6)) + (0.4199999868869781494140625 * glow(param_7, param_8)));
    float param_9 = d;
    float param_10 = 0.0030000000260770320892333984375;
    light += ((mix(_75.u[4].xyz, float3(1.0), float3(0.60000002384185791015625)) * glow(param_9, param_10)) * (1.0 + _75.u[7].x));
    float param_11 = d;
    float param_12 = 0.115000002086162567138671875;
    light += ((_75.u[3].xyz * 0.17000000178813934326171875) * glow(param_11, param_12));
    return fast::max(old, light) + (light * 0.01200000010430812835693359375);
}

static inline __attribute__((always_inline))
float grid(thread const float2& p, thread const float& f)
{
    float2 g = abs(fract((p * f) + float2(0.5)) - float2(0.5)) / float2(f);
    float param = fast::min(g.x, g.y);
    float param_1 = 0.00069999997504055500030517578125;
    return glow(param, param_1);
}

static inline __attribute__((always_inline))
float2 spectrum(thread const float& x, texture2d<float> audioTex, sampler audioTexSmplr)
{
    return audioTex.sample(audioTexSmplr, float2(x, 0.001937984488904476165771484375)).xy;
}

static inline __attribute__((always_inline))
float3 scope(thread const float2& uv, constant Scene& _75, texture2d<float> previousTex, sampler previousTexSmplr, texture2d<float> audioTex, sampler audioTexSmplr)
{
    float2 q = uv - float2(0.5);
    bool tall = _75.u[0].x < _75.u[0].y;
    float2 xy = ((uv - select(float2(0.2949999868869781494140625, 0.62000000476837158203125), float2(0.5, 0.730000019073486328125), bool2(tall))) * _75.u[0].xy) / float2(fast::min(_75.u[0].x, _75.u[0].y));
    xy /= float2(tall ? 0.64999997615814208984375 : 0.540000021457672119140625);
    float2 trace = (uv - select(float2(0.7200000286102294921875, 0.62000000476837158203125), float2(0.5, 0.4000000059604644775390625), bool2(tall))) / select(float2(0.37999999523162841796875, 0.5099999904632568359375), float2(0.800000011920928955078125, 0.25), bool2(tall));
    bool remote = _75.u[2].w > 0.5;
    float meter = 0.0;
    float lines = 0.0;
    float r = length(xy);
    if (r < 0.5)
    {
        float2 param = xy;
        float param_1 = 8.0;
        float param_2 = abs(xy.x) - abs(xy.y);
        float param_3 = 0.00200000009499490261077880859375;
        lines = grid(param, param_1) + (0.699999988079071044921875 * glow(param_2, param_3));
        float param_4 = r - 0.4900000095367431640625;
        float param_5 = 0.0024999999441206455230712890625;
        float param_6 = r - 0.25;
        float param_7 = 0.00150000001303851604461669921875;
        lines += ((2.0 * glow(param_4, param_5)) + glow(param_6, param_7));
        float2 lookup = ((xy + float2(0.5)) * 256.0) + float2(0.0, 2.0);
        if (remote)
        {
            float balance = (_75.u[9].w - _75.u[9].z) / fast::max(9.9999997473787516355514526367188e-05, _75.u[9].w + _75.u[9].z);
            float angle = precise::atan2(xy.x, abs(xy.y) + 0.001000000047497451305389404296875);
            float param_8 = angle - balance;
            float param_9 = 0.0350000001490116119384765625;
            meter = glow(param_8, param_9) * smoothstep(0.0, 0.100000001490116119384765625, r);
            float param_10 = abs(angle - balance) - (_75.u[7].z * 1.39999997615814208984375);
            float param_11 = 0.017999999225139617919921875;
            meter += (glow(param_10, param_11) * 0.699999988079071044921875);
        }
        else
        {
            meter = audioTex.sample(audioTexSmplr, (lookup / float2(256.0, 258.0))).x;
        }
        if (!remote)
        {
            meter += (0.319999992847442626953125 * audioTex.sample(audioTexSmplr, ((lookup + float2(1.0)) / float2(256.0, 258.0))).x);
        }
    }
    if (fast::max(abs(trace.x), abs(trace.y)) < 0.5)
    {
        float2 param_12 = trace;
        float param_13 = 8.0;
        float param_14 = abs(trace.y) - 0.25;
        float param_15 = 0.00200000009499490261077880859375;
        lines = grid(param_12, param_13) + (0.699999988079071044921875 * glow(param_14, param_15));
        float2 wave = audioTex.sample(audioTexSmplr, float2(trace.x + 0.5, 0.005813953466713428497314453125)).xy - float2(0.5);
        if (remote)
        {
            float param_16 = trace.x + 0.5;
            wave = spectrum(param_16, audioTex, audioTexSmplr) - float2(0.5);
        }
        float2 d = abs((float2(trace.y) - float2(0.25, -0.25)) - (wave * 0.4600000083446502685546875));
        float param_17 = fast::min(d.x, d.y);
        float param_18 = 0.006000000052154064178466796875;
        meter = glow(param_17, param_18);
    }
    float x = (q.x / 0.839999973773956298828125) + 0.5;
    bool _994 = (x >= 0.0) && (x < 1.0);
    bool _1001;
    if (_994)
    {
        _1001 = uv.y < 0.23999999463558197021484375;
    }
    else
    {
        _1001 = _994;
    }
    bool _1008;
    if (_1001)
    {
        _1008 = uv.y > 0.07500000298023223876953125;
    }
    else
    {
        _1008 = _1001;
    }
    if (_1008)
    {
        float param_19 = (floor(64.0 * x) + 0.5) / 64.0;
        float2 values = spectrum(param_19, audioTex, audioTexSmplr);
        float y = (uv.y - 0.07500000298023223876953125) / 0.1599999964237213134765625;
        float bar = step(0.180000007152557373046875, fract(x * 64.0));
        meter = (bar * (0.1599999964237213134765625 + (0.75 * y))) * step(y, values.x + 0.01200000010430812835693359375);
        float param_20 = y - values.y;
        float param_21 = 0.00999999977648258209228515625;
        meter += ((bar * 0.85000002384185791015625) * glow(param_20, param_21));
        float2 param_22 = float2(x, y);
        float param_23 = 4.0;
        lines = 0.60000002384185791015625 * grid(param_22, param_23);
    }
    float2 side = float2(abs(q.x) - 0.4550000131130218505859375, uv.y - 0.07500000298023223876953125);
    bool _1077 = abs(side.x) < 0.004999999888241291046142578125;
    bool _1083;
    if (_1077)
    {
        _1083 = side.y > 0.0;
    }
    else
    {
        _1083 = _1077;
    }
    bool _1089;
    if (_1083)
    {
        _1089 = side.y < 0.800000011920928955078125;
    }
    else
    {
        _1089 = _1083;
    }
    if (_1089)
    {
        float _1096;
        if (q.x < 0.0)
        {
            _1096 = _75.u[9].z;
        }
        else
        {
            _1096 = _75.u[9].w;
        }
        float level0 = sqrt(_1096);
        if (_75.u[10].z > 0.5)
        {
            float _1115;
            if (q.x < 0.0)
            {
                _1115 = (_75.u[10].x + 60.0) / 60.0;
            }
            else
            {
                _1115 = (_75.u[10].y + 48.0) / 51.0;
            }
            level0 = _1115;
        }
        meter = step(side.y, 0.800000011920928955078125 * level0) * step(0.14000000059604644775390625, fract(side.y * 60.0));
        lines = 0.699999988079071044921875;
    }
    float3 phosphor = mix(_75.u[4].xyz, float3(0.37000000476837158203125, 1.0, 0.7599999904632568359375), float3(0.64999997615814208984375));
    float3 paint = (phosphor * (0.010999999940395355224609375 + (lines * 0.107000000774860382080078125))) + ((phosphor + float3(0.1500000059604644775390625)) * meter);
    bool _1168 = _75.u[10].z > 0.5;
    bool _1175;
    if (_1168)
    {
        _1175 = side.y > 0.750999987125396728515625;
    }
    else
    {
        _1175 = _1168;
    }
    bool _1182;
    if (_1175)
    {
        _1182 = abs(side.x) < 0.004999999888241291046142578125;
    }
    else
    {
        _1182 = _1175;
    }
    bool _1188;
    if (_1182)
    {
        _1188 = q.x > 0.0;
    }
    else
    {
        _1188 = _1182;
    }
    if (_1188)
    {
        paint = float3(1.0, 0.23999999463558197021484375, 0.17000000178813934326171875) * meter;
    }
    float2 param_24 = uv;
    float3 _1197 = prior(param_24, _75, previousTex, previousTexSmplr);
    return fast::max(paint, _1197 * exp((-_75.u[0].w) * 6.0));
}

static inline __attribute__((always_inline))
float hash(thread const float2& p)
{
    float3 h = fract(p.xyx * float3(0.103100001811981201171875, 0.10300000011920928955078125, 0.097300000488758087158203125));
    h += float3(dot(h, h.yzx + float3(33.3300018310546875)));
    return fract((h.x + h.y) * h.z);
}

static inline __attribute__((always_inline))
float3 ridge(thread const float2& p, constant Scene& _75, texture2d<float> audioTex, sampler audioTexSmplr)
{
    float horizon = 0.189999997615814208984375 + (0.014999999664723873138427734375 * pulse(_75));
    float param = p.y - horizon;
    float param_1 = 0.10999999940395355224609375;
    float3 sky = mix(_75.u[3].xyz * 0.0350000001490116119384765625, _75.u[2].xyz * 0.3499999940395355224609375, float3(glow(param, param_1)));
    float sun = length(p - float2(0.0, horizon + 0.039999999105930328369140625));
    float param_2 = sun;
    float param_3 = 0.189999997615814208984375;
    sky += (mix(_75.u[5].xyz, _75.u[4].xyz, float3(0.5 + (0.5 * sin(p.y * 20.0)))) * ((0.680000007152557373046875 * (1.0 - smoothstep(0.125, 0.1270000040531158447265625, sun))) + (0.20000000298023223876953125 * glow(param_2, param_3))));
    float2 param_4 = floor(p * 390.0);
    sky += float3((step(0.99800002574920654296875, hash(param_4)) * 0.449999988079071044921875) * smoothstep(horizon, 0.449999988079071044921875, p.y));
    for (int i = 0; i < 36; i++)
    {
        float age = float(i) / 35.0;
        float z = 1.0 - age;
        float x = (p.x / (0.86000001430511474609375 + (1.66999995708465576171875 * z))) + 0.5;
        if ((x < 0.0) || (x > 1.0))
        {
            continue;
        }
        float band = audioTex.sample(audioTexSmplr, float2(((x * 63.0) + 0.5) / 256.0, (2.5 + (63.0 * age)) / 258.0)).z;
        float shape = sin((((x * 6.283185482025146484375) * 1.5) + (age * 5.0)) + (_75.u[0].z * 0.20000000298023223876953125)) + (0.5 * sin((x * 37.0) + (age * 7.0)));
        float h = (((horizon - ((0.819999992847442626953125 * z) * z)) - (0.1500000059604644775390625 * z)) + (0.0320000015199184417724609375 * shape)) + ((0.10999999940395355224609375 + (0.23000000417232513427734375 * z)) * band);
        float d = p.y - h;
        float3 line = mix(_75.u[4].xyz, _75.u[5].xyz, float3(z)) * (0.5099999904632568359375 + (band * 0.560000002384185791015625));
        if (d < 0.0040000001899898052215576171875)
        {
            float param_5 = d;
            float param_6 = 0.00179999996908009052276611328125 + (z * 0.001000000047497451305389404296875);
            float param_7 = d;
            float param_8 = 0.007000000216066837310791015625;
            return (line * glow(param_5, param_6)) + (_75.u[2].xyz * (0.0240000002086162567138671875 + (0.189999997615814208984375 * glow(param_7, param_8))));
        }
        float param_9 = d;
        float param_10 = 0.006000000052154064178466796875;
        sky += ((line * 0.070000000298023223876953125) * glow(param_9, param_10));
    }
    return sky;
}

static inline __attribute__((always_inline))
float3 cymatics(thread float2& p, constant Scene& _75, texture2d<float> audioTex, sampler audioTexSmplr)
{
    float t = _75.u[0].z * 0.2800000011920928955078125;
    float n = 4.0 + mod(fast::max(0.0, _75.u[9].y), 6.0);
    float param = 0.14000000059604644775390625 * t;
    p = turn(param) * p;
    float2 param_1 = p;
    float r = radius(param_1);
    float a = precise::atan2(p.y, p.x + 9.9999997473787516355514526367188e-06);
    float path = (a * n) + (0.430000007152557373046875 * sin((2.0 * t) + (9.0 * r)));
    float param_2 = fast::clamp(1.7999999523162841796875 * r, 0.0, 1.0);
    float wav = spectrum(param_2, audioTex, audioTexSmplr).x;
    float phase = (((34.0 + (3.0 * _75.u[6].x)) * r) + (0.64999997615814208984375 * sin(3.0 * t))) + (0.7799999713897705078125 * wav);
    float wave = (sin(phase) * cos(path)) + (((0.569999992847442626953125 + (0.2599999904632568359375 * _75.u[6].z)) * cos((phase * 1.66999995708465576171875) + t)) * sin(path * 2.0));
    float shell = (0.38999998569488525390625 + (0.0489999987185001373291015625 * cos(path))) + (0.026000000536441802978515625 * _75.u[6].y);
    float param_3 = r - shell;
    float param_4 = 0.001599999959580600261688232421875;
    float edge = glow(param_3, param_4);
    float inside = 1.0 - smoothstep(shell - 0.0599999986588954925537109375, shell + 0.02500000037252902984619140625, r);
    float2 param_5 = floor(p * 700.0);
    float grains = hash(param_5);
    float param_6 = wave;
    float param_7 = 0.0579999983310699462890625 + (0.02899999916553497314453125 * _75.u[6].w);
    float nodal = glow(param_6, param_7) * inside;
    float3 dye = mix(_75.u[2].xyz, _75.u[4].xyz, float3(0.5 + (0.5 * cos(phase + path))));
    float param_8 = r - shell;
    float param_9 = 0.070000000298023223876953125;
    float3 c = _75.u[3].xyz * ((0.037000000476837158203125 + (0.14000000059604644775390625 * inside)) + (0.1599999964237213134765625 * glow(param_8, param_9)));
    float param_10 = wave;
    float param_11 = 0.25;
    c += (dye * ((nodal * (0.439999997615814208984375 + grains)) + ((0.23000000417232513427734375 * glow(param_10, param_11)) * inside)));
    float param_12 = (r - shell) - 0.01200000010430812835693359375;
    float param_13 = 0.001000000047497451305389404296875;
    float param_14 = r - 0.4600000083446502685546875;
    float param_15 = 0.001000000047497451305389404296875;
    c += (_75.u[5].xyz * ((edge + (0.660000026226043701171875 * glow(param_12, param_13))) + (0.60000002384185791015625 * glow(param_14, param_15))));
    float param_16 = r - shell;
    float param_17 = 0.0599999986588954925537109375;
    c += ((_75.u[4].xyz * step(0.98199999332427978515625, grains)) * glow(param_16, param_17));
    return c;
}

static inline __attribute__((always_inline))
float3 stage(thread const float2& p, constant Scene& _75, texture2d<float> coverTex, sampler coverTexSmplr)
{
    float t = _75.u[0].z * 0.1599999964237213134765625;
    float2 face = p;
    if (_75.u[1].w > 1.5)
    {
        float param = 0.02300000004470348358154296875 * sin(t);
        face = turn(param) * face;
        face /= float2(1.0 + ((0.0900000035762786865234375 * face.x) * sin(1.39999997615814208984375 * t)));
    }
    float2 corner = abs(face) - float2(0.2585000097751617431640625);
    float d = (length(fast::max(corner, float2(0.0))) + fast::min(fast::max(corner.x, corner.y), 0.0)) - 0.0164999999105930328369140625;
    float2 src = (face * float2(1.0, -1.0)) / float2(0.550000011920928955078125);
    float3 rays = float3(0.0);
    for (int i = 0; i < 12; i++)
    {
        float k = float(i) / 12.0;
        rays += coverTex.sample(coverTexSmplr, (float2(0.5) + (src * (0.2199999988079071044921875 + (0.7799999713897705078125 * k))))).xyz;
    }
    rays = (rays / float3(12.0)) + (_75.u[2].xyz * 0.20999999344348907470703125);
    float a = precise::atan2(p.y, p.x + 9.9999997473787516355514526367188e-06);
    float shafts = ((0.75 + (0.10999999940395355224609375 * sin((a * 21.0) + t))) + (0.0900000035762786865234375 * cos((a * 43.0) - t))) + (0.070000000298023223876953125 * sin((a * 71.0) + (t * 0.300000011920928955078125)));
    float3 c = ((rays * shafts) * exp((-fast::max(0.0, d)) * 4.19999980926513671875)) * ((0.810000002384185791015625 + (0.319999992847442626953125 * _75.u[7].w)) + (0.180000007152557373046875 * pulse(_75)));
    for (int i_1 = 1; i_1 <= 3; i_1++)
    {
        float k_1 = float(i_1);
        float2 dust = (p * (6.0 + (5.0 * k_1))) + float2(0.2800000011920928955078125 * sin(t + k_1), (-t) * k_1);
        float2 param_1 = floor(dust);
        float seed = hash(param_1);
        float particle = length((fract(dust) - float2(0.25)) - (float2(seed, fract(seed * 72.0)) * 0.5));
        float param_2 = particle;
        float param_3 = 0.01200000010430812835693359375 * k_1;
        float param_4 = seed;
        c += (((_75.u[4].xyz * glow(param_2, param_3)) * sq(param_4)) * (0.3499999940395355224609375 + _75.u[6].w));
    }
    if (_75.u[1].w < 0.0)
    {
        float param_5 = length(p);
        float param_6 = 0.300000011920928955078125;
        return c + ((_75.u[2].xyz * 0.180000007152557373046875) * glow(param_5, param_6));
    }
    float param_7 = d;
    float param_8 = 0.00200000009499490261077880859375;
    c += ((_75.u[4].xyz * 0.25) * glow(param_7, param_8));
    float3 cover = coverTex.sample(coverTexSmplr, (src + float2(0.5))).xyz;
    if (_75.u[1].w < 0.5)
    {
        float2 param_9 = p;
        float3 _1939 = aura(param_9, _75);
        cover = _1939;
    }
    return mix(cover, c, float3(smoothstep(-0.001000000047497451305389404296875, 0.001000000047497451305389404296875, d)));
}

fragment main0_out main0(constant Scene& _75 [[buffer(0)]], texture2d<float> audioTex [[texture(0)]], texture2d<float> previousTex [[texture(1)]], texture2d<float> coverTex [[texture(2)]], sampler audioTexSmplr [[sampler(0)]], sampler previousTexSmplr [[sampler(1)]], sampler coverTexSmplr [[sampler(2)]], float4 gl_FragCoord [[position]])
{
    main0_out out = {};
    float2 uv = gl_FragCoord.xy / _75.u[0].xy;
    uv.y = 1.0 - uv.y;
    float2 scale = _75.u[0].xy / float2(fast::min(_75.u[0].x, _75.u[0].y));
    float2 p = (uv - float2(0.5)) * scale;
    int mode = int(_75.u[1].x);
    float3 c;
    if (mode == 0)
    {
        float2 param = p;
        float3 _1990 = aura(param, _75);
        c = _1990;
    }
    else
    {
        if (mode == 1)
        {
            float2 param_1 = p;
            float2 param_2 = uv;
            float2 param_3 = scale;
            c = warp(param_1, param_2, param_3, _75, previousTex, previousTexSmplr);
        }
        else
        {
            if (mode == 2)
            {
                float2 param_4 = uv;
                c = scope(param_4, _75, previousTex, previousTexSmplr, audioTex, audioTexSmplr);
            }
            else
            {
                if (mode == 3)
                {
                    float2 param_5 = p;
                    c = ridge(param_5, _75, audioTex, audioTexSmplr);
                }
                else
                {
                    if (mode == 4)
                    {
                        float2 param_6 = p;
                        float3 _2026 = cymatics(param_6, _75, audioTex, audioTexSmplr);
                        c = _2026;
                    }
                    else
                    {
                        float2 param_7 = p;
                        c = stage(param_7, _75, coverTex, coverTexSmplr);
                    }
                }
            }
        }
    }
    float vignette = 1.0 - (0.449999988079071044921875 * dot(uv - float2(0.5), uv - float2(0.5)));
    float2 param_8 = gl_FragCoord.xy;
    float grain = (hash(param_8) - 0.5) / 65.0;
    float section = (_75.u[9].x == 1.0) ? 1.0 : 0.839999973773956298828125;
    out.color = float4((((c * vignette) * section) * (1.0 - (0.709999978542327880859375 * _75.u[1].y))) + float3(grain), 1.0);
    return out;
}
"""#
}
