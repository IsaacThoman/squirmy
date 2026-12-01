import ExpoModulesCore
import SwiftUI

final class PlayingBarsViewProps: ExpoSwiftUI.ViewProps {
  @Field var playing: Bool = false
  @Field var color: Color = .accentColor
  /// 1 at the phone's body size; the TV's bars are larger.
  @Field var scale: Double = 1
}

/**
 * Six capsules beside the song playing, dancing to it: low notes on the left, high on the
 * right (`PlayingBarsMotion`, as the web app's). They read what the engine queues
 * (`SpectrumMeter`) at the frame being heard. When the music plays where this device cannot
 * hear it (another device, the classic engine) they move to a beat of their own; paused, they
 * settle at uneven heights, and under Reduce Motion they stand still there. Drawn every frame
 * by SwiftUI, with nothing from JavaScript. Hidden from VoiceOver; the row says it plays.
 */
struct PlayingBarsView: ExpoSwiftUI.View {
  static let barWidth: CGFloat = 2.5
  static let gap: CGFloat = 2
  static let height: CGFloat = 14

  @ObservedObject var props: PlayingBarsViewProps
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var motion = Motion()
  @State private var settling = false

  init(props: PlayingBarsViewProps) {
    self.props = props
  }

  private var moving: Bool { props.playing && !reduceMotion }

  var body: some View {
    let scale = CGFloat(props.scale)
    let bars = CGFloat(PlayingBarsMotion.bars)
    TimelineView(.animation(paused: !(moving || settling))) { context in
      Canvas { canvas, size in
        let levels = motion.advance(to: context.date, moving: moving)
        let width = Self.barWidth * scale
        let pitch = (size.width - width) / (bars - 1)
        for (index, level) in levels.enumerated() {
          let height = width + (size.height - width) * CGFloat(level)
          let rect = CGRect(x: CGFloat(index) * pitch, y: (size.height - height) / 2, width: width, height: height)
          canvas.fill(Path(roundedRect: rect, cornerRadius: width / 2), with: .color(props.color))
        }
      }
    }
    .frame(width: (Self.barWidth * bars + Self.gap * (bars - 1)) * scale, height: Self.height * scale)
    .accessibilityHidden(true)
    .onChange(of: moving) { now in
      guard !now else { return }
      // Runs the frames that settle the bars at rest.
      settling = true
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { if !moving { settling = false } }
    }
  }

  /// The bars' heights from one frame to the next, kept across SwiftUI's updates.
  final class Motion {
    private var bars = PlayingBarsMotion()
    private var last: Date?

    func advance(to date: Date, moving: Bool) -> [Float] {
      let seconds = last.map { date.timeIntervalSince($0) } ?? 0
      last = date
      let input: PlayingBarsMotion.Input
      if !moving {
        input = .rest
      } else {
        let uptime = ProcessInfo.processInfo.systemUptime
        input = SharedEngine.shared.spectrum.levels(at: uptime).map { .audio($0) } ?? .synthetic(uptime)
      }
      bars.step(input, seconds: seconds)
      return bars.levels
    }
  }
}
