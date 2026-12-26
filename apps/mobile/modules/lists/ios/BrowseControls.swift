#if os(iOS)
import ExpoModulesCore
import SwiftUI

/*
 * The browse pages' controls (`src/library/BrowseControls.ios.tsx`) as SwiftUI views of their own,
 * each one view inside an Expo UI `Host` rather than a tree of Expo UI views: a title menu with its
 * sections, a button, the sort menu, the search field and the genre grid. They build what the Expo
 * UI trees built, view for view and modifier for modifier, so they draw the same; what they save
 * is the React element, the native view and the props object each of those views took to mount.
 */

// MARK: Shared

/** An option of a menu: what it stands for and what it says. */
struct BrowseMenuOption: Record, Identifiable {
  @Field var value: String = ""
  @Field var label: String = ""
  /** An SF Symbol beside the label. */
  @Field var icon: String?
  var id: String { value }
}

/** A run of a menu's options, under a title when it has one. */
struct BrowseMenuSection: Record {
  @Field var title: String?
  @Field var options: [BrowseMenuOption] = []
}

/**
 * A menu's choices as the system draws a choice among several: an inline picker, the chosen one
 * checked, each with its symbol when it has one.
 */
private func menuChoices(_ options: [BrowseMenuOption], value: String, select: @escaping (String) -> Void) -> some View {
  Picker(selection: Binding(get: { value }, set: { select($0) }), label: EmptyView()) {
    ForEach(options) { option in
      if let icon = option.icon {
        Label(option.label, systemImage: icon).tag(option.value)
      } else {
        Text(option.label).tag(option.value)
      }
    }
  }
  .pickerStyle(.inline)
}

// MARK: Title menu

final class TitleMenuProps: ExpoSwiftUI.ViewProps {
  @Field var title: String = ""
  @Field var hint: String = ""
  /** The title's point size: the large title's 34, grown with the reader's text size as far as page titles grow. */
  @Field var size: Double = 34
  /** Beside the iPad's tabs: one line whatever the title, shrunk and then cut short to fit the row. */
  @Field var singleLine: Bool = false
  @Field var sections: [BrowseMenuSection] = []
  @Field var value: String = ""
  @Field var textColor: Color = .primary
  /** The chevron after the title: chrome, so the secondary text colour, never the accent. */
  @Field var chevronColor: Color = .secondary
  var onSelect = EventDispatcher()
}

/** A page's large title that is also a menu of what the page shows (`TitleMenu`). */
struct TitleMenuView: ExpoSwiftUI.View {
  @ObservedObject var props: TitleMenuProps

  init(props: TitleMenuProps) {
    self.props = props
  }

  var body: some View {
    BrowseTitleMenu(title: props.title, hint: props.hint, size: CGFloat(props.size), singleLine: props.singleLine,
                    textColor: props.textColor, chevronColor: props.chevronColor) {
      ForEach(Array(props.sections.enumerated()), id: \.offset) { _, section in
        if let title = section.title {
          Section(title) { menuChoices(section.options, value: props.value, select: select) }
        } else {
          Section { menuChoices(section.options, value: props.value, select: select) }
        }
      }
    }
  }

  private func select(_ value: String) {
    props.onSelect(["value": value])
  }
}

// MARK: Button

final class BrowseButtonProps: ExpoSwiftUI.ViewProps {
  /** What VoiceOver reads. */
  @Field var label: String = ""
  @Field var icon: String?
  @Field var title: String?
  /** A round glass button (iOS 26's Liquid Glass), as the pages' corner buttons are. */
  @Field var glass: Bool = false
  @Field var textColor: Color = .primary
  @Field var accentColor: Color = .accentColor
  // Avoid `onPress`: react-native-tvos registers `topPress` as a bubbling event on every view.
  var onButtonPress = EventDispatcher()
}

/** A plain button with a symbol, a title or both, or a round glass one (`BrowseButton`). */
struct BrowseButtonView: ExpoSwiftUI.View {
  @ObservedObject var props: BrowseButtonProps

  init(props: BrowseButtonProps) {
    self.props = props
  }

  var body: some View {
    BrowseButton(label: props.label, icon: props.icon, title: props.title, glass: props.glass,
                 textColor: props.textColor, accentColor: props.accentColor) { props.onButtonPress() }
  }
}

// MARK: Sort menu

final class SortMenuProps: ExpoSwiftUI.ViewProps {
  @Field var options: [BrowseMenuOption] = []
  @Field var value: String = ""
  @Field var mutedColor: Color = .secondary
  var onSelect = EventDispatcher()
}

/** The Library's sort, a menu under its title (`LibrarySort`). */
struct SortMenuView: ExpoSwiftUI.View {
  @ObservedObject var props: SortMenuProps

  init(props: SortMenuProps) {
    self.props = props
  }

  var body: some View {
    let label = props.options.first { $0.value == props.value }?.label ?? props.value
    Menu {
      menuChoices(props.options, value: props.value) { props.onSelect(["value": $0]) }
    } label: {
      HStack(spacing: 6) {
        BrowseSymbol(name: "arrow.up.arrow.down", size: 14, color: props.mutedColor)
        // Stops growing before it would push the grid/list switch beside it off the screen.
        Text(label).font(browseLabelFont).foregroundStyle(props.mutedColor).lineLimit(1)
      }
      .frame(minHeight: 44)
      .contentShape(Rectangle())
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
    .buttonStyle(.plain)
    .menuIndicator(.hidden)
    .accessibilityLabel("Sort library, \(label)")
  }
}

// MARK: Search field

/** Text JavaScript puts in the field (`setText`, a clear), told apart from the last by `request`. */
struct SearchTextRequest: Record, Equatable {
  @Field var request: Int = 0
  @Field var text: String = ""

  static func == (lhs: SearchTextRequest, rhs: SearchTextRequest) -> Bool {
    lhs.request == rhs.request && lhs.text == rhs.text
  }
}

final class SearchFieldProps: ExpoSwiftUI.ViewProps {
  @Field var placeholder: String = ""
  /** The text it starts with. Afterwards the field keeps its own, as the person types. */
  @Field var initialText: String = ""
  @Field var autoFocus: Bool = false
  @Field var textRequest: SearchTextRequest?
  /** Raised to focus the field (a tab tapped again), and to put the keyboard away. */
  @Field var focusRequest: Int = 0
  @Field var blurRequest: Int = 0
  /**
   * A ✕ beside the field while it has the keyboard, as the system's search field has on iOS 26:
   * it empties the field and puts the keyboard away (Search's own field).
   */
  @Field var cancels: Bool = false
  @Field var surfaceColor: Color = .gray
  @Field var textColor: Color = .primary
  @Field var mutedColor: Color = .secondary
  @Field var radius: Double = 10
  var onChangeText = EventDispatcher()
  /** The field took the keyboard, or gave it up. */
  var onFocusChange = EventDispatcher()
}

/**
 * A search field with its magnifying glass and, once it holds text, a clear button (`SearchField`).
 * From iOS 26 a capsule of Liquid Glass, as the system's own search field is, with its ✕ beside it
 * while it has the keyboard (`cancels`); earlier, a rounded field in the surface colour, with Cancel.
 */
struct SearchFieldView: ExpoSwiftUI.View {
  @ObservedObject var props: SearchFieldProps
  @State private var text: String?

  init(props: SearchFieldProps) {
    self.props = props
  }

  private var binding: Binding<String> {
    Binding(
      get: { text ?? props.initialText },
      set: { next in
        guard next != (text ?? props.initialText) else { return }
        text = next
        props.onChangeText(["text": next])
      }
    )
  }

  var body: some View {
    BrowseSearchField(placeholder: props.placeholder, text: binding, autoFocus: props.autoFocus,
                      focusRequest: props.focusRequest, blurRequest: props.blurRequest, cancels: props.cancels,
                      surfaceColor: props.surfaceColor, textColor: props.textColor, mutedColor: props.mutedColor,
                      radius: props.radius, onFocusChange: { props.onFocusChange(["focused": $0]) })
      .onChange(of: props.textRequest) { _, request in
        guard let request else { return }
        text = request.text
      }
  }
}

// MARK: Genre grid

/** A genre's card: one of its covers, and its name on a band of the cover's colour. */
struct GenreCardRecord: Record, Identifiable {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var width: Double = 0
  @Field var color: Color = .gray
  @Field var cover: GenreCoverRecord?
  /** Offline: it can't open, and fades as unavailable collections do. */
  @Field var dim: Bool = false
}

struct GenreCoverRecord: Record {
  @Field var uri: String = ""
  @Field var key: String?
  @Field var thumbhash: String?
}

final class GenreGridProps: ExpoSwiftUI.ViewProps {
  @Field var items: [GenreCardRecord] = []
  @Field var columns: Int = 2
  /** A card with no cover: the music note in `quietColor` on the card's colour. */
  @Field var quietColor: Color = .secondary
  @Field var radius: Double = 12
  // Avoid `onPress`: react-native-tvos registers `topPress` as a bubbling event on every view.
  var onItemPress = EventDispatcher()
}

/** Search's genres as cards in a grid (`GenreGrid`). */
struct GenreGridView: ExpoSwiftUI.View {
  @ObservedObject var props: GenreGridProps

  init(props: GenreGridProps) {
    self.props = props
  }

  var body: some View {
    let cards = props.items.map { item in
      BrowseCard(id: item.id, title: item.title, width: item.width, color: item.color,
                 cover: item.cover.map { CoverSpec(uri: $0.uri, key: $0.key, thumbhash: $0.thumbhash) }, dim: item.dim)
    }
    BrowseCardGrid(items: cards, columns: props.columns, quietColor: props.quietColor, radius: props.radius) { id in
      props.onItemPress(["id": id])
    }
  }
}
#endif
