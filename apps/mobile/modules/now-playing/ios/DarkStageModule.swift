import ExpoModulesCore

#if os(iOS)
import UIKit

/** Now Playing's stage (`DarkStageView`): everything it holds is drawn in the dark appearance. */
public class DarkStageModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyDarkStage")

    View(DarkStageView.self) {}
  }
}

/**
 * Now Playing is a dark stage in either appearance, as Apple Music's is. The React side takes
 * the dark palette for what it draws itself; this holds the native views inside it (the glass
 * buttons, the menus they open, the queue's cells, the volume slider) to the dark appearance
 * too, as an override of the trait collection that every subview inherits.
 */
class DarkStageView: ExpoView {
  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    overrideUserInterfaceStyle = .dark
  }
}
#else
// Expo registers this class on Apple platforms. The TV has no Now Playing stage of this kind.
public class DarkStageModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyDarkStageUnavailable")
  }
}
#endif
