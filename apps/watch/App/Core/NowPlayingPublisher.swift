import Foundation
import UIKit
import WidgetKit

/**
 * Keeps `SharedNowPlaying` (and its cover) up to date for the widgets: on a new song, play or
 * pause, a seek, or another device taking over. Position alone moving does not count, since a
 * widget runs the clock itself. Widgets reload at most every few seconds.
 */
@MainActor
final class NowPlayingPublisher {
  private var last: SharedNowPlaying?
  /// The cover being saved, and the one the shared file holds.
  private var artworkId: String?
  private var savedArtworkId: String?
  private var retry: Task<Void, Never>?
  private var lastReload = Date.distantPast
  private var reload: Task<Void, Never>?

  func update(_ app: AppModel) {
    let snapshot = app.snapshot
    guard let current = snapshot.session.current else { return clear() }
    guard let summary = app.tracks?.peek(current.trackId, current.albumId) else {
      // The summary is on its way (the track store fetches it); ask again shortly.
      retry?.cancel()
      retry = Task { [weak self, weak app] in
        try? await Task.sleep(for: .seconds(1))
        guard !Task.isCancelled, let self, let app else { return }
        _ = app.tracks?.summary(of: current)
        self.update(app)
      }
      return
    }
    let value = SharedNowPlaying(
      title: summary.title, artist: summary.artistCredit, album: summary.album?.title, playing: app.playingNow && !app.snapshot.session.stalled,
      playsHere: app.playsHere, deviceName: app.playsHere ? nil : app.remoteDevice?.name, durationMs: current.durationMs,
      positionMs: app.positionMs(), anchorAt: Date(), color: summary.album?.artwork?.color,
      hasArtwork: savedArtworkId != nil && savedArtworkId == summary.album?.artwork?.id
    )
    guard changed(from: last, to: value) else { return }
    last = value
    SquirmyShared.writeNowPlaying(value)
    scheduleReload()
    let artwork = summary.album?.artwork
    if artwork?.id != artworkId { saveArtwork(artwork, app) }
  }

  func clear() {
    retry?.cancel()
    guard last != nil || artworkId != nil else { return }
    last = nil
    artworkId = nil
    savedArtworkId = nil
    SquirmyShared.writeNowPlaying(nil)
    scheduleReload()
  }

  /// Anything but the clock moving on.
  private func changed(from old: SharedNowPlaying?, to new: SharedNowPlaying) -> Bool {
    guard let old else { return true }
    if old.title != new.title || old.artist != new.artist || old.playing != new.playing || old.playsHere != new.playsHere
      || old.deviceName != new.deviceName || old.durationMs != new.durationMs || old.hasArtwork != new.hasArtwork {
      return true
    }
    // A seek: the position is off by more than the clock explains.
    let expected = old.playing ? old.positionMs + new.anchorAt.timeIntervalSince(old.anchorAt) * 1000 : old.positionMs
    return abs(expected - new.positionMs) > 2000
  }

  private func saveArtwork(_ artwork: Artwork?, _ app: AppModel) {
    artworkId = artwork?.id
    savedArtworkId = nil
    guard let url = SquirmyShared.nowPlayingArtworkURL else { return }
    try? FileManager.default.removeItem(at: url)
    guard let artwork else { return }
    Task { [weak self, weak app] in
      guard let app, let image = await app.artwork(artwork, points: 60), let data = image.jpegData(compressionQuality: 0.8) else { return }
      guard let self, self.artworkId == artwork.id else { return }
      guard (try? data.write(to: url, options: .atomic)) != nil else { return }
      self.savedArtworkId = artwork.id
      if var value = self.last {
        value.hasArtwork = true
        self.last = value
        SquirmyShared.writeNowPlaying(value)
        self.scheduleReload()
      }
    }
  }

  private func scheduleReload() {
    guard reload == nil else { return }
    let wait = max(0, 3 - Date().timeIntervalSince(lastReload))
    reload = Task { [weak self] in
      try? await Task.sleep(for: .seconds(wait))
      guard let self else { return }
      self.reload = nil
      self.lastReload = Date()
      WidgetCenter.shared.reloadAllTimelines()
      // The Smart Stack's suggestion and the play/pause control follow playing and pausing.
      for kind in ["SquirmyNowPlaying", "SquirmyNowPlayingSuggestion"] { WidgetCenter.shared.invalidateRelevance(ofKind: kind) }
      ControlCenter.shared.reloadControls(ofKind: "SquirmyPlayPause")
    }
  }
}
