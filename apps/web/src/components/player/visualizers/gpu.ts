import fragment from '../../../../../../packages/visualizers/visualizer.frag?raw'
import type { AudioFrame } from '@/player/visualizer-audio'
import { AudioTexture, setSong, type Song } from './scene'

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

/** A fullscreen triangle writes to alternate textures so that trails never sample
 * from the current target. The browser's drawing buffer need not be preserved. */
export function createRenderer(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' })
  if (!gl) throw new Error('WebGL 2 unavailable')
  const pipeline = program(gl)
  gl.useProgram(pipeline)
  const uniforms = gl.getUniformLocation(pipeline, 'u[0]')
  const u = new Float32Array(44)
  const audio = new AudioTexture()
  const target = gl.TEXTURE_2D
  const textures = Array.from({ length: 4 }, () => {
    const texture = gl.createTexture()!
    gl.bindTexture(target, texture)
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return texture
  })
  const bind = (unit: number, index = unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit)
    gl.bindTexture(target, textures[index])
  }
  const frames = [gl.createFramebuffer(), gl.createFramebuffer()]
  for (const [unit, name] of ['audioTex', 'previousTex', 'coverTex'].entries()) {
    gl.uniform1i(gl.getUniformLocation(pipeline, name), unit)
  }
  bind(0)
  gl.texImage2D(target, 0, gl.RGBA8, 256, 258, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  bind(2)
  gl.texImage2D(target, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  let next = 0
  let lastMode = -1
  let lastTime = 0
  let cover = false

  return {
    dispose() {
      gl.useProgram(null)
      gl.deleteProgram(pipeline)
      for (const f of frames) gl.deleteFramebuffer(f)
      for (const texture of textures) gl.deleteTexture(texture)
    },
    artwork(image: HTMLImageElement | null) {
      cover = false
      bind(2)
      if (!image) {
        // Stage samples the surrounding light even while the next cover loads.
        gl.texImage2D(target, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        return
      }
      gl.texImage2D(target, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
      cover = true
    },
    resize(width: number, height: number) {
      if (width === u[0] && height === u[1]) return
      canvas.width = u[0] = width
      canvas.height = u[1] = height
      gl.viewport(0, 0, width, height)
      frames.forEach((frame, i) => {
        bind(1, 1 + 2 * i)
        gl.texImage2D(target, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
        gl.bindFramebuffer(gl.FRAMEBUFFER, frame)
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, textures[1 + 2 * i], 0)
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete visualizer framebuffer')
      })
      lastMode = -1
    },
    draw(mode: number, dim: number, dt: number, position: number, song: Song, data: AudioFrame, meter: Float32Array) {
      u[2] = position / 1000
      u[3] = dt
      u[4] = mode
      u[5] = dim
      u[6] = Number(mode === lastMode && u[11] === Number(song.remote) && Math.abs(u[2] - lastTime) < .5)
      // The web player places the cover independently of its background lighting.
      u[7] = cover ? -1 : -2
      setSong(u, song, position)
      u[24] = data.sub
      u[25] = data.bass
      u[26] = data.mid
      u[27] = data.high
      u[28] = data.onset
      u[29] = data.centroid
      u[30] = data.width
      u[31] = data.vocal
      u[38] = data.leftRms
      u[39] = data.rightRms
      u.set(meter, 40)
      gl.uniform4fv(uniforms, u)
      // Remote scope uses only bands, peaks, width and RMS. Never upload a stale local trace.
      const inputMode = mode === 2 && song.remote ? 0 : mode
      audio.update(inputMode, data, dt)
      bind(0)
      gl.texSubImage2D(target, 0, 0, 0, 256, inputMode === 2 ? 258 : mode === 3 ? 66 : 1, gl.RGBA, gl.UNSIGNED_BYTE, audio.pixels)
      bind(1, next === 0 ? 3 : 1)
      gl.bindFramebuffer(gl.FRAMEBUFFER, frames[next])
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
      gl.blitFramebuffer(0, 0, u[0], u[1], 0, 0, u[0], u[1], gl.COLOR_BUFFER_BIT, gl.NEAREST)
      next = 1 - next
      lastMode = mode
      lastTime = u[2]
    },
  }
}
