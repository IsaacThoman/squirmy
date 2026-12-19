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

/** A symbol beside a label (`Symbol` in `src/native/Controls.tsx`): Expo UI's `Image`, hidden from VoiceOver. */
private struct BrowseSymbol: View {
  let name: String
  let size: CGFloat
  let color: Color

  var body: some View {
    Image(systemName: name)
      .accessibilityHidden(true)
      .font(.system(size: size, weight: .regular, design: .default))
      .foregroundStyle(color)
  }
}

private extension View {
  /** `hitShape`: all of the frame takes the touch. */
  func hitShape() -> some View { contentShape(Rectangle()) }
}

/** `labelFont`: the subheadline, semibold. */
private let labelFont = Font.system(.subheadline, design: .default).weight(.semibold)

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
    let size = CGFloat(props.size)
    HStack(spacing: 0) {
      Menu {
        ForEach(Array(props.sections.enumerated()), id: \.offset) { _, section in
          if let title = section.title {
            Section(title) { menuChoices(section.options, value: props.value, select: select) }
          } else {
            Section { menuChoices(section.options, value: props.value, select: select) }
          }
        }
      } label: {
        HStack(spacing: 7) {
          // The system's large title: bold, with its own tracking.
          Text(props.title)
            .font(.system(size: size, weight: .bold, design: .default))
            .foregroundStyle(props.textColor)
            // A single word has nowhere to wrap: where the row is too narrow for it, it shrinks
            // rather than break apart. A longer name, such as a folder's, takes a second line, except
            // in the tab bar's row, which has room for one.
            .lineLimit(props.title.contains(" ") && !props.singleLine ? 2 : 1)
            .minimumScaleFactor(0.65)
          Image(systemName: "chevron.down")
            .accessibilityHidden(true)
            .font(.system(size: (size * 0.5).rounded(), weight: .semibold, design: .default))
            .imageScale(.small)
            .foregroundStyle(props.chevronColor)
        }
        .frame(minHeight: 48)
        .hitShape()
      }
      .buttonStyle(.plain)
      .menuIndicator(.hidden)
      .accessibilityLabel(props.title)
      .accessibilityHint(props.hint)
      .accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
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
    let button = SwiftUI.Button(action: { props.onButtonPress() }) {
      content
    }
    Group {
      if props.glass, #available(iOS 26.0, *) {
        button.buttonStyle(.glass).buttonBorderShape(.circle)
      } else {
        button.buttonStyle(.plain)
      }
    }
    .accessibilityLabel(props.label)
  }

  private var content: some View {
    let title = props.title
    // A chevron that leads somewhere ("See all ›") follows its title, as the system's disclosure does.
    let trailing = title != nil && props.icon == "chevron.right"
    let side: CGFloat = props.glass ? 30 : 44
    return HStack(spacing: 6) {
      if let icon = props.icon, !trailing {
        BrowseSymbol(name: icon, size: title != nil ? 14 : 19, color: title != nil ? props.accentColor : props.textColor)
      }
      if let title {
        Text(title).font(labelFont).foregroundStyle(props.accentColor)
      }
      if let icon = props.icon, trailing {
        BrowseSymbol(name: icon, size: 14, color: props.accentColor)
      }
    }
    .frame(minWidth: side, minHeight: side)
    .hitShape()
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
        Text(label).font(labelFont).foregroundStyle(props.mutedColor).lineLimit(1)
      }
      .frame(minHeight: 44)
      .hitShape()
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
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var text: String?
  @FocusState private var focused: Bool
  @State private var showsCancel = false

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

  private var field: some View {
    HStack(spacing: 9) {
      BrowseSymbol(name: "magnifyingglass", size: 17, color: props.mutedColor)
      TextField(props.placeholder, text: binding, prompt: nil, axis: .horizontal)
        .focused($focused)
        .accessibilityLabel(props.placeholder)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .submitLabel(.search)
        .font(.system(.body, design: .default))
        .frame(maxWidth: .infinity)
      if !binding.wrappedValue.isEmpty {
        // `IconButton`: the symbol in a 44 point square.
        SwiftUI.Button(action: { binding.wrappedValue = "" }) {
          Image(systemName: "xmark.circle.fill")
            .frame(width: 44, height: 44)
            .hitShape()
            .font(.system(size: 17, weight: .regular, design: .default))
            .foregroundStyle(props.mutedColor)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Clear search")
      }
    }
    .padding(EdgeInsets(top: 0, leading: 14, bottom: 0, trailing: binding.wrappedValue.isEmpty ? 14 : 2))
    .frame(height: 46)
    // A tap anywhere on the field, not only on its text, gives it the keyboard.
    .contentShape(Capsule())
    .onTapGesture { focused = true }
  }

  /** Empties the field and puts the keyboard away. */
  private func cancel() {
    binding.wrappedValue = ""
    focused = false
  }

  var body: some View {
    Group {
      if #available(iOS 26.0, *) {
        // A shared glass container fuses the departing button to the expanding field.
        HStack(spacing: 8) {
          field.glassEffect(.regular, in: .capsule)
          if showsCancel {
            SwiftUI.Button(action: cancel) {
              Image(systemName: "xmark")
                .font(.system(size: 17, weight: .medium, design: .default))
                .foregroundStyle(props.textColor)
                .frame(width: 32, height: 32)
            }
            .buttonStyle(.glass)
            .buttonBorderShape(.circle)
            .accessibilityLabel("Cancel")
            .transition(.scale(scale: 0, anchor: .trailing).combined(with: .opacity))
          }
        }
      } else {
        HStack(spacing: 12) {
          field
            .background(props.surfaceColor)
            .clipShape(RoundedRectangle(cornerRadius: CGFloat(props.radius)))
          if showsCancel {
            SwiftUI.Button("Cancel", action: cancel)
              .buttonStyle(.plain)
              .foregroundStyle(props.textColor)
              .transition(.move(edge: .trailing).combined(with: .opacity))
          }
        }
      }
    }
    // Focus changes can suppress implicit animations. Animate just the button and the space it takes.
    .onChange(of: props.cancels && focused) { visible in
      withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) {
        showsCancel = visible
      }
    }
    .onAppear {
      if props.autoFocus { focused = true }
    }
    .onChange(of: focused) { focused in
      props.onFocusChange(["focused": focused])
    }
    .onChange(of: props.textRequest) { request in
      guard let request else { return }
      text = request.text
    }
    .onChange(of: props.focusRequest) { _ in focused = true }
    .onChange(of: props.blurRequest) { _ in focused = false }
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
    let columns = max(1, props.columns)
    let rows = stride(from: 0, to: props.items.count, by: columns).map { Array(props.items[$0..<min($0 + columns, props.items.count)]) }
    Grid(alignment: .topLeading, horizontalSpacing: 12, verticalSpacing: 12) {
      ForEach(rows, id: \.first?.id) { row in
        GridRow {
          ForEach(row) { card($0) }
        }
      }
    }
  }

  private func card(_ item: GenreCardRecord) -> some View {
    let width = CGFloat(item.width)
    let radius = CGFloat(props.radius)
    // The art on top and, under it, a band of the art's own colour (`artTone`) reserved for the
    // name, in bold white: the name never sits on the picture, so it reads on any cover, pale
    // or busy, and nothing of the picture's own lettering runs into it. A large text size
    // wraps the name and the band grows; the art keeps its height.
    return SwiftUI.Button(action: { props.onItemPress(["id": item.id]) }) {
      VStack(spacing: 0) {
        GenreCover(cover: item.cover, radius: 0, surface: UIColor(item.color), quiet: UIColor(props.quietColor))
          .frame(width: width, height: (width * 0.42).rounded())
          .clipped()
        Text(item.title)
          .font(.system(.headline, design: .default).weight(.bold))
          .foregroundStyle(.white)
          .multilineTextAlignment(.leading)
          .fixedSize(horizontal: false, vertical: true)
          .padding(EdgeInsets(top: 10, leading: 12, bottom: 11, trailing: 12))
          .frame(width: width, alignment: .leading)
      }
      .background(item.color)
      .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
      .opacity(item.dim ? 0.5 : 1)
      .hitShape()
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Browse \(item.title)")
  }
}

/** A genre's cover as `Cover` draws it, the same UIKit view the browse lists draw covers with. */
private struct GenreCover: UIViewRepresentable {
  let cover: GenreCoverRecord?
  let radius: CGFloat
  let surface: UIColor
  let quiet: UIColor

  func makeUIView(context: Context) -> CoverImageView {
    CoverImageView()
  }

  func updateUIView(_ view: CoverImageView, context: Context) {
    view.radius = radius
    // With no cover, the card is its colour with a music note on it.
    view.setIcon("music.note", size: 34, color: quiet, surface: surface)
    view.setCover(cover.map { CoverSpec(uri: $0.uri, key: $0.key, thumbhash: $0.thumbhash) })
  }
}
#endif
