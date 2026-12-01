import ExpoModulesCore
import ExpoUI
import SwiftUI

final class QueueRowProps: UIBaseViewProps {
  @Field var title: String = ""
  /** The quieter line under the title; none when empty. */
  @Field var detail: String = ""
  /** Colours as Expo UI's `foregroundStyle` takes them; the title's own colour when absent. */
  @Field var titleColor: String?
  @Field var detailColor: String?
  @Field var menuColor: String?
  /** The title and detail wrap instead of keeping to one line each (accessibility text sizes). */
  @Field var wraps: Bool = false
  /** The cover's opacity: lower for a song that will be skipped. */
  @Field var coverOpacity: Double = 1
  @Field var coverSize: Double = 48
  /** The least height of the row, which it grows from with its text. */
  @Field var minHeight: Double = 56
  /** What VoiceOver reads for the row's button, which plays it. */
  @Field var label: String = ""
  /** The menu's entries as JSON (`MenuEntry[]`), read only when it opens; no menu without them. */
  @Field var menu: String?
  @Field var menuLabel: String = ""
  var onPlay = EventDispatcher()
  var onSelect = EventDispatcher()
  var onHeight = EventDispatcher()
}

/**
 * A row of the iOS queue in one view: the song (cover, title, detail) as a button that plays
 * it, and its ellipsis menu. The same views and modifiers the row had as Expo UI views, but
 * one native view where those were a dozen, each laid out through Expo UI's dynamic list of
 * children: a row came into view as the page scrolled and cost its mount and its sizing.
 * The child is the cover (an `RNHostView`). The height is reported only when it changes.
 */
struct QueueRowView: ExpoSwiftUI.View {
  @ObservedObject var props: QueueRowProps

  init(props: QueueRowProps) {
    self.props = props
  }

  var body: some View {
    HStack(spacing: 0) {
      SwiftUI.Button(action: { props.onPlay() }) { song }
        .buttonStyle(.plain)
        .accessibilityLabel(props.label)
      if let menu = props.menu, #available(iOS 14.0, tvOS 17.0, *) {
        SwiftUI.Menu {
          MenuEntries(json: menu) { id in props.onSelect(["id": id]) }
        } label: {
          Image(systemName: "ellipsis")
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .font(.system(size: 19))
            .foreground(color(props.menuColor))
        }
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .accessibilityLabel(props.menuLabel)
      }
    }
    .frame(minHeight: props.minHeight)
    .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { height in
      props.onHeight(["height": height])
    }
  }

  private var song: some View {
    HStack(spacing: 12) {
      ZStack {
        if let cover = props.children?.first {
          let view: any View = cover.childView
          AnyView(view)
        }
      }
      .frame(width: props.coverSize, height: props.coverSize)
      .opacity(props.coverOpacity)
      VStack(alignment: .leading, spacing: 2) {
        Text(props.title)
          .font(.system(.body))
          .lineLimit(props.wraps ? nil : 1)
          .foreground(color(props.titleColor))
        if !props.detail.isEmpty {
          Text(props.detail)
            .font(.system(.subheadline))
            .foreground(color(props.detailColor))
            .lineLimit(props.wraps ? nil : 1)
        }
      }
      Spacer(minLength: 4)
    }
    .frame(minHeight: 44)
    .padding(.vertical, 4)
    .contentShape(Rectangle())
  }

  private func color(_ value: String?) -> Color? {
    value.flatMap { try? Color.convert(from: $0) }
  }
}

private extension View {
  /** `foregroundStyle` when there is a colour, as Expo UI's modifier is applied only when given one. */
  @ViewBuilder
  func foreground(_ color: Color?) -> some View {
    if let color {
      foregroundStyle(color)
    } else {
      self
    }
  }
}
