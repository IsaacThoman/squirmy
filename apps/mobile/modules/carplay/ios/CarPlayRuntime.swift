import CarPlay
import MediaPlayer
import UIKit

private final class CarPlayStateBox: @unchecked Sendable {
  static let shared = CarPlayStateBox()
  private let lock = NSLock()
  private var snapshot: [String: Any] = [
    "connected": false,
    "active": false,
    "generation": 0,
    "maximumItems": 100,
    "maximumSections": 10,
    "maximumTabCount": 4,
    "maximumImageRowItems": 4,
    "maximumHeaderActions": 0,
    "listImagePixels": 120,
    "chipImagePixels": 120,
    "imageRowImagePixels": 240,
    "headerImagePixels": 360,
  ]

  func read() -> [String: Any] {
    lock.withLock { snapshot }
  }

  func write(_ next: [String: Any]) {
    lock.withLock { snapshot = next }
  }
}

/// The car scene can connect before React Native starts. It owns the interface and always
/// installs a root, then the Expo module publishes app data into that same template stack.
@MainActor
public final class CarPlayRuntime: NSObject, CPInterfaceControllerDelegate, @preconcurrency CPNowPlayingTemplateObserver,
                                  CPSessionConfigurationDelegate, CPTabBarTemplateDelegate {
  public static let shared = CarPlayRuntime()

  /// Thread-safe snapshot for synchronous JS initialization without blocking on the main thread
  /// or eagerly allocating `CarPlayRuntime.shared`.
  public nonisolated static func currentStateSnapshot() -> [String: Any] {
    CarPlayStateBox.shared.read()
  }

  typealias EventSink = (String, [String: Any]) -> Void
  typealias NavigationCompletion = (Bool, Error?) -> Void

  private struct MediaRequest {
    let payload: [String: Any]
    let completion: (Bool, [String: Any]?) -> Void
  }

  private var controller: CarPlayInterface?
  private weak var scene: CPTemplateApplicationScene?
  private var installingRenderer: CarPlayRenderer?
  private var renderer: CarPlayRenderer?
  private var carConfiguration: CPSessionConfiguration?
  private weak var selectedTab: CPTemplate?
  private var generation = 0
  private var active = false
  private var selections: [String: () -> Void] = [:]
  private var mediaRequests: [String: MediaRequest] = [:]
  private var unreadMediaIds: [String] = []
  private var nowPlayingState = CarPlayNowPlaying()
  private var navigating = false
  private var replacingTop = false
  private var waiting: [() -> Void] = []
  private let maximumDepth = 5
  private lazy var shuffleButton = CPNowPlayingShuffleButton { [weak self] _ in self?.selectNowPlaying("shuffle") }
  private lazy var repeatButton = CPNowPlayingRepeatButton { [weak self] _ in self?.selectNowPlaying("repeat") }
  private lazy var saveButton = imageButton(
    "heart", label: NSLocalizedString("Save to library", comment: "CarPlay playback control"), itemId: "like"
  )
  private lazy var removeButton = imageButton(
    "heart.fill", label: NSLocalizedString("Remove from library", comment: "CarPlay playback control"), itemId: "like"
  )

  private weak var listener: AnyObject?
  private var emit: EventSink?
  private var observingSelections = false

  public func connect(_ controller: CPInterfaceController, scene: CPTemplateApplicationScene) {
    attach(controller, scene: scene)
  }

  func attach(_ controller: CarPlayInterface, scene: CPTemplateApplicationScene? = nil) {
    if let previous = self.controller { detach(previous) }
    self.controller = controller
    self.scene = scene
    if let interface = controller as? CPInterfaceController {
      interface.delegate = self
      carConfiguration = CPSessionConfiguration(delegate: self)
    }
    generation += 1
    active = scene?.activationState == .foregroundActive
    let renderer = makeRenderer(for: controller)

    CPNowPlayingTemplate.shared.add(self)
    applyNowPlaying()

    // Set a root in the native scene connection callback, including when no JS has run yet.
    let first = renderer.make(CarPlayList(
      id: "_launch",
      title: "Squirmy",
      tabIcon: "house",
      emptyTitle: NSLocalizedString("Opening Squirmy…", comment: "CarPlay startup"),
      loading: true
    ))
    navigate { controller, finish in
      self.installRoot(first, renderer: renderer, on: controller, completion: finish)
    } completion: { _, error in
      if let error { NSLog("[CarPlay] Initial root: %@", String(describing: error)) }
    }
    emitState()
  }

  public func disconnect(_ controller: CPInterfaceController) {
    detach(controller)
  }

  func detach(_ controller: CarPlayInterface) {
    guard self.controller === controller else { return }
    CPNowPlayingTemplate.shared.remove(self)
    CPNowPlayingTemplate.shared.updateNowPlayingButtons([])
    CPNowPlayingTemplate.shared.isUpNextButtonEnabled = false
    CPNowPlayingTemplate.shared.isAlbumArtistButtonEnabled = false
    (controller as? CPInterfaceController)?.delegate = nil
    self.controller = nil
    scene = nil
    renderer?.artwork.resetInFlight()
    renderer = nil
    installingRenderer?.artwork.resetInFlight()
    installingRenderer = nil
    carConfiguration = nil
    selectedTab = nil
    nowPlayingState = CarPlayNowPlaying()
    active = false
    navigating = false
    replacingTop = false
    let pending = waiting
    waiting.removeAll()
    pending.forEach { $0() }
    finishSelections()
    emitState()
  }

  public func updateActivation(_ scene: CPTemplateApplicationScene, active next: Bool) {
    guard self.scene === scene, active != next else { return }
    active = next
    emitState()
  }

  public func updateContentStyle(_ scene: CPTemplateApplicationScene, style: UIUserInterfaceStyle) {
    guard self.scene === scene else { return }
    refreshTraits(style: style)
  }

  private func refreshTraits(style: UIUserInterfaceStyle) {
    guard let controller else { return }
    let traits = controller.carTraitCollection.modifyingTraits { $0.userInterfaceStyle = style }
    renderer?.traits = traits
    installingRenderer?.traits = traits
    emitState()
  }

  func listen(_ listener: AnyObject, send: @escaping EventSink) {
    if self.listener !== listener {
      observingSelections = false
      finishSelections()
    }
    self.listener = listener
    emit = send
    if controller != nil {
      emitState()
      if let top = controller?.topTemplate {
        let visible = visibleTemplate(of: top)
        emitTemplateAppearance(visible)
      }
    }
  }

  func isListening(_ listener: AnyObject) -> Bool {
    self.listener === listener
  }

  func stopListening(_ listener: AnyObject) {
    guard self.listener === listener else { return }
    self.listener = nil
    emit = nil
    observingSelections = false
    finishSelections()
  }

  func setObservingSelections(_ observing: Bool, for listener: AnyObject) {
    guard self.listener === listener else { return }
    observingSelections = observing
    if !observing { finishSelections() }
  }

  private func finishSelections() {
    let outstanding = selections
    selections.removeAll()
    outstanding.values.forEach { $0() }
  }

  func state() -> [String: Any] {
    let renderer = installingRenderer ?? self.renderer
    let headerActions: Int
    if #available(iOS 26.4, *) {
      headerActions = Int(CPListTemplateDetailsHeader.maximumActionButtonCount)
    } else {
      headerActions = 0
    }
    let current: [String: Any] = [
      "connected": controller != nil,
      "active": active,
      "generation": generation,
      "maximumItems": CPListTemplate.maximumItemCount,
      "maximumSections": CPListTemplate.maximumSectionCount,
      "maximumTabCount": controller?.maximumTabCount ?? CPTabBarTemplate.maximumTabCount,
      "maximumImageRowItems": renderer?.maximumImageRowItems ?? 4,
      "maximumHeaderActions": headerActions,
      "listImagePixels": renderer?.listImagePixels ?? 120,
      "chipImagePixels": renderer?.chipImagePixels ?? 120,
      "imageRowImagePixels": renderer?.imageRowImagePixels ?? 240,
      "headerImagePixels": renderer?.headerImagePixels ?? 360,
    ]
    CarPlayStateBox.shared.write(current)
    return current
  }

  // Serialize mutations through CarPlay's completion, which can arrive several main queue turns later.
  // In particular an update may arrive while the root or a pushed page is still being installed.
  private func navigate(_ work: @escaping (CarPlayInterface, @escaping NavigationCompletion) -> Void,
                        completion: @escaping NavigationCompletion) {
    guard let controller else { completion(false, nil); return }
    if navigating {
      let owner = listener
      waiting.append { [weak self] in
        guard let self, self.listener === owner else { completion(false, nil); return }
        self.navigate(work, completion: completion)
      }
      return
    }
    navigating = true
    let session = generation
    work(controller) { [weak self] success, error in
      guard let self, self.generation == session, self.controller != nil else {
        completion(false, nil)
        return
      }
      completion(success, error)
      self.navigating = false
      while !self.navigating, !self.waiting.isEmpty { self.waiting.removeFirst()() }
    }
  }

  func setRoot(_ models: [CarPlayList], reset: Bool, completion: @escaping NavigationCompletion) {
    navigate { controller, finish in
      let models = Array(models.prefix(max(1, controller.maximumTabCount)))
      guard let first = models.first else { finish(false, nil); return }
      let single = (models.count == 1 && first.tabIcon == nil) || controller.maximumTabCount == 0
      if !reset, let renderer = self.renderer, let installed = controller.templates.first {
        if single, let list = installed as? CPListTemplate, renderer.id(of: list) == first.id {
          renderer.render(first, into: list)
          finish(true, nil)
          return
        }
        if !single, let bar = installed as? CPTabBarTemplate {
          self.updateTabs(models, in: bar, renderer: renderer)
          finish(true, nil)
          return
        }
      }

      // A reset changes the account boundary. Never deliver taps, covers or incremental updates
      // into the old account, including after a failed replacement.
      self.renderer?.invalidate()
      self.renderer = nil
      self.selectedTab = nil
      self.finishSelections()
      let renderer = self.makeRenderer(for: controller)
      let root: CPTemplate
      if single {
        root = renderer.make(first)
      } else {
        let tabs = CPTabBarTemplate(templates: models.map(renderer.make))
        tabs.delegate = self
        root = tabs
      }
      self.installRoot(root, renderer: renderer, on: controller, completion: finish)
    } completion: { completion($0, $1) }
  }

  private func updateTabs(_ models: [CarPlayList], in bar: CPTabBarTemplate, renderer: CarPlayRenderer) {
    let oldTabs = bar.templates
    let selected = selectedTab ?? bar.selectedTemplate
    let tabs = models.map { model in
      if let existing = oldTabs.first(where: { renderer.id(of: $0) == model.id }) as? CPListTemplate {
        renderer.render(model, into: existing)
        return existing
      }
      return renderer.make(model)
    }
    guard tabs.count != oldTabs.count || !zip(tabs, oldTabs).allSatisfy({ $0 === $1 }) else { return }
    bar.updateTemplates(tabs)
    selectedTab = tabs.first { $0 === selected } ?? tabs.first
    if let selectedTab, bar.selectedTemplate !== selectedTab { bar.select(selectedTab) }
    if controller?.topTemplate === bar { emitTemplateAppearance(visibleTemplate(of: bar)) }
  }

  func update(_ model: CarPlayList) {
    navigate { controller, finish in
      guard let renderer = self.renderer else { finish(false, nil); return }
      renderer.update(model)
      // CPListTemplate.title is immutable. Replace only a visible pushed list whose metadata
      // changed, retaining its ancestors and never popping a different page on a late response.
      if let list = controller.topTemplate as? CPListTemplate, controller.templates.count > 1,
         renderer.id(of: list) == model.id, list.title != model.title {
        self.replaceTop(with: renderer.make(model), on: controller, completion: finish)
      } else {
        finish(true, nil)
      }
    } completion: { _, error in
      if let error { NSLog("[CarPlay] Update page: %@", String(describing: error)) }
    }
  }

  func push(_ model: CarPlayList, finishRequestId: String? = nil, completion: @escaping NavigationCompletion) {
    navigate { controller, finish in
      guard let renderer = self.renderer else { finish(false, nil); return }
      if let existing = controller.templates.last(where: { renderer.id(of: $0) == model.id }) as? CPListTemplate {
        renderer.render(model, into: existing)
        self.reveal(existing, on: controller, completion: finish)
      } else {
        self.reveal(renderer.make(model), on: controller, completion: finish)
      }
    } completion: { completion($0, $1) }
    if let finishRequestId { finishSelection(finishRequestId) }
  }

  func showNowPlaying(completion: @escaping NavigationCompletion) {
    navigate { controller, finish in
      self.reveal(CPNowPlayingTemplate.shared, on: controller, completion: finish)
    } completion: { completion($0, $1) }
  }

  func pop(completion: @escaping NavigationCompletion) {
    navigate { controller, finish in
      guard controller.templates.count > 1 else { finish(false, nil); return }
      controller.popTemplate(animated: true, completion: finish)
    } completion: { completion($0, $1) }
  }

  func popToRoot(completion: @escaping NavigationCompletion) {
    navigate { controller, finish in
      guard controller.templates.count > 1 else { finish(true, nil); return }
      controller.popToRootTemplate(animated: true, completion: finish)
    } completion: { completion($0, $1) }
  }

  private func reveal(_ template: CPTemplate, on controller: CarPlayInterface,
                      completion: @escaping NavigationCompletion) {
    if controller.topTemplate === template {
      completion(true, nil)
    } else if controller.templates.contains(where: { $0 === template }) {
      controller.pop(to: template, animated: true, completion: completion)
    } else if controller.templates.count < maximumDepth {
      controller.pushTemplate(template, animated: true, completion: completion)
    } else {
      replaceTop(with: template, on: controller, completion: completion)
    }
  }

  /// Audio apps get five templates including the root. At the limit, keep the four ancestors
  /// and swap the leaf. Don't publish the intermediate pop, which would prune JS actions.
  private func replaceTop(with template: CPTemplate, on controller: CarPlayInterface,
                          completion: @escaping NavigationCompletion) {
    guard let old = controller.topTemplate, let parent = controller.templates.dropLast().last else {
      completion(false, nil)
      return
    }
    replacingTop = true
    let session = generation
    func finish(_ success: Bool, _ error: Error?) {
      if generation == session, self.controller === controller {
        replacingTop = false
        if let top = controller.topTemplate { emitTemplateAppearance(visibleTemplate(of: top)) }
      }
      completion(success, error)
    }
    controller.popTemplate(animated: false) { success, error in
      guard success, self.generation == session, self.controller === controller,
            controller.topTemplate === parent else { finish(false, error); return }
      controller.pushTemplate(template, animated: false) { pushed, error in
        guard !pushed, self.generation == session, self.controller === controller,
              controller.topTemplate === parent else { finish(pushed, error); return }
        controller.pushTemplate(old, animated: false) { _, _ in finish(false, error) }
      }
    }
  }

  func showAlert(title: String, detail: String?, completion: @escaping NavigationCompletion) {
    navigate { [self] controller, finish in
      guard controller.presentedTemplate == nil else { finish(false, nil); return }
      let ok = CPAlertAction(title: NSLocalizedString("OK", comment: "Dismiss CarPlay alert"), style: .default) { [weak self] action in
        self?.dismissAlert(action: action) { _, _ in }
      }
      let titles = Self.alertTitleVariants(title: title, detail: detail)
      let alert = CPAlertTemplate(titleVariants: titles, actions: [ok])
      controller.presentTemplate(alert, animated: true, completion: finish)
    } completion: { completion($0, $1) }
  }

  func dismissAlert(action: CPAlertAction? = nil, completion: @escaping NavigationCompletion) {
    navigate { controller, finish in
      guard let alert = controller.presentedTemplate as? CPAlertTemplate,
            action == nil || alert.actions.contains(where: { $0 === action }) else { finish(true, nil); return }
      controller.dismissTemplate(animated: true, completion: finish)
    } completion: { completion($0, $1) }
  }

  /// `CPAlertTemplate` strips newlines in `titleVariants`, so join title and detail with punctuation.
  private static func alertTitleVariants(title: String, detail: String?) -> [String] {
    let heading = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let rawDetail = detail?.trimmingCharacters(in: .whitespacesAndNewlines), !rawDetail.isEmpty else {
      return [heading]
    }
    let separator = heading.last.map { ".!?:…".contains($0) } == true ? " " : ". "
    return ["\(heading)\(separator)\(rawDetail)", heading]
  }

  func finishSelection(_ requestId: String) {
    selections.removeValue(forKey: requestId)?()
  }

  func setNowPlaying(_ state: CarPlayNowPlaying) {
    guard state != nowPlayingState else { return }
    nowPlayingState = state
    if controller != nil { applyNowPlaying() }
  }

  private func applyNowPlaying() {
    let template = CPNowPlayingTemplate.shared
    template.isUpNextButtonEnabled = nowPlayingState.hasTrack && nowPlayingState.upNext
    template.isAlbumArtistButtonEnabled = nowPlayingState.hasTrack && nowPlayingState.album
    guard nowPlayingState.hasTrack else {
      template.updateNowPlayingButtons([])
      return
    }
    let commands = MPRemoteCommandCenter.shared()
    commands.changeShuffleModeCommand.currentShuffleType = nowPlayingState.shuffle ? .items : .off
    switch nowPlayingState.repeatMode {
    case "one": commands.changeRepeatModeCommand.currentRepeatType = .one
    case "all": commands.changeRepeatModeCommand.currentRepeatType = .all
    default: commands.changeRepeatModeCommand.currentRepeatType = .off
    }
    var buttons: [CPNowPlayingButton] = [shuffleButton, repeatButton]
    if let liked = nowPlayingState.liked, let heart = liked ? removeButton : saveButton {
      heart.isSelected = liked
      buttons.append(heart)
    }
    // Preserve unchanged native controls and rotary focus when a playback flag changes.
    let current = template.nowPlayingButtons
    if buttons.count != current.count || !zip(buttons, current).allSatisfy({ $0 === $1 }) {
      template.updateNowPlayingButtons(buttons)
    }
  }

  private func imageButton(_ symbol: String, label: String, itemId: String) -> CPNowPlayingButton? {
    guard let image = CarPlayArtwork.buttonImage(symbol, label: label) else { return nil }
    return CPNowPlayingImageButton(image: image) { [weak self] _ in self?.selectNowPlaying(itemId) }
  }

  public func nowPlayingTemplateUpNextButtonTapped(_ nowPlayingTemplate: CPNowPlayingTemplate) {
    selectNowPlaying("up-next")
  }

  public func nowPlayingTemplateAlbumArtistButtonTapped(_ nowPlayingTemplate: CPNowPlayingTemplate) {
    selectNowPlaying("album")
  }

  public func templateDidAppear(_ template: CPTemplate, animated: Bool) {
    guard !replacingTop, controller?.topTemplate === template else { return }
    emitTemplateAppearance(visibleTemplate(of: template))
  }

  public func tabBarTemplate(_ tabBarTemplate: CPTabBarTemplate, didSelect selectedTemplate: CPTemplate) {
    guard renderer != nil, controller?.templates.first === tabBarTemplate,
          tabBarTemplate.templates.contains(where: { $0 === selectedTemplate }) else { return }
    // A vehicle can acknowledge a tab switch before selectedTemplate reflects it.
    selectedTab = selectedTemplate
    if controller?.topTemplate === tabBarTemplate {
      emitTemplateAppearance(selectedTemplate)
    }
    // Re-check on next turn in case the controller was still finishing a tab navigation transition.
    DispatchQueue.main.async { [weak self, weak tabBarTemplate] in
      guard let self, let tabBarTemplate, self.controller?.templates.first === tabBarTemplate,
            tabBarTemplate.selectedTemplate === selectedTemplate else { return }
      self.templateDidAppear(self.controller?.topTemplate ?? selectedTemplate, animated: false)
    }
  }

  private func visibleTemplate(of template: CPTemplate) -> CPTemplate {
    if let bar = template as? CPTabBarTemplate {
      if let selectedTab, bar.templates.contains(where: { $0 === selectedTab }) { return selectedTab }
      return bar.selectedTemplate ?? bar.templates.first ?? bar
    }
    return template
  }

  private func templateId(of template: CPTemplate) -> String? {
    let visible = visibleTemplate(of: template)
    return visible === CPNowPlayingTemplate.shared ? "now-playing" : renderer?.id(of: visible)
  }

  private func emitTemplateAppearance(_ visible: CPTemplate) {
    guard let id = templateId(of: visible) else { return }
    var stack = controller?.templates.compactMap(templateId) ?? []
    if !stack.contains(id) { stack.append(id) }
    emit?("onTemplateAppear", ["templateId": id, "stack": stack, "generation": generation])
  }

  public func sessionConfiguration(_ sessionConfiguration: CPSessionConfiguration,
                                   limitedUserInterfacesChanged limitedUserInterfaces: CPLimitableUserInterface) {
    emitState()
  }

  public func sessionConfiguration(_ sessionConfiguration: CPSessionConfiguration, contentStyleChanged contentStyle: CPContentStyle) {
    guard self.carConfiguration === sessionConfiguration else { return }
    refreshTraits(style: contentStyle.contains(.dark) ? .dark : .light)
  }

  public func publishMediaIntent(query: String?, mediaType: String?, mediaId: String?, shuffle: Bool?,
                                 resume: Bool, resolve: Bool, placement: String? = nil, repeatMode: String? = nil,
                                 libraryOnly: Bool = false, completion: @escaping (Bool, [String: Any]?) -> Void) {
    let id = UUID().uuidString
    let timeout: TimeInterval = 8
    var payload: [String: Any] = [
      "id": id,
      "resume": resume,
      "resolve": resolve,
      "expiresAt": Date().addingTimeInterval(timeout).timeIntervalSince1970 * 1000,
    ]
    payload["query"] = query
    payload["mediaType"] = mediaType
    payload["mediaId"] = mediaId
    payload["shuffle"] = shuffle
    payload["placement"] = placement
    payload["repeatMode"] = repeatMode
    payload["libraryOnly"] = libraryOnly
    mediaRequests[id] = MediaRequest(payload: payload, completion: completion)
    unreadMediaIds.append(id)
    emit?("onMediaIntent", payload)
    DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
      self?.completeMediaIntent(id, success: false)
    }
  }

  func takeMediaIntents() -> [[String: Any]] {
    let payloads = unreadMediaIds.compactMap { mediaRequests[$0]?.payload }
    unreadMediaIds.removeAll()
    return payloads
  }

  func completeMediaIntent(_ id: String, success: Bool, match: [String: Any]? = nil) {
    unreadMediaIds.removeAll { $0 == id }
    mediaRequests.removeValue(forKey: id)?.completion(success, match)
  }

  private func installRoot(_ root: CPTemplate, renderer: CarPlayRenderer, on controller: CarPlayInterface,
                           completion: @escaping NavigationCompletion) {
    installingRenderer = renderer
    controller.setRootTemplate(root, animated: false) { [weak self] success, error in
      guard let self, self.installingRenderer === renderer else { completion(false, nil); return }
      self.installingRenderer = nil
      if success {
        self.renderer = renderer
        self.emitTemplateAppearance(self.visibleTemplate(of: root))
      } else {
        renderer.artwork.resetInFlight()
      }
      completion(success, error)
    }
  }

  private func makeRenderer(for controller: CarPlayInterface) -> CarPlayRenderer {
    let renderer = CarPlayRenderer(traits: controller.carTraitCollection)
    renderer.select = { [weak self, weak renderer] templateId, itemId, completion in
      guard let self, let renderer, self.renderer === renderer else { completion?(); return }
      self.select(templateId, itemId: itemId, completion: completion)
    }
    return renderer
  }

  private func emitState() {
    // The scene can connect before the module exists. Publish the synchronous snapshot even
    // when there is no event sink to call yet.
    let current = state()
    emit?("onStateChange", current)
  }

  private func selectNowPlaying(_ itemId: String) {
    select("now-playing", itemId: itemId, completion: nil)
  }

  private func select(_ templateId: String, itemId: String, completion: (() -> Void)?) {
    guard controller != nil, listener != nil, observingSelections, let emit else { completion?(); return }
    let requestId = completion != nil ? UUID().uuidString : ""
    if let completion {
      selections[requestId] = completion
      DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in self?.finishSelection(requestId) }
    }
    emit("onSelect", ["templateId": templateId, "itemId": itemId, "requestId": requestId, "generation": generation])
  }
}
