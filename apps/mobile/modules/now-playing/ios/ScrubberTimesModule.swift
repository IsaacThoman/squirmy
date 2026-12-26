import ExpoModulesCore

#if os(iOS)
import UIKit

/// Keep both controls as the actual Fabric views, including the scrubber's
/// adjustable accessibility element. The guest supplies a UIView base instead.
class PlaybackControlView: ExpoView {
  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    installControl()
  }

  func installControl() {}
}

/// Only the Expo boundary needs the Record and its property wrappers.
struct PlaybackClockProp: Record {
  @Field var positionMs: Double = 0
  @Field var at: Double = 0
  @Field var rate: Double = 0
  @Field var durationMs: Double = 0

  var clock: PlaybackClock {
    PlaybackClock(positionMs: positionMs, at: at, rate: rate, durationMs: durationMs)
  }
}

/** Now Playing's times beside the scrubber (`ScrubberTimesView`), which keep time natively. */
public class ScrubberTimesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyScrubberTimes")

    View(ScrubberTimesView.self) {
      Prop("clock") { (view: ScrubberTimesView, clock: PlaybackClockProp?) in
        view.clock = clock?.clock
      }
      Prop("running") { (view: ScrubberTimesView, running: Bool?) in
        view.running = running ?? true
      }
      Prop("color") { (view: ScrubberTimesView, color: UIColor?) in
        view.color = color
      }
      Prop("activeColor") { (view: ScrubberTimesView, color: UIColor?) in
        view.activeColor = color
      }
      Prop("fontSize") { (view: ScrubberTimesView, size: Double?) in
        view.fontSize = CGFloat(size ?? 12)
      }
      Prop("active") { (view: ScrubberTimesView, active: Bool?) in
        view.active = active ?? false
      }
    }
  }
}
#else
// Expo registers this class on Apple platforms. The TV draws its own scrubber.
public class ScrubberTimesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyScrubberTimesUnavailable")
  }
}
#endif
