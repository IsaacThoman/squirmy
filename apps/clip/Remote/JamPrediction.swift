import CryptoKit
import Foundation
#if SWIFT_PACKAGE
import SquirmyKit
#endif

/// A command this guest sent that the host's snapshot does not include yet.
struct JamPending: Sendable {
  var command: JamCommand
  /// Server time of the tap. Replaying the command later must not restart its clock.
  var now: Double
  /// The edit this one only makes sense after. Refused, it takes this one with it.
  var needs: String?
  /// It is on its way, so a later slider value can no longer replace this one.
  var sent = false
  /// The first version to include it, once the server has answered.
  var version: Int?

  var id: String { command.commandId }
}

/// What the host's session becomes once this guest's own taps reach it. The phone app does the
/// same in SessionClient: both run the server's reducer over the last state it sent, so a tap
/// shows at once and the snapshot that confirms it changes nothing on screen.
///
/// A guest does not know everything the host's session holds. A command whose result depends on
/// what is withheld waits for the server instead of showing a guess.
struct JamPrediction {
  private(set) var live: JamSnapshot
  /// False from a command that waits for the server: what plays next is not known until then.
  private(set) var certain = true
  private let participant: String?

  init(_ confirmed: JamSnapshot, pending: some Sequence<JamPending>, participant: String?) {
    live = confirmed
    self.participant = participant
    for command in pending { apply(command) }
  }

  /// The server scopes command ids to the participant. An entry's id starts with that of the
  /// command that made it, so these are the ids the queue will really have.
  static func scoped(_ id: String, participant: String) -> String {
    SHA256.hash(data: Data("\(participant):\(id)".utf8)).map { byte in
      let hex = String(byte, radix: 16)
      return byte < 16 ? "0" + hex : hex
    }.joined()
  }

  private mutating func apply(_ pending: JamPending) {
    guard pending.command.stillApplies(to: live) else { return }
    switch pending.command.command {
    case .volume(let value):
      if live.deviceName != nil { live.volume = value }
    case .session(let command):
      guard let predicted = expected(command, now: pending.now) else { return }
      let id = participant.map { Self.scoped(pending.id, participant: $0) } ?? pending.id
      let next = reduceSession(Session(state: live.state, queue: live.queue ?? SessionQueue()),
                               SessionInput(predicted, now: pending.now, commandId: id))
      if live.state.current?.id != next.state.current?.id { live.streamFormat = nil }
      live.state = next.state
      live.queue = next.queue
      switch live.state.context?.type {
      case nil, .album, .artist: break
      case .playlist, .mix, .liked:
        if live.allowLibraryEdits == nil { live.state.context = nil }
      case .other where live.state.context?.isJamList == true: break
      default: live.state.context = nil // Others are the host's own. See the server's snapshot.
      }
    }
  }

  /// The command to reduce, or nil when only the server knows what it does.
  private mutating func expected(_ command: SessionCommand, now: Double) -> SessionCommand? {
    let queue = live.queue ?? SessionQueue()
    func attributed(_ seeds: [QueueSeed]) -> [QueueSeed] {
      seeds.map { seed in
        var seed = seed
        seed.addedBy = participant
        return seed
      }
    }
    switch command {
    case .play, .next, .previous, .playTracks, .playQueueEntry:
      if live.deviceName == nil { return nil } // Refused without a player.
    default: break
    }
    switch command {
    case .undo:
      certain = false
      return nil
    case .setShuffle(let value, _):
      // The order depends on songs heard before the session.
      if live.state.shuffle != value { certain = false }
      live.state.shuffle = value
      return nil
    case .play:
      guard certain else { return nil }
      // Without a playable current entry, Play advances like Next and may wrap into private history.
      if live.state.current?.isPlayable != true,
         live.state.repeat == .all && !(queue.manual + queue.queue).contains(where: \.isPlayable) {
        certain = false
        return nil
      }
      return command
    case .next:
      guard certain else { return nil }
      // The cycle that comes round again may start with songs heard before the session.
      if live.state.repeat == .all && !(queue.manual + queue.queue).contains(where: \.isPlayable) {
        certain = false
        return nil
      }
      return command
    case .previous, .playQueueEntry, .moveInQueue, .removeFromQueue, .clearQueue:
      return certain ? command : nil
    case .playTracks(let tracks, let startIndex, let shuffle, let seed, let context, let startedFrom, let playHere):
      certain = true
      return .playTracks(tracks: attributed(tracks), startIndex: startIndex, shuffle: shuffle, seed: seed,
                         context: context, startedFrom: startedFrom, playHere: playHere)
    case .continueFrom(let tracks, let index, let seed, let context):
      if let current = live.state.current, tracks.indices.contains(index), tracks[index].trackId == current.trackId {
        certain = true
      }
      return .continueFrom(tracks: attributed(tracks), index: index, seed: seed, context: context)
    case .enqueue(let tracks, let placement):
      return .enqueue(tracks: attributed(tracks), placement: placement)
    default:
      return command
    }
  }
}
