package com.squirmy.audio

import android.content.Context
import android.media.MediaFormat
import android.net.Uri
import android.os.Handler
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.audio.AudioProcessor
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.audio.AudioRendererEventListener
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DefaultAudioSink
import androidx.media3.exoplayer.audio.MediaCodecAudioRenderer
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.ForwardingExtractor
import androidx.media3.extractor.ForwardingExtractorOutput
import androidx.media3.extractor.ForwardingExtractorsFactory
import androidx.media3.extractor.ForwardingTrackOutput
import androidx.media3.extractor.TrackOutput
import androidx.media3.extractor.mp4.FragmentedMp4Extractor
import java.util.concurrent.ConcurrentHashMap

@UnstableApi
internal class PlaybackSource(
  val item: AudioItem,
  private val tag: String,
  private val cache: PlaybackCache,
) {
  val gain = TrackGain(item.gain)
  var mediaItem: MediaItem = MediaItem.Builder().setMediaId(item.entryId).setUri(item.url)
    .setCustomCacheKey(item.cacheKey).build()

  fun create() = ProgressiveMediaSource.Factory(cache.dataSource(item), TaggedExtractors())
    .createMediaSource(mediaItem)

  private inner class TaggedExtractors : ForwardingExtractorsFactory(DefaultExtractorsFactory()) {
    override fun createExtractors(): Array<Extractor> =
      super.createExtractors().map(::tagAudioFormat).toTypedArray()

    override fun createExtractors(uri: Uri, responseHeaders: Map<String, List<String>>): Array<Extractor> =
      super.createExtractors(uri, responseHeaders).map(::tagAudioFormat).toTypedArray()

    private fun tagAudioFormat(extractor: Extractor): Extractor = object : ForwardingExtractor(extractor) {
      override fun init(output: ExtractorOutput) {
        super.init(object : ForwardingExtractorOutput(output) {
          override fun track(id: Int, type: Int): TrackOutput {
            val track = super.track(id, type)
            if (type != C.TRACK_TYPE_AUDIO) return track
            return object : ForwardingTrackOutput(track) {
              override fun format(format: Format) {
                val tagged = format.buildUpon().setId(tag)
                val gapless = item.gapless
                if (extractor is FragmentedMp4Extractor && item.decoder == "stream" &&
                  gapless != null && gapless.frames > 0 && gapless.sampleRate == format.sampleRate) {
                  // Squirmy's live fragmented profiles have no edit list. MediaCodec's Opus
                  // decoder reads pre-skip from dOps; the AAC decoder outputs its priming.
                  val packet = when (format.sampleMimeType) {
                    MimeTypes.AUDIO_AAC -> 1024
                    MimeTypes.AUDIO_OPUS -> 960
                    else -> 0
                  }
                  if (packet > 0 && format.encoderDelay == 0 && format.encoderPadding == 0) {
                    if (format.sampleMimeType == MimeTypes.AUDIO_AAC) {
                      tagged.setEncoderDelay(gapless.primingFrames.toInt())
                    }
                    val remainder = (gapless.frames + gapless.primingFrames) % packet
                    tagged.setEncoderPadding(((packet - remainder) % packet).toInt())
                  }
                }
                super.format(tagged.build())
              }
            }
          }
        })
      }
    }
  }
}

@UnstableApi
internal class PlaybackRenderers(
  context: Context,
  private val dsp: PlaybackDsp,
  private val gains: ConcurrentHashMap<String, TrackGain>,
) : DefaultRenderersFactory(context) {
  override fun buildAudioSink(context: Context, enableFloatOutput: Boolean, enableAudioOutputPlaybackParams: Boolean): AudioSink =
    MeteredAudioSink(DefaultAudioSink.Builder(context)
      .setEnableFloatOutput(false)
      .setAudioProcessors(arrayOf<AudioProcessor>(dsp))
      .build())

  override fun buildAudioRenderers(
    context: Context,
    extensionRendererMode: Int,
    mediaCodecSelector: MediaCodecSelector,
    enableDecoderFallback: Boolean,
    audioSink: AudioSink,
    eventHandler: Handler,
    eventListener: AudioRendererEventListener,
    out: ArrayList<Renderer>,
  ) {
    out.add(object : MediaCodecAudioRenderer(
      context, getCodecAdapterFactory(), mediaCodecSelector, enableDecoderFallback,
      eventHandler, eventListener, audioSink,
    ) {
      override fun onOutputFormatChanged(format: Format, mediaFormat: MediaFormat?) {
        dsp.trackGain = format.id?.let(gains::get)
        super.onOutputFormatChanged(format, mediaFormat)
      }
    })
  }
}
