package com.squirmy.audio

import java.nio.ByteBuffer
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** See VisualizerTexture.swift for the shared RGBA8 layout. */
internal class VisualizerTexture {
  private val bytes = ByteArray(256 * 258 * 4)
  private val peaks = FloatArray(64)
  private var wasRidge = false
  private var historyAge = 0f
  private val pixels = ByteBuffer.allocateDirect(bytes.size)

  fun update(input: VisualizerFrame, seconds: Float, mode: Int): ByteBuffer {
    for (band in input.bands.indices) {
      val level = input.bands[band]
      peaks[band] = max(level, peaks[band] - seconds * 0.56f)
      for (index in band * 4 until band * 4 + 4) {
        bytes[index * 4] = byte(level).toByte()
        bytes[index * 4 + 1] = byte(peaks[band]).toByte()
      }
    }
    val rows = when (mode) {
      2 -> { trace(input); 258 }
      3 -> { ridge(input, seconds); 66 }
      else -> 2
    }
    wasRidge = mode == 3
    pixels.clear()
    pixels.put(bytes, 0, 1024 * rows)
    pixels.flip()
    return pixels
  }

  /** A scrolling 64 × 64 spectrogram. Newest row first, 15 rows per second. */
  private fun ridge(input: VisualizerFrame, seconds: Float) {
    historyAge += seconds
    if (!wasRidge) {
      bytes.fill(0, 2048, 66 * 1024)
      historyAge = 1f / 15
    }
    if (historyAge >= 1f / 15) {
      historyAge %= 1f / 15
      System.arraycopy(bytes, 2048, bytes, 3072, 63 * 1024)
      for (x in 0 until 64) bytes[2048 + x * 4 + 2] = byte(input.bands[x]).toByte()
    }
  }

  /** Raw channels on row 1, mid/side vectorscope trace in the red plane below. */
  private fun trace(input: VisualizerFrame) {
    bytes.fill(0, 2048)
    val gain = min(64f, 0.4f / maxOf(0.005f, input.leftRms, input.rightRms))
    var x = 0
    var y = 0
    for (index in 0 until 256) {
      val left = input.stereo[2 * index] * gain
      val right = input.stereo[2 * index + 1] * gain
      val offset = (256 + index) * 4
      bytes[offset] = byte(0.5f + left * 0.5f).toByte()
      bytes[offset + 1] = byte(0.5f + right * 0.5f).toByte()
      val nextX = byte(0.5f + (left - right) * 0.25f)
      val nextY = byte(0.5f + (left + right) * 0.25f)
      if (index > 0) {
        val dx = nextX - x
        val dy = nextY - y
        val steps = maxOf(1, abs(dx), abs(dy))
        for (step in 0..steps) {
          val column = x + step * dx / steps
          val row = 2 + y + step * dy / steps
          bytes[(row * 256 + column) * 4] = 255.toByte()
        }
      }
      x = nextX
      y = nextY
    }
  }

  private fun byte(value: Float) = (value * 255).roundToInt().coerceIn(0, 255)
}
