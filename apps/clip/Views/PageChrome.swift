import SwiftUI

extension EnvironmentValues {
  @Entry var jamPageLayout: JamPageLayout? = nil
  @Entry var jamBackLabel = "Back"
}

/// Keep the buttons outside the scrolling list. A hit in the space between
/// them belongs to the banner, the list or (on iPad) the floating tabs.
private struct JamPageChrome<Actions: View>: ViewModifier {
  var banner: Bool
  var grid: Bool
  @Environment(\.jamBackLabel) private var backLabel
  let cancel: (() -> Void)?
  var disabled: Bool
  @ViewBuilder let actions: () -> Actions
  @Environment(\.dismiss) private var dismiss
  @Environment(\.jamWindowTop) private var windowTop
  @Environment(\.horizontalSizeClass) private var horizontalSize
  @Environment(\.accessibilityReduceTransparency) private var reduce
  @Environment(\.colorSchemeContrast) private var contrast

  func body(content: Content) -> some View {
    let backLocked = cancel != nil || disabled
    GeometryReader { area in
      let size = area.size
      let regular = horizontalSize == .regular && UIDevice.current.userInterfaceIdiom == .pad
      let top = JamTabRow.pageTop(area.safeAreaInsets.top, window: windowTop, regularPad: regular)
      let height = size.height + area.safeAreaInsets.top + area.safeAreaInsets.bottom
      let layout = JamPageLayout(width: size.width, pageTop: top, windowTop: windowTop,
                                 tablet: regular,
                                 bannerHeight: banner ? JamPageLayout.banner(width: size.width, height: height) : nil,
                                 grid: grid)
      content
        .environment(\.jamPageLayout, layout)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .overlay(alignment: .top) {
          HStack(spacing: 0) {
            Button {
              if let cancel { cancel() } else { dismiss() }
            } label: {
              Image(systemName: cancel == nil ? "chevron.left" : "xmark")
                .font(.system(size: 20)).frame(width: 30, height: 30)
                .contentShape(Rectangle())
            }
            .buttonStyle(.glass).buttonBorderShape(.circle)
            .frame(width: JamPageLayout.buttonSide, height: JamPageLayout.buttonSide)
            .accessibilityLabel(cancel == nil ? backLabel : "Cancel reordering")
            .accessibilityElement(children: .contain)
            .disabled(disabled)
            .overlay { if reduce || contrast == .increased { Circle().strokeBorder(.secondary, lineWidth: 1) } }
            Spacer(minLength: 0)
            if cancel == nil {
              HStack(spacing: 0, content: actions)
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .capsule)
                .overlay { if reduce || contrast == .increased { Capsule().strokeBorder(.secondary, lineWidth: 1) } }
            } else {
              actions()
            }
          }
          .dynamicTypeSize(...DynamicTypeSize.large)
          .foregroundStyle(.primary)
          .padding(.horizontal, JamPageLayout.buttonInset).padding(.top, layout.buttons)
          .accessibilitySortPriority(1)
        }
        .ignoresSafeArea(.container, edges: .top)
    }
    .toolbar(.hidden, for: .navigationBar)
    .navigationBarBackButtonHidden(backLocked)
    .background { JamPageNavigation(enabled: !backLocked).allowsHitTesting(false) }
    .tint(.primary)
  }
}

extension View {
  func jamPageChrome<Actions: View>(banner: Bool = false, grid: Bool = false, cancel: (() -> Void)? = nil,
                                     disabled: Bool = false, @ViewBuilder actions: @escaping () -> Actions) -> some View {
    modifier(JamPageChrome(banner: banner, grid: grid, cancel: cancel, disabled: disabled, actions: actions))
  }
}

struct JamPageMenu<Content: View>: View {
  let label: String
  @ViewBuilder let content: () -> Content

  var body: some View {
    Menu(content: content) {
      Image(systemName: "ellipsis")
        .font(.system(size: 19))
        .frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .menuIndicator(.hidden)
    .menuOrder(.fixed)
    .accessibilityLabel(label)
  }
}

/// Match ScrollEdge.ios.tsx. The native list drives the overlay slot's alpha,
/// so scrolling through the status bar does not publish SwiftUI updates.
struct JamScrollEdge: View {
  let solid: CGFloat
  var text: CGFloat?
  var fade: CGFloat = 14
  @Environment(\.accessibilityReduceTransparency) private var reduce
  @Environment(\.jamBackdropEdge) private var edge
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    let blur = solid > 0 ? solid : fade * 2 / 3
    let height = reduce || text != nil ? solid + fade : blur
    ZStack(alignment: .top) {
      if !reduce {
        ScrollBlur(dark: scheme == .dark)
          .frame(height: blur).mask(mask(solid * 0.68, height: blur))
      }
      if reduce || text != nil || solid == 0 {
        (edge ?? Color(uiColor: .systemBackground))
          .frame(height: solid > 0 ? height : blur)
          .mask(mask(min(solid, text ?? solid), height: solid > 0 ? height : blur))
      }
    }
    .accessibilityHidden(true)
    .allowsHitTesting(false)
  }

  private func mask(_ opaque: CGFloat, height: CGFloat) -> LinearGradient {
    let stops = (0..<16).map { i -> Color in
      let t = min(1, max(0, (height * CGFloat(i) / 15 - opaque) / max(1, height - opaque)))
      return .white.opacity(1 - t * t * (3 - 2 * t))
    }
    return LinearGradient(colors: stops, startPoint: .top, endPoint: .bottom)
  }
}

/// Same 16% blur as the phone. UIKit can finish a paused animator when a
/// page leaves the window or the app returns from the background.
private struct ScrollBlur: UIViewRepresentable {
  let dark: Bool
  func makeUIView(context: Context) -> Blur { Blur() }
  func updateUIView(_ view: Blur, context: Context) { view.dark = dark }
  static func dismantleUIView(_ view: Blur, coordinator: Void) { view.stop() }

  final class Blur: UIVisualEffectView {
    private var animator: UIViewPropertyAnimator?
    var dark = false {
      didSet { if dark != oldValue { refresh() } }
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      let center = NotificationCenter.default
      center.removeObserver(self, name: UIApplication.didBecomeActiveNotification, object: nil)
      if window != nil {
        center.addObserver(self, selector: #selector(refresh), name: UIApplication.didBecomeActiveNotification, object: nil)
      }
      refresh()
    }

    func stop() {
      animator?.stopAnimation(true)
      animator = nil
      effect = nil
    }

    @objc private func refresh() {
      apply(retries: 2)
    }

    private func apply(retries: Int) {
      stop()
      guard window != nil else { return }
      let blur = UIBlurEffect(style: dark ? .dark : .light)
      let next = UIViewPropertyAnimator(duration: 1, curve: .linear) { [weak self] in self?.effect = blur }
      // A push/pop can finish the animator just after didMoveToWindow.
      // Re-create it after the transition has released the view.
      if retries > 0 {
        next.addCompletion { [weak self, weak next] _ in
          DispatchQueue.main.async { [weak self, weak next] in
            guard let self, let next, next === self.animator, self.window != nil else { return }
            self.apply(retries: retries - 1)
          }
        }
      }
      animator = next
      next.fractionComplete = 0.16
    }
  }
}
