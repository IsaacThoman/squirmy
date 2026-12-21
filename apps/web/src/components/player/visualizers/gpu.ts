import type { VisualizerMotion } from '@squirmy/client-core'
import fragment from '../../../../../../packages/visualizers/visualizer.frag?raw'
import { setSong, type Song } from './scene'

const vertex = `#version 300 es
void main() {
  vec2 v = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(v * 2. - 1., 0., 1.);
}`

function program(gl: WebGL2RenderingContext) {
  const result = gl.createProgram()!
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(result, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(result)
  if (!gl.getProgramParameter(result, gl.LINK_STATUS)) {
    const error = gl.getProgramInfoLog(result)
    gl.deleteProgram(result)
    throw new Error(error ?? 'Visualizer shaders could not link')
  }
  return result
}

export function createRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' })
  if (!gl) throw new Error('WebGL 2 unavailable')
  const pipeline = program(gl)
  gl.useProgram(pipeline)
  const uniforms = gl.getUniformLocation(pipeline, 'u[0]')
  const u = new Float32Array(32)

  return {
    dispose() {
      gl.useProgram(null)
      gl.deleteProgram(pipeline)
    },
    resize(width: number, height: number) {
      if (width === u[0] && height === u[1]) return
      canvas.width = u[0] = width
      canvas.height = u[1] = height
      gl.viewport(0, 0, width, height)
    },
    draw(dim: number, position: number, song: Song, motion: VisualizerMotion) {
      u[2] = position / 1000
      u[3] = dim
      setSong(u, song, position)
      u[20] = motion.sub
      u[21] = motion.bass
      u[22] = motion.mid
      u[23] = motion.high
      u[24] = motion.onset
      u[25] = motion.centroid
      u[26] = motion.vocal
      u[29] = motion.width
      u[30] = motion.beatPulse
      u[31] = motion.flowPhase
      gl.uniform4fv(uniforms, u)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
  }
}
