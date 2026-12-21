import { VISUALIZER_SCENES, VisualizerMotion } from '@squirmy/client-core'
import fragment from '../../../../../../packages/visualizers/visualizer.frag?raw'
import { AudioFrame } from '@/player/visualizer-audio'
import { setFrame, setSong, smoothLevels, UNIFORM_FLOATS, type SceneInput, type Song } from './scene'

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

function createPipeline(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' })
  if (!gl) throw new Error('WebGL 2 unavailable')
  const pipeline = program(gl)
  gl.useProgram(pipeline)
  const uniforms = gl.getUniformLocation(pipeline, 'u[0]')
  const u = new Float32Array(UNIFORM_FLOATS)
  const previous = new Float32Array(UNIFORM_FLOATS)

  return {
    gl, u,
    dispose() {
      gl.useProgram(null)
      gl.deleteProgram(pipeline)
    },
    draw(scene: number, dim: number, position: number, song: Song, input: SceneInput, motion: VisualizerMotion) {
      u[2] = position / 1000
      u[3] = dim
      setSong(u, song, position)
      setFrame(u, scene, input, motion)
      smoothLevels(u, previous)
      gl.uniform4fv(uniforms, u)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
  }
}

export function createRenderer(canvas: HTMLCanvasElement) {
  const { gl, u, dispose, draw } = createPipeline(canvas)
  return {
    dispose, draw,
    resize(width: number, height: number) {
      if (width === u[0] && height === u[1]) return
      canvas.width = u[0] = width
      canvas.height = u[1] = height
      gl.viewport(0, 0, width, height)
    },
  }
}

/** One still per scene on a single strip. Keep only the picture while the player stays open. */
export function renderScenePreviews(palette: number[]) {
  const canvas = document.createElement('canvas')
  canvas.width = 192
  canvas.height = 108 * VISUALIZER_SCENES.length
  const { gl, u, dispose, draw } = createPipeline(canvas)
  try {
    u[0] = canvas.width
    u[1] = 108
    const sample = new AudioFrame()
    // Give spectrum displays some shape even while paused or on a silent remote.
    sample.bands.set(Array.from({ length: 64 }, (_, i) => .48 + .21 * Math.cos(i * .43) + .16 * Math.sin(i * 1.84)))
    sample.onset = .25
    sample.centroid = .4
    const motion = new VisualizerMotion()
    motion.step(sample, .1, 14_000)
    for (const { index } of VISUALIZER_SCENES) {
      u[31] = canvas.height - (index + 1) * u[1]
      gl.viewport(0, u[31], u[0], u[1])
      draw(index, 0, 14_000, { palette }, sample, motion)
    }
    return canvas.toDataURL('image/jpeg', .9)
  } finally {
    dispose()
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
