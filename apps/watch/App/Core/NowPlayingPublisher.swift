import Foundation
import UIKit
import WidgetKit

/// Publishes the song and its cover to the Now Playing widget. The widget advances its own clock.
@MainActor
final class NowPlayingPublisher {
  private static let widgetKind = "SquirmyNowPlaying"
  private let files = DispatchQueue(label: "Squirmy.WidgetFiles", qos: .utility)
  private var last: SharedNowPlaying?
  private var entryId: String?
  private var requestedSummary: TrackRef?
  private var summaryRetry: Task<Void, Never>?
  private var artworkId: String?
  private var savedArtworkId: String?
  private var artworkGeneration = 0
  private var artworkTask: Task<Void, Never>?
  private var lastReload: ContinuousClock.Instant?
  private var reload: Task<Void, Never>?
  private var controlsChanged = false
  private var hasPublished = false
  private var pendingWrites = 0
  private var flushWaiters: [CheckedContinuation<Void, Never>] = []

  func update(_ app: AppModel) {
    let snapshot = app.snapshot
    guard let current = snapshot.session.current, let tracks = app.tracks else { return clear() }
    let ref = TrackRef(trackId: current.trackId, albumId: current.albumId)
    guard let summary = tracks.peek(ref.trackId, ref.albumId) else {
      if entryId != current.id { clear() }
      entryId = current.id
      if app.connection != .online {
        cancelSummaryRetry()
      } else if requestedSummary != ref {
        cancelSummaryRetry()
        requestedSummary = ref
        _ = tracks.summary(of: current)
        summaryRetry = Task { [weak app] in
          for delay in [3, 8, 20] {
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard !Task.isCancelled, let app, app.tracks === tracks, app.currentEntryId == current.id,
                  app.connection == .online, tracks.peek(ref.trackId, ref.albumId) == nil,
                  !tracks.isConfirmedMissing(ref.trackId, ref.albumId) else { return }
            // A failed batch has a transport backoff. Retry only an unresolved summary.
            tracks.refresh(ref.trackId, ref.albumId)
          }
        }
      }
      return
    }

    cancelSummaryRetry()
    let artwork = summary.album?.artwork
    let value = SharedNowPlaying(
      title: summary.title, artist: summary.artistCredit, album: summary.album?.title, playing: app.playingNow && !snapshot.session.stalled,
      playsHere: app.playsHere, deviceName: app.playsHere ? nil : app.remoteDevice?.name, durationMs: current.durationMs,
      positionMs: app.positionMs(), anchorAt: Date(), color: artwork?.color,
      hasArtwork: savedArtworkId != nil && savedArtworkId == artwork?.id, rate: snapshot.session.rate
    )
    if entryId != current.id || changed(from: last, to: value) {
      entryId = current.id
      publish(value)
    }
    if artwork?.id != artworkId { saveArtwork(artwork, app) }
  }

  private func cancelSummaryRetry() {
    summaryRetry?.cancel()
    summaryRetry = nil
    requestedSummary = nil
  }

  func clear() {
    cancelSummaryRetry()
    entryId = nil
    guard !hasPublished || last != nil || artworkId != nil else { return }
    artworkTask?.cancel()
    artworkTask = nil
    artworkGeneration += 1
    artworkId = nil
    savedArtworkId = nil
    publish(nil)
  }

  private func changed(from old: SharedNowPlaying?, to new: SharedNowPlaying) -> Bool {
    guard let old else { return true }
    if old.title != new.title || old.artist != new.artist || old.album != new.album || old.color != new.color
      || old.playing != new.playing || old.playsHere != new.playsHere || old.rate != new.rate
      || old.deviceName != new.deviceName || old.durationMs != new.durationMs || old.hasArtwork != new.hasArtwork {
      return true
    }
    let elapsed = new.anchorAt.timeIntervalSince(old.anchorAt) * 1000 * old.rate
    let expected = old.positionMs + (old.playing ? elapsed : 0)
    return abs(expected - new.positionMs) > 2000
  }

  /// Drains any pending file writes and reloads widgets and Control Center immediately.
  func flush() async {
    if pendingWrites > 0 {
      await withCheckedContinuation { continuation in
        flushWaiters.append(continuation)
      }
    }
    reload?.cancel()
    reload = nil
    performReload()
  }

  private func publish(_ value: SharedNowPlaying?) {
    let first = !hasPublished
    let previous = last
    last = value
    hasPublished = true
    pendingWrites += 1
    files.async { [weak self] in
      let old = first ? SquirmyShared.readNowPlaying() : previous
      let now = Date()
      let controlChange = old?.displayState(at: now).isPlaying != value?.displayState(at: now).isPlaying
        || old?.playsHere != value?.playsHere
      SquirmyShared.writeNowPlaying(value)
      Task { @MainActor in
        guard let self else { return }
        self.pendingWrites -= 1
        if self.pendingWrites == 0, !self.flushWaiters.isEmpty {
          let waiters = self.flushWaiters
          self.flushWaiters = []
          for waiter in waiters { waiter.resume() }
        }
        self.scheduleReload(controls: controlChange)
      }
    }
  }

  private func saveArtwork(_ artwork: Artwork?, _ app: AppModel) {
    artworkTask?.cancel()
    artworkGeneration += 1
    let generation = artworkGeneration
    artworkId = artwork?.id
    savedArtworkId = nil
    guard let artwork, let url = SquirmyShared.nowPlayingArtworkURL else { return }
    artworkTask = Task { [weak self] in
      guard let image = await app.artwork(artwork, points: 60), let self, self.artworkGeneration == generation else { return }
      // All file operations enter the same serial queue from the main actor in publication
      // order. A slow encode can never replace a newer cover or recreate a cleared one.
      let written = await withCheckedContinuation { continuation in
        self.files.async {
          guard let data = image.jpegData(compressionQuality: 0.8) else { return continuation.resume(returning: false) }
          continuation.resume(returning: (try? data.write(to: url, options: .atomic)) != nil)
        }
      }
      guard written, self.artworkGeneration == generation, var value = self.last else { return }
      self.savedArtworkId = artwork.id
      value.hasArtwork = true
      self.publish(value)
    }
  }

  private func scheduleReload(controls: Bool) {
    if controls { controlsChanged = true }
    guard reload == nil else { return }
    let wait: Duration
    if let lastReload {
      let elapsed = ContinuousClock.now - lastReload
      wait = elapsed < .seconds(3) ? .seconds(3) - elapsed : .zero
    } else {
      wait = .zero
    }
    reload = Task { [weak self] in
      if wait > .zero {
        do { try await Task.sleep(for: wait) } catch { return }
      }
      guard !Task.isCancelled, let self else { return }
      self.reload = nil
      self.performReload()
    }
  }

  private func performReload() {
    lastReload = ContinuousClock.now
    WidgetCenter.shared.reloadTimelines(ofKind: Self.widgetKind)
    WidgetCenter.shared.invalidateRelevance(ofKind: Self.widgetKind)
    if controlsChanged {
      controlsChanged = false
      ControlCenter.shared.reloadControls(ofKind: "SquirmyPlayPause")
    }
  }
}
