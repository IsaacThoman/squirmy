import XCTest

/**
 * The browsing screens' finer points, against a test server with the demo library (as
 * `BrowseUITests` needs): Search's first screen and its three results, what Search remembers,
 * Continue from here, Liked Songs' Play, an artist's latest release, the Library's tiles, a
 * download's progress in the page's header, a download that would not fit, Downloads' storage,
 * and the manual sign-in's button and servers.
 *
 * ```sh
 * TEST_RUNNER_SQUIRMY_SERVER=… TEST_RUNNER_SQUIRMY_USERNAME=… TEST_RUNNER_SQUIRMY_PASSWORD=… \
 * xcodebuild test -only-testing:SquirmyWatchUITests/BrowsePagesUITests …
 * ```
 */
final class BrowsePagesUITests: XCTestCase {
  private let environment = ProcessInfo.processInfo.environment

  override func setUp() {
    continueAfterFailure = false
  }

  // MARK: Search

  /// Search opens on suggestions from the library, with no keyboard first; a query's first screen lists
  /// three results on the larger watches, each saying what it is, with the scope pills above them.
  @MainActor func testSearchOpensOnSuggestionsAndShowsThreeResults() throws {
    let app = try signedIn(route: "search", reset: false)
    // What was opened lately, or else what the library holds lately: something to pick before any typing.
    let something = app.buttons.matching(NSPredicate(format: "identifier IN {'recent-0', 'suggested-0'}")).firstMatch
    XCTAssertTrue(something.waitForExistence(timeout: 30), "nothing to pick before anything is typed")

    let results = try signedIn(route: "search/\(environment["SQUIRMY_SEARCH"] ?? "Pale")")
    XCTAssertTrue(results.buttons["scope-all"].waitForExistence(timeout: 30), "no scope pills")
    XCTAssertTrue(results.buttons["topResult-0"].waitForExistence(timeout: 30), "no results")
    let first = results.buttons["topResult-0"]
    // A song and an album may share a title: the row says which it is, and whose.
    XCTAssertTrue(first.label.contains("Pale"), "the result's label lost its title: \(first.label)")
    XCTAssertTrue(first.label.contains("Album") || first.label.contains("Song"), "the result does not say what it is: \(first.label)")
    let screen = results.frame.height
    // At accessibility sizes a result is taller than a third of the screen: the first one is whole.
    if environment["SQUIRMY_SHOTS_TEXT"]?.contains("Accessibility") == true {
      XCTAssertTrue(first.isHittable && first.frame.maxY <= screen + 1, "the first result is not whole on the first screen (\(first.frame) in \(screen))")
      return
    }
    let third = results.buttons["topResult-2"]
    XCTAssertTrue(third.exists, "fewer than three top results")
    if screen >= 240 {
      XCTAssertTrue(third.isHittable && third.frame.maxY <= screen + 1, "the third result is not on the first screen (\(third.frame) in \(screen))")
    } else {
      XCTAssertTrue(results.buttons["topResult-1"].isHittable, "the second result is not on the first screen")
    }
  }

  /// A result opened is listed when Search opens again; Clear forgets them.
  @MainActor func testSearchRemembersWhatWasOpenedAndClearsIt() throws {
    let results = try signedIn(route: "search/\(environment["SQUIRMY_SEARCH"] ?? "Pale")")
    let top = results.buttons["topResult-0"]
    XCTAssertTrue(top.waitForExistence(timeout: 30), "no results")
    top.tap()
    XCTAssertTrue(results.buttons["playAlbum"].waitForExistence(timeout: 30), "the result did not open")

    let again = try signedIn(route: "search")
    XCTAssertTrue(again.buttons["recent-0"].waitForExistence(timeout: 30), "what was opened is not listed")
    let clear = again.buttons["clearRecents"]
    XCTAssertTrue(find(again, clear, turns: 8), "no Clear")
    clear.tap()
    XCTAssertTrue(waitUntil(10) { !again.buttons["recent-0"].exists }, "still listed after Clear")
  }

  /// Signing out forgets what Search opened, as it forgets the rest of the account.
  @MainActor func testSigningOutForgetsWhatSearchOpened() throws {
    let results = try signedIn(route: "search/\(environment["SQUIRMY_SEARCH"] ?? "Pale")")
    let top = results.buttons["topResult-0"]
    XCTAssertTrue(top.waitForExistence(timeout: 30), "no results")
    top.tap()
    XCTAssertTrue(results.buttons["playAlbum"].waitForExistence(timeout: 30), "the result did not open")

    let settings = try signedIn(route: "settings")
    let signOut = settings.buttons["signOut"]
    for _ in 0..<10 where !(signOut.exists && signOut.isHittable) { settings.swipeUp() }
    signOut.tap()
    let confirm = settings.buttons.matching(NSPredicate(format: "label == 'Sign out' AND identifier != 'signOut'")).firstMatch
    XCTAssertTrue(confirm.waitForExistence(timeout: 5))
    confirm.tap()
    XCTAssertTrue(settings.buttons["signInWithCode"].waitForExistence(timeout: 15), "did not sign out")

    // Signed in again, to the same account: Search opens on suggestions only.
    let again = try signedIn(route: "search")
    let first = again.buttons.matching(NSPredicate(format: "identifier IN {'recent-0', 'suggested-0'}")).firstMatch
    XCTAssertTrue(first.waitForExistence(timeout: 30), "Search shows nothing to pick")
    XCTAssertFalse(again.buttons["recent-0"].exists, "what was opened before signing out is still listed")
  }

  // MARK: Continue from here

  /// The song playing, seen in another list than the one playing it, offers Continue from here (the rest of
  /// that list plays after it); seen in the list that plays it, it does not.
  @MainActor func testContinueFromHereIsOfferedOnlyForAnotherList() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let album = try server.albumId(titled: "Pale Fruit")
    let query = environment["SQUIRMY_SEARCH"] ?? "Pale"

    // Pale Fruit's album plays; the same song in Search's results is another list. A freshly seeded
    // server holds songs in Next in queue, which play before the album: clear them first.
    let queue = try signedIn(route: "queue", extra: ["SQUIRMY_INTENT": "play:album:\(album)"])
    XCTAssertTrue(queue.buttons["queue-current"].waitForExistence(timeout: 30), "the album did not start")
    let clear = queue.buttons["queue-clear-Next in queue"]
    if clear.waitForExistence(timeout: 3) {
      clear.tap()
      XCTAssertTrue(waitUntil(10) { !queue.buttons["queue-manual-0"].exists }, "Clear left Next in queue")
    }
    // The album starts on Soft Season (58 s), so the song "Pale Fruit" (its second) plays after up to a minute.
    let app = try signedIn(route: "search/\(query)")
    let song = app.buttons["topResult-1"]
    XCTAssertTrue(song.waitForExistence(timeout: 30), "no second result")
    XCTAssertTrue(waitUntil(150) { self.holdOpensMenu(app, song, item: "menu-continue") }, "no Continue from here for the song playing from another list")
    app.buttons["menu-continue"].tap()
    let toast = app.descendants(matching: .any)["toast"].firstMatch
    XCTAssertTrue(toast.waitForExistence(timeout: 10), "no toast after Continue from here")
    XCTAssertTrue(toast.label.contains("Continuing from"), "the toast says \(toast.label)")

    // Search's results play it now: the same song in the same list pauses or resumes, and its menu does not offer it.
    let same = try signedIn(route: "search/\(query)")
    let own = same.buttons["topResult-1"]
    XCTAssertTrue(own.waitForExistence(timeout: 30))
    XCTAssertTrue(waitUntil(30) { own.exists && own.isHittable })
    clearOfFoot(same, own)
    own.press(forDuration: 0.8)
    XCTAssertTrue(same.buttons["menu-heart"].waitForExistence(timeout: 10) || same.buttons["menu-next"].waitForExistence(timeout: 10), "the song's menu did not open")
    XCTAssertFalse(same.buttons["menu-continue"].exists, "Continue from here offered inside the list that plays")
  }

  // MARK: Liked Songs and artists

  /// Liked Songs leads with Play, Shuffle and Download, as an album's page does.
  @MainActor func testLikedSongsHasPlayAndShuffle() throws {
    let app = try signedIn(route: "liked", page: 1)
    XCTAssertTrue(app.buttons["playAll"].waitForExistence(timeout: 30), "no Play on Liked Songs")
    XCTAssertTrue(app.buttons["shuffle"].exists, "no Shuffle on Liked Songs")
    XCTAssertLessThan(app.buttons["playAll"].frame.minX, app.buttons["shuffle"].frame.minX, "Play is not first")
    app.buttons["playAll"].tap()
    let title = app.staticTexts["nowPlayingTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 30), "Play did not start Liked Songs")
    XCTAssertTrue(waitUntil { title.label != "Not Playing" && title.label != "Loading…" })
    pause(app)
  }

  /// An artist's page shows the newest release as a card up top; it opens the album.
  @MainActor func testArtistPageLeadsWithTheLatestRelease() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let artist = try server.artistId(named: environment["SQUIRMY_ARTIST"] ?? "Neon Harbor")
    let app = try signedIn(route: "artist/\(artist)", page: 1)
    let card = app.buttons["latestRelease"]
    XCTAssertTrue(card.waitForExistence(timeout: 30), "no latest release")
    XCTAssertTrue(card.label.contains("Latest release"), "the card does not say it is the latest: \(card.label)")
    card.tap()
    // Detail pages open on their songs under this hook.
    XCTAssertTrue(app.buttons["track-0"].waitForExistence(timeout: 30), "the card did not open the album")
  }

  /// An album title too long for the strip between Play and "…" takes a line of its own across the screen, above
  /// them, rather than scrolling through a third of the width.
  @MainActor func testALongAlbumTitleGetsItsOwnLine() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let name = environment["SQUIRMY_LONG_ALBUM"] ?? "An Exhaustively Detailed Map of Every Place We Ever Meant to Visit Together"
    let album = try server.albumId(titled: name)
    let app = try signedIn(route: "album/\(album)")
    let play = app.buttons["playAlbum"]
    XCTAssertTrue(play.waitForExistence(timeout: 30), "no album page")
    let title = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    XCTAssertTrue(title.waitForExistence(timeout: 10), "no title")
    RunLoop.current.run(until: Date().addingTimeInterval(1.5))
    // Above the buttons, or (at the largest sizes, where the page stacks) under them: never between them. (A
    // scrolling title's frame is its whole text, so its width says nothing.)
    XCTAssertTrue(title.frame.maxY <= play.frame.minY + 2 || title.frame.minY >= play.frame.maxY - 2, "the title sits beside Play: \(title.frame), \(play.frame)")
  }

  // MARK: Library

  /// Pinned and recent tiles are one shape: the same width and height, whatever the cover.
  @MainActor func testLibraryTilesShareOneShape() throws {
    let app = try signedIn(route: "library")
    let tiles = app.buttons.matching(identifier: "libraryTile")
    XCTAssertTrue(find(app, tiles.firstMatch, turns: 20), "no tiles")
    var shapes = Set<String>()
    for index in 0..<min(tiles.count, 4) {
      let frame = tiles.element(boundBy: index).frame
      shapes.insert("\(Int(frame.width.rounded()))")
    }
    XCTAssertEqual(shapes.count, 1, "the tiles differ in width: \(shapes)")
  }

  // MARK: Downloads

  /// A download started from an album's page shows its progress in the header, where a toast would cover the title.
  @MainActor func testDownloadProgressShowsInTheHeaderNotAToast() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let album = try server.longestAlbum()
    // The songs wait as if for Wi-Fi, so the progress stays on screen to be read.
    let app = try signedIn(route: "album/\(album)", extra: ["SQUIRMY_HOLD_DOWNLOADS": "1"])
    let more = app.buttons["pageMore"]
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    more.tap()
    let item = app.buttons["menu-download"]
    XCTAssertTrue(find(app, item, turns: 12), "no Download in the menu")
    if item.label.contains("Remove") {
      // Start from nothing on the watch.
      item.tap()
      RunLoop.current.run(until: Date().addingTimeInterval(2))
      more.tap()
      XCTAssertTrue(find(app, app.buttons["menu-download"], turns: 12))
    }
    app.buttons["menu-download"].tap()
    let header = app.descendants(matching: .any)["heroDownload"].firstMatch
    XCTAssertTrue(header.waitForExistence(timeout: 15), "the header does not show the download")
    XCTAssertFalse(app.descendants(matching: .any)["toast"].firstMatch.waitForExistence(timeout: 2), "a toast covers the title")
    XCTAssertTrue(header.label.contains("Wi-Fi") || header.label.contains("Waiting") || header.label.contains(" of "), "the header says nothing of the download: \(header.label)")
    // Back as it was: cancelled.
    more.tap()
    XCTAssertTrue(find(app, app.buttons["menu-download"], turns: 12))
    XCTAssertTrue(app.buttons["menu-download"].label.contains("Cancel"), "the menu does not offer to cancel: \(app.buttons["menu-download"].label)")
    app.buttons["menu-download"].tap()
    XCTAssertTrue(waitUntil(15) { !header.exists }, "the header still shows the cancelled download")
  }

  /// A download that would not fit in the watch's free space does not start; the toast offers to free some up.
  @MainActor func testADownloadThatWouldNotFitOffersToFreeUpSpace() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let album = try server.albumId(titled: environment["SQUIRMY_LONG_ALBUM"] ?? "Pale Fruit")
    // Toasts stay long enough to measure and still tap.
    let app = try signedIn(route: "album/\(album)", extra: ["SQUIRMY_FREE_BYTES": "100000", "SQUIRMY_SLOW_TOASTS": "1"])
    let more = app.buttons["pageMore"]
    XCTAssertTrue(more.waitForExistence(timeout: 30))
    more.tap()
    let item = app.buttons["menu-download"]
    guard find(app, item, turns: 12), !item.label.contains("Remove") else { throw XCTSkip("\(album) is already on the watch.") }
    item.tap()
    let action = app.buttons["toastAction"]
    XCTAssertTrue(action.waitForExistence(timeout: 10), "no way to free up space")
    // The wearer learns how much it needs ("Needs 14 MB", the free space under it where there is
    // room, all of it for VoiceOver): beside the button where it fits, else above it, never
    // squeezed to "N…" beside it, and one line, so a figure never breaks from its unit.
    let message = app.descendants(matching: .staticText).matching(NSPredicate(format: "label CONTAINS[c] 'needs ' AND label CONTAINS ' free'")).firstMatch
    XCTAssertTrue(message.exists, "the toast does not say how much space is needed")
    let screen = app.frame
    XCTAssertTrue(screen.contains(message.frame), "the message runs off the screen: \(message.frame)")
    let above = message.frame.maxY <= action.frame.minY + 1
    XCTAssertTrue(above || message.frame.width >= action.frame.width, "the message is squeezed beside the button: \(message.frame) by \(action.frame)")
    XCTAssertLessThanOrEqual(message.frame.height, 30, "the message wraps: \(message.frame)")
    let toast = app.descendants(matching: .any)["toast"].firstMatch
    XCTAssertTrue(screen.insetBy(dx: -1, dy: -1).contains(toast.frame), "the toast runs off the screen: \(toast.frame)")
    if let folder = environment["SQUIRMY_SHOTS"] {
      try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("dl-noroom.png"))
    }
    action.tap()
    // Downloads: the empty state, or the storage when something is saved.
    XCTAssertTrue(
      app.staticTexts["Downloads"].waitForExistence(timeout: 15) || app.descendants(matching: .any)["storage"].firstMatch.waitForExistence(timeout: 15),
      "Free up space did not open Downloads"
    )
  }

  /// Downloads' storage is the watch's: the share Squirmy keeps against what is free, with a warning when little is left.
  @MainActor func testStorageShowsFreeSpaceAndWarnsWhenLow() throws {
    let server = try XCTUnwrap(TestServer.configured, "no server")
    let album = try server.albumId(titled: environment["SQUIRMY_DOWNLOAD_ALBUM"] ?? "Afterglow Drive")
    // Something to list: the album, downloaded from its songs page.
    let page = try signedIn(route: "album/\(album)", page: 1)
    XCTAssertTrue(page.buttons["track-0"].waitForExistence(timeout: 30))
    let button = page.buttons.matching(NSPredicate(format: "identifier IN {'download', 'downloading', 'downloaded'}")).firstMatch
    XCTAssertTrue(find(page, button), "no Download button")
    if page.buttons["download"].exists { page.buttons["download"].tap() }
    let state = page.staticTexts["downloadState"]
    _ = find(page, state)
    XCTAssertTrue(waitUntil(180) { state.exists && (state.value as? String ?? "").hasPrefix("done") }, "the download did not finish")
    RunLoop.current.run(until: Date().addingTimeInterval(2))

    let roomy = try signedIn(route: "downloads")
    let storage = roomy.descendants(matching: .any)["storage"].firstMatch
    XCTAssertTrue(storage.waitForExistence(timeout: 30), "no storage")
    XCTAssertTrue(storage.label.contains("free of"), "the storage does not say what is free of the watch's: \(storage.label)")
    XCTAssertFalse(storage.label.contains("Low on space"))

    let low = try signedIn(route: "downloads", extra: ["SQUIRMY_FREE_BYTES": "300000000"])
    let warned = low.descendants(matching: .any)["storage"].firstMatch
    XCTAssertTrue(warned.waitForExistence(timeout: 30), "no storage")
    XCTAssertTrue(warned.label.contains("Low on space"), "no warning with 300 MB free: \(warned.label)")
  }

  // MARK: Signing in

  /// "Sign in manually" is a button as large as "Use a code", and its screen lists servers to pick instead of typing.
  @MainActor func testManualSignInIsAFullButtonWithServerChoices() throws {
    let server = try XCTUnwrap(environment["SQUIRMY_SERVER"], "no server")
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_RESET": "1"]
    app.launchArguments = ["-onboarding.servers", "(\"\(server)\")"]
    app.launch()
    let code = app.buttons["signInWithCode"]
    XCTAssertTrue(code.waitForExistence(timeout: 30), "no sign-in screen")
    let manually = app.buttons["signInManually"]
    for _ in 0..<3 where !(manually.exists && manually.isHittable) { app.swipeUp() }
    XCTAssertTrue(manually.exists, "no Sign in manually")
    XCTAssertEqual(manually.label, "Sign in manually")
    XCTAssertEqual(manually.frame.width, code.frame.width, accuracy: 2, "Sign in manually is not as wide as Use a code")
    XCTAssertGreaterThanOrEqual(manually.frame.height, 30, "Sign in manually is too small a target")
    manually.tap()
    let choice = app.buttons["serverChoice"].firstMatch
    XCTAssertTrue(choice.waitForExistence(timeout: 15), "no servers to pick")
    XCTAssertTrue(choice.label.contains("Used before") || choice.label.contains("On your network") || choice.label.contains("From your iPhone"), "the choice does not say where it is from: \(choice.label)")
    // Signed back in for whatever runs next.
    _ = try signedIn(route: "home")
  }

  /// The welcome screen's first way in ("Use a code" without the iPhone app) shows whole on the
  /// first screen, without scrolling, at any text size.
  @MainActor func testWelcomeShowsItsFirstWayInWithoutScrolling() throws {
    let server = try XCTUnwrap(environment["SQUIRMY_SERVER"], "no server")
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_RESET": "1"]
    app.launchArguments = ["-onboarding.servers", "(\"\(server)\")"] + (environment["SQUIRMY_SHOTS_TEXT"].map { ["-UIPreferredContentSizeCategoryName", $0] } ?? [])
    app.launch()
    let code = app.buttons["signInWithCode"]
    XCTAssertTrue(code.waitForExistence(timeout: 30), "no sign-in screen")
    RunLoop.current.run(until: Date().addingTimeInterval(1.5))
    XCTAssertTrue(code.isHittable, "Use a code is not on the first screen")
    XCTAssertTrue(app.frame.insetBy(dx: -1, dy: -1).contains(code.frame), "Use a code runs off the screen: \(code.frame) of \(app.frame)")
    XCTAssertEqual(code.label, "Use a code")
    // Signed back in for whatever runs next.
    _ = try signedIn(route: "home")
  }

  /// At accessibility text sizes a pushed screen whose title the bar would clip ("Widget gal…")
  /// shows it whole as its first row instead.
  @MainActor func testLargeTextTitlesShowWhole() throws {
    guard let text = environment["SQUIRMY_SHOTS_TEXT"], text.contains("Accessibility") else { throw XCTSkip("Run at an accessibility text size.") }
    let app = try signedIn(route: "settings")
    let row = app.buttons["setting-widgetGallery"]
    guard find(app, row, turns: 40, delta: 0.5) else { throw XCTSkip("No widget gallery (a release build).") }
    row.tap()
    let title = app.staticTexts["contentTitle"]
    XCTAssertTrue(title.waitForExistence(timeout: 10), "the title is not shown in the content")
    XCTAssertEqual(title.label, "Widget gallery")
    // Measured once the push has settled, not as the title slides in.
    var last = title.frame
    _ = waitUntil(5) {
      let now = title.frame
      defer { last = now }
      return now == last && now.minX >= 0
    }
    XCTAssertTrue(app.frame.insetBy(dx: -1, dy: -1).contains(title.frame), "the title runs off the screen: \(title.frame)")
  }

  /// The DEBUG widget gallery: every row (the families, the Smart Stack suggestion, the Control) within the
  /// screen's width, at any watch size and text size.
  @MainActor func testWidgetGalleryFitsTheScreen() throws {
    let app = try signedIn(route: "settings")
    let row = app.buttons["setting-widgetGallery"]
    guard find(app, row, turns: 40, delta: 0.5) else { throw XCTSkip("No widget gallery (a release build).") }
    row.tap()
    let gallery = app.descendants(matching: .any)["widgetGallery"].firstMatch
    XCTAssertTrue(gallery.waitForExistence(timeout: 10))
    RunLoop.current.run(until: Date().addingTimeInterval(1))
    let width = app.frame.width
    var seen = Set<String>()
    // One snapshot a screen: querying each element in turn takes minutes.
    func visit(_ element: XCUIElementSnapshot) {
      let frame = element.frame
      if [.staticText, .image, .button].contains(element.elementType), !frame.isEmpty, frame.maxY > 0, frame.minY < app.frame.height {
        if element.elementType == .staticText { seen.insert(element.label) }
        XCTAssertTrue(frame.minX >= -1 && frame.maxX <= width + 1, "“\(element.label)” runs off the screen: \(frame) on a \(width) pt screen")
      }
      element.children.forEach(visit)
    }
    // Held drags of half a screen, so nothing passes by unseen.
    for _ in 0..<24 where !seen.contains("Launcher") {
      if let snapshot = try? app.snapshot() { visit(snapshot) }
      let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
      from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)), withVelocity: 300, thenHoldForDuration: 0.2)
      RunLoop.current.run(until: Date().addingTimeInterval(0.5))
    }
    if let snapshot = try? app.snapshot() { visit(snapshot) }
    for label in ["Smart Stack suggestion", "Launcher"] {
      XCTAssertTrue(seen.contains(label), "never saw “\(label)”: \(seen.sorted())")
    }
  }

  // MARK: Helpers

  /// Holds a row until its menu shows `item`; false (menu closed) when it does not.
  @MainActor private func holdOpensMenu(_ app: XCUIApplication, _ row: XCUIElement, item: String) -> Bool {
    guard row.exists else { return false }
    clearOfFoot(app, row)
    row.press(forDuration: 0.8)
    if app.buttons[item].waitForExistence(timeout: 3) { return true }
    // A menu without the item (nothing plays yet): close it and let the caller try again.
    let close = app.buttons.matching(NSPredicate(format: "label == 'Close'")).firstMatch
    if close.exists { close.tap() }
    return false
  }

  /// Drags `row` whole onto the screen, as a wearer scrolls to a row before holding it: a row cut off at the
  /// screen's foot (the second search result at accessibility sizes on 40 mm) has its middle on the bezel's
  /// edge, where the simulator takes a hold as its own system gesture (the app shrinks under its name).
  @MainActor private func clearOfFoot(_ app: XCUIApplication, _ row: XCUIElement) {
    for _ in 0..<4 where row.exists && row.frame.maxY > app.frame.maxY - 8 {
      let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
      let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4))
      from.press(forDuration: 0.05, thenDragTo: to, withVelocity: 250, thenHoldForDuration: 0.2)
      RunLoop.current.run(until: Date().addingTimeInterval(0.6))
    }
  }

  /// Launches signed in through the DEBUG hooks, on `route`; `page` 1 opens a detail page on its songs.
  @MainActor private func signedIn(route: String, page: Int? = nil, reset: Bool = false, extra: [String: String] = [:]) throws -> XCUIApplication {
    guard let server = environment["SQUIRMY_SERVER"], let username = environment["SQUIRMY_USERNAME"], let password = environment["SQUIRMY_PASSWORD"] else {
      throw XCTSkip("Set TEST_RUNNER_SQUIRMY_SERVER, _USERNAME and _PASSWORD to run against a server.")
    }
    let app = XCUIApplication()
    app.launchEnvironment = ["SQUIRMY_SERVER": server, "SQUIRMY_USERNAME": username, "SQUIRMY_PASSWORD": password, "SQUIRMY_ROUTE": route]
    if reset { app.launchEnvironment["SQUIRMY_RESET"] = "1" }
    if let page { app.launchEnvironment["SQUIRMY_DETAIL_PAGE"] = String(page) }
    app.launchEnvironment.merge(extra) { $1 }
    if let text = environment["SQUIRMY_SHOTS_TEXT"] {
      app.launchArguments = ["-UIPreferredContentSizeCategoryName", text]
    }
    app.launch()
    return app
  }

  /// Turns the crown a little at a time until `element` is on screen.
  @MainActor private func find(_ app: XCUIApplication, _ element: XCUIElement, turns: Int = 30, delta: CGFloat = 0.25) -> Bool {
    for _ in 0..<turns {
      if element.exists && element.isHittable { return true }
      XCUIDevice.shared.rotateDigitalCrown(delta: delta)
      RunLoop.current.run(until: Date().addingTimeInterval(0.6))
    }
    return element.exists && element.isHittable
  }

  /// Pauses from Now Playing, waking it first if it is at rest.
  @MainActor private func pause(_ app: XCUIApplication) {
    let play = app.buttons["playPause"]
    if !play.waitForExistence(timeout: 2) { app.tap() }
    if play.waitForExistence(timeout: 5), play.label == "Pause" { play.tap() }
  }

  private func waitUntil(_ seconds: TimeInterval = 15, _ condition: () -> Bool) -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    while !condition() {
      if Date() > deadline { return false }
      RunLoop.current.run(until: Date().addingTimeInterval(0.25))
    }
    return true
  }
}
