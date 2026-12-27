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

  @Test("Find matches every word across the row, including album and accented artist names")
  func find() {
    #expect(JamLibraryQuery("   \n ").empty)
    #expect(!JamLibraryQuery("  🎵 ").ranked)
    #expect(JamLibraryQuery("🎵🎵").ranked)
    let query = JamLibraryQuery("  MARE   roAd  ")
    #expect(query.songs([track]) == [track])
    let collection = LibraryItem.album(album, playedAt: nil, pinned: false)
    #expect(query.collections([collection]) == [collection])
    #expect(!query.matches("Open Road"))
    #expect(JamLibraryQuery("songs liked").collections([.liked(playedAt: nil, pinned: false)]).count == 1)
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
}
