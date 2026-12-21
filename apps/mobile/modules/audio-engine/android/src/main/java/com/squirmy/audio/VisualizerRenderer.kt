package com.squirmy.audio

import android.content.res.AssetManager
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.GLES30.*
import kotlin.math.max
import kotlin.math.min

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
    val elapsed = if (moving) (now - anchor) / 1e6 else 0.0
    val local = if (scene.remote) RemoteVisualizer.frame(now) else Spectrum.visualizerFrame(now)
    val input = local ?: VisualizerFrame()
    val u = scene.uniforms(scene.positionMs + elapsed * scene.rate, input)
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
