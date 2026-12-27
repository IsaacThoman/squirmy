import SwiftUI

extension EnvironmentValues {
  /// The window's safe inset before iPad's tabs take up the top of a page.
  @Entry var jamWindowTop: CGFloat = 0
  @Entry var jamContentBottom: CGFloat? = nil
}

/// Keep the iPad title and actions fixed on either side of the tabs, with
/// no hit target in the middle. Elsewhere the page owns its scrolling title.
struct JamTabPage<Title: View, Content: View>: View {
  @ViewBuilder let title: (_ width: CGFloat, _ titleWidth: CGFloat) -> Title
  @ViewBuilder let content: (_ width: CGFloat, _ row: JamTabRow?) -> Content
  @Environment(\.jamWindowTop) private var windowTop
  @Environment(\.horizontalSizeClass) private var size
  @Environment(\.dynamicTypeSize) private var type

  var body: some View {
    GeometryReader { area in
      let width = area.size.width
      let regular = size == .regular && UIDevice.current.userInterfaceIdiom == .pad
      let top = JamTabRow.pageTop(area.safeAreaInsets.top, window: windowTop, regularPad: regular)
      let row = JamTabRow(width: width, pageTop: top, windowTop: windowTop,
                          regularPad: regular, accessibility: type.isAccessibilitySize)
      content(width, row)
        .padding(.top, row == nil ? max(0, top - area.safeAreaInsets.top) : 0)
        .overlay(alignment: .top) {
          if let row {
            title(width, row.titleWidth)
              .frame(height: 44)
              .padding(.horizontal, 22)
              .padding(.top, row.top)
          }
        }
        .ignoresSafeArea(.container, edges: row == nil ? [] : .top)
    }
  }
}

/// Observe the overscroll only in the artist image. The rows, slots and
/// enclosing page don't need to update as the finger moves.
@MainActor @Observable final class JamBannerPull {
  private(set) var distance: CGFloat = 0
  func update(_ offset: CGFloat) {
    let next = max(0, -offset)
    if next != distance { distance = next }
  }
}

/// The phone and remote use the same diffable data source. Only the page
/// chrome (its named slots) needs SwiftUI hosting, never one host per row.
struct JamNativeList: View {
  var content: JamListContent
  var slots: [String: AnyView] = [:]
  var banner: JamBannerPull?
  var tabRow: JamTabRow?
  var tabRoot = false
  var edgeReveal: [Double]?
  var pinned = false
  /// Keep the offscreen queue's native scroll position without diffing an invisible list.
  var suspended = false
  var fitsContent = false
  var theme: ListTheme?
  var textStep = 0
  var headerMode = "clip"
  var editing = false
  var homeRequest = 0
  /// Replacing the current sort or filter starts at once at the first row.
  /// A tap on the selected tab still scrolls there with an animation.
  var resetRequest = 0
  /// Off while the player's own cover is still on its way to the current song's row.
  var nowPlayingRowShown = true
  /// Takes a way to read how far the list has scrolled from its home, even while it coasts.
  var onShift: ((@escaping () -> CGFloat?) -> Void)?
  var onMove: ((JamListMove) -> Void)?
  var onRange: (([String: [Int]]) -> Void)?
  var onRest: ((Double) -> Void)?
  var onEnd: (() -> Void)?
  @EnvironmentObject private var client: JamClient
  @Environment(\.jamPageLayout) private var layout
  @Environment(\.jamContentBottom) private var contentBottom
  @Environment(\.jamPlayerCovering) private var covered
  @Environment(\.jamArtworkPage) private var artwork
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Namespace private var zoom
  @State private var coverFrame: CGRect?

  var body: some View {
    GeometryReader { area in
      // Let artwork scroll behind the glass, with enough inset to bring
      // the final row above it. The queue already sits inside its pane.
      let bottom = max(area.safeAreaInsets.bottom, contentBottom ?? area.safeAreaInsets.bottom + 24)
      Host(page: self, top: tabRoot && tabRow == nil ? area.safeAreaInsets.top : 0,
           bottom: pinned || fitsContent ? 0 : bottom)
        .environment(\.jamArtworkBottomInset, JamTabRow.artworkInset(page: area.safeAreaInsets.bottom, content: contentBottom))
        .overlay(alignment: .topLeading) {
          // Give NavigationStack the native cell's bounds without putting
          // a separate SwiftUI host in every reusable collection cell.
          if !reduceMotion, let coverFrame {
            Color.clear.frame(width: coverFrame.width, height: coverFrame.height)
              .matchedTransitionSource(id: "cover", in: zoom)
              .offset(x: coverFrame.minX, y: coverFrame.minY)
              .accessibilityHidden(true).allowsHitTesting(false)
          }
        }
        .ignoresSafeArea(.container, edges: pinned || fitsContent ? [] : (tabRoot ? .vertical : .bottom))
    }
  }

  private struct Host: UIViewControllerRepresentable {
    var page: JamNativeList
    let top: CGFloat
    let bottom: CGFloat

    func makeUIViewController(context: Context) -> Controller { Controller() }

    func updateUIViewController(_ controller: Controller, context: Context) {
      if page.pinned {
        controller.setQueueSuspended(page.suspended, rowShown: page.nowPlayingRowShown)
        if page.suspended { return }
      }
      var next = page
      if !page.pinned && !page.fitsContent { next.content.bottomPadding = bottom }
      if !page.pinned && !page.fitsContent {
        let inset = page.layout?.header ?? top
        if inset > 0, let header = next.slots["header"] {
          next.slots["header"] = AnyView(header.padding(.top, inset))
        }
        if let row = next.tabRow {
          next.slots["edge"] = AnyView(JamScrollEdge(solid: row.contentTop - 12, text: row.top + 44))
          next.edgeReveal = [12, 24]
        } else if let layout = page.layout, layout.top > 0 {
          next.slots["edge"] = AnyView(JamScrollEdge(solid: layout.top))
          next.edgeReveal = layout.reveal
        } else if top > 0 {
          next.slots["edge"] = AnyView(JamScrollEdge(solid: top))
          next.edgeReveal = [12, 24]
        }
      }
      let palette = next.theme ?? .jam(dark: next.pinned || next.scheme == .dark, artwork: next.pinned || next.artwork,
                                       high: next.contrast == .increased)
      controller.update(next, environment: context.environment, palette: palette)
    }

    static func dismantleUIViewController(_ controller: Controller, coordinator: Void) {
      controller.dismantle()
    }
  }

  @MainActor final class Controller: UIViewController {
    private let id = UUID().uuidString
    private var bannerObservation: NSKeyValueObservation?
    private let list = ListView()
    private var model: JamNativeList?
    private var hosts: [String: (slot: ListSlotView, host: UIHostingController<AnyView>)] = [:]
    private var ranges: [String: [Int]] = [:]
    private var reporting = false
    private var refreshWindow = false
    private var requestedPage = false
    private var sent = Set<String>()
    private var reconcile: Task<Void, Never>?
    private weak var scrollPage: UIViewController?
    private weak var scrollTab: UIViewController?

    override func loadView() {
      view = list
      list.listId = id
      list.onAction = { [weak self] event in
        guard let type = event["type"] as? String, let item = event["item"] as? String else { return }
        self?.perform(type, item, event["id"] as? String)
      }
      list.onMenuRequest = { [weak self] event in
        guard let number = event["request"] as? Int, let item = event["item"] as? String,
              let menu = event["menu"] as? String else { return }
        ListMenus.resolve(number, entries: self?.model?.content.entries(item, menu) ?? [])
      }
      list.onMove = { [weak self] event in
        guard let self, let move = JamListMove(event) else { return }
        self.reconcileAfterDrop()
        self.model?.onMove?(move)
      }
      list.onVisibleRange = { [weak self] event in
        guard let self, let ranges = event["ranges"] as? [String: [Int]] else { return }
        if self.ranges != ranges { self.refreshWindow = true }
        self.ranges = ranges
        self.report()
      }
      list.onRest = { [weak self] event in
        if let shift = event["shift"] as? Double { self?.model?.onRest?(shift) }
      }
    }

    private func perform(_ type: String, _ item: String, _ tile: String?) {
      guard let model else { return }
      guard type == "pressIn" || type == "open", let tile, !model.reduceMotion,
            let cover = list.zoomView(tile, in: item), cover.window != nil else {
        model.content.perform(type, item, tile)
        return
      }
      let frame = cover.convert(cover.bounds, to: list)
      guard !frame.isEmpty, list.bounds.intersects(frame) else {
        model.content.perform(type, item, tile)
        return
      }
      let prepared = model.coverFrame == frame
      if !prepared { model.coverFrame = frame }
      guard type == "open" else { return }
      if prepared {
        model.content.perform(type, item, tile, zoom: model.zoom)
      } else {
        // A tap on a title or a VoiceOver activation has no prior press on
        // the artwork. Let SwiftUI place the source before pushing the page.
        DispatchQueue.main.async { [weak self] in
          guard let model = self?.model else { return }
          model.content.perform(type, item, tile, zoom: model.reduceMotion ? nil : model.zoom)
        }
      }
    }

    func setQueueSuspended(_ suspended: Bool, rowShown: Bool) {
      // The flying artwork still takes over the current row as the player leaves.
      list.nowPlayingRowShown = rowShown
      guard model?.suspended != suspended else { return }
      model?.suspended = suspended
      list.accessibilityElementsHidden = suspended
      list.scrollEnabled = !suspended
    }

    func update(_ next: JamNativeList, environment: EnvironmentValues, palette: ListTheme) {
      loadViewIfNeeded()
      let previous = model
      model = next
      if previous?.banner !== next.banner {
        bannerObservation = next.banner.map { banner in
          list.nativeScrollView.observe(\.contentOffset, options: [.initial, .new]) { [weak banner] scroll, _ in
            MainActor.assumeIsolated { banner?.update(scroll.contentOffset.y + scroll.adjustedContentInset.top) }
          }
        }
      }
      list.layoutMode = next.pinned ? "pinned" : "list"
      if list.fitsContent != next.fitsContent {
        list.scrollEnabled = !next.fitsContent
        list.fitsContent = next.fitsContent
      }
      list.headerMode = next.headerMode
      list.theme = palette
      list.textStep = next.textStep
      list.covered = next.covered
      if !next.pinned { list.accessibilityElementsHidden = next.covered }
      list.nowPlayingRowShown = next.nowPlayingRowShown
      if previous == nil { next.onShift?({ [id] in ListRegistry.shared.shift(id).map { CGFloat($0) } }) }
      list.editing = next.editing
      updateSlots(next, environment: environment)
      let snapshot = next.content.snapshot
      let changed = snapshot != previous?.content.snapshot
      if changed || next.onEnd == nil { requestedPage = false }
      updateItems(next.content)
      if changed || (reconcile != nil && next.client.notice != nil) {
        reconcile?.cancel()
        reconcile = nil
        ListRegistry.shared.setSnapshot(id, snapshot)
      }
      if next.pinned {
        list.homeRequest = next.homeRequest
      } else if let previous, previous.resetRequest != next.resetRequest {
        list.scrollToTop(animated: false)
      } else if let previous, previous.homeRequest != next.homeRequest {
        list.scrollToTop(animated: !UIAccessibility.isReduceMotionEnabled)
      }
      if !ranges.isEmpty, next.onEnd != nil || next.onRange != nil { report() }
    }

    // A drag updates UIKit before the host confirms the new order. A stale
    // destination or a refused command may never bring a different snapshot.
    private func reconcileAfterDrop() {
      reconcile?.cancel()
      reconcile = Task { [weak self] in
        do { try await Task.sleep(for: .seconds(2)) } catch { return }
        guard let self, let model = self.model else { return }
        self.reconcile = nil
        ListRegistry.shared.setSnapshot(self.id, model.content.snapshot)
      }
    }

    private func updateItems(_ content: JamListContent) {
      refreshWindow = false
      let items = content.visibleItems(ranges)
      let keys = Set(items.keys)
      ListRegistry.shared.update(id, ItemsUpdate(items: items, removed: Array(sent.subtracting(keys))))
      sent = keys
    }

    // UICollectionView can report while SwiftUI is updating this controller.
    // Coalesce those callbacks and page only after layout has settled.
    private func report() {
      guard !reporting else { return }
      reporting = true
      DispatchQueue.main.async { [weak self] in
        guard let self, let model = self.model else { return }
        self.reporting = false
        guard !model.suspended else { return }
        if self.refreshWindow && model.content.hasWindowedRows { self.updateItems(model.content) }
        model.onRange?(self.ranges)
        guard !self.requestedPage, let onEnd = model.onEnd,
              let end = model.content.sections.last(where: { !$0.items.isEmpty }),
              let last = self.ranges[end.id]?.last, last >= end.items.count - 1 else { return }
        self.requestedPage = true
        onEnd()
      }
    }

    private func updateSlots(_ next: JamNativeList, environment: EnvironmentValues) {
      for name in hosts.keys where next.slots[name] == nil { removeSlot(name) }
      for (name, contents) in next.slots {
        let root = AnyView(contents
          .environment(\.self, environment)
          .jamEnvironment(next.client)
          .frame(maxWidth: .infinity)
          .fixedSize(horizontal: false, vertical: true)
          .onGeometryChange(for: CGSize.self) { $0.size } action: { [weak self] size in
            self?.resize(name, to: size)
          })
        if let existing = hosts[name] {
          if name == "edge" { existing.slot.reveal = next.edgeReveal }
          existing.host.rootView = root
        } else {
          let slot = ListSlotView()
          slot.name = name
          if name == "edge" {
            slot.overlay = true
            slot.reveal = next.edgeReveal
            slot.isUserInteractionEnabled = false
          }
          let host = UIHostingController(rootView: root)
          host.safeAreaRegions = []
          host.view.backgroundColor = .clear
          addChild(host)
          slot.addSubview(host.view)
          hosts[name] = (slot, host)
          list.mount(slot: slot)
          host.didMove(toParent: self)
        }
      }
      measureSlots()
    }

    override func viewDidLayoutSubviews() {
      super.viewDidLayoutSubviews()
      measureSlots()
    }

    // A page can replace its preview with a native list after the push has
    // started. Give UIKit the vertical collection explicitly so a horizontal
    // shelf or the previous screen cannot drive the tab bar instead.
    override func viewDidAppear(_ animated: Bool) {
      super.viewDidAppear(animated)
      guard let model, !model.pinned, !model.fitsContent else { return }
      var page: UIViewController?
      var ancestor = parent
      while let current = ancestor {
        if let stack = current.parent as? UINavigationController {
          guard stack.topViewController === current else { return }
          page = current
        }
        if let tabs = current.parent as? UITabBarController {
          guard tabs.selectedViewController === current else { return }
          scrollPage = page
          scrollTab = current
          page?.setContentScrollView(list.nativeScrollView, for: .bottom)
          current.setContentScrollView(list.nativeScrollView, for: .bottom)
          return
        }
        ancestor = current.parent
      }
    }

    private func releaseScrollView() {
      for owner in [scrollPage, scrollTab] where owner?.contentScrollView(for: .bottom) === list.nativeScrollView {
        owner?.setContentScrollView(nil, for: .bottom)
      }
      scrollPage = nil
      scrollTab = nil
    }

    private func measureSlots() {
      let width = list.bounds.width
      guard width > 0 else { return }
      for (name, pair) in hosts where pair.slot.bounds.width != width {
        let fit = pair.host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude))
        resize(name, to: CGSize(width: width, height: fit.height))
      }
    }

    private func resize(_ name: String, to size: CGSize) {
      guard let (slot, host) = hosts[name], abs(size.width - list.bounds.width) < 0.5,
            size.width > 0, size.height.isFinite else { return }
      let scale = max(1, list.traitCollection.displayScale)
      let frame = CGRect(x: 0, y: 0, width: list.bounds.width, height: ceil(size.height * scale) / scale)
      guard frame != slot.frame else { return }
      slot.frame = frame
      host.view.frame = slot.bounds
      list.slotDidResize(slot)
    }

    private func removeSlot(_ name: String) {
      guard let (slot, host) = hosts.removeValue(forKey: name) else { return }
      host.willMove(toParent: nil)
      host.view.removeFromSuperview()
      host.removeFromParent()
      list.unmount(slot: slot)
    }

    func dismantle() {
      releaseScrollView()
      reconcile?.cancel()
      bannerObservation = nil
      model = nil
      for name in hosts.keys { removeSlot(name) }
      list.listId = nil
      ListRegistry.shared.release(id)
    }
  }
}

struct JamListMove {
  let item: String
  let section: String
  let fromSection: String
  let after: String?
  let from: Int
  let to: Int

  init?(_ event: [String: Any]) {
    guard let item = event["item"] as? String, let section = event["section"] as? String,
          let fromSection = event["fromSection"] as? String, let from = event["from"] as? Int,
          let to = event["to"] as? Int else { return nil }
    self.item = item
    self.section = section
    self.fromSection = fromSection
    self.after = event["after"] as? String
    self.from = from
    self.to = to
  }
}

// Same plain and cover palettes as theme.ts and client-core's artworkText.
// Increase Contrast is independent of the current light/dark appearance.
extension ListTheme {
  static func jam(dark: Bool, artwork: Bool, high: Bool) -> Self {
    var theme = Self()
    theme.danger = dark ? "#FF8F87" : "#C42B2B"
    if artwork {
      theme.text = dark ? "#FFFFFF" : "#000000"
      theme.accent = theme.text
      theme.nowPlaying = theme.text
      theme.onAccent = dark ? "#000000" : "#FFFFFF"
      theme.surface = dark ? "#FFFFFF24" : "#FFFFFF66"
      theme.liked = dark ? (high ? "#DDD6FF" : "#CBC1FF") : (high ? "#3A2870" : "#523C94")
      theme.muted = dark ? (high ? "#FFFFFFE0" : "#FFFFFFBF") : (high ? "#000000D1" : "#000000A3")
      theme.quiet = dark ? (high ? "#FFFFFFC2" : "#FFFFFF94") : (high ? "#000000B3" : "#00000085")
      theme.stroke = dark ? (high ? "#FFFFFF4D" : "#FFFFFF24") : (high ? "#00000038" : "#0000001C")
      theme.chip = dark ? (high ? "#FFFFFF47" : "#FFFFFF29") : (high ? "#00000033" : "#0000001A")
      theme.fadedTitle = dark ? (high ? "#FFFFFFB8" : "#FFFFFF99") : (high ? "#000000A8" : "#00000080")
      theme.fadedCredit = dark ? (high ? "#FFFFFFB0" : "#FFFFFF8F") : (high ? "#000000A3" : "#0000007A")
    } else {
      theme.text = dark ? "#F5F2FF" : "#211B2D"
      theme.surface = dark ? "#24212B" : "#F0EDF5"
      theme.accent = dark ? (high ? "#A291FF" : "#8B74F2") : (high ? "#46308A" : "#5B439E")
      theme.onAccent = "#FFFFFF"
      theme.nowPlaying = dark ? (high ? "#D9D1FF" : "#CBC1FF") : theme.accent
      theme.muted = dark ? (high ? "#D2CCDC" : "#A9A2B4") : (high ? "#433C4F" : "#625A70")
      theme.quiet = dark ? (high ? "#C3BCCE" : "#938B9F") : (high ? "#4A4256" : "#6C627A")
      theme.stroke = dark ? (high ? "#FFFFFF52" : "#FFFFFF22") : (high ? "#30213B4D" : "#30213B26")
      theme.chip = dark ? (high ? "#FFFFFF3D" : "#FFFFFF24") : (high ? "#30213B2E" : "#30213B17")
      theme.fadedTitle = dark ? (high ? "#FFFFFFB3" : "#8E8B96") : (high ? "#000000A3" : "#75707F")
      theme.fadedCredit = dark ? (high ? "#FFFFFFA3" : "#77727F") : (high ? "#00000099" : "#8B8595")
    }
    return theme
  }
}
