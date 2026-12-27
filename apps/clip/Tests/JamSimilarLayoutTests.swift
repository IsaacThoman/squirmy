import Foundation
import SquirmyKit
import Testing
@testable import SquirmyRemote

@Suite("Album Similar Songs")
struct JamSimilarLayoutTests {
  private func song(_ id: Int, album: String? = nil) -> TrackSummary {
    TrackSummary(id: String(id), title: "Song \(id)", artistCredit: "Mira Vale",
                 album: album.map { AlbumRef(id: $0, title: $0) })
  }

  @Test("Four rows per column skip the open album before limiting the preview to sixteen")
  func rows() {
    let tracks = (0..<24).map { song($0, album: $0.isMultiple(of: 5) ? "current" : "other") }
    let layout = JamSimilarLayout(tracks: tracks, albumID: "current", width: 402)
    #expect(layout.columns == [[1, 2, 3, 4], [6, 7, 8, 9], [11, 12, 13, 14], [16, 17, 18, 19]])
    let partial = JamSimilarLayout(tracks: Array(tracks.prefix(7)), albumID: "current", width: 402)
    #expect(partial.columns == [[1, 2, 3, 4], [6]])
    #expect(JamSimilarLayout(tracks: [tracks[0]], albumID: "current", width: 402).columns.isEmpty)
    #expect(JamSimilarLayout(tracks: [], albumID: "current", width: 402).columns.isEmpty)
  }

  @Test("The next cover peeks in only when the window cannot fit the remaining columns")
  func widths() {
    func column(_ width: CGFloat, count: Int = 16) -> CGFloat {
      JamSimilarLayout(tracks: (0..<count).map { song($0) }, albumID: "current", width: width).columnWidth
    }
    #expect(column(402, count: 4) == 386)
    #expect(column(402, count: 5) == 356)
    #expect(column(699) == 653)
    #expect(column(700) == 320)
    #expect(column(744) == 342)
    #expect(column(1032) == 486)
    #expect(column(1376) == 434)
    #expect(column(1376, count: 12) == 444)
    #expect(column(1536) == 369)
    #expect(column(0) > 0)
  }

  @Test("the projected landing can cross two columns and reverses at the same interval")
  func momentum() {
    let layout = JamSimilarLayout(tracks: (0..<16).map { song($0) }, albumID: "current", width: 402)
    #expect(layout.snap(396, velocity: 1.4, maximum: 1080) == 740)
    #expect(layout.snap(396, velocity: -0.3, maximum: 1080) == 370)
    #expect(layout.snap(370, velocity: 0.5, maximum: 1080) == 370)
    #expect(layout.snap(184, velocity: 0, maximum: 1080) == 0)
    #expect(layout.snap(186, velocity: 0, maximum: 1080) == 370)
  }

  @Test("a short last page rests flush with the edge and a full-width rail stays put")
  func limits() {
    let layout = JamSimilarLayout(tracks: (0..<16).map { song($0) }, albumID: "current", width: 402)
    #expect(layout.snap(909, velocity: 1, maximum: 1080) == 1080)
    #expect(layout.snap(-23, velocity: -1, maximum: 1080) == 0)
    #expect(layout.snap(54, velocity: 1, maximum: 0) == 0)
  }

  @Test("Play and Continue use the tapped occurrence and keep songs outside the preview")
  func playFromSecondColumn() throws {
    var tracks = (0..<22).map { song($0) }
    tracks[0] = song(0, album: "current")
    tracks[3].availability = .none
    tracks[4] = song(4, album: "current")
    tracks[6] = tracks[1]
    let layout = JamSimilarLayout(tracks: tracks, albumID: "current", width: 402)
    let selected = try #require(layout.columns.dropFirst().first?.first)
    #expect(selected == 6)
    let id = UUID().uuidString
    let seed = JamSimilarSeed.album(id)
    let selection = JamSelection(tracks: tracks, context: seed.context)
    #expect(selection.isOtherList(than: .jamSongs))
    #expect(selection.isOtherList(than: JamSimilarSeed.track(id).context))
    #expect(selection.isOtherList(than: JamSimilarSeed.album(UUID().uuidString).context))
    #expect(!selection.isOtherList(than: seed.context))
    #expect(!JamSimilarSeed.album("invalid").context.isJamList)
    let expected = tracks.enumerated().filter { $0.offset != 3 }.map { $0.element.id }
    if case .playTracks(let songs, let start, _, _, let context, _, _) = selection.playRow(selected) {
      #expect(songs.map(\.trackId) == expected)
      #expect(start == 5 && context == seed.context)
    } else { Issue.record("Expected full mix playback") }
    if case .continueFrom(let songs, let index, _, let context) = selection.playRow(selected, continuing: true) {
      #expect(songs.map(\.trackId) == expected)
      #expect(index == 5 && context == seed.context)
    } else { Issue.record("Expected to continue in the full mix") }
  }
}
