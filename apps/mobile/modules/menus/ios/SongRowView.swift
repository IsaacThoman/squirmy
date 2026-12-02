import ExpoModulesCore
import ExpoUI
import SwiftUI

#if os(iOS)
final class SongRowProps: UIBaseViewProps {
  /** What VoiceOver reads for the row's button, which plays the song. */
  @Field var label: String = ""
  @Field var title: String = ""
  @Field var titleColor: Color?
  @Field var explicit: Bool = false
  @Field var explicitColor: Color?
  /** Whether the row has a second line (the credit, the download mark or the loading text). */
  @Field var detailLine: Bool = false
  /** The second line's text. */
  @Field var detail: String?
  @Field var detailColor: Color?
  /** The download state's SF Symbol, before the credit. */
  @Field var mark: String?
  @Field var markColor: Color?
  /** Accessibility text sizes: titles and credits take more lines, and the row more room. */
  @Field var large: Bool = false
  /** The row's least height; its exact height where rows are not measured (`fixedHeight`). */
  @Field var minHeight: Double = 56
  @Field var fixedHeight: Bool = false
  /** Space before the number or the cover. */
  @Field var leadInset: Double = 0
  /** Where the separator ends, from the row's leading edge; the list's own place without it. */
  @Field var separatorTrailing: Double?
  /** The menus' entries as JSON (`MenuEntry[]`), read only when one opens. */
  @Field var entries: String = "[]"
  @Field var menuLabel: String = ""
  @Field var menuColor: Color?
  @Field var heartIcon: String = "heart"
  @Field var heartLabel: String = ""
  @Field var heartSelected: Bool = false
  @Field var heartColor: Color?
  /** "Continue from here", left of the heart; no button without it. */
  @Field var continueLabel: String?
  @Field var continueIcon: String = "arrow.turn.down.right"
  @Field var continueColor: Color?
  /** The row was tapped. */
  var onPlay = EventDispatcher()
  var onHeart = EventDispatcher()
  var onContinue = EventDispatcher()
  /** Sends the `id` of the menu entry chosen. */
  var onSelect = EventDispatcher()
}

/**
 A song row (`SongRow` in `src/library/SongList.ios.tsx`) as one view: the views and modifiers
 its Expo UI tree had, from the row's data. That tree was some thirty native views, each laid out
 through Expo UI's dynamic list of children, and a list built, sized and laid out every one of
 them for each row that scrolled into view. The child is the number or the cover, with what
 shows the song playing, which stays Expo UI views.
 */
struct SongRowView: ExpoSwiftUI.View {
  @ObservedObject var props: SongRowProps

  init(props: SongRowProps) {
    self.props = props
  }

  var body: some View {
    HStack(spacing: 0) {
      // The long press's menu and the ⋯ menu list the same entries, built only when one opens.
      // The row plays on a tap only: a sideways drag that the list doesn't take as a swipe ended
      // over the button and played the song.
      SwiftUI.Button(action: { props.onPlay() }) { song }
        .accessibilityLabel(props.label)
        .buttonStyle(TapOnlyButtonStyle())
        .contextMenu { MenuEntries(json: props.entries, select: select) }
      if let continueLabel = props.continueLabel {
        SwiftUI.Button(action: { props.onContinue() }) {
          Image(systemName: props.continueIcon)
            .frame(width: 38, height: 44)
            .contentShape(Rectangle())
            .font(.system(size: 17))
            .foreground(props.continueColor)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(continueLabel)
        .help(continueLabel)
      }
      SwiftUI.Button(action: { props.onHeart() }) {
        Image(systemName: props.heartIcon)
          .frame(width: 38, height: 44)
          .contentShape(Rectangle())
          .font(.system(size: 18))
          .foreground(props.heartColor)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(props.heartLabel)
      .accessibilityAddTraits(props.heartSelected ? .isSelected : [])
      SwiftUI.Menu {
        MenuEntries(json: props.entries, select: select)
      } label: {
        Image(systemName: "ellipsis")
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
          .font(.system(size: 19))
          .foreground(props.menuColor)
      }
      .buttonStyle(.plain)
      .menuIndicator(.hidden)
      .accessibilityLabel(props.menuLabel)
    }
    .padding(EdgeInsets(top: 0, leading: props.leadInset, bottom: 0, trailing: 0))
    .rowFrame(props)
    .separatorEnd(props.separatorTrailing)
  }

  private func select(_ id: String) {
    props.onSelect(["id": id])
  }

  private var song: some View {
    HStack(spacing: 12) {
      if let leading = props.children?.first {
        let view: any View = leading.childView
        AnyView(view)
      }
      // The separator starts under the title, as in Apple's lists, not under the number or the cover.
      VStack(alignment: .leading, spacing: 2) {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
          Text(props.title)
            .foreground(props.titleColor)
            .font(.body)
            .lineLimit(props.large ? 4 : 1)
          if props.explicit {
            Image(systemName: "e.square.fill")
              .accessibilityHidden(true)
              .font(.system(size: 13))
              .foreground(props.explicitColor)
          }
        }
        if props.detailLine {
          HStack(spacing: 3) {
            if let mark = props.mark {
              Image(systemName: mark)
                .font(.system(size: 11))
                .foreground(props.markColor)
            }
            if let detail = props.detail {
              Text(detail)
                .foreground(props.detailColor)
                .font(.subheadline)
                .lineLimit(props.large ? 3 : 1)
            }
          }
        }
      }
      .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
      Spacer(minLength: 5)
    }
    .rowFrame(props)
    .padding(EdgeInsets(top: props.large ? 8 : 0, leading: 0, bottom: props.large ? 8 : 0, trailing: 0))
    .contentShape(Rectangle())
  }
}

private extension View {
  @ViewBuilder
  func rowFrame(_ props: SongRowProps) -> some View {
    if props.fixedHeight {
      frame(height: props.minHeight)
    } else {
      frame(minHeight: props.minHeight)
    }
  }

  @ViewBuilder
  func separatorEnd(_ trailing: Double?) -> some View {
    if let trailing {
      alignmentGuide(.listRowSeparatorTrailing) { _ in CGFloat(trailing) }
    } else {
      self
    }
  }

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
#endif
