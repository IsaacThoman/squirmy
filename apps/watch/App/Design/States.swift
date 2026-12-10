import SwiftUI

/// Squirmy's worm on its violet tile (the app icon's mark).
struct WormMark: View {
  var size: CGFloat = 44
  /// Bobs gently, as a mascot waiting with you; still with Reduce Motion and in Always On.
  var bobbing = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    Group {
      if bobbing && !reduceMotion && !dimmed {
        TimelineView(.animation(minimumInterval: 1 / 30)) { context in
          let t = context.date.timeIntervalSinceReferenceDate
          mark
            .rotationEffect(.degrees(sin(t * 1.6) * 3))
            .offset(y: CGFloat(sin(t * 2.2)) * size * 0.04)
        }
      } else {
        mark
      }
    }
    .shadow(color: Theme.violet.opacity(0.45), radius: size * 0.2, y: size * 0.06)
    .accessibilityHidden(true)
  }

  private var mark: some View {
    Image("WormMark")
      .resizable()
      .interpolation(.high)
      .frame(width: size, height: size)
      .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
  }
}

/**
 * A screen with nothing to show, or that could not load: the worm (or a glyph), a title, a
 * line of help and, when there is something to do, one button.
 */
struct EmptyStateView: View {
  let title: String
  var message: String?
  /// A glyph instead of the worm.
  var symbol: String?
  var action: (title: String, symbol: String, perform: () -> Void)?

  var body: some View {
    VStack(spacing: 8) {
      if let symbol {
        Image(systemName: symbol)
          .font(.system(size: 30, weight: .medium))
          .foregroundStyle(Theme.accent)
          .padding(.bottom, 2)
      } else {
        WormMark(size: 46, bobbing: true).padding(.bottom, 4)
      }
      Text(title)
        .font(.headline)
        .multilineTextAlignment(.center)
      if let message {
        Text(message)
          .font(.footnote)
          .foregroundStyle(Theme.secondary)
          .multilineTextAlignment(.center)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let action {
        Button(action: action.perform) {
          Label(action.title, systemImage: action.symbol).frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .padding(.top, 4)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 8)
  }
}

extension EmptyStateView {
  /// A load that failed with nothing saved to show: what went wrong, and Try again.
  static func failed(_ error: APIError, retry: @escaping () -> Void) -> EmptyStateView {
    if error.code == "offline" || error == .offline {
      return EmptyStateView(title: "You’re offline", message: "This hasn’t been saved on your watch yet. Downloads still play.", symbol: "wifi.slash", action: ("Try again", "arrow.clockwise", retry))
    }
    return EmptyStateView(title: "Couldn’t load this", message: error.userMessage, action: ("Try again", "arrow.clockwise", retry))
  }
}

// MARK: Skeletons

/// A shimmer across placeholder shapes, while a first load has nothing to show. Still with Reduce Motion and in Always On.
struct Shimmer: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  func body(content: Content) -> some View {
    if reduceMotion || dimmed {
      content.opacity(dimmed ? 0.65 : 1)
    } else {
      content.overlay {
        ShimmerSweep()
          .mask(content)
          .allowsHitTesting(false)
      }
    }
  }
}

private struct ShimmerSweep: View {
  @State private var swept = false

  var body: some View {
    GeometryReader { proxy in
      let width = proxy.size.width
      LinearGradient(colors: [.clear, .white.opacity(0.09), .clear], startPoint: .leading, endPoint: .trailing)
        .frame(width: width * 0.6)
        .offset(x: swept ? width * 1.2 : -width * 0.6)
        .animation(.linear(duration: 1.6).repeatForever(autoreverses: false), value: swept)
    }
    .task { swept = true }
  }
}

extension View {
  func shimmering() -> some View { modifier(Shimmer()) }
}

/// Rows of a list that is loading: a cover and two lines each.
struct SkeletonRows: View {
  var count = 4
  var artwork = true
  /// The shape of compact rows (Search).
  var compact = false

  private static let titleFractions: [CGFloat] = [0.82, 0.66, 0.92, 0.58]
  private static let subtitleFractions: [CGFloat] = [0.52, 0.62, 0.44, 0.56]

  var body: some View {
    VStack(spacing: compact ? 6 : 8) {
      ForEach(0..<count, id: \.self) { index in
        HStack(spacing: 8) {
          if artwork {
            RoundedRectangle(cornerRadius: Theme.thumbRadius).fill(Color.white.opacity(0.1)).frame(width: compact ? 32 : 34, height: compact ? 32 : 34)
          }
          VStack(alignment: .leading, spacing: 5) {
            SkeletonBar(fraction: Self.titleFractions[index % 4], height: 9, opacity: 0.13)
            SkeletonBar(fraction: Self.subtitleFractions[index % 4], height: 7, opacity: 0.08)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(compact ? 8 : 10)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.rowRadius, style: .continuous))
      }
    }
    .shimmering()
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Loading")
  }
}

private struct SkeletonBar: View {
  let fraction: CGFloat
  let height: CGFloat
  let opacity: Double

  var body: some View {
    GeometryReader { proxy in
      Capsule()
        .fill(Color.white.opacity(opacity))
        .frame(width: max(0, proxy.size.width * fraction), height: height)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .frame(height: height)
  }
}

/// A big card that is loading.
struct SkeletonCard: View {
  var height: CGFloat = 112

  var body: some View {
    RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous)
      .fill(Theme.surface)
      .frame(height: height)
      .overlay(alignment: .topLeading) {
        RoundedRectangle(cornerRadius: 6).fill(Color.white.opacity(0.08)).frame(width: 40, height: 40).padding(10)
      }
      .shimmering()
      .accessibilityLabel("Loading")
  }
}

// MARK: Offline

/// The calm line that says the watch is offline: what still works, not an error.
struct OfflineNote: View {
  var text = "Offline · showing downloads"
  var symbol = "wifi.slash"

  var body: some View {
    Label(text, systemImage: symbol)
      .font(.footnote)
      .foregroundStyle(Theme.secondary)
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityIdentifier("offline")
  }
}

/// Liked Songs' tile: its heart in white on one flat purple, the same picture as on the phone and the web.
struct LikedSongsTile: View {
  var cornerRadius: CGFloat = 6

  var body: some View {
    GeometryReader { proxy in
      ZStack {
        Color(CollectionCovers.likedTone)
        // 28% of the cover, as the phone's, but never under 18 points while that is at most half of it.
        Image(systemName: "heart.fill")
          .font(.system(size: max(proxy.size.width * 0.28, min(18, proxy.size.width * 0.5)), weight: .semibold))
          .foregroundStyle(.white)
      }
    }
    .aspectRatio(1, contentMode: .fit)
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .accessibilityHidden(true)
  }
}
