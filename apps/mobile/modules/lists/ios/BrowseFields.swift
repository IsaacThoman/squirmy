#if os(iOS)
import SwiftUI

// Shared by the Expo controls and the Listen Together remote. Owners provide
// the choices and text binding. Focus and the field's animation live here.

/** A symbol beside a label (`Symbol` in `src/native/Controls.tsx`): Expo UI's `Image`, hidden from VoiceOver. */
struct BrowseSymbol: View {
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

/** `labelFont`: the subheadline, semibold. */
let browseLabelFont = Font.system(.subheadline, design: .default).weight(.semibold)

struct BrowseTitleMenu<Choices: View>: View {
  let title: String
  let hint: String
  let size: CGFloat
  var singleLine = false
  let textColor: Color
  let chevronColor: Color
  @ViewBuilder let choices: () -> Choices

  var body: some View {
    HStack(spacing: 0) {
      Menu {
        choices()
      } label: {
        HStack(spacing: 7) {
          // The system's large title: bold, with its own tracking.
          Text(title)
            .font(.system(size: size, weight: .bold, design: .default))
            .foregroundStyle(textColor)
            // A single word has nowhere to wrap: where the row is too narrow for it, it shrinks
            // rather than break apart. A longer name, such as a folder's, takes a second line, except
            // in the tab bar's row, which has room for one.
            .lineLimit(title.contains(" ") && !singleLine ? 2 : 1)
            .minimumScaleFactor(0.65)
          Image(systemName: "chevron.down")
            .accessibilityHidden(true)
            .font(.system(size: (size * 0.5).rounded(), weight: .semibold, design: .default))
            .imageScale(.small)
            .foregroundStyle(chevronColor)
        }
        .frame(minHeight: 48)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .menuIndicator(.hidden)
      .accessibilityLabel(title)
      .accessibilityHint(hint)
      .accessibilityAddTraits(.isHeader)
      Spacer(minLength: 0)
    }
  }
}

struct BrowseButton: View {
  let label: String
  var icon: String?
  var title: String?
  var glass = false
  let textColor: Color
  let accentColor: Color
  let action: () -> Void

  var body: some View {
    let button = SwiftUI.Button(action: action) {
      content
    }
    Group {
      if glass, #available(iOS 26.0, *) {
        button.buttonStyle(.glass).buttonBorderShape(.circle)
      } else {
        button.buttonStyle(.plain)
      }
    }
    .accessibilityLabel(label)
  }

  private var content: some View {
    // A chevron that leads somewhere ("See all ›") follows its title, as the system's disclosure does.
    let trailing = title != nil && icon == "chevron.right"
    let side: CGFloat = glass ? 30 : 44
    return HStack(spacing: 6) {
      if let icon, !trailing {
        BrowseSymbol(name: icon, size: title != nil ? 14 : 19, color: title != nil ? accentColor : textColor)
      }
      if let title {
        Text(title).font(browseLabelFont).foregroundStyle(accentColor)
      }
      if let icon, trailing {
        BrowseSymbol(name: icon, size: 14, color: accentColor)
      }
    }
    .frame(minWidth: side, minHeight: side)
    .contentShape(Rectangle())
  }
}

struct BrowseSearchField: View {
  let placeholder: String
  @Binding var text: String
  var autoFocus = false
  var focusRequest = 0
  var blurRequest = 0
  var cancels = false
  var surfaceColor: Color = .gray
  let textColor: Color
  let mutedColor: Color
  var radius: Double = 10
  var onFocusChange: (Bool) -> Void = { _ in }

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @FocusState private var focused: Bool
  @State private var showsCancel = false

  private var field: some View {
    HStack(spacing: 9) {
      BrowseSymbol(name: "magnifyingglass", size: 17, color: mutedColor)
      TextField(placeholder, text: $text, prompt: nil, axis: .horizontal)
        .focused($focused)
        .accessibilityLabel(placeholder)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
        .submitLabel(.search)
        .font(.system(.body, design: .default))
        .frame(maxWidth: .infinity)
      if !text.isEmpty {
        // `IconButton`: the symbol in a 44 point square.
        SwiftUI.Button(action: { text = "" }) {
          Image(systemName: "xmark.circle.fill")
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .font(.system(size: 17, weight: .regular, design: .default))
            .foregroundStyle(mutedColor)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Clear search")
      }
    }
    .padding(EdgeInsets(top: 0, leading: 14, bottom: 0, trailing: text.isEmpty ? 14 : 2))
    .frame(height: 46)
    // A tap anywhere on the field, not only on its text, gives it the keyboard.
    .contentShape(Capsule())
    .onTapGesture { focused = true }
  }

  /** Empties the field and puts the keyboard away. */
  private func cancel() {
    text = ""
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
                .foregroundStyle(textColor)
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
            .background(surfaceColor)
            .clipShape(RoundedRectangle(cornerRadius: CGFloat(radius)))
          if showsCancel {
            SwiftUI.Button("Cancel", action: cancel)
              .buttonStyle(.plain)
              .foregroundStyle(textColor)
              .transition(.move(edge: .trailing).combined(with: .opacity))
          }
        }
      }
    }
    // Focus changes can suppress implicit animations. Animate just the button and the space it takes.
    .onChange(of: cancels && focused) { _, visible in
      withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.22)) {
        showsCancel = visible
      }
    }
    .onAppear {
      if autoFocus { focused = true }
    }
    .onChange(of: focused) { _, focused in
      onFocusChange(focused)
    }
    .onChange(of: focusRequest) { focused = true }
    .onChange(of: blurRequest) { focused = false }
  }
}

struct BrowseCard: Identifiable {
  let id: String
  let title: String
  let width: Double
  let color: Color
  let cover: CoverSpec?
  let dim: Bool
}

struct BrowseCardGrid: View {
  let items: [BrowseCard]
  let columns: Int
  let quietColor: Color
  let radius: Double
  let onItemPress: (String) -> Void

  var body: some View {
    let columns = max(1, self.columns)
    let rows = stride(from: 0, to: items.count, by: columns).map { Array(items[$0..<min($0 + columns, items.count)]) }
    Grid(alignment: .topLeading, horizontalSpacing: 12, verticalSpacing: 12) {
      ForEach(rows, id: \.first?.id) { row in
        GridRow {
          ForEach(row) { card($0) }
        }
      }
    }
  }

  private func card(_ item: BrowseCard) -> some View {
    let width = CGFloat(item.width)
    let radius = CGFloat(self.radius)
    // The art on top and, under it, a band of the art's own colour (`artTone`) reserved for the
    // name, in bold white: the name never sits on the picture, so it reads on any cover, pale
    // or busy, and nothing of the picture's own lettering runs into it. A large text size
    // wraps the name and the band grows; the art keeps its height.
    return SwiftUI.Button(action: { onItemPress(item.id) }) {
      VStack(spacing: 0) {
        GenreCover(cover: item.cover, radius: 0, surface: UIColor(item.color), quiet: UIColor(quietColor))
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
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Browse \(item.title)")
  }
}

/** A genre's cover as `Cover` draws it, the same UIKit view the browse lists draw covers with. */
private struct GenreCover: UIViewRepresentable {
  let cover: CoverSpec?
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
    view.setCover(cover)
  }

  static func dismantleUIView(_ view: CoverImageView, coordinator: ()) {
    view.setCover(nil)
  }
}
#endif
