import SwiftUI
import WidgetKit

struct RecentlyPlayedEntry: TimelineEntry {
  let date: Date
  let signedIn: Bool
  let items: [SurfaceItem]

  static var sample: RecentlyPlayedEntry {
    RecentlyPlayedEntry(date: Date(), signedIn: true, items: [
      SurfaceItem(id: "liked", kind: "liked", title: "Liked Songs", subtitle: "Playlist", artwork: nil, color: nil, link: "playlist/liked"),
      SurfaceItem(id: "album:1", kind: "album", title: "Blue Hour", subtitle: "Mira Vale", artwork: nil, color: nil, tone: "#2D406C", link: "album/sample-1"),
      SurfaceItem(id: "artist:1", kind: "artist", title: "Lumen Drift", subtitle: "Artist", artwork: nil, color: nil, tone: "#4F7A9A", link: "artist/sample-1"),
      SurfaceItem(id: "playlist:1", kind: "playlist", title: "Night Drive", subtitle: "Playlist", artwork: nil, color: nil, tone: "#9A4F6E", link: "playlist/sample-1"),
      SurfaceItem(id: "album:2", kind: "album", title: "Pale Fruit", subtitle: "Glass Orchard", artwork: nil, color: nil, tone: "#397969", link: "album/sample-2"),
      SurfaceItem(id: "mix:1", kind: "mix", title: "Evening Drift", subtitle: "Made for you", artwork: nil, color: nil, tone: "#8B5C2E", link: "songs/mix~sample-1"),
    ])
  }
}

struct RecentlyPlayedProvider: TimelineProvider {
  func placeholder(in context: Context) -> RecentlyPlayedEntry { .sample }

  func getSnapshot(in context: Context, completion: @escaping (RecentlyPlayedEntry) -> Void) {
    let entry = Self.entry(SurfacePaths.read())
    completion(context.isPreview && entry.items.isEmpty ? .sample : entry)
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<RecentlyPlayedEntry>) -> Void) {
    // Written when Home loads in the app, which reloads this widget.
    completion(Timeline(entries: [Self.entry(SurfacePaths.read())], policy: .never))
  }

  static func entry(_ snapshot: SurfaceSnapshot?) -> RecentlyPlayedEntry {
    RecentlyPlayedEntry(date: Date(), signedIn: snapshot?.signedIn ?? false, items: snapshot?.recent ?? [])
  }
}

struct RecentlyPlayedWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "RecentlyPlayed", provider: RecentlyPlayedProvider()) { entry in
      RecentlyPlayedView(entry: entry)
    }
    .configurationDisplayName("Jump Back In")
    .description("What you played lately in Squirmy, a tap away.")
    .supportedFamilies([.systemMedium, .systemLarge])
    .contentMarginsDisabled()
  }
}

struct RecentlyPlayedView: View {
  let entry: RecentlyPlayedEntry
  @Environment(\.widgetFamily) private var family
  @Environment(\.widgetRenderingMode) private var rendering

  /// Medium fits one row of four; Large is Home's Jump Back In, two rows of three.
  private var columns: Int { family == .systemLarge ? 3 : 4 }
  private var rows: Int { family == .systemLarge ? 2 : 1 }
  private let margin: CGFloat = 16
  private var spacing: CGFloat { family == .systemLarge ? 14 : 12 }

  private var items: [SurfaceItem] { Array(entry.items.prefix(columns * rows)) }

  var body: some View {
    Group {
      if !entry.signedIn {
        WormScene(title: "Sign In to Squirmy", message: "Tap to open the app.")
      } else if items.isEmpty {
        WormScene(title: "Nothing Yet", message: "What you play shows up here.")
      } else {
        grid
      }
    }
    .widgetURL(WidgetLinks.home)
  }

  private var grid: some View {
    GeometryReader { proxy in
      let tile = (proxy.size.width - margin * 2 - spacing * CGFloat(columns - 1)) / CGFloat(columns)
      VStack(alignment: .leading, spacing: 0) {
        HStack {
          Text("Jump Back In").font(.headline)
          Spacer(minLength: 4)
          if rendering == .fullColor {
            WormMark(size: 24)
              .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
          }
        }
        ForEach(0..<rows, id: \.self) { row in
          Spacer(minLength: 6)
          HStack(alignment: .top, spacing: spacing) {
            ForEach(items.dropFirst(row * columns).prefix(columns)) { item in
              self.tile(item, size: tile)
            }
          }
        }
      }
      .padding(margin)
      .frame(width: proxy.size.width, height: proxy.size.height, alignment: .top)
    }
    .dynamicTypeSize(...DynamicTypeSize.large)
    .foregroundStyle(.primary)
    .widgetBackground { Color.squirmySurface }
  }

  private func tile(_ item: SurfaceItem, size: CGFloat) -> some View {
    let destination = WidgetLinks.url(item.link) ?? WidgetLinks.home
    let large = family == .systemLarge
    return VStack(alignment: .leading, spacing: 0) {
      ItemCover(item: item, size: size)
        .padding(.bottom, 6)
      Text(item.title)
        .font((large ? Font.caption : .caption2).weight(.semibold))
        .lineLimit(1)
      if large, let subtitle = item.subtitle {
        Text(subtitle)
          .font(.caption2)
          .opacity(0.7)
          .lineLimit(1)
      }
    }
    .frame(width: size, alignment: .leading)
    .accessibilityHidden(true)
    // Overlay the Link over the tile rather than wrapping Image/widgetAccentedRenderingMode
    // directly: WidgetKit drops Link hit-testing over accented UIImage layers.
    .overlay {
      Link(destination: destination) {
        Rectangle()
          .fill(Color.clear)
          .contentShape(Rectangle())
      }
      .accessibilityLabel(item.subtitle.map { "\(item.title), \($0)" } ?? item.title)
    }
  }
}
