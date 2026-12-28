import Foundation

/**
 * The playing bars' motion, as the web app's (`apps/web/src/player/visualizer.ts`): keep the
 * numbers in step with it. Each bar's height from 0 (a dot) to 1, one frame at a time.
 */
struct PlayingBarsMotion {
  static let bars = 6
  static let edgesHz: [Double] = [40, 120, 240, 530, 1800, 4700, 12_000]
  static let offsetDb: [Float] = [-2, -3, 4, 5, 10, 7]
  static let resting: [Float] = [0.35, 0.1, 0.6, 0.45, 0.25, 0.15]
  private static let rangeDb: Float = 24
  private static let ceilingFallDbPerSecond: Float = 3
  private static let ceilingFloorDb: Float = -50
  private static let follow: Double = 0.03
  private static let settle: Double = 0.12

  enum Input {
    case audio([Float])
    case synthetic(TimeInterval)
    case rest
  }

  private(set) var levels: [Float] = PlayingBarsMotion.resting
  private var ceiling = PlayingBarsMotion.ceilingFloorDb

  /// Moves the bars on by `seconds`. Returns whether they are still moving.
  @discardableResult
  mutating func step(_ input: Input, seconds: Double) -> Bool {
    let dt = min(max(seconds, 0), 0.1)
    let target: [Float]
    switch input {
    case .audio(let levelsDb):
      let count = min(levelsDb.count, Self.bars)
      var loudest: Float = -.infinity
      for bar in 0..<count {
        let db = levelsDb[bar]
        guard db.isFinite else { continue }
        loudest = max(loudest, db + Self.offsetDb[bar])
      }
      ceiling = max(loudest, ceiling - Self.ceilingFallDbPerSecond * Float(dt), Self.ceilingFloorDb)
      target = (0..<Self.bars).map { bar in
        guard bar < count else { return 0 }
        let db = levelsDb[bar]
        guard db.isFinite else { return 0 }
        return clamp((db + Self.offsetDb[bar] - ceiling + Self.rangeDb) / Self.rangeDb)
      }
    case .synthetic(let time):
      target = Self.synthetic(time)
    case .rest:
      target = Self.resting
    }
    let isRest: Bool
    if case .rest = input { isRest = true } else { isRest = false }
    let follow = Float(1 - exp(-dt / (isRest ? Self.settle : Self.follow)))
    var moving = !isRest
    for bar in 0..<Self.bars {
      let gap = target[bar] - levels[bar]
      if abs(gap) < 0.002 {
        levels[bar] = target[bar]
      } else {
        levels[bar] += gap * follow
        moving = true
      }
    }
    return moving
  }

  /// A steady beat in the low bars and slow swells above it, for music this device cannot hear.
  static func synthetic(_ seconds: TimeInterval) -> [Float] {
    let beat = (seconds * 2).truncatingRemainder(dividingBy: 1)
    let kick = exp(-beat / 0.12)
    return (0..<bars).map { bar in
      let wave = sin(seconds * swellA[bar] + Double(bar) * 1.7) * 0.32 + sin(seconds * swellB[bar] + Double(bar) * 2.9) * 0.2
      return clamp(Float(syntheticCenter[bar] + wave + kick * syntheticKick[bar]))
    }
  }

  private static let swellA = [5.3, 7.1, 6.2, 8.9, 11.3, 9.7]
  private static let swellB = [13.1, 9.4, 15.7, 12.2, 17.9, 21.4]
  private static let syntheticCenter = [0.35, 0.25, 0.45, 0.42, 0.35, 0.25]
  private static let syntheticKick = [0.45, 0.4, 0.15, 0, 0.05, 0.12]
}

private func clamp(_ value: Float) -> Float { min(1, max(0, value)) }
