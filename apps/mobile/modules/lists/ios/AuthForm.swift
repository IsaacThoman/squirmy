#if os(iOS)
import ExpoModulesCore
import SwiftUI

final class AuthFormProps: ExpoSwiftUI.ViewProps {
  @Field var title: String = ""
  @Field var message: String = ""
  @Field var mutedColor: Color = .secondary
  @Field var hasBar: Bool = false
}

/// iOS supplies the target inset for an animated presentation and each intermediate
/// inset for a drag. A switch between keyboards can also change the inset instantly.
struct AuthKeyboardLayout {
  // A hardware keyboard's accessory bar alone shouldn't collapse the heading.
  private let accessory: CGFloat = 44
  private var dockedHeight: CGFloat?
  var dragging = false

  mutating func measure(inset: CGFloat) {
    if inset <= 0 {
      dockedHeight = nil
    } else if !dragging && inset > accessory {
      // The password suggestions can appear after the keyboard and drop away in one
      // frame as the drag begins. Measure the keyboard without that extra height.
      dockedHeight = min(inset, dockedHeight ?? inset)
    }
  }

  func progress(inset: CGFloat) -> CGFloat {
    guard inset > accessory else { return 0 }
    guard dragging, let dockedHeight else { return 1 }
    return min(1, (inset - accessory) / (dockedHeight - accessory))
  }

  // Form resets its bounce when a drag reaches the keyboard or reverses past it.
  // Compensate only for travel beyond the scrollable range, even if the form is short.
  static func bounce(offset: CGFloat, range: CGFloat) -> CGFloat {
    let clamped = min(max(0, offset), max(0, range))
    return offset - clamped
  }
}

/// Keep one form, including its focused field, throughout the keyboard transition. Its first
/// React child is the app mark. The remaining children are the page's SwiftUI sections.
struct AuthFormView: ExpoSwiftUI.View {
  @ObservedObject var props: AuthFormProps
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var headerHeight: CGFloat = 0
  @State private var keyboard = AuthKeyboardLayout()
  @State private var overscroll: CGFloat = 0

  init(props: AuthFormProps) {
    self.props = props
  }

  var body: some View {
    // Only the inner reader extends behind the keyboard. Their difference is the space
    // the keyboard takes on this page, including in a sheet or an iPad window.
    GeometryReader { visible in
      GeometryReader { full in
        let duration = UIView.inheritedAnimationDuration
        let inset = full.size.height - visible.size.height
        let progress = keyboard.progress(inset: inset)
        // iOS 26 can report the last part of a flick as a single unanimated jump to zero.
        let settle: Animation? = keyboard.dragging && inset <= 0 && duration == 0 && !reduceMotion
          ? .smooth(duration: 0.16) : nil
        // The form moves in the system's own layout animation. The header inside the
        // list cell needs its duration explicitly. During a drag, follow each update.
        form(progress: progress, fade: duration > 0 ? .smooth(duration: duration) : settle)
          .offset(y: keyboard.dragging ? overscroll : 0)
          .padding(.top, -headerHeight * progress)
          .frame(height: visible.size.height)
          .mask {
            VStack(spacing: 0) {
              LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                .frame(height: 16 * progress)
              Color.black
            }
          }
          .transaction(value: progress) { if let settle { $0.animation = settle } }
          .onChange(of: inset, initial: true) { keyboard.measure(inset: inset) }
          .onScrollPhaseChange { _, phase in
            if phase == .interacting { keyboard.dragging = progress > 0 }
            if phase == .idle { keyboard.dragging = false }
          }
      }
      .ignoresSafeArea(.keyboard, edges: .bottom)
    }
    .background(Color(uiColor: .systemGroupedBackground).ignoresSafeArea())
  }

  private func heading(hidden: Bool = false) -> some View {
    VStack(spacing: 8) {
      Text(props.title)
        .font(.title.bold())
        .accessibilityAddTraits(.isHeader)
        .accessibilityLabel("", isEnabled: hidden)
        .accessibilityHidden(hidden)
      Text(props.message)
        .font(.subheadline)
        .foregroundStyle(props.mutedColor)
        .accessibilityLabel("", isEnabled: hidden)
        .accessibilityHidden(hidden)
    }
    .multilineTextAlignment(.center)
    .padding(.bottom, 4)
  }

  private func form(progress: CGFloat, fade: Animation?) -> some View {
    let children = props.children ?? []
    return Form {
      if let first = children.first {
        Section {
          VStack(spacing: 0) {
            // At the root only the mark moves offscreen. Under a navigation bar the
            // heading goes with it, yielding to the inline title.
            VStack(spacing: 0) {
              let mark: any View = first.childView
              AnyView(mark)
                .scaleEffect(reduceMotion ? 1 : 1 - progress * 0.7, anchor: .bottom)
                .padding(.bottom, 12)
              if props.hasBar { heading(hidden: progress > 0.5) }
            }
            .padding(.top, props.hasBar ? 0 : 28)
            .padding(.bottom, props.hasBar ? 18 : 0)
            .onGeometryChange(for: CGFloat.self, of: { $0.size.height }) { headerHeight = $0 }
            .opacity(1 - progress)
            .animation(fade, value: progress)
            if !props.hasBar { heading() }
          }
          .frame(maxWidth: .infinity)
          .listRowInsets(EdgeInsets())
          .listRowBackground(Color.clear)
        }
        .listSectionMargins(.vertical, props.hasBar ? 0 : nil)
      }
      ForEach(children.dropFirst(), id: \.childIdentity) { child in
        let view: any View = child.childView
        AnyView(view)
      }
    }
    .scrollDismissesKeyboard(.interactively)
    .defaultScrollAnchor(.bottom, for: .sizeChanges)
    .onScrollGeometryChange(for: CGFloat.self) { geometry in
      let insets = geometry.contentInsets
      return AuthKeyboardLayout.bounce(offset: geometry.contentOffset.y + insets.top,
                                       range: geometry.contentSize.height + insets.top + insets.bottom - geometry.containerSize.height)
    } action: { _, distance in
      overscroll = distance
    }
    .frame(maxWidth: 560)
    .frame(maxWidth: .infinity)
    .navigationTitle("")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      if props.hasBar {
        ToolbarItem(placement: .principal) {
          Text(props.title)
            .font(.headline)
            .opacity(progress)
            .animation(fade, value: progress)
            .accessibilityAddTraits(.isHeader)
            .accessibilityLabel("", isEnabled: progress <= 0.5)
            .accessibilityHidden(progress <= 0.5)
        }
      }
    }
  }
}
#endif
