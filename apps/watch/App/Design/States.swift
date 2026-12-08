import SwiftUI

/// Squirmy's worm on its violet tile (the app icon's mark).
struct WormMark: View {
  var size: CGFloat = 44
  /// Bobs gently, as a mascot waiting with you; still with Reduce Motion and in Always On.
  var bobbing = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.isLuminanceReduced) private var dimmed

  var body: some View {
    let moving = bobbing && !reduceMotion && !dimmed
    TimelineView(.animation(minimumInterval: 1 / 30, paused: !moving)) { context in
      let t = context.date.timeIntervalSinceReferenceDate
      Image("WormMark")
        .resizable()
        .interpolation(.high)
        .frame(width: size, height: size)
        .clipShape(RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
        .rotationEffect(.degrees(moving ? sin(t * 1.6) * 3 : 0))
        .offset(y: moving ? CGFloat(sin(t * 2.2)) * size * 0.04 : 0)
        .shadow(color: Theme.violet.opacity(0.45), radius: size * 0.2, y: size * 0.06)
    }
    .accessibilityHidden(true)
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

/// A shimmer across placeholder shapes, while a first load has nothing to show. Still with Reduce Motion.
struct Shimmer: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  func body(content: Content) -> some View {
    content.overlay {
      if !reduceMotion {
        TimelineView(.animation) { context in
          let phase = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.6) / 1.6
          GeometryReader { proxy in
            LinearGradient(colors: [.clear, .white.opacity(0.09), .clear], startPoint: .leading, endPoint: .trailing)
              .frame(width: proxy.size.width * 0.6)
              .offset(x: proxy.size.width * (phase * 1.8 - 0.6))
          }
        }
        .mask(content)
        .allowsHitTesting(false)
      }
    }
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

  var body: some View {
    VStack(spacing: compact ? 6 : 8) {
      ForEach(0..<count, id: \.self) { index in
        HStack(spacing: 8) {
          if artwork {
            RoundedRectangle(cornerRadius: Theme.thumbRadius).fill(Color.white.opacity(0.1)).frame(width: compact ? 32 : 34, height: compact ? 32 : 34)
          }
          VStack(alignment: .leading, spacing: 5) {
            Capsule().fill(Color.white.opacity(0.13)).frame(width: [92, 74, 104, 66][index % 4], height: 9)
            Capsule().fill(Color.white.opacity(0.08)).frame(width: [58, 70, 48, 62][index % 4], height: 7)
          }
          Spacer(minLength: 0)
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

  var body: some View {
    Label(text, systemImage: "wifi.slash")
      .font(.footnote)
      .foregroundStyle(Theme.secondary)
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityIdentifier("offline")
  }
}

/// Liked Songs' tile: the heart on Squirmy's lavender gradient (it has no cover).
struct LikedSongsTile: View {
  var cornerRadius: CGFloat = 6

  var body: some View {
    GeometryReader { proxy in
      ZStack {
        LinearGradient(colors: [Color(hex: 0x6E_5C_D6), Theme.accent], startPoint: .bottomLeading, endPoint: .topTrailing)
        Image(systemName: "heart.fill")
          .font(.system(size: proxy.size.width * 0.44, weight: .semibold))
          .foregroundStyle(.white)
      }
    }
    .aspectRatio(1, contentMode: .fit)
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .accessibilityHidden(true)
  }
}
