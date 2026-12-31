import ActivityKit
import SwiftUI
import WidgetKit

/// Downloads in progress, on the Lock Screen and in the Dynamic Island.
struct DownloadsLiveActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: DownloadActivityAttributes.self) { context in
      VStack(spacing: 12) {
        DownloadSummary(state: context.state, stale: context.isStale)
        if !context.state.finished { DownloadBar(state: context.state) }
      }
      .padding(16)
      .foregroundStyle(.white)
      .activityBackgroundTint(Color(red: 26.0 / 255, green: 20.0 / 255, blue: 46.0 / 255))
      .activitySystemActionForegroundColor(.white)
      .widgetURL(WidgetLinks.downloads ?? WidgetLinks.home)
    } dynamicIsland: { context in
      DynamicIsland {
        // The bottom region alone: the leading and trailing ones run under the island's corners.
        DynamicIslandExpandedRegion(.bottom) {
          VStack(spacing: 12) {
            DownloadSummary(state: context.state, stale: context.isStale)
            if !context.state.finished { DownloadBar(state: context.state) }
          }
          .padding(.horizontal, 8)
          .padding(.bottom, 8)
        }
      } compactLeading: {
        WormMark(size: 24)
          .clipShape(Circle())
      } compactTrailing: {
        DownloadRing(state: context.state)
      } minimal: {
        DownloadRing(state: context.state)
      }
      .keylineTint(.squirmyLavender)
      .widgetURL(WidgetLinks.downloads ?? WidgetLinks.home)
    }
  }
}

private struct DownloadSummary: View {
  let state: DownloadActivityAttributes.ContentState
  let stale: Bool

  var body: some View {
    HStack(spacing: 12) {
      WormMark(size: 44)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
      VStack(alignment: .leading, spacing: 2) {
        Text(state.title).font(.headline)
        Text(detail).font(.subheadline).opacity(0.75)
      }
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
      if state.finished {
        Image(systemName: "checkmark")
          .font(.title3.weight(.bold))
          .foregroundStyle(Color.squirmyLavender)
          .accessibilityHidden(true)
      }
    }
  }

  private var detail: String {
    // A suspended app can't say how far it got; the transfers go on without it.
    stale && !state.finished ? "Open Squirmy for progress" : state.detail
  }
}

// The colors are named, not `.tint`: a Live Activity does not take the extension's AccentColor and falls back to blue.

private struct DownloadBar: View {
  let state: DownloadActivityAttributes.ContentState

  var body: some View {
    ProgressView(value: fraction(state))
      .progressViewStyle(.linear)
      .tint(.squirmyLavender)
      .accessibilityHidden(true)
  }
}

/// How far the downloads are, small enough for either side of the Dynamic Island.
private struct DownloadRing: View {
  let state: DownloadActivityAttributes.ContentState

  var body: some View {
    ZStack {
      Circle().stroke(Color.squirmyLavender.opacity(0.3), lineWidth: 3)
      Circle()
        .trim(from: 0, to: state.finished ? 1 : fraction(state))
        .stroke(Color.squirmyLavender, style: StrokeStyle(lineWidth: 3, lineCap: .round))
        .rotationEffect(.degrees(-90))
      Image(systemName: state.finished ? "checkmark" : "arrow.down")
        .font(.system(size: 9, weight: .heavy))
        .foregroundStyle(Color.squirmyLavender)
    }
    .frame(width: 20, height: 20)
    .padding(2)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(state.finished ? "Downloaded" : "\(state.done) of \(state.total) downloaded")
  }
}

private func fraction(_ state: DownloadActivityAttributes.ContentState) -> Double {
  state.total > 0 ? max(0, min(1, Double(state.done) / Double(state.total))) : 0
}
