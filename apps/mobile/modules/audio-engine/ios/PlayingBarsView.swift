import ExpoModulesCore
import SwiftUI
import UIKit

final class PlayingBarsViewProps: ExpoSwiftUI.ViewProps {
  @Field var playing: Bool = false
  @Field var color: Color = .accentColor
  /// 1 at the phone's body size; the TV's bars are larger.
  @Field var scale: Double = 1
  /// Now Playing covers the screen: the bars hold still where they are until it moves away.
  @Field var covered: Bool = false
}

/**
 * Six capsules beside the song playing, dancing to it: low notes on the left, high on the
 * right (`PlayingBarsMotion`, as the web app's). They read what the engine queues
 * (`SpectrumMeter`) at the frame being heard. When the music plays where this device cannot
 * hear it (another device, the classic engine) they move to a beat of their own; paused, they
 * settle at uneven heights, and under Reduce Motion they stand still there. Hidden from
 * VoiceOver; the row says it plays.
 *
 * A SwiftUI view, for an `@expo/ui` tree, that only sizes the bars: a Core Animation layer
 * draws them (`PlayingBarsLayerView`), so a frame costs a path, not a pass of SwiftUI's graph.
 */
struct PlayingBarsView: ExpoSwiftUI.View {
  @ObservedObject var props: PlayingBarsViewProps
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  init(props: PlayingBarsViewProps) {
    self.props = props
  }

  var body: some View {
    let scale = CGFloat(props.scale)
    let size = PlayingBarsLayerView.size(scale: scale)
    PlayingBarsLayer(moving: props.playing && !reduceMotion, covered: props.covered, color: UIColor(props.color), scale: scale)
      .frame(width: size.width, height: size.height)
      .accessibilityHidden(true)
  }
}

private struct PlayingBarsLayer: UIViewRepresentable {
  let moving: Bool
  let covered: Bool
  let color: UIColor
  let scale: CGFloat

  func makeUIView(context: Context) -> PlayingBarsLayerView {
    PlayingBarsLayerView()
  }

  func updateUIView(_ view: PlayingBarsLayerView, context: Context) {
    view.update(moving: moving, covered: covered, color: color, scale: scale)
  }
}
