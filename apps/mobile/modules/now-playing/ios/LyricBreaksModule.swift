import ExpoModulesCore

#if os(iOS)
import UIKit

/** Where a lyric line in Japanese, Chinese or Korean breaks across two lines (`LyricBreaks.balanced`). */
public class LyricBreaksModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyLyricBreaks")

    Function("balanced") { (text: String, width: Double, fontScale: Double) -> [Int] in
      LyricBreaks.balanced(text, width: CGFloat(width), font: LyricBreaks.lineFont(fontScale: fontScale))
    }
  }
}

#else
// Expo registers this class on Apple platforms. The TV keeps the system's line breaks.
public class LyricBreaksModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SquirmyLyricBreaksUnavailable")
  }
}
#endif
