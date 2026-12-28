import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Shared Library browsing and playlist picking")
struct JamLibraryTests {
  private let album = AlbumSummary(id: "album", title: "Open Road", artistCredit: "Maré", year: 2025)
  private let artist = ArtistSummary(id: "artist", name: "Maré")
  private let track = TrackSummary(id: "t", title: "Lighthouse", artistCredit: "Maré",
                                   album: AlbumRef(id: "album", title: "Open Road"))

  @Test("guest hearts name both the item and the library, with no action for a viewer")
  func heartLabels() {
    let song = JamSave.track(track)
    let library = "Riley’s Library"
    #expect(song.heartLabel(liked: false, editable: true, library: library) == "Save Lighthouse to Riley’s Library")
    #expect(song.heartLabel(liked: true, editable: true, library: library) == "Remove Lighthouse from Riley’s Library")
    #expect(song.heartLabel(liked: true, editable: false, library: library) == "Lighthouse, Saved in Riley’s Library")
    #expect(JamSave.artist(artist).heartLabel(liked: false, editable: false, library: library) == "Maré, Not saved in Riley’s Library")
  }

  @Test("failed removals expire per recording, respect permissions and skip reversed taps")
  @MainActor
  func heartFailure() async {
    let store = JamHeartStore()
    let song = JamSave.track(track)
    let otherCopy = JamSave(type: .track, id: song.id, title: song.title, liked: true)
    let otherType = JamSave(type: .album, id: song.id, title: song.title, liked: false)
    let library = "Riley’s Library"
    let button = { store.button(otherCopy, editable: true, library: library) }
    store.set(song.key, liked: false)
    let expiry = store.refuse(song, saving: false, library: library, duration: .zero)
    #expect(button().selected && button().failed)
    #expect(button().label == "Couldn’t remove “Lighthouse” from Riley’s Library. Try again.")
    #expect(!store.button(otherType, editable: true, library: library).failed)
    #expect(!store.button(song, editable: false, library: library).failed)
    await expiry?.value
    #expect(!button().failed && button().selected)
    // The second tap already put the heart back before the removal was refused.
    store.refuse(song, saving: false, library: library)
    #expect(!button().failed && button().selected)
    store.set(song.key, liked: false)
    store.refuse(song, saving: false, library: library)
    store.clear()
    #expect(!button().failed)
  }

  @Test("collection labels put the pin before the subtitle and omit empty parts")
  func collectionLabels() {
    let pinned = LibraryItem.album(album, playedAt: nil, pinned: true)
    #expect(pinned.jamLabel(subtitle: pinned.jamByline) == "Open Road, Pinned, Maré")
    #expect(pinned.jamLabel(subtitle: "") == "Open Road, Pinned")
    let plain = LibraryItem.artist(artist, playedAt: nil, pinned: false)
    #expect(plain.jamLabel(subtitle: plain.jamByline) == "Maré, Artist")
  }

  @Test("A sorted page can be revisited for 30 seconds within the same shared Library")
  func cachedSorts() {
    let now = ContinuousClock.now
    var pages = JamBrowseCache<JamLibrarySort, [LibraryItem]>(lifetime: .seconds(30))
    let rows = [LibraryItem.album(album, playedAt: nil, pinned: false)]
    pages.store(rows, for: .artist, revision: 3, now: now)
    #expect(pages.value(for: .artist, revision: 3, now: now + .seconds(29)) == rows)
    #expect(pages.value(for: .title, revision: 3, now: now) == nil)
    #expect(pages.value(for: .artist, revision: 4, now: now) == nil)
    #expect(pages.value(for: .artist, revision: 3, now: now + .seconds(30)) == nil)
    pages.store([], for: .title, revision: 4, now: now)
    #expect(pages.value(for: .artist, revision: 3, now: now) == nil)
    #expect(pages.value(for: .title, revision: 4, now: now) == [])
  }

  @Test("Windowed collection rows keep the first menu and zoom target across repeated results")
  func collectionOrder() {
    let first = LibraryItem.album(album, playedAt: nil, pinned: true)
    let again = LibraryItem.album(album, playedAt: nil, pinned: false)
    let rows = JamCollectionOrder([first, again, .artist(artist, playedAt: nil, pinned: false)], section: "library")
    #expect(rows.keys == ["library|album:album", "library|artist:artist"])
    #expect(rows.positions[rows.keys[0]] == 0)
    #expect(rows.positions[rows.keys[1]] == 2)
    #expect(rows.positions["other|album:album"] == nil)
  }

  @Test("Long lists and grids prepare only the native browse window and restart at the top after a shorter filter")
  func collectionWindow() {
    #expect(JamCollectionOrder.window(nil, rows: 0, columns: 1).isEmpty)
    #expect(JamCollectionOrder.window(nil, rows: 4_000, columns: 1) == 0..<100)
    #expect(JamCollectionOrder.window(nil, rows: 1_334, columns: 3) == 0..<34)
    #expect(JamCollectionOrder.window([250, 274], rows: 4_000, columns: 1) == 175..<350)
    #expect(JamCollectionOrder.window([250, 274], rows: 300, columns: 2) == 212..<300)
    #expect(JamCollectionOrder.window([250, 274], rows: 500, columns: 5) == 225..<300)
    #expect(JamCollectionOrder.window([250, 274], rows: 50, columns: 3) == 0..<34)
    #expect(JamCollectionOrder.window([0, 24], rows: 9, columns: 3) == 0..<9)
  }

  @Test("Home fills remaining compact spaces from this room's newest distinct playable albums")
  func homeAlbums() {
    func entry(_ id: String, _ album: String, blocked: Bool = false) -> QueueEntry {
      QueueEntry(id: id, trackId: id, albumId: album, durationMs: 120_000, blocked: blocked)
    }
    let now = entry("now", "current")
    let next = [entry("two", "current"), entry("three", "next")]
    let queue = SessionQueue(history: [entry("old", "old"), entry("four", "fourth"), entry("five", "fifth")],
                             playedInCycle: [entry("five", "fifth"), entry("six", "blocked", blocked: true)])
    let shown = JamHomeShelves.compactEntries(current: now, next: next, queue: queue, limit: 4)
    #expect(shown.map(\.id) == ["now", "three", "five", "four"])
    #expect(JamHomeShelves.compactEntries(current: now, next: next, queue: nil, limit: 8).map(\.id) == ["now", "three"])
    #expect(JamHomeShelves.compactEntries(current: nil, next: [], queue: nil, limit: 6).isEmpty)
    #expect(JamHomeShelves.compactEntries(current: now, next: next, queue: queue, limit: 1) == [now])
  }

  @Test("Home uses album credits and availability when a song has a different artist")
  func homeCredits() {
    var song = track
    song.artistCredit = "Guest Singer"
    var known = album
    known.availability = .onDemand
    known.trackCount = 12
    let recent = LibraryItem.album(known, playedAt: nil, pinned: false)
    #expect(JamHomeShelves.compactAlbums([song, song], recent: [recent]) == [recent])
    #expect(JamHomeShelves.compactAlbums([song], recent: []).first?.jamByline == "Guest Singer")
  }

  @Test("Only new hosts offer the mixed Library sort orders on albums and artists")
  func sorts() {
    for category in [JamLibraryCategory.albums, .artists] {
      #expect(category.sorts(filtered: true) == [.played, .recent, .title, .artist, .year])
      #expect(!category.sorts(filtered: false).contains(.played))
    }
    #expect(JamLibraryCategory.playlists.sorts(filtered: true).isEmpty)
    #expect(JamLibraryCategory.mixes.sorts(filtered: true).isEmpty)
    #expect(JamLibraryCategory.tracks.sorts(filtered: true) == [.recent, .title, .artist])
    #expect(LibraryItem.album(album, playedAt: nil, pinned: false).jamSubtitle(sort: .year) == "Maré · 2025")
    #expect(LibraryItem.artist(artist, playedAt: nil, pinned: false).jamByline == "Artist")
  }

  @Test("Playlists puts Liked Songs after the pins and keeps the last-edited order underneath")
  func likedPlaylistPosition() {
    let trip = PlaylistSummary(id: "p", name: "Trip")
    let river = PlaylistSummary(id: "r", name: "River")
    let pinned = LibraryItem.playlist(trip, playedAt: nil, pinned: true)
    let recent = LibraryItem.playlist(river, playedAt: nil, pinned: false)
    let liked = LibraryItem.liked(playedAt: nil, pinned: false)
    #expect(LibraryItem.playlistRows([river, trip], first: true, pins: [pinned]) == [pinned, liked, recent])
    #expect(LibraryItem.playlistRows([river], first: false, pins: []) == [recent])
    #expect(LibraryItem.playlistRows([], first: true, pins: []) == [liked])
    let pins: [LibraryItem] = [pinned, .liked(playedAt: nil, pinned: true)]
    #expect(LibraryItem.playlistRows([trip, river], first: true, pins: pins) == pins + [recent])
  }

  @Test("Find matches every word across the row, including album and accented artist names")
  func find() {
    #expect(JamLibraryQuery("   \n ").empty)
    #expect(!JamLibraryQuery("  🎵 ").ranked)
    #expect(!JamLibraryQuery("🎵🎵").ranked)
    #expect(!JamLibraryQuery("!!!").ranked)
    #expect(JamLibraryQuery("éé").ranked)
    let query = JamLibraryQuery("  MARE   roAd  ")
    #expect(query.songs([track]) == [track])
    let collection = LibraryItem.album(album, playedAt: nil, pinned: false)
    #expect(query.collections([collection]) == [collection])
    #expect(!query.matches("Open Road"))
    #expect(JamLibraryQuery("songs liked").collections([.liked(playedAt: nil, pinned: false)]).count == 1)
  }

  @Test("Scrolling can extend a one-letter search but not a ranked answer or a playlist index")
  func filterPaging() {
    for category in [JamLibraryCategory.items, .albums, .artists, .tracks] {
      #expect(JamLibraryQuery(" a ").pagesOnScroll(in: category))
      #expect(!JamLibraryQuery("ab").pagesOnScroll(in: category))
    }
    for category in [JamLibraryCategory.playlists, .mixes] {
      #expect(JamLibraryQuery("").pagesOnScroll(in: category))
      #expect(!JamLibraryQuery("a").pagesOnScroll(in: category))
    }
  }

  @Test("Choosing List keeps genre and discography tiles at the last chosen size")
  func gridPreference() {
    #expect(JamLibraryView.list.gridSize(previous: .large) == .large)
    #expect(JamLibraryView.list.gridSize(previous: .small) == .small)
    #expect(JamLibraryView.medium.gridSize(previous: .large) == .medium)
    #expect(JamLibraryView.list.gridSize(previous: .list) == .medium)
  }

  @Test("Search joins playlists and mixes with ranked collections and songs, then scopes to the selected category")
  func ranking() {
    let lists = [LibraryItem.playlist(PlaylistSummary(id: "p", name: "Road"), playedAt: nil, pinned: false),
                 .mix(MixSummary(id: "m", name: "Road Mix"), playedAt: nil, pinned: false)]
    let matches = SearchResults(artists: [artist], albums: [album], tracks: [track])
    let all = JamLibraryResults(matches, category: .items, lists: lists)
    #expect(all.items.map(\.id) == ["playlist:p", "mix:m", "album:album", "artist:artist"])
    #expect(all.songs == [track])
    let artists = JamLibraryResults(matches, category: .artists, lists: lists)
    #expect(artists.items.map(\.id) == ["artist:artist"])
    #expect(artists.songs.isEmpty)
    let songs = JamLibraryResults(matches, category: .tracks, lists: lists)
    #expect(songs.items.isEmpty && songs.songs == [track])
    let many = SearchResults(tracks: Array(repeating: track, count: 50))
    #expect(JamLibraryResults(many, category: .items, lists: lists).capped)
    #expect(!JamLibraryResults(many, category: .albums, lists: lists).capped)
  }

  @Test("Recently Added only searches the year when shown and has no private rows in server results")
  func collection() {
    #expect(JamLibraryCategory.albums.sorts == [.recent, .title, .artist, .year])
    let albums = [LibraryItem.album(album, playedAt: nil, pinned: false)]
    let local = JamLibraryQuery("2")
    #expect(!local.ranked)
    #expect(local.collections(albums, sort: .year) == albums)
    #expect(local.collections(albums, sort: .recent).isEmpty)
    let matches = SearchResults(artists: [artist], albums: [album], tracks: [track])
    let result = JamLibraryResults(matches, category: .items, lists: [])
    #expect(result.items.map(\.id) == ["album:album", "artist:artist"])
    #expect(result.items.allSatisfy { !$0.pinned })
    #expect(result.songs == [track])
  }

  @Test("Playlist defaults distinguish adding a song, an album, artist top songs and the Library plus")
  func naming() {
    #expect(JamPlaylistPicker(tracks: []).suggestedName.isEmpty)
    #expect(JamPlaylistPicker(tracks: [track]).suggestedName == "Lighthouse")
    #expect(JamPlaylistPicker(tracks: [track], album: album).suggestedName == "Open Road")
    #expect(JamPlaylistPicker(tracks: [track], newName: " M · Top Songs\n").suggestedName == "M · Top Songs")
    #expect(JamPlaylistPicker(tracks: [track], newName: "M · Top Songs").snapshot)
    #expect(!JamPlaylistPicker(tracks: [track], newName: "  ").snapshot)
    #expect(!JamPlaylistPicker(tracks: [track], album: album).snapshot)
    #expect(!JamPlaylistPicker(tracks: []).snapshot)
    let prefix = String(repeating: "a", count: 119)
    #expect(JamPlaylistPicker.name(prefix + "🎵") == prefix)
    #expect(JamPlaylistPicker.name(String(repeating: "🎵", count: 61)).utf16.count == 120)
    #expect(JamPlaylistPicker.name(" \t\n").isEmpty)
  }

  @Test("Songs can continue an album's current recording in the sorted Library, with a bounded lookahead")
  func continueSongs() {
    var tracks = (0..<700).map { TrackSummary(id: "\($0)", title: "Song", artistCredit: "Artist") }
    tracks[0].blocked = true
    let results = JamLibraryResults(songs: tracks)
    let selection = results.selection(query: .init(""), supportsLibraryFilters: true)
    #expect(selection.isOtherList(than: .album(album)))
    #expect(!selection.isOtherList(than: .jamSongs))
    #expect(selection.playRow(-1) == nil)
    #expect(selection.playRow(0) == nil)
    if case .continueFrom(let songs, let index, _, let context) = selection.playRow(230, continuing: true) {
      #expect(context == .jamSongs)
      #expect(index == 229 && songs[index].trackId == "230")
      #expect(songs.count - index == 300 && songs.last?.trackId == "529")
    } else { Issue.record("Expected Continue from Here") }
    if case .playTracks(let songs, let index, _, _, let context, _, _) = selection.playRow(693) {
      #expect(context == .jamSongs && index == 692)
      #expect(songs.last?.trackId == "699")
    } else { Issue.record("Expected Songs playback") }
    let filtered = results.selection(query: .init("Song"), supportsLibraryFilters: true)
    if case .playTracks(let songs, _, _, _, _, _, _) = filtered.playRow(2) {
      #expect(songs.last?.trackId == "699")
    } else { Issue.record("Expected the full filter result") }
    let older = results.selection(query: .init(""), supportsLibraryFilters: false)
    #expect(!older.isOtherList(than: .album(album)))
    if case .playTracks(let songs, _, _, _, let context, _, _) = older.playRow(2) {
      #expect(context == nil && songs.count == 301)
    } else { Issue.record("Expected compatible playback on an older host") }
    let queue = JamSelection(tracks: [track], context: .init(type: .other, title: "Up Next"))
    #expect(!queue.isOtherList(than: .jamSongs))
    if case .playTracks(_, _, _, _, let context, _, _) = queue.playRow(0) {
      #expect(context == nil)
    } else { Issue.record("Expected unscoped queue playback") }
  }

  @Test("Duplicate choices compare recording IDs across releases and preserve the fresh tracks in order")
  func duplicates() throws {
    let data = #"{"itemId":"one","track":{"id":"t","title":"Lighthouse","artists":[],"album":{"id":"other","title":"Singles"}}}"#
    let copy = try JSONDecoder().decode(PlaylistItem.self, from: Data(data.utf8))
    let list = JamPlaylist(id: "p", name: "Night", artworks: [], trackCount: 2, durationMs: 0,
                           editable: true, items: [copy, copy])
    let one = TrackSummary(id: "a", title: "Lighthouse", artistCredit: "Maré")
    let two = TrackSummary(id: "b", title: "Coast", artistCredit: "Maré")
    #expect(JamPlaylistDuplicates([one], in: list) == nil)
    let single = try #require(JamPlaylistDuplicates([track], in: list))
    #expect(single.title == "Already in “Night”" && single.message == "Add “Lighthouse” again?")
    #expect(single.remaining.isEmpty)
    let some = try #require(JamPlaylistDuplicates([one, track, two], in: list))
    #expect(some.remaining == [one, two])
    #expect(some.message == "1 of these 3 songs is already in this playlist. Skip adds only the other 2\u{a0}songs.")
    let all = try #require(JamPlaylistDuplicates([track, track], in: list))
    #expect(all.message == "All 2 songs are already in this playlist. Add them again?")
    #expect(all.remaining.isEmpty)
  }

  @Test("after Skip leaves one song, Add Anyway retries only that song")
  func lastSongAddedElsewhere() throws {
    let last = TrackSummary(id: "b", title: "First Light", artistCredit: "Maré")
    let skipped = JamPlaylistAddResult(ok: true, skipped: true)
    let retry = try #require(JamPlaylistDuplicates([last], after: skipped, name: "Morning"))
    #expect(retry.title == "Already in “Morning”")
    #expect(retry.message == "Add “First Light” again?")
    #expect(retry.requested == [last] && retry.remaining.isEmpty)
    #expect(JamPlaylistDuplicates([last, last], after: skipped, name: "Morning") == nil)
    #expect(JamPlaylistDuplicates([last], after: .init(ok: true, skipped: false), name: "Morning") == nil)
    #expect(JamPlaylistDuplicates([last], after: .init(ok: true, skipped: nil), name: "Morning") == nil)
  }
}
