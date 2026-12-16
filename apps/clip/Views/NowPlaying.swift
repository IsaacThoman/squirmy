import SwiftUI

struct JamNowPlaying: View {
  let live: JamSnapshot
  let browse: (JamPage?) -> Void
  @EnvironmentObject private var client: JamClient
  @State private var showingLyrics = false
  @ScaledMetric(relativeTo: .title3) private var controlsHeight = 312.0

  var body: some View {
    let state = live.state
    let track = client.summary(state.current)
    ZStack {
      JamBackdrop(artwork: track?.album?.artwork, playing: state.playing && !state.stalled)
      if let entry = state.current {
        GeometryReader { proxy in
          let width = min(620, max(180, proxy.size.width - 56))
          let art = max(175, min(width, proxy.size.height - controlsHeight))
          ScrollView {
            VStack(spacing: 16) {
              if showingLyrics {
                JamLyrics(entry: entry, running: state.playing && !state.stalled)
                  .frame(width: width, height: art)
              } else {
                JamCover(artwork: track?.album?.artwork, size: 600, radius: 12)
                  .frame(width: art, height: art)
                  .shadow(color: .black.opacity(0.26), radius: 14, y: 9)
                  .padding(.bottom, 8)
              }
              HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                  Text(track?.title ?? "Loading…").font(.title3.weight(.semibold))
                  Text(track?.artistCredit ?? " ").font(.title3).foregroundStyle(.secondary)
                  if entry.state == .failed {
                    Text("Unavailable").font(.caption)
                  } else if state.stalled || entry.state == .preparing {
                    Text(entry.state == .preparing ? "Preparing song…" : "Buffering…").font(.caption)
                  }
                }
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
                Button { showingLyrics.toggle() } label: {
                  Image(systemName: showingLyrics ? "quote.bubble.fill" : "quote.bubble")
                    .font(.title2).frame(width: 44, height: 44)
                }
                .accessibilityLabel(showingLyrics ? "Hide Lyrics" : "Show Lyrics")
                more(track)
              }
              JamProgress(entry: entry, running: state.playing && !state.stalled)
              transport
              JamVolume(value: live.volume, outputId: live.outputId).disabled(live.deviceName == nil)
              if live.deviceName == nil {
                Text("Ask the host to select a device to hear the music.")
                  .font(.footnote).foregroundStyle(.secondary)
              }
            }
            .frame(width: width)
            .padding(.vertical, 16)
            .frame(maxWidth: .infinity, minHeight: proxy.size.height)
          }
          .scrollBounceBehavior(.basedOnSize)
          .scrollIndicators(.hidden)
        }
      } else {
        RemoteEmpty(title: "Nothing Playing", symbol: "music.note",
                    message: "Pick a song to play on \(live.deviceName ?? "the host’s device").") {
          Button("Search Music") { browse(nil) }.buttonStyle(.borderedProminent)
          if live.canPlayQueue {
            Button("Play Queue") { client.send(.play()) }
          }
        }
      }
    }
    .toolbarBackground(.hidden, for: .navigationBar)
  }

  private var transport: some View {
    let state = live.state
    return HStack(spacing: 0) {
      transportButton("Shuffle", symbol: "shuffle", size: 17, active: state.shuffle) {
        client.send(.setShuffle(!state.shuffle, seed: randomSeed()))
      }
      Spacer()
      transportButton("Previous", symbol: "backward.fill", size: 31) { client.send(.previous()) }
      Spacer()
      transportButton(state.playing ? "Pause" : "Play", symbol: state.playing ? "pause.fill" : "play.fill", size: 43) {
        client.send(state.playing ? .pause : .play())
      }
      Spacer()
      transportButton("Next", symbol: "forward.fill", size: 31) { client.send(.next) }
      Spacer()
      transportButton("Repeat", symbol: state.repeat == .one ? "repeat.1" : "repeat", size: 17, active: state.repeat != .off) {
        client.send(.setRepeat(state.repeat == .off ? .all : state.repeat == .all ? .one : .off))
      }
      .accessibilityValue(state.repeat.rawValue)
    }
    .buttonStyle(.plain)
    .disabled(!client.connected)
  }

  private func transportButton(_ name: String, symbol: String, size: CGFloat, active: Bool? = nil,
                               action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol).font(.system(size: size, weight: .semibold))
        .foregroundStyle(active == true ? Color.black : .white)
        .frame(minWidth: 36, minHeight: 34)
        .background(active == true ? Color.white : .clear, in: RoundedRectangle(cornerRadius: 10))
        .frame(minWidth: 44, minHeight: 50)
        .contentShape(Rectangle())
    }
    .accessibilityLabel(name)
    .accessibilityAddTraits(active == true ? .isSelected : [])
  }

  private func more(_ track: TrackSummary?) -> some View {
    let state = live.state
    return Menu {
      if let album = track?.album {
        Button { browse(.album(album.id)) } label: { Label("Go to Album", systemImage: "square.stack") }
      }
      if let artist = track?.primaryArtist {
        Button { browse(.artist(artist.id)) } label: { Label("Go to Artist", systemImage: "person.crop.circle") }
      }
      if let track, track.playableInJam {
        Button { client.send(.enqueue(tracks: [.init(track: track)], placement: .last)) } label: {
          Label("Add to Queue", systemImage: "text.append")
        }
      }
      Section {
        Toggle(isOn: Binding(get: { state.autoplay }, set: { client.send(.setAutoplay($0)) })) {
          Label("Autoplay", systemImage: "infinity")
        }
        Menu {
          Picker("Playback Speed", selection: Binding(get: { state.rate }, set: { client.send(.setRate($0)) })) {
            ForEach([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2], id: \.self) { rate in
              Text("\(rate.formatted())×").tag(rate)
            }
          }
        } label: {
          Label("Playback Speed · \(state.rate.formatted())×", systemImage: "speedometer")
        }
        Menu {
          let choices = sleepTimerChoices(state.context)
          Picker("Sleep Timer", selection: Binding(
            get: { sleepTimerChoiceId(state.sleepTimer) ?? "off" },
            set: { key in client.send(.setSleepTimer(choices.first { $0.id == key }?.request)) }
          )) {
            Text("Off").tag("off")
            ForEach(choices) { choice in Text(choice.label).tag(choice.id) }
          }
        } label: {
          Label("Sleep Timer", systemImage: state.sleepTimer == nil ? "moon" : "moon.fill")
        }
      }
    } label: {
      Image(systemName: "ellipsis").font(.title2.weight(.medium)).frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .menuOrder(.fixed)
    .accessibilityLabel("Song and Playback Options")
  }
}

private struct JamProgress: View {
  let entry: QueueEntry
  let running: Bool
  @EnvironmentObject private var client: JamClient
  @State private var scrub: Double?
  @State private var target: String?

  var body: some View {
    let duration = Double(entry.durationMs)
    TimelineView(.animation(minimumInterval: 0.25, paused: !running)) { tick in
      let time = scrub ?? client.position(at: tick.date)
      VStack(spacing: 0) {
        Slider(value: Binding(get: { min(time, duration) }, set: { scrub = $0 }), in: 0...max(1, duration)) { editing in
          if editing {
            target = entry.id
          } else {
            if let value = scrub { client.seek(value, ifEntryId: target ?? entry.id) }
            scrub = nil
            target = nil
          }
        }
        .accessibilityLabel("Playback Position")
        .accessibilityValue(formatDuration(time))
        .disabled(duration <= 0 || !client.connected)
        HStack {
          Text(formatDuration(time))
          Spacer()
          if duration > 0 { Text(formatRemaining(positionMs: time, durationMs: duration)) }
        }
        .font(.caption.monospacedDigit().weight(.medium))
        .foregroundStyle(.secondary)
      }
    }
    .onChange(of: entry.id) { _ in scrub = nil }
  }
}

private struct JamVolume: View {
  let value: Double
  let outputId: String?
  @EnvironmentObject private var client: JamClient
  @State private var adjusting: Double?
  @State private var target: String?

  var body: some View {
    HStack(spacing: 10) {
      Image(systemName: "speaker.fill")
      Slider(value: Binding(get: { adjusting ?? value }, set: { adjusting = $0 })) { editing in
        if editing {
          target = outputId
        } else {
          if let volume = adjusting { client.volume(volume, ifOutputId: target ?? outputId) }
          adjusting = nil
          target = nil
        }
      }
      .accessibilityLabel("Device Volume")
      .onChange(of: outputId) { _ in adjusting = nil }
      Image(systemName: "speaker.wave.3.fill")
    }
    .font(.subheadline)
    .foregroundStyle(.secondary)
    .disabled(!client.connected)
  }
}

private struct JamLyrics: View {
  let entry: QueueEntry
  let running: Bool
  @EnvironmentObject private var client: JamClient
  @State private var lyrics: Lyrics?
  @State private var failed = false

  var body: some View {
    Group {
      if let lyrics, lyrics.isSynced {
        TimelineView(.animation(minimumInterval: 0.25, paused: !running)) { tick in
          let current = lyrics.lineIndex(at: client.position(at: tick.date))
          ScrollViewReader { proxy in
            ScrollView {
              LazyVStack(alignment: .leading, spacing: 16) {
                ForEach(lyrics.lines.indices, id: \.self) { index in
                  let line = lyrics.lines[index]
                  Button {
                    client.seek(Double(line.startMs), ifEntryId: entry.id)
                  } label: {
                    VStack(alignment: .leading, spacing: 3) {
                      Text(line.text.isEmpty ? "•••" : line.text).font(.title2.bold())
                      if let translated = line.translation { Text(translated) }
                    }
                    .foregroundStyle(index == current ? .primary : .secondary)
                  }
                  .id(index)
                  .buttonStyle(.plain)
                }
              }
              .frame(maxWidth: .infinity, alignment: .leading)
            }
            .onAppear { if let current { proxy.scrollTo(current, anchor: .center) } }
            .onChange(of: current) { line in
              if let line { withAnimation { proxy.scrollTo(line, anchor: .center) } }
            }
          }
        }
      } else if let plain = lyrics?.plain, !plain.isEmpty {
        ScrollView { Text(plain).font(.title3.weight(.semibold)).frame(maxWidth: .infinity, alignment: .leading) }
      } else if failed || lyrics?.pending == false || (lyrics != nil && lyrics?.pending == nil) {
        Text(lyrics?.instrumental == true ? "Instrumental" : "No Lyrics Available").foregroundStyle(.secondary)
      } else {
        ProgressView()
      }
    }
    .task(id: entry.trackId) {
      failed = false
      lyrics = nil
      do {
        repeat {
          lyrics = try await client.api.lyrics(entry.trackId, wait: lyrics != nil)
        } while !Task.isCancelled && lyrics?.pending == true
      } catch { if !Task.isCancelled { failed = true } }
    }
  }
}
