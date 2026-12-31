import SwiftUI

/**
 * A song in a list: a small cover (or its number on an album), the title with its explicit
 * badge, the artist, and whether it is on the watch. The song playing shows moving bars over
 * its cover or in place of its number. A song that cannot play is gray, and says why to
 * VoiceOver. Wrap it in a `Button` that plays it, and give it `.actionMenu(.track(track))`.
 */
struct SongRow: View {
  enum Leading: Equatable {
    case artwork
    /// An album's track number.
    case number(Int?)
    case none
  }

  let track: TrackSummary
  var leading: Leading = .artwork
  /// The line under the title; the artists by default.
  var subtitle: String?
  var showsSubtitle = true
  /// A smaller cover and tighter padding, where many results should fit (Search).
  var compact = false

  @Environment(AppModel.self) private var app
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let grayReason = app.grayReason(track)
    let playable = grayReason == nil
    let downloadState = app.downloadState(of: track)
    let isCurrent = app.currentTrackId == track.id && (app.playsHere || app.connection == .online)
    let playing = isCurrent && app.playingNow
    // At accessibility sizes on 40–44 mm a cover goes above the title, as the system's own
    // lists put their icons, so the title has the row's whole width and a long word stays whole.
    let stacked = leading == .artwork && typeSize.isAccessibilitySize && ScreenSize.isSmallOrRegular
    let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
    layout {
      leadingView(isCurrent: isCurrent, playing: playing, faded: !playable)
      let line = showsSubtitle ? subtitle ?? (track.artistCredit.isEmpty ? nil : track.artistCredit) : nil
      VStack(alignment: .leading, spacing: 1) {
        title
          .font(compact ? .subheadline : .body)
          .foregroundStyle(playable ? (isCurrent ? Theme.accent : Theme.text) : Theme.quiet)
          .lineLimit(2)
          .frame(maxWidth: .infinity, alignment: .leading)
        if let line {
          // The download glyph ends this line, so the title has the row's whole width and a long
          // word is not split on the small watches.
          HStack(spacing: 4) {
            Text(line)
              .font(.footnote)
              .foregroundStyle(playable ? Theme.secondary : Theme.quiet.opacity(0.8))
              .lineLimit(1)
              // Where many rows must fit (Search), a little smaller before the kind and artist are cut.
              .minimumScaleFactor(compact ? 0.85 : 1)
            Spacer(minLength: 0)
            DownloadGlyph(state: downloadState)
          }
        }
      }
      if line == nil { DownloadGlyph(state: downloadState) }
    }
    .padding(.vertical, compact ? 0 : 2)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityText(grayReason: grayReason, downloadState: downloadState, isCurrent: isCurrent, playing: playing))
    .accessibilityAddTraits(.isButton)
  }

  private var title: Text {
    if track.explicit == true {
      return Text("\(track.title) \(Text(Image(systemName: "e.square.fill")).foregroundStyle(Theme.quiet))")
    }
    return Text(track.title)
  }

  @ViewBuilder private func leadingView(isCurrent: Bool, playing: Bool, faded: Bool) -> some View {
    switch leading {
    case .artwork:
      CoverView(artwork: track.album?.artwork, points: compact ? 32 : 34, cornerRadius: Theme.thumbRadius, faded: faded)
        .frame(width: compact ? 32 : 34, height: compact ? 32 : 34)
        .overlay {
          if isCurrent {
            RoundedRectangle(cornerRadius: Theme.thumbRadius).fill(.black.opacity(0.45))
            EqualizerBars(playing: playing, color: .white).frame(width: 14, height: 12)
          }
        }
    case .number(let number):
      Group {
        if isCurrent {
          EqualizerBars(playing: playing).frame(width: 14, height: 12)
        } else {
          Text(number.map(String.init) ?? "–").font(.footnote.monospacedDigit()).foregroundStyle(Theme.quiet)
        }
      }
      .frame(minWidth: 18)
    case .none:
      EmptyView()
    }
  }

  private func accessibilityText(grayReason: String?, downloadState: DownloadState, isCurrent: Bool, playing: Bool) -> String {
    var parts = [track.title]
    if showsSubtitle { parts.append(subtitle ?? track.artistCredit) }
    if track.explicit == true { parts.append("Explicit") }
    if isCurrent { parts.append(playing ? "Now playing" : "Paused") }
    if let download = downloadState.label { parts.append(download) }
    if let grayReason { parts.append(grayReason) }
    return parts.filter { !$0.isEmpty }.joined(separator: ", ")
  }
}

/// A navigation row: a glyph in lavender and a title, as the root's and the Library's rows.
struct NavigationRow: View {
  let title: String
  let symbol: String
  var tint: Color = Theme.accent
  var detail: String?

  var body: some View {
    HStack(spacing: 10) {
      Image(systemName: symbol)
        .font(.system(size: 17, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: 24)
      VStack(alignment: .leading, spacing: 0) {
        Text(title).font(.body).foregroundStyle(Theme.text)
        if let detail {
          Text(detail)
            .font(.footnote)
            .foregroundStyle(Theme.secondary)
            .lineLimit(2)
        }
      }
      Spacer(minLength: 0)
    }
    .padding(.vertical, 6)
    .accessibilityElement(children: .combine)
  }
}

/// A section's title over its rows or cards: small, in the secondary colour.
struct SectionHeader: View {
  let title: String
  var body: some View {
    Text(title)
      .font(.footnote.weight(.semibold))
      .foregroundStyle(Theme.secondary)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.leading, 4)
      .padding(.top, 6)
      .accessibilityAddTraits(.isHeader)
  }
}

/// "See all", the wide capsule under a section.
struct SeeAllButton: View {
  var title = "See all"
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Text(title).font(.body.weight(.semibold)).frame(maxWidth: .infinity)
    }
    .buttonStyle(.glass)
  }
}
