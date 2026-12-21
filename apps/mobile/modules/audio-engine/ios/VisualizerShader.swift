// Generated from packages/visualizers/visualizer.frag by build.mjs.
enum VisualizerShader {
    static let source = #"""
#pragma clang diagnostic ignored "-Wmissing-prototypes"

#include <metal_stdlib>
#include <simd/simd.h>

using namespace metal;

struct Scene
{
    float4 u[8];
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
float3 liquid(thread float2& p, constant Scene& _104)
{
    float t = _104.u[0].z * 0.189999997615814208984375;
    float param = 0.36000001430511474609375 + (0.23000000417232513427734375 * sin(0.550000011920928955078125 * t));
    p = (turn(param) * p) * (2.0 - (0.1599999964237213134765625 * _104.u[5].x));
    p += float2((0.0419999994337558746337890625 * _104.u[6].x) * sin((15.0 * length(p)) - (t * 14.0)));
    float2 q = p;
    for (int i = 1; i <= 5; i++)
    {
        float k = float(i);
        q += (cos(((q.yx * k) + float2(t, 1.7000000476837158203125 - t)) + float2(0.89999997615814208984375 * k)) * (((0.7799999713897705078125 + (0.17000000178813934326171875 * _104.u[6].w)) + (0.0900000035762786865234375 * _104.u[5].z)) / k));
        float param_1 = 0.4900000095367431640625 + (0.01200000010430812835693359375 * _104.u[6].y);
        q = turn(param_1) * q;
    }
    float bend = (q.y * 0.730000019073486328125) + (q.x * 0.4099999964237213134765625);
    float a = sin((2.400000095367431640625 * bend) - (0.75 * t));
    float3 dye = mix(_104.u[2].xyz, _104.u[1].xyz, float3(smoothstep(-1.0, 1.0, q.x)));
    dye = mix(dye, _104.u[4].xyz, float3(0.64999997615814208984375 * smoothstep(-0.800000011920928955078125, 0.89999997615814208984375, sin(q.y + t))));
    float fold = powr(0.5 + (0.5 * a), 2.0);
    float3 c = dye * ((0.12999999523162841796875 + (0.63999998569488525390625 * fold)) + (0.100000001490116119384765625 * _104.u[5].y));
    float param_2 = a - 0.87999999523162841796875;
    float param_3 = 0.0949999988079071044921875;
    c += ((_104.u[3].xyz * (0.25 + (0.25 * _104.u[6].z))) * glow(param_2, param_3));
    float param_4 = a - 0.89999997615814208984375;
    float param_5 = 0.02099999971687793731689453125;
    c += ((mix(_104.u[1].xyz, float3(1.0), float3(0.64999997615814208984375)) * (0.2199999988079071044921875 + (0.14000000059604644775390625 * _104.u[5].w))) * glow(param_4, param_5));
    float param_6 = p.y;
    float param_7 = 0.85000002384185791015625;
    return (c * (0.449999988079071044921875 + (0.550000011920928955078125 * glow(param_6, param_7)))) + (_104.u[1].xyz * 0.070000000298023223876953125);
}

static inline __attribute__((always_inline))
float hash(thread const float2& p)
{
    float3 h = fract(p.xyx * float3(0.103100001811981201171875, 0.10300000011920928955078125, 0.097300000488758087158203125));
    h += float3(dot(h, h.yzx + float3(33.3300018310546875)));
    return fract((h.x + h.y) * h.z);
}

fragment main0_out main0(constant Scene& _104 [[buffer(0)]], float4 gl_FragCoord [[position]])
{
    main0_out out = {};
    float2 uv = gl_FragCoord.xy / _104.u[0].xy;
    uv.y = 1.0 - uv.y;
    float2 scale = _104.u[0].xy / float2(fast::min(_104.u[0].x, _104.u[0].y));
    float2 p = (uv - float2(0.5)) * scale;
    float2 param = p;
    float3 _374 = liquid(param, _104);
    float3 c = _374;
    float vignette = 1.0 - (0.449999988079071044921875 * dot(uv - float2(0.5), uv - float2(0.5)));
    float2 param_1 = gl_FragCoord.xy;
    float grain = (hash(param_1) - 0.5) / 65.0;
    float section = (_104.u[7].x == 1.0) ? 1.0 : 0.839999973773956298828125;
    out.color = float4((((c * vignette) * section) * (1.0 - (0.709999978542327880859375 * _104.u[0].w))) + float3(grain), 1.0);
    return out;
}
"""#
}
