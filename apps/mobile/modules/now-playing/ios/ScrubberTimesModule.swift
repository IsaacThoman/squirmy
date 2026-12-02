import ExpoModulesCore

#if os(iOS)
/** Now Playing's times beside the scrubber (`ScrubberTimesView`), which keep time natively. */
public class ScrubberTimesModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyScrubberTimes")

    View(ScrubberTimesView.self) {
      Prop("clock") { (view: ScrubberTimesView, clock: PlaybackClock?) in
        view.clock = clock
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
