import SwiftUI

/**
 * The bars that say "this is playing": in the Now Playing button, over the art of the playing
 * row, in place of an album track's number. They move while `playing`, and rest as dots when
 * paused, with Reduce Motion, and in Always On.
 */
struct EqualizerBars: View {
  var playing: Bool
  var color: Color = Theme.accent
  var bars = 4

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    Group {
      if playing && !reduceMotion && !dimmed {
        TimelineView(.animation(minimumInterval: 1 / 24)) { context in
          draw(at: context.date.timeIntervalSinceReferenceDate)
        }
      } else {
        draw(at: nil)
      }
    }
    .accessibilityHidden(true)
  }

  private func draw(at time: Double?) -> some View {
    Canvas { canvas, size in
      let gap = size.width / CGFloat(bars * 3 - 1)
      let width = gap * 2
      for index in 0..<bars {
        let level: CGFloat = if let time {
          Self.level(index, time)
        } else if playing {
          Self.restingLevel(index)
        } else {
          0
        }
        let height = max(width, size.height * level)
        let rect = CGRect(x: CGFloat(index) * (width + gap), y: (size.height - height) / 2, width: width, height: height)
        canvas.fill(Path(roundedRect: rect, cornerRadius: width / 2), with: .color(color))
      }
    }
  }

  /// Two sines per bar at unrelated speeds, so the bars never fall into step.
  private static func level(_ index: Int, _ t: Double) -> CGFloat {
    let speeds: [(Double, Double)] = [(7.1, 3.3), (5.3, 8.9), (9.7, 4.1), (6.1, 7.7), (8.3, 2.9)]
    let (a, b) = speeds[index % speeds.count]
    let value = 0.5 + 0.3 * sin(t * a + Double(index) * 1.7) + 0.2 * sin(t * b + Double(index) * 0.6)
    return CGFloat(min(1, max(0.18, value)))
  }

  /// Still bars of different heights: playing, but nothing may move.
  private static func restingLevel(_ index: Int) -> CGFloat { [0.55, 0.9, 0.4, 0.75, 0.6][index % 5] }
}

/// A ring that fills clockwise from the top, over a faint track.
struct ProgressRing: View {
  var progress: Double
  var lineWidth: CGFloat = 2.5
  var color: Color = .white
  var track: Color = .white.opacity(0.2)

  var body: some View {
    ZStack {
      Circle().stroke(track, lineWidth: lineWidth)
      Circle()
        .trim(from: 0, to: min(1, max(0, progress)))
        .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
        .rotationEffect(.degrees(-90))
    }
    .padding(lineWidth / 2)
    .accessibilityHidden(true)
  }
}

/// The "E" after an explicit song's or album's title, sized with the text beside it.
struct ExplicitBadge: View {
  var color: Color = Theme.secondary

  var body: some View {
    Image(systemName: "e.square.fill")
      .imageScale(.small)
      .foregroundStyle(color)
      .accessibilityLabel("Explicit")
  }
}

/// Where a song, album or playlist is with downloading to this watch.
enum DownloadState: Equatable {
  case none
  case waiting
  case downloading(Double)
  case done
  case failed

  init(_ progress: CollectionProgress?) {
    guard let progress else { self = .none; return }
    switch progress.state {
    case .done: self = .done
    case .failed: self = .failed
    case .queued: self = progress.done > 0 ? .downloading(progress.fraction) : .waiting
    case .downloading: self = .downloading(progress.fraction)
    }
  }

  var label: String? {
    switch self {
    case .none: nil
    case .waiting: "Waiting to download"
    case .downloading(let fraction): "Downloading, \(Int(fraction * 100)) percent"
    case .done: "Downloaded"
    case .failed: "Download failed"
    }
  }
}

extension AppModel {
  /// Whether this song is on the watch.
  func downloadState(of track: TrackSummary) -> DownloadState {
    downloads.index.file(trackId: track.id, albumId: track.album?.id) != nil ? .done : .none
  }

  func downloadState(_ kind: DownloadKind, _ id: String) -> DownloadState { DownloadState(downloads.progress(kind, id)) }
}

/// The small glyph at a row's or card's trailing edge: downloaded, or a ring while it downloads.
struct DownloadGlyph: View {
  var state: DownloadState
  var color: Color = Theme.quiet
  var size: CGFloat = 13

  var body: some View {
    switch state {
    case .none:
      EmptyView()
    case .waiting:
      Image(systemName: "arrow.down.circle.dotted")
        .font(.system(size: size))
        .foregroundStyle(color)
        .accessibilityHidden(true)
    case .downloading(let fraction):
      ProgressRing(progress: max(0.04, fraction), lineWidth: 2, color: Theme.accent, track: color.opacity(0.35))
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    case .done:
      Image(systemName: "arrow.down.circle.fill")
        .font(.system(size: size))
        .foregroundStyle(color)
        .accessibilityHidden(true)
    case .failed:
      Image(systemName: "exclamationmark.circle.fill")
        .font(.system(size: size))
        .foregroundStyle(Theme.danger)
        .accessibilityHidden(true)
    }
  }
}
