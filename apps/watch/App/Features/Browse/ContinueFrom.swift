import SwiftUI

/**
 * "Continue from here": the song playing, seen in another list than the one playing from (an
 * album opened after starting a song from Liked Songs), can make this list what plays after
 * it, without stopping it. The iPhone and the web do the same (client-core's `isOtherContext`).
 * A list's rows pass the list they are in; a row of the song playing in the same list pauses or
 * resumes it when tapped, and in another list starts that list from it.
 */
struct ContinueList: Hashable {
  let tracks: [TrackSummary]
  let index: Int
  let context: PlaybackContext

  // The songs themselves are not compared: a menu is told apart from another by where it was opened.
  static func == (lhs: ContinueList, rhs: ContinueList) -> Bool {
    lhs.index == rhs.index && lhs.context == rhs.context && lhs.tracks.count == rhs.tracks.count
  }

  func hash(into hasher: inout Hasher) {
    hasher.combine(index)
    hasher.combine(context)
    hasher.combine(tracks.count)
  }
}

extension AppModel {
  /// Whether the song playing is `track`, seen in `list`: another list than the one playing.
  func isPlayingElsewhere(_ track: TrackSummary, in list: PlaybackContext?) -> Bool {
    snapshot.session.current?.trackId == track.id && PlaybackContext.isOther(list, than: snapshot.session.context)
  }

  /// Makes `list` what plays after the song playing (`list.tracks[list.index]`), which goes on as it is.
  func continueFrom(_ list: ContinueList) {
    guard list.tracks.indices.contains(list.index), list.tracks[list.index].id == snapshot.session.current?.trackId else { return }
    // The song playing stays whatever the list's others are; gray ones are left out.
    var seeds: [QueueSeed] = []
    var start = 0
    for (offset, track) in list.tracks.enumerated() where offset == list.index || canPlay(track) {
      if offset == list.index { start = seeds.count }
      seeds.append(QueueSeed(track: track))
    }
    if seeds.count > commandTrackLimit {
      // A list longer than one command takes: the window that holds the song.
      let first = min(max(0, start - commandTrackLimit / 2), seeds.count - commandTrackLimit)
      seeds = Array(seeds[first..<(first + commandTrackLimit)])
      start -= first
    }
    guard session?.dispatch(.continueFrom(tracks: seeds, index: start, seed: randomSeed(), context: list.context)) != nil else {
      Haptics.failure()
      return
    }
    Haptics.success()
    // One line on the toast: where the list's name has no room, "Continuing here" (VoiceOver hears the name).
    let message = list.context.title.map { "Continuing from \($0)" } ?? "Continuing from here"
    notice = Notice(message, kind: .success, symbol: "arrow.turn.down.right", short: "Continuing here", spoken: message)
  }

  /**
   * A song's row was tapped in `tracks`, a list with `context`: the song playing in that same
   * list pauses or resumes (as the iPhone and the web do), anything else plays the list from it.
   */
  @discardableResult
  func tapSong(_ tracks: [TrackSummary], at index: Int, context: PlaybackContext?) -> Bool {
    guard tracks.indices.contains(index) else { return false }
    if let current = snapshot.session.current, current.trackId == tracks[index].id, current.state != .failed,
       !PlaybackContext.isOther(context, than: snapshot.session.context) {
      togglePlay()
      return true
    }
    return play(tracks, from: index, context: context)
  }
}

extension MenuSubject {
  /// A song of a list: its menu leaves out the page it is on, and offers Continue from here when it is the song playing from another list.
  static func track(_ track: TrackSummary, in tracks: [TrackSummary], at index: Int, context: PlaybackContext?, shownOn: ShownOn = ShownOn()) -> MenuSubject {
    var shown = shownOn
    if let context { shown.continueList = ContinueList(tracks: tracks, index: index, context: context) }
    return .track(track, shownOn: shown)
  }
}
