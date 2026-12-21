package com.squirmy.audio

import android.content.res.AssetManager
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.GLES30.*
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min

/** Asymmetric attack/release smoother and beat-phase integrator (mirrors client-core). */
internal class VisualizerMotion {
  var sub = 0f
  var bass = 0f
  var mid = 0f
  var vocal = 0f
  var high = 0f
  var onset = 0f
  var centroid = 0.5f
  var width = 0f
  var energy = 0f
  var beatPulse = 0f
  var flowPhase = 0f

  private fun follow(current: Float, target: Float, dt: Float, attack: Float, release: Float): Float {
    val tau = if (target > current) attack else release
    val k = 1f - exp(-dt / max(1e-4f, tau))
    return current + (target - current) * k
  }

  fun step(frame: VisualizerFrame, dtSeconds: Double, positionMs: Double, bpm: Double, beatOffsetMs: Double) {
    val dt = dtSeconds.coerceIn(0.0, 0.1).toFloat()
    sub = follow(sub, frame.sub, dt, 0.012f, 0.16f)
    bass = follow(bass, frame.bass, dt, 0.014f, 0.17f)
    mid = follow(mid, frame.mid, dt, 0.018f, 0.14f)
    vocal = follow(vocal, frame.vocal, dt, 0.018f, 0.15f)
    high = follow(high, frame.high, dt, 0.01f, 0.095f)
    onset = follow(onset, frame.onset, dt, 0.006f, 0.19f)
    centroid = follow(centroid, frame.centroid, dt, 0.06f, 0.06f)
    width = follow(width, frame.width, dt, 0.08f, 0.08f)
    val instant = 0.35f * sub + 0.3f * bass + 0.2f * mid + 0.15f * high
    energy = follow(energy, instant, dt, 0.12f, 0.36f)

    if (bpm > 40.0 && bpm < 240.0) {
      val periodMs = 60_000.0 / bpm
      val shifted = positionMs - beatOffsetMs
      val rem = shifted % periodMs
      val phase = (if (rem < 0) rem + periodMs else rem) / periodMs
      val gridPulse = exp((-phase / 0.22).toFloat())
      val weight = 0.25f + 0.75f * min(1f, sub * 0.7f + bass * 0.5f)
      beatPulse = follow(beatPulse, gridPulse * weight, dt, 0.015f, 0.12f)
    } else {
      beatPulse = follow(beatPulse, min(1f, sub * 0.65f + onset * 0.5f), dt, 0.015f, 0.16f)
    }
    flowPhase += dt * (0.16f + 0.34f * energy + 0.24f * bass + 0.22f * onset)
  }
}

/**
 * GLES3 on a TextureView so the ordinary player controls and lyrics compose over it. The
 * surface's render thread owns the EGL context, shader compilation and all subsequent GL calls.
 */
internal class VisualizerRenderer {
  private val display = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
  private var eglContext = EGL14.EGL_NO_CONTEXT
  private var surface = EGL14.EGL_NO_SURFACE
  private var program = 0
  private var uniforms = -1
  private var previous: FloatArray? = null
  private val target = IntArray(1)
  private val buffer = IntArray(1)
  private var width = 0
  private var height = 0
  private val motion = VisualizerMotion()
  private var lastDraw = 0L

  fun start(window: SurfaceTexture, assets: AssetManager) {
    check(EGL14.eglInitialize(display, null, 0, null, 0))
    val attributes = intArrayOf(
      EGL14.EGL_RENDERABLE_TYPE, 0x40, // EGL_OPENGL_ES3_BIT
      EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT,
      EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
      EGL14.EGL_NONE
    )
    val configs = arrayOfNulls<EGLConfig>(1)
    val count = IntArray(1)
    check(EGL14.eglChooseConfig(display, attributes, 0, configs, 0, 1, count, 0) && count[0] > 0)
    val config = configs[0]
    eglContext = EGL14.eglCreateContext(display, config, EGL14.EGL_NO_CONTEXT,
      intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE), 0)
    surface = EGL14.eglCreateWindowSurface(display, config, window, intArrayOf(EGL14.EGL_NONE), 0)
    check(EGL14.eglMakeCurrent(display, surface, surface, eglContext))
    program = glCreateProgram()
    attach(GL_VERTEX_SHADER, """
      #version 300 es
      void main() {
        gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0);
      }
    """.trimIndent())
    val fragment = assets.open("squirmy-visualizer.frag").bufferedReader().use { it.readText() }
    attach(GL_FRAGMENT_SHADER, fragment)
    glLinkProgram(program)
    val status = IntArray(1)
    glGetProgramiv(program, GL_LINK_STATUS, status, 0)
    check(status[0] != 0) { glGetProgramInfoLog(program) }
    glUseProgram(program)
    uniforms = glGetUniformLocation(program, "u[0]")
    glGenFramebuffers(1, target, 0)
    glGenRenderbuffers(1, buffer, 0)
  }

  private fun attach(type: Int, source: String) {
    val shader = glCreateShader(type)
    glShaderSource(shader, source)
    glCompileShader(shader)
    val status = IntArray(1)
    glGetShaderiv(shader, GL_COMPILE_STATUS, status, 0)
    check(status[0] != 0) { glGetShaderInfoLog(shader) }
    glAttachShader(program, shader)
    glDeleteShader(shader)
  }

  private fun resize(w: Int, h: Int) {
    val scale = min(1f, 1600f / max(w, h))
    val newWidth = max(1, (w * scale).toInt())
    val newHeight = max(1, (h * scale).toInt())
    if (newWidth == width && newHeight == height) return
    width = newWidth
    height = newHeight
    // Limit the shaded pixels on high-density displays, then upscale to the window.
    glBindRenderbuffer(GL_RENDERBUFFER, buffer[0])
    glRenderbufferStorage(GL_RENDERBUFFER, GL_RGBA8, width, height)
    glBindFramebuffer(GL_FRAMEBUFFER, target[0])
    glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_RENDERBUFFER, buffer[0])
    check(glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE)
  }

  fun draw(scene: VisualizerScene, anchor: Long, w: Int, h: Int, moving: Boolean) {
    resize(w, h)
    val now = System.nanoTime()
    val dt = if (lastDraw > 0L) ((now - lastDraw) / 1e9).coerceIn(0.0, 0.1) else 1.0 / 60.0
    lastDraw = if (moving) now else 0L
    val elapsed = if (moving) (now - anchor) / 1e6 else 0.0
    val fallbackPos = scene.positionMs + elapsed * scene.rate
    val position: Double
    val local: VisualizerFrame?
    if (scene.remote) {
      val sampled = RemoteVisualizer.sample(now, fallbackPos, scene.syncOffsetMs)
      position = sampled.first
      local = sampled.second
    } else {
      position = fallbackPos
      local = Spectrum.visualizerFrame(now)
    }
    val sample = local ?: VisualizerFrame()
    motion.step(sample, dt, position, scene.bpm, scene.beatOffsetMs)
    val u = scene.uniforms(position, motion, sample)
    u[0] = width.toFloat()
    u[1] = height.toFloat()
    smoothVisualizerAudio(u, previous)
    glUniform4fv(uniforms, u.size / 4, u, 0)
    glBindFramebuffer(GL_FRAMEBUFFER, target[0])
    glViewport(0, 0, width, height)
    glDrawArrays(GL_TRIANGLES, 0, 3)
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, 0)
    glBlitFramebuffer(0, 0, width, height, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_LINEAR)
    check(EGL14.eglSwapBuffers(display, surface))
    previous = u
  }

  fun close() {
    if (display == EGL14.EGL_NO_DISPLAY) return
    EGL14.eglMakeCurrent(display, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
    if (surface != EGL14.EGL_NO_SURFACE) EGL14.eglDestroySurface(display, surface)
    if (eglContext != EGL14.EGL_NO_CONTEXT) EGL14.eglDestroyContext(display, eglContext)
    EGL14.eglReleaseThread()
    EGL14.eglTerminate(display)
  }
}
