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

/** A menu's buttons, the chosen one with a checkmark (Expo UI's `Button` with a label). */
@ViewBuilder
private func menuButtons(_ options: [BrowseMenuOption], value: String, select: @escaping (String) -> Void) -> some View {
  ForEach(options) { option in
    if option.value == value {
      SwiftUI.Button(option.label, systemImage: "checkmark") { select(option.value) }
    } else {
      SwiftUI.Button(option.label) { select(option.value) }
    }
  }
}

// MARK: Title menu

final class TitleMenuProps: ExpoSwiftUI.ViewProps {
  @Field var title: String = ""
  @Field var hint: String = ""
  /** The title's point size: 37, grown with the reader's text size as far as page titles grow. */
  @Field var size: Double = 37
  @Field var sections: [BrowseMenuSection] = []
  @Field var value: String = ""
  @Field var textColor: Color = .primary
  @Field var accentColor: Color = .accentColor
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
            Section(title) { menuButtons(section.options, value: props.value, select: select) }
          } else {
            menuButtons(section.options, value: props.value, select: select)
          }
        }
      } label: {
        HStack(spacing: 7) {
          Text(props.title)
            .font(.system(size: size, weight: .heavy, design: .default))
            .kerning(-1.65)
            .foregroundStyle(props.textColor)
            // A single word has nowhere to wrap: where the row is too narrow for it, it shrinks
            // rather than break apart. A longer name, such as a folder's, takes a second line.
            .lineLimit(props.title.contains(" ") ? 2 : 1)
            .minimumScaleFactor(0.65)
          BrowseSymbol(name: "chevron.down", size: (size * 0.45).rounded(), color: props.accentColor)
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
  var onPress = EventDispatcher()
}

/** A plain button with a symbol, a title or both, or a round glass one (`BrowseButton`). */
struct BrowseButtonView: ExpoSwiftUI.View {
  @ObservedObject var props: BrowseButtonProps

  init(props: BrowseButtonProps) {
    self.props = props
  }

  var body: some View {
    let button = SwiftUI.Button(action: { props.onPress() }) {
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
      menuButtons(props.options, value: props.value) { props.onSelect(["value": $0]) }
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
  @Field var surfaceColor: Color = .gray
  @Field var mutedColor: Color = .secondary
  @Field var radius: Double = 10
  var onChangeText = EventDispatcher()
}

/** A rounded search field with its magnifying glass and, once it holds text, a clear button (`SearchField`). */
struct SearchFieldView: ExpoSwiftUI.View {
  @ObservedObject var props: SearchFieldProps
  @State private var text: String?
  @FocusState private var focused: Bool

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
    .padding(EdgeInsets(top: 0, leading: 12, bottom: 0, trailing: 12))
    .frame(height: 46)
    .background(props.surfaceColor)
    .clipShape(RoundedRectangle(cornerRadius: CGFloat(props.radius)))
    .onAppear {
      if props.autoFocus { focused = true }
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

/** A genre's card: its name on its colour, with a cover tilted in the corner. */
struct GenreCardRecord: Record, Identifiable {
  @Field var id: String = ""
  @Field var title: String = ""
  @Field var width: Double = 0
  @Field var color: Color = .gray
  @Field var cover: GenreCoverRecord?
}

struct GenreCoverRecord: Record {
  @Field var uri: String = ""
  @Field var key: String?
  @Field var thumbhash: String?
}

final class GenreGridProps: ExpoSwiftUI.ViewProps {
  @Field var items: [GenreCardRecord] = []
  @Field var columns: Int = 2
  /** A cover's placeholder: the music note in `quietColor` on `surfaceColor`. */
  @Field var surfaceColor: Color = .gray
  @Field var quietColor: Color = .secondary
  @Field var radius: Double = 10
  @Field var coverRadius: Double = 8
  var onPress = EventDispatcher()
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
    return SwiftUI.Button(action: { props.onPress(["id": item.id]) }) {
      // At least 106 tall, taller when the name needs it: a large text size wraps it instead of cutting it.
      ZStack(alignment: .bottomTrailing) {
        ZStack {
          GenreCover(cover: item.cover, radius: CGFloat(props.coverRadius), surface: UIColor(props.surfaceColor), quiet: UIColor(props.quietColor))
            .frame(width: 85, height: 85)
        }
        .rotationEffect(.degrees(19))
        .offset(x: 8, y: 16)
        Text(item.title)
          .font(.system(.headline, design: .default))
          .foregroundStyle(Color(red: 0xF5 / 255, green: 0xF2 / 255, blue: 1))
          .padding(EdgeInsets(top: 12, leading: 12, bottom: 12, trailing: 8))
          .frame(maxWidth: .infinity, alignment: .topLeading)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
          .shadow(color: Color(.sRGB, red: 0, green: 0, blue: 0, opacity: 0x80 / 255), radius: 6, x: 0, y: 0)
      }
      .frame(minWidth: width, maxWidth: width, minHeight: 106)
      .background(item.color)
      .clipShape(RoundedRectangle(cornerRadius: CGFloat(props.radius)))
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
    // `Cover`'s placeholder: the music note at a third of the cover, on the surface colour.
    view.setIcon("music.note", size: max(14, 85 * 0.34), color: quiet, surface: surface)
    view.setCover(cover.map { CoverSpec(uri: $0.uri, key: $0.key, thumbhash: $0.thumbhash) })
  }
}
#endif
