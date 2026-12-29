import CarPlay
import XCTest
@testable import SquirmyCarPlay

@MainActor
private final class Interface: CarPlayInterface {
  let carTraitCollection = UITraitCollection(displayScale: 2)
  var maximumTabCount = 0
  var templates: [CPTemplate] = []
  var topTemplate: CPTemplate? { templates.last }
  var presentedTemplate: CPTemplate?
  var deferredRoot: ((Bool) -> Void)?
  var deferredDismiss: (() -> Void)?
  var deferRoots = false
  var failPush = false
  var dismissals = 0
  var roots = 0
  var maximumDepth = 0
  weak var runtime: CarPlayRuntime?

  func setRootTemplate(_ template: CPTemplate, animated: Bool, completion: Completion?) {
    roots += 1
    let install = { (ok: Bool) in
      if ok { self.templates = [template] }
      completion?(ok, nil)
    }
    if deferRoots {
      XCTAssertNil(deferredRoot)
      deferredRoot = install
    } else {
      install(true)
    }
  }

  func finishRoot(_ ok: Bool) {
    let pending = deferredRoot
    deferredRoot = nil
    XCTAssertNotNil(pending)
    pending?(ok)
  }

  func pushTemplate(_ template: CPTemplate, animated: Bool, completion: Completion?) {
    if failPush {
      failPush = false
      completion?(false, nil)
      return
    }
    templates.append(template)
    maximumDepth = max(maximumDepth, templates.count)
    runtime?.templateDidAppear(template, animated: animated)
    completion?(true, nil)
  }

  func popTemplate(animated: Bool, completion: Completion?) {
    templates.removeLast()
    if let topTemplate { runtime?.templateDidAppear(topTemplate, animated: animated) }
    completion?(true, nil)
  }

  func popToRootTemplate(animated: Bool, completion: Completion?) {
    templates.removeLast(templates.count - 1)
    completion?(true, nil)
  }

  func pop(to template: CPTemplate, animated: Bool, completion: Completion?) {
    while templates.count > 1 && topTemplate !== template { templates.removeLast() }
    completion?(topTemplate === template, nil)
  }

  func presentTemplate(_ template: CPTemplate, animated: Bool, completion: Completion?) {
    presentedTemplate = template
    completion?(true, nil)
  }

  func dismissTemplate(animated: Bool, completion: Completion?) {
    XCTAssertNotNil(completion)
    dismissals += 1
    deferredDismiss = {
      self.presentedTemplate = nil
      completion?(true, nil)
    }
  }
}

@MainActor
final class CarPlayRuntimeTests: XCTestCase {
  private let runtime = CarPlayRuntime()
  private let car = Interface()
  private let home = CarPlayList(id: "home", title: "Home", tabIcon: "house")
  private let library = CarPlayList(id: "library", title: "Library", tabIcon: "music.note.list")
  private let downloads = CarPlayList(id: "downloads", title: "Downloads", tabIcon: "arrow.down.circle")
  private let album = CarPlayList(id: "album:1", title: "Album")
  private let success: CarPlayRuntime.NavigationCompletion = { ok, error in
    XCTAssertTrue(ok)
    XCTAssertNil(error)
  }

  override func setUp() async throws {
    car.runtime = runtime
    runtime.attach(car)
  }

  override func tearDown() async throws {
    runtime.detach(car)
  }

  func testHeadlessSnapshotExistsBeforeTheBridgeListens() {
    let snapshot = CarPlayRuntime.currentStateSnapshot()
    XCTAssertEqual(snapshot["connected"] as? Bool, true)
    XCTAssertEqual(snapshot["maximumImageRowItems"] as? Int, 8)
    if #available(iOS 26.4, *) {
      XCTAssertEqual(snapshot["maximumHeaderActions"] as? Int, CPListTemplateDetailsHeader.maximumActionButtonCount)
    }
    runtime.detach(car)
    XCTAssertEqual(CarPlayRuntime.currentStateSnapshot()["connected"] as? Bool, false)
  }

  func testFailedAccountResetCannotAcceptIncrementalUpdateIntoOldRoot() throws {
    car.maximumTabCount = 3
    runtime.setRoot([home, library], reset: true, completion: success)
    let row = try JSONDecoder().decode(CarPlayRow.self, from: Data(#"{"id":"song","title":"Old account"}"#.utf8))
    var previous = album
    previous.sections = [CarPlaySection(items: [row])]
    runtime.push(previous, completion: success)
    let oldList = try XCTUnwrap(car.topTemplate as? CPListTemplate)
    XCTAssertEqual(oldList.sections.count, 1)
    let old = car.templates.first
    car.deferRoots = true
    var results: [Bool] = []
    runtime.setRoot([home, library], reset: true) { ok, _ in results.append(ok) }
    runtime.setRoot([home, library, downloads], reset: false) { ok, _ in results.append(ok) }
    XCTAssertEqual(results, [])
    car.finishRoot(false)
    XCTAssertEqual(results, [false])
    XCTAssertTrue(car.templates.first === old)
    XCTAssertEqual(oldList.sections.count, 0)
    XCTAssertNil(oldList.userInfo)
    XCTAssertEqual(car.templates.count, 2)
    car.finishRoot(true)
    XCTAssertEqual(results, [false, true])
    XCTAssertFalse(car.templates.first === old)
    XCTAssertEqual(car.templates.count, 1)
    XCTAssertEqual((car.topTemplate as? CPTabBarTemplate)?.templates.count, 3)
  }

  func testOldRootCallbackCannotCommitAfterDisconnect() {
    car.deferRoots = true
    var results: [Bool] = []
    runtime.setRoot([home], reset: true) { ok, _ in results.append(ok) }
    runtime.push(album) { ok, _ in results.append(ok) }
    let next = Interface()
    runtime.attach(next)
    defer { runtime.detach(next) }
    runtime.setRoot([library], reset: true, completion: success)
    car.finishRoot(true)
    XCTAssertEqual(results, [false, false])
    XCTAssertEqual((next.topTemplate as? CPListTemplate)?.title, "Library")
    XCTAssertEqual(next.templates.count, 1)
  }

  func testSingleListRefreshPreservesNavigationAndUpdatesContent() throws {
    runtime.setRoot([home], reset: true, completion: success)
    let root = try XCTUnwrap(car.topTemplate as? CPListTemplate)
    runtime.push(album, completion: success)
    let page = car.topTemplate
    var updated = home
    updated.emptyTitle = "Nothing here yet"
    runtime.setRoot([updated], reset: false, completion: success)
    XCTAssertEqual(car.roots, 2)
    XCTAssertEqual(root.emptyViewTitleVariants, ["Nothing here yet"])
    XCTAssertTrue(car.topTemplate === page)
    runtime.showNowPlaying(completion: success)
    runtime.setRoot([home], reset: false, completion: success)
    XCTAssertTrue(car.topTemplate === CPNowPlayingTemplate.shared)
    XCTAssertEqual(car.templates.count, 3)
  }

  func testSelectedTabSurvivesDownloadsBeingAddedAndRemoved() throws {
    car.maximumTabCount = 3
    runtime.setRoot([home, library], reset: true, completion: success)
    let tabs = try XCTUnwrap(car.topTemplate as? CPTabBarTemplate)
    let selected = try XCTUnwrap(tabs.templates.last)
    var visible: [String] = []
    runtime.listen(car) { name, payload in
      if name == "onTemplateAppear", let id = payload["templateId"] as? String { visible.append(id) }
    }
    // Without a vehicle, CPTabBarTemplate has no selection acknowledgement. Drive the real
    // delegate entry point, then check the selection the runtime publishes after both updates.
    runtime.tabBarTemplate(tabs, didSelect: selected)
    visible.removeAll()
    runtime.setRoot([home, library, downloads], reset: false, completion: success)
    XCTAssertEqual(tabs.templates.count, 3)
    XCTAssertTrue(tabs.templates[1] === selected)
    XCTAssertEqual(visible.last, "library")
    runtime.setRoot([home, library], reset: false, completion: success)
    XCTAssertEqual(tabs.templates.count, 2)
    XCTAssertTrue(tabs.templates[1] === selected)
    XCTAssertEqual(visible, ["library", "library"])
  }

  func testAtDepthLimitSwapOnlyLeafAndRollBackFailedPush() {
    runtime.setRoot([home], reset: true, completion: success)
    runtime.push(CarPlayList(id: "artist:1", title: "Artist"), completion: success)
    runtime.push(album, completion: success)
    runtime.showNowPlaying(completion: success)
    runtime.push(CarPlayList(id: "artist:2", title: "Artist 2"), completion: success)
    let ancestors = Array(car.templates.prefix(4))
    var appearances: [String] = []
    runtime.listen(car) { name, payload in
      if name == "onTemplateAppear", let id = payload["templateId"] as? String { appearances.append(id) }
    }
    appearances.removeAll()
    runtime.push(CarPlayList(id: "album:2", title: "Album 2"), completion: success)
    XCTAssertEqual(appearances, ["album:2"])
    XCTAssertEqual(ancestors, Array(car.templates.prefix(4)))
    let saved = car.topTemplate
    car.failPush = true
    runtime.push(CarPlayList(id: "album:3", title: "Album 3")) { ok, _ in XCTAssertFalse(ok) }
    XCTAssertTrue(car.topTemplate === saved)
    XCTAssertEqual(car.maximumDepth, 5)
    runtime.showNowPlaying(completion: success)
    XCTAssertEqual(car.templates.count, 4)
    XCTAssertTrue(car.topTemplate === CPNowPlayingTemplate.shared)
  }

  func testMetadataReplacesTheReadOnlyTitleWithoutPoppingAnotherPage() {
    runtime.setRoot([home], reset: true, completion: success)
    runtime.push(album, completion: success)
    let root = car.templates.first
    var loaded = album
    loaded.title = "Updated title"
    runtime.update(loaded)
    XCTAssertEqual((car.topTemplate as? CPListTemplate)?.title, loaded.title)
    XCTAssertTrue(car.templates.first === root)
    XCTAssertEqual(car.templates.count, 2)
    runtime.showNowPlaying(completion: success)
    runtime.update(album)
    XCTAssertTrue(car.topTemplate === CPNowPlayingTemplate.shared)
  }

  func testAlertOKRacingDismissalAndStaleTapCannotDismissAnotherAlert() throws {
    runtime.showAlert(title: "Sign in", detail: nil, completion: success)
    let ok = try XCTUnwrap((car.presentedTemplate as? CPAlertTemplate)?.actions.first)
    ok.handler(ok)
    runtime.dismissAlert(completion: success)
    ok.handler(ok)
    XCTAssertEqual(car.dismissals, 1)
    let dismiss = try XCTUnwrap(car.deferredDismiss)
    car.deferredDismiss = nil
    dismiss()
    runtime.showAlert(title: "New alert", detail: nil, completion: success)
    ok.handler(ok)
    XCTAssertEqual(car.dismissals, 1)
    XCTAssertNotNil(car.presentedTemplate)
  }

  func testTapBeforeObserverAndAcrossModuleReloadAlwaysFinishesOnce() throws {
    let row = try JSONDecoder().decode(CarPlayRow.self, from: Data(#"{"id":"x","title":"X"}"#.utf8))
    let model = CarPlayList(id: "home", title: "Home", sections: [CarPlaySection(items: [row])])
    runtime.setRoot([model], reset: true, completion: success)
    let item = try XCTUnwrap((car.topTemplate as? CPListTemplate)?.sections.first?.items.first as? CPListItem)
    let tap = try XCTUnwrap(item.handler)
    var ids: [String] = []
    var completions = 0
    let send: CarPlayRuntime.EventSink = { name, payload in
      if name == "onSelect", let id = payload["requestId"] as? String { ids.append(id) }
    }
    let first = NSObject(), next = NSObject()
    runtime.listen(first, send: send)
    tap(item) { completions += 1 }
    XCTAssertTrue(ids.isEmpty)
    XCTAssertEqual(completions, 1)
    runtime.setObservingSelections(true, for: first)
    tap(item) { completions += 1 }
    XCTAssertEqual(ids.count, 1)
    runtime.listen(next, send: send)
    XCTAssertEqual(completions, 2)
    runtime.setObservingSelections(true, for: next)
    runtime.stopListening(first)
    tap(item) { completions += 1 }
    XCTAssertEqual(ids.count, 2)
    runtime.setObservingSelections(false, for: next)
    XCTAssertEqual(completions, 3)
    ids.forEach(runtime.finishSelection)
    XCTAssertEqual(completions, 3)
  }

  func testReloadInvalidatesQueuedNavigationFromOldModule() {
    let old = NSObject(), new = NSObject()
    runtime.listen(old) { _, _ in }
    car.deferRoots = true
    runtime.setRoot([home], reset: true, completion: success)
    var results: [Bool] = []
    runtime.push(album) { ok, _ in results.append(ok) }
    runtime.listen(new) { _, _ in }
    runtime.push(CarPlayList(id: "new", title: "New")) { ok, _ in results.append(ok) }
    car.finishRoot(true)
    XCTAssertEqual(results, [false, true])
    XCTAssertEqual((car.topTemplate as? CPListTemplate)?.title, "New")
    XCTAssertEqual(car.templates.count, 2)
  }

  func testNowPlayingControlsKeepTheirIdentityWhenModesChange() throws {
    let template = CPNowPlayingTemplate.shared
    let original = UIImage(systemName: "heart")?.accessibilityLabel
    runtime.setNowPlaying(CarPlayNowPlaying(liked: false, hasTrack: true, upNext: true, album: true))
    let controls = template.nowPlayingButtons
    XCTAssertTrue(controls.first is CPNowPlayingShuffleButton)
    XCTAssertTrue(controls.dropFirst().first is CPNowPlayingRepeatButton)
    XCTAssertTrue(controls.last is CPNowPlayingImageButton)
    XCTAssertTrue(template.isUpNextButtonEnabled && template.isAlbumArtistButtonEnabled)
    runtime.setNowPlaying(CarPlayNowPlaying(shuffle: true, repeatMode: "all", liked: false, hasTrack: true))
    XCTAssertEqual(template.nowPlayingButtons.count, 3)
    XCTAssertTrue(zip(controls, template.nowPlayingButtons).allSatisfy { $0 === $1 })
    XCTAssertEqual(UIImage(systemName: "heart")?.accessibilityLabel, original)
  }

  func testUnansweredMediaIntentTimesOutAndDiscardsLateSuccess() async throws {
    var results: [Bool] = []
    let finished = expectation(description: "Siri completion")
    runtime.publishMediaIntent(query: "X", mediaType: nil, mediaId: nil, shuffle: nil, resume: false, resolve: false) { ok, _ in
      results.append(ok)
      finished.fulfill()
    }
    let payload = try XCTUnwrap(runtime.takeMediaIntents().first)
    let id = try XCTUnwrap(payload["id"] as? String)
    await fulfillment(of: [finished], timeout: 9.5)
    runtime.completeMediaIntent(id, success: true)
    XCTAssertEqual(results, [false])
  }

  func testMediaIntentExpiresBeforeSiriDeadlineAndCompletesOnlyOnce() throws {
    let now = Date().timeIntervalSince1970
    var results: [Bool] = []
    runtime.publishMediaIntent(query: "X", mediaType: nil, mediaId: nil, shuffle: nil, resume: false, resolve: true) { ok, _ in
      results.append(ok)
    }
    let payload = try XCTUnwrap(runtime.takeMediaIntents().first)
    let deadline = try XCTUnwrap(payload["expiresAt"] as? Double) / 1000
    XCTAssertEqual(deadline - now, 8, accuracy: 0.5)
    let id = try XCTUnwrap(payload["id"] as? String)
    runtime.completeMediaIntent(id, success: true)
    runtime.completeMediaIntent(id, success: false)
    XCTAssertEqual(results, [true])
    XCTAssertTrue(runtime.takeMediaIntents().isEmpty)
  }
}
