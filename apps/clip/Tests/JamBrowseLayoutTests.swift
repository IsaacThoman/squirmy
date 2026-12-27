import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Guest and installed browse pages")
struct JamBrowseLayoutTests {
  @Test("an artist’s full song list stays between the artist and an album opened from a song menu")
  func artistListRoute() throws {
    let artist = ArtistSummary(id: "ar", name: "Maré")
    let track = TrackSummary(id: "t", title: "Tide Charts", artistCredit: artist.name)
    for kind in ArtistSongKind.allCases {
      let list = JamArtistSongList(artist: artist, kind: kind, tracks: [track], nextCursor: "more", revision: 7)
      let path: [JamPage] = [.artist(artist.id), .artistSongs(list), .album("release")]
      #expect(path.dropLast().map(\.backTitle) == ["Artist", "Songs"])
      #expect(list.initialLikes(at: 8) == nil)
      if kind == .liked {
        let first = try #require(list.initialLikes(at: 7))
        #expect(first.items == [track])
        #expect(first.nextCursor == "more")
      } else {
        #expect(list.initialLikes(at: 7) == nil)
      }
    }
  }

  @Test("zoom aligns list and grid tiles with the live header, including scrolled and centered covers")
  func zoomAlignment() {
    let phone = CGRect(x: 22, y: 124, width: 164, height: 164)
    let centered = CGRect(x: 82, y: 118, width: 238, height: 238)
    for side: CGFloat in [50, 111, 173] {
      let tile = CGSize(width: side, height: side)
      for cover in [phone, centered, phone.offsetBy(dx: 0, dy: -680)] {
        #expect(JamPageLayout.zoomAlignment(artwork: cover, source: tile) == cover)
      }
      let banner = CGRect(x: 0, y: 0, width: 402, height: 450)
      #expect(JamPageLayout.zoomAlignment(artwork: banner, source: tile) == CGRect(x: 0, y: 24, width: 402, height: 402))
      let wide = CGRect(x: 0, y: 0, width: 1032, height: 581)
      #expect(JamPageLayout.zoomAlignment(artwork: wide, source: tile) == CGRect(x: 225.5, y: 0, width: 581, height: 581))
      #expect(JamPageLayout.zoomAlignment(artwork: .zero, source: tile) == nil)
    }
    #expect(JamPageLayout.zoomAlignment(artwork: phone, source: .zero) == nil)
  }

  @Test("albums, playlists and mixes use the full row for long titles on a phone")
  func collectionMetadata() {
    let phone = JamCollectionLayout(width: 402, centered: false)
    let pad = JamCollectionLayout(width: 1024, centered: false)
    let title = "Similar to Where the Road Bends · 8"
    let artists = "Juno Glass, River Atlas, Mira Vale and more"
    #expect(phone.side == 164 && pad.side == 256)
    #expect(phone.coverTop == 18 && phone.factsGap == 8 && pad.factsGap == 10)
    #expect(phone.fitsBeside("Similar to Blue Hour", artist: artists, fontScale: 1))
    #expect(!phone.fitsBeside(title, artist: artists, fontScale: 1))
    #expect(!phone.fitsBeside("Similar to Blue Hour", artist: artists, fontScale: 1.3))
    #expect(pad.fitsBeside(title, artist: artists, fontScale: 1))
    let largeType = JamCollectionLayout(width: 1024, centered: true)
    #expect(largeType.side == 238 && !largeType.fitsBeside("Jazz", artist: nil, fontScale: 1.6))
    #expect(largeType.coverTop == 20 && largeType.factsGap == 6)
    #expect(largeType.titleLine == 34 && largeType.artistLine == 25)
  }

  @Test("the floating Back button protects only its own part of the artist banner")
  func backButtonFrame() {
    let tablet = JamPageLayout(width: 1032, pageTop: 96, windowTop: 32, tablet: true, bannerHeight: 581)
    let back = tablet.backButtonFrame(rightToLeft: false)
    #expect(back.contains(CGPoint(x: 46, y: 51)))
    #expect(back.contains(CGPoint(x: 56, y: 68)))
    #expect(!back.contains(CGPoint(x: 70, y: 54)))
    #expect(!back.contains(CGPoint(x: 44, y: 80)))
    #expect(tablet.backButtonFrame(rightToLeft: true) == CGRect(x: 966, y: 32, width: 44, height: 44))
    let phone = JamPageLayout(width: 402, pageTop: 62, windowTop: 62, tablet: false)
    #expect(phone.backButtonFrame(rightToLeft: false) == CGRect(x: 22, y: 70, width: 44, height: 44))
  }

  @Test("the iPad tab row counts once, and compacting the mini-player cannot move the end of a page")
  func pageInsets() {
    #expect(JamTabRow.pageTop(32, window: 32, regularPad: true) == 96)
    #expect(JamTabRow.pageTop(96, window: 32, regularPad: true) == 96)
    #expect(JamTabRow.pageTop(62, window: 62, regularPad: false) == 62)
    #expect(JamTabRow.bottomInset(window: 34, topTabs: false) == 155)
    #expect(JamTabRow.bottomInset(window: 20, topTabs: true) == 100)
    #expect(JamTabRow.artworkInset(page: 83, content: 155) == 139)
    #expect(JamTabRow.artworkInset(page: 139, content: 155) == 139)
    #expect(JamTabRow.artworkInset(page: 84, content: nil) == 84)
    let phone = JamPageLayout(width: 402, pageTop: 62, windowTop: 62, tablet: false)
    #expect(phone.buttons == 70 && phone.header == 106)
    #expect(phone.reveal == [44, 64])
    let tablet = JamPageLayout(width: 1032, pageTop: 96, windowTop: 32, tablet: true)
    #expect(tablet.buttons == 32 && tablet.header == 96)
    let small = JamPageLayout(width: 500, pageTop: 96, windowTop: 32, tablet: true)
    #expect(small.buttons == 104 && small.header == 140)
    let hero = JamPageLayout.banner(width: 402, height: 874)
    #expect(hero == 450)
    let artist = JamPageLayout(width: 402, pageTop: 62, windowTop: 62, tablet: false, bannerHeight: hero)
    #expect(artist.header == 0 && artist.reveal == [344, 364])
    #expect(JamPageLayout.banner(width: 1032, height: 1376) == 581)
  }

  @Test("an artist's shared plays group editions, skip failed rows and keep the most recent cover")
  func sharedPlays() throws {
    let room = try JSONDecoder().decode(JamSnapshot.self, from: Data(#"""
    {
      "version":1,"queueVersion":1,"serverTime":100,"hostName":"Host","members":[],"volume":0.4,
      "state":{"playing":false,"current":{"id":"now","trackId":"next","durationMs":5000,"state":"ready"}},
      "queue":{"manual":[],"queue":[],"autoplayQueue":[],"history":[
        {"id":"a1","trackId":"a","albumId":"first","durationMs":100,"state":"ready"},
        {"id":"b","trackId":"b","durationMs":100,"state":"ready"},
        {"id":"c","trackId":"c","durationMs":100,"state":"ready"}
      ],"playedInCycle":[
        {"id":"c","trackId":"c","durationMs":100,"state":"ready"},
        {"id":"a2","trackId":"a","albumId":"last","durationMs":100,"state":"ready"},
        {"id":"no","trackId":"missing","durationMs":100,"state":"failed"}
      ]}
    }
    """#.utf8))
    #expect(room.mostListened.map(\.id) == ["a", "c", "b"])
    #expect(room.mostListened.first?.albumId == "last")
  }

  @Test("a biography can open only an HTTPS web page")
  func biography() {
    #expect(JamBrowseLink.source("https://example.org/about")?.host() == "example.org")
    for link in ["file:///music", "squirmy://player", "https://name:password@example.org", "http://example.org", "https://"] {
      #expect(JamBrowseLink.source(link) == nil)
    }
  }

  @Test("reordering previews the first four album covers and preserves a custom cover")
  func playlistMosaic() throws {
    let rows = try ["a", "b", "b", "c", "d", "e"].enumerated().map { index, album in
      let data = #"{"itemId":"\#(index)","track":{"id":"song","title":"Song","artists":[],"album":{"id":"\#(album)","title":"Album","artwork":{"id":"\#(album)"}}}}"#
      return try JSONDecoder().decode(PlaylistItem.self, from: Data(data.utf8))
    }
    let covers = ["a", "b", "c", "d"].map { Artwork(id: $0) }
    let playlist = PlaylistSummary(id: "p", name: "Mix", artworks: covers)
    var draft = JamPlaylistDraft(rows)
    draft.move("0", after: "5")
    #expect(draft.preview(playlist).artworks.map(\.id) == ["b", "c", "d", "e"])
    #expect(playlist.artworks == covers)
    let custom = PlaylistSummary(id: "p", name: "Mix", artworks: [Artwork(id: "custom")])
    #expect(draft.preview(custom) == custom)
    draft.move("0", after: nil)
    #expect(draft.preview(playlist) == playlist)
  }

  @Test("A large iPad title clears the central tabs even on iPad mini")
  func titleRow() throws {
    func row(_ width: CGFloat, pageTop: CGFloat = 96, regular: Bool = true, accessibility: Bool = false) -> JamTabRow? {
      JamTabRow(width: width, pageTop: pageTop, windowTop: 32, regularPad: regular, accessibility: accessibility)
    }
    for width in [CGFloat(744), 1133, 834, 1032, 1376] {
      let layout = try #require(row(width))
      #expect(layout.titleWidth >= 4 * 44)
      #expect(22 + layout.titleWidth + 12 <= (width - 300) / 2)
      #expect(layout.top == 32)
      #expect(layout.contentTop == 108)
    }
    #expect(row(744)?.titleWidth == 188)
    #expect(row(1133)?.titleWidth == 382)
    #expect(row(680) == nil)
    #expect(row(1032, regular: false) == nil)
    #expect(row(1032, accessibility: true) == nil)
    #expect(row(1032, pageTop: 75) == nil)
    #expect(row(1032, pageTop: 76)?.contentTop == 88)
  }

  // The same fixtures as gridLayout.test.ts and recentGrid.test.ts on the phone.
  @Test("Whole-point Library covers meet the right gutter on both phones and tablets")
  func grids() {
    let layouts: [(CGFloat, [Int], [Int])] = [
      (375, [2, 3, 3], [159, 102, 102]),
      (402, [2, 3, 3], [173, 111, 111]),
      (440, [2, 3, 3], [192, 124, 124]),
      (744, [3, 4, 5], [225, 166, 130]),
      (834, [3, 4, 5], [255, 188, 148]),
      (1032, [4, 5, 7], [238, 188, 130]),
      (1210, [5, 6, 8], [223, 184, 135]),
      (1376, [5, 7, 9], [256, 180, 137]),
    ]
    for (width, columns, sides) in layouts {
      let choices: [JamLibraryView] = [.large, .medium, .small]
      let actual = choices.map { JamBrowseLayout.grid(width: width, view: $0, wrap: false) }
      #expect(actual.map(\.columns) == columns)
      #expect(actual.map { Int($0.side) } == sides)
    }
    for width in stride(from: CGFloat(320), through: 1600, by: 7) {
      for view in [JamLibraryView.large, .medium, .small] {
        let grid = JamBrowseLayout.grid(width: width, view: view, wrap: false)
        let count = CGFloat(grid.columns)
        #expect((12...13).contains(grid.gap))
        #expect(abs(count * grid.side + (count - 1) * grid.gap + 44 - width) < 0.00001)
      }
    }
  }

  @Test("Window changes, large titles and accessibility never leave a hidden view selected")
  func adaptive() {
    #expect(JamLibraryView.choices(width: 649) == [.large, .medium, .list])
    #expect(JamLibraryView.choices(width: 650) == [.large, .medium, .small, .list])
    #expect(JamLibraryView.small.effective(width: 402, accessibility: false) == .medium)
    #expect(JamLibraryView.small.effective(width: 834, accessibility: false) == .small)
    for view in JamLibraryView.allCases {
      #expect(view.effective(width: 834, accessibility: true) == .list)
    }
    #expect(JamBrowseLayout.grid(width: 402, wrap: true).columns == 2)
    #expect(JamBrowseLayout.grid(width: 402, wrap: true, largest: true).columns == 1)
    #expect(JamBrowseLayout.grid(width: 1376, wrap: true).columns == 5)
    #expect(JamBrowseLayout.grid(width: 0, wrap: false).side == 1)
    #expect(JamBrowseLayout.cards(width: 440, count: 6, accessibility: false).side == 192)
    #expect(JamBrowseLayout.cards(width: 440, count: 6, accessibility: true).columns == 1)
    #expect(JamBrowseLayout.cards(width: 1376, count: 6, accessibility: false).columns == 3)
  }

  @Test("Short song lists keep the original playback indices and queue entry IDs across columns")
  func songColumns() {
    func ranges(_ width: CGFloat, _ count: Int, accessibility: Bool = false) -> [Range<Int>] {
      JamBrowseLayout.songColumns(width: width, count: count, accessibility: accessibility)
    }
    for width in [CGFloat(375), 402, 440, 744, 843] {
      #expect(ranges(width, 5) == [0..<5])
    }
    #expect(ranges(844, 5) == [0..<3, 3..<5])
    #expect(ranges(1032, 5) == [0..<3, 3..<5])
    #expect(ranges(1376, 5) == [0..<3, 3..<5])
    #expect(ranges(1376, 9) == [0..<3, 3..<6, 6..<9])
    #expect(ranges(1376, 3) == [0..<3])
    #expect(ranges(1376, 5, accessibility: true) == [0..<5])
    #expect(ranges(1376, 0).isEmpty)
    let entries = ["a1", "a2", "b3", "c4", "d5", "d6"]
    let slices = ranges(1032, entries.count).map { Array(entries[$0]) }
    #expect(slices == [["a1", "a2", "b3"], ["c4", "d5", "d6"]])
    for count in 0...24 {
      for width in [CGFloat(402), 744, 844, 1032, 1133, 1376, 2048] {
        #expect(Array(ranges(width, count).joined()) == Array(0..<count))
      }
    }
  }

  @Test("Home keeps its recent shelf short, widening rails for tablets and large type")
  func recentAndRails() {
    let phone = JamBrowseLayout.recent(width: 393, wrap: false)
    #expect(phone.columns == 3 && phone.side == 108 && phone.gap == 12.5 && phone.recentLimit == 6)
    #expect(JamBrowseLayout.recent(width: 393, wrap: true).recentLimit == 4)
    #expect(JamBrowseLayout.recent(width: 744, wrap: false).recentLimit == 5)
    #expect(JamBrowseLayout.recent(width: 1032, wrap: false).recentLimit == 8)
    #expect(JamBrowseLayout.recent(width: 1376, wrap: false).side == 156)
    #expect(JamBrowseLayout.rail(width: 440, accessibility: false) == 131)
    #expect(JamBrowseLayout.rail(width: 440, base: 146, accessibility: false) == 146)
    #expect(JamBrowseLayout.rail(width: 440, accessibility: true) == 285)
    #expect(JamBrowseLayout.rail(width: 834, accessibility: false) == 188)
  }

  @Test("A rendition meets the display's pixel density and the public artwork maximum")
  func artworkSize() {
    #expect(JamBrowseLayout.artworkSize(42, scale: 2) == 96)
    #expect(JamBrowseLayout.artworkSize(42, scale: 3) == 160)
    #expect(JamBrowseLayout.artworkSize(124, scale: 2) == 300)
    #expect(JamBrowseLayout.artworkSize(124, scale: 3) == 600)
    #expect(JamBrowseLayout.artworkSize(124 / 2, scale: 3) == 300)
    #expect(JamBrowseLayout.artworkSize(MadeCoverLayout(size: 124).tile, scale: 3) == 96)
    #expect(JamBrowseLayout.artworkSize(300, scale: 2) == 600)
    #expect(JamBrowseLayout.artworkSize(720, scale: 3) == 1200)
  }

  @Test("Song and queue content is bounded during paging, flings and a shorter replacement")
  func window() {
    #expect(JamBrowseLayout.window(nil, count: 0).isEmpty)
    #expect(JamBrowseLayout.window(nil, count: 10_000) == 0..<100)
    #expect(JamBrowseLayout.window([20, 30], count: 500) == 0..<106)
    #expect(JamBrowseLayout.window([300, 325], count: 500) == 225..<401)
    #expect(JamBrowseLayout.window([475, 499], count: 500) == 400..<500)
    for pair in [[500, 507], [-1, 0], [400, 100], []] {
      #expect(JamBrowseLayout.window(pair, count: 6).allSatisfy { (0..<6).contains($0) })
    }
  }

  @Test("A lyric or credit excerpt never moves past a following song or collection")
  func searchRuns() {
    let album = AlbumSummary(id: "album", title: "Blue Hour", artistCredit: "Mira Vale")
    let artist = ArtistSummary(id: "artist", name: "Mira Vale")
    let one = TrackSummary(id: "one", title: "One", artistCredit: artist.name)
    let two = TrackSummary(id: "two", title: "Two", artistCredit: artist.name)
    let three = TrackSummary(id: "three", title: "Three", artistCredit: artist.name)
    let list = LibraryItem.playlist(.init(id: "playlist", name: "Party"), playedAt: nil, pinned: false)
    #expect(JamSearchRun.group([]).isEmpty)
    let runs = JamSearchRun.group([.artist(artist), .track(one), .track(two, "A lyric"), .track(three, "Composer"),
                                   .album(album), .collection(list), .track(one, "")])
    #expect(runs == [.collections([.artist(artist, playedAt: nil, pinned: false)]),
                     .songs([one, two]), .note("A lyric"), .songs([three]), .note("Composer"),
                     .collections([.album(album, playedAt: nil, pinned: false), list]), .songs([one])])
  }

  @Test("Artist cards use the newest shared album for each artist and stop after six")
  func searchLanding() {
    let missing = AlbumSummary(id: "missing", title: "Unknown", artistCredit: "")
    let albums = (0..<9).map { index -> LibraryItem in
      let artist = ArtistRef(id: String(max(0, index - 1)), name: "Artist")
      let album = AlbumSummary(id: String(index), title: "Album", artistCredit: artist.name, artists: [artist])
      return .album(album, playedAt: nil, pinned: false)
    }
    let unlinked = [LibraryItem.liked(playedAt: nil, pinned: true), .album(missing, playedAt: nil, pinned: false)]
    #expect(JamSearchLibrary.representatives(unlinked).isEmpty)
    #expect(JamSearchLibrary.representatives(unlinked + albums).map(\.id) == ["0", "2", "3", "4", "5", "6"])
  }

  @Test("Tapped collections carry the right artwork only until the shared Library changes")
  func collectionPreview() {
    let art = Artwork(id: "cover")
    let rows: [LibraryItem] = [
      .album(.init(id: "id", title: "Blue", artistCredit: "Mira", artwork: art), playedAt: nil, pinned: false),
      .artist(.init(id: "id", name: "Mira", image: art), playedAt: nil, pinned: false),
      .playlist(.init(id: "id", name: "Soft", artworks: [art, .init(id: "other")]), playedAt: nil, pinned: true),
      .mix(.init(id: "id", name: "Quiet", artworks: [art]), playedAt: nil, pinned: false)
    ]
    #expect(rows.map(\.jamPage) == [.album("id"), .artist("id"), .playlist("id"), .mix("id")])
    for row in rows {
      let preview = JamBrowsePreview(item: row, revision: 3)
      #expect(preview.summary(at: 3) == row)
      #expect(preview.summary(at: 3)?.previewArtwork == art)
      #expect(preview.summary(at: 4) == nil)
    }
    let liked = LibraryItem.liked(playedAt: nil, pinned: true)
    #expect(liked.jamPage == .liked && liked.previewArtwork == .jamLikedBackdrop)
    let empty = LibraryItem.playlist(.init(id: "new", name: "Empty"), playedAt: nil, pinned: false)
    #expect(empty.previewArtwork == .jamEmptyBackdrop)
  }

  @Test("Playlists and saved mixes match only in their allowed scopes and survive a heart refresh")
  func localScopes() {
    let list = LibraryItem.playlist(.init(id: "playlist", name: "Chill Out"), playedAt: nil, pinned: false)
    let mix = LibraryItem.mix(.init(id: "mix", name: "Mix 1 · Chill"), playedAt: nil, pinned: false)
    let liked = LibraryItem.liked(playedAt: nil, pinned: false)
    let index = JamSearchLibrary(revision: 2, items: [list, mix, liked])
    #expect(index.matches("chill", scope: .catalog(.all)) == [.collection(list), .collection(mix)])
    #expect(index.matches("chill", scope: .catalog(.album)).isEmpty)
    #expect(index.matches("chill", scope: .catalog(.credits)).isEmpty)
    #expect(index.matches("Chill", scope: .playlists) == [.collection(list)])
    #expect(index.matches("chill", scope: .mixes) == [.collection(mix)])
    #expect(index.matches("Liked", scope: .playlists) == [.collection(liked)])
    #expect(index.matches("", scope: .mixes).isEmpty)
    let likes = JamSearchLikes([.collection(list), .collection(mix)])
    #expect(likes.tracks.isEmpty && likes.artists.isEmpty && likes.albums.isEmpty)
    #expect(likes.updated(.collection(mix)) == .collection(mix))
  }

  @Test("A host edit refreshes recent collections by kind and ID, preserving order and dropping deletions")
  func recentCollections() {
    let album = JamResult.album(.init(id: "same", title: "A", artistCredit: "B"))
    let list = LibraryItem.playlist(.init(id: "same", name: "List", trackCount: 3), playedAt: nil, pinned: false)
    let empty = LibraryItem.playlist(.init(id: "empty", name: "Empty"), playedAt: nil, pinned: false)
    let mix = LibraryItem.mix(.init(id: "same", name: "Mix", trackCount: 4), playedAt: nil, pinned: false)
    let deleted = LibraryItem.playlist(.init(id: "gone", name: "Removed", trackCount: 1), playedAt: nil, pinned: false)
    let liked = LibraryItem.liked(playedAt: nil, pinned: false)
    let recent: [JamResult] = [.collection(list), album, .collection(empty), .collection(deleted), .collection(mix), .collection(liked)]
    let emptied = LibraryItem.playlist(.init(id: "same", name: "Renamed", trackCount: 0), playedAt: nil, pinned: false)
    let filled = LibraryItem.playlist(.init(id: "empty", name: "New songs", trackCount: 2), playedAt: nil, pinned: false)
    let renamed = LibraryItem.mix(.init(id: "same", name: "New mix", trackCount: 2, liked: true), playedAt: nil, pinned: false)
    let library = JamSearchLibrary(revision: 3, items: [renamed, filled, emptied, liked])
    let refreshed = JamSearchIndex.refreshed(recent, from: library)
    #expect(refreshed == [.collection(emptied), album, .collection(filled), .collection(renamed), .collection(liked)])
    #expect(JamSearchIndex.refreshed([], from: library).isEmpty)
    #expect(JamSearchIndex.refreshed(recent, from: .init(revision: 4, items: [liked])) == [album, .collection(liked)])
  }

  @Test("A stale matching collection cannot hide a failed index or expose recent actions while retrying")
  func staleIndex() {
    let album = JamResult.album(.init(id: "a", title: "A", artistCredit: "B"))
    let mix = LibraryItem.mix(.init(id: "m", name: "Evening Mix", trackCount: 2), playedAt: nil, pinned: false)
    let liked = JamResult.collection(.liked(playedAt: nil, pinned: false))
    let recent: [JamResult] = [album, .collection(mix), liked]
    var index = JamSearchIndex.ready(.init(revision: 4, items: [mix]))
    #expect(index.current(at: 4)?.matches("evening", scope: .mixes) == [.collection(mix)])
    #expect(index.current(at: 5) == nil)
    #expect(index.visible(recent, at: 4, shared: true) == recent)
    #expect(index.visible(recent, at: 4, shared: false) == [album])
    #expect(index.visible(recent, at: 5, shared: true) == [album, liked])
    index = .failed(revision: 5)
    #expect(index.current(at: 5) == nil)
    #expect(index.canRetry(at: 5))
    #expect(!index.canRetry(at: 6))
    #expect(index.visible(recent, at: 5, shared: true) == [album, liked])
    index = .pending
    #expect(!index.canRetry(at: 5) && index.current(at: 5) == nil)
    index = .ready(.init(revision: 5, items: []))
    #expect(index.current(at: 5)?.matches("evening", scope: .catalog(.all)) == [])
    #expect(!index.canRetry(at: 5))
  }

  @Test("An in-flight hearts refresh cannot bring back a deleted or emptied playlist")
  func recentHeartRace() {
    var track = TrackSummary(id: "t", title: "Song", artistCredit: "Artist")
    let note = "Matched lyrics"
    let list = LibraryItem.playlist(.init(id: "a", name: "List", trackCount: 1), playedAt: nil, pinned: false)
    let empty = LibraryItem.playlist(.init(id: "a", name: "List", trackCount: 0), playedAt: nil, pinned: false)
    let previous: [JamResult] = [.collection(list), .track(track, note)]
    let refreshed = JamSearchIndex.refreshed(previous, from: .init(revision: 3, items: [empty]))
    track.liked = true
    let response: [JamResult] = [.collection(list), .track(track, note)]
    #expect(JamSearchLikes.merging(response, into: refreshed) == [.collection(empty), .track(track, note)])
    #expect(JamSearchLikes.merging(response, into: Array(refreshed.dropFirst())) == [.track(track, note)])
    #expect(JamSearchLikes.merging(response, into: []).isEmpty)
  }

  @Test("Search plays only the selected result and album rows keep their true index")
  func playback() throws {
    let one = TrackSummary(id: "one", title: "One", artistCredit: "Artist")
    let two = TrackSummary(id: "two", title: "Two", artistCredit: "Artist")
    let search = JamSelection(tracks: [one, two], context: .search("songs"))
    let album = JamSelection(tracks: [one, two, one], context: .init(type: .album, id: "album"))
    #expect(!search.isOtherList(than: album.context))
    #expect(!album.isOtherList(than: album.context))
    #expect(album.isOtherList(than: search.context))
    #expect(!JamSelection(tracks: [one], context: .init(type: .other)).isOtherList(than: nil))
    #expect(search.playRow(-1) == nil)
    #expect(search.playRow(2) == nil)
    if case .playTracks(let tracks, let start, _, _, let context, _, _) = search.playRow(1) {
      #expect(tracks.map(\.trackId) == ["two"])
      #expect(start == 0 && context == search.context)
    } else { Issue.record("Expected single-song playback") }
    if case .continueFrom(let tracks, let index, _, _) = album.playRow(2, continuing: true) {
      #expect(tracks.map(\.trackId) == ["one", "two", "one"])
      #expect(index == 2)
    } else { Issue.record("Expected a continuation in the complete album") }
  }
}
