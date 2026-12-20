package com.squirmy.audio

import android.content.res.AssetManager
import android.graphics.SurfaceTexture
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.GLES30.*
import java.nio.ByteBuffer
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
  private val textures = IntArray(4) // audio, cover, two alternating history images
  private val targets = IntArray(2)
  private var previous = 0
  private var previousMode = -1
  private var previousRemote = false
  private var width = 0
  private var height = 0
  private var last = 0L
  private var image: ByteArray? = null
  private val audio = VisualizerTexture()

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
    glUniform1i(glGetUniformLocation(program, "audioTex"), 0)
    glUniform1i(glGetUniformLocation(program, "previousTex"), 1)
    glUniform1i(glGetUniformLocation(program, "coverTex"), 2)
    glGenTextures(4, textures, 0)
    glGenFramebuffers(2, targets, 0)
    for (id in textures) {
      glBindTexture(GL_TEXTURE_2D, id)
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_LINEAR)
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR)
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE)
      glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE)
    }
    allocate(textures[0], 256, 258)
    allocate(textures[1], 1, 1, ByteBuffer.allocateDirect(4))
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

  private fun allocate(id: Int, w: Int, h: Int, data: ByteBuffer? = null) {
    glBindTexture(GL_TEXTURE_2D, id)
    glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, w, h, 0, GL_RGBA, GL_UNSIGNED_BYTE, data)
  }

  private fun resize(w: Int, h: Int) {
    val scale = min(1f, 1600f / max(w, h))
    val newWidth = max(1, (w * scale).toInt())
    val newHeight = max(1, (h * scale).toInt())
    if (newWidth == width && newHeight == height) return
    width = newWidth
    height = newHeight
    previousMode = -1
    for (index in targets.indices) {
      val texture = textures[index + 2]
      allocate(texture, width, height)
      glBindFramebuffer(GL_FRAMEBUFFER, targets[index])
      glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, texture, 0)
      check(glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE)
    }
  }

  fun draw(scene: VisualizerScene, anchor: Long, cover: ByteArray?, w: Int, h: Int, moving: Boolean) {
    resize(w, h)
    if (image !== cover) {
      val data = ByteBuffer.allocateDirect(4096)
      if (cover != null) data.put(cover).rewind()
      allocate(textures[1], 32, 32, data)
      image = cover
    }
    val now = System.nanoTime()
    val dt = if (last == 0L) 1f / 60 else min(0.1f, (now - last) / 1e9f)
    val elapsed = if (moving) (now - anchor) / 1e6 else 0.0
    last = now
    val local = if (scene.remote) RemoteVisualizer.frame(now) else Spectrum.visualizerFrame(now)
    val input = local ?: VisualizerFrame()
    val u = scene.uniforms(scene.positionMs + elapsed * scene.rate, dt, input)
    u[0] = width.toFloat()
    u[1] = height.toFloat()
    u[6] = if (previousMode == scene.mode && previousRemote == scene.remote) 1f else 0f
    u[7] = if (image != null) 1f else 0f
    glUniform4fv(uniforms, u.size / 4, u, 0)
    glActiveTexture(GL_TEXTURE0)
    glBindTexture(GL_TEXTURE_2D, textures[0])
    // Remote Scope uses balance and frequency, so no rasterized XY texture is needed.
    val data = audio.update(input, dt, if (scene.remote && scene.mode == 2) 0 else scene.mode)
    glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 256, data.remaining() / 1024, GL_RGBA, GL_UNSIGNED_BYTE, data)
    glActiveTexture(GL_TEXTURE1)
    glBindTexture(GL_TEXTURE_2D, textures[previous + 2])
    glActiveTexture(GL_TEXTURE2)
    glBindTexture(GL_TEXTURE_2D, textures[1])
    previous = 1 - previous
    glBindFramebuffer(GL_FRAMEBUFFER, targets[previous])
    glViewport(0, 0, width, height)
    glDrawArrays(GL_TRIANGLES, 0, 3)
    glBindFramebuffer(GL_DRAW_FRAMEBUFFER, 0)
    glBlitFramebuffer(0, 0, width, height, 0, 0, w, h, GL_COLOR_BUFFER_BIT, GL_LINEAR)
    check(EGL14.eglSwapBuffers(display, surface))
    previousMode = scene.mode
    previousRemote = scene.remote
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
