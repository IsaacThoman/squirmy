import SwiftUI

/**
 * Radio: stations that start at a tap. A radio from the song playing now, the stations and
 * artist radios Home suggests, then the server's moods, decades and deep cuts as tinted
 * cards. Each card shows a spinner while its station is made; offline, radio waits for a
 * connection and points to the downloads.
 */
struct RadioView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator
  @State private var home = Loader<HomeResponse>()

  var body: some View {
    let suggested = suggestions
    ScrollView {
      LazyVStack(spacing: 8) {
        if app.isOffline {
          EmptyStateView(
            title: "Radio needs a connection", message: "Your downloads still play.", symbol: "wifi.slash",
            action: ("Downloads", "arrow.down.circle", { navigator.open(.downloads) })
          )
        }
        if let playing = playingRadio {
          BrowseHeader(title: "From what’s playing")
          HomeCard(item: playing)
        }
        if !suggested.isEmpty {
          BrowseHeader(title: "Stations for You")
          ForEach(suggested) { HomeCard(item: $0) }
        } else if home.value == nil, home.error == nil, !app.isOffline {
          SkeletonCard()
        }
        BrowseHeader(title: "Moods")
        ForEach(RadioPreset.moods, id: \.id) { mood in
          PresetCard(preset: .mood(mood.id), style: .mood(mood.id))
        }
        BrowseHeader(title: "Decades")
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)], spacing: 6) {
          ForEach(RadioView.decades, id: \.self) { decade in
            DecadeTile(decade: decade)
          }
        }
        BrowseHeader(title: "Discover")
        PresetCard(preset: .deepCuts, style: .deepCuts)
      }
      .padding(.bottom, 6)
    }
    .browseTitle("Radio")
    .task { await home.load(app, .home()) }
  }

  static let decades = [1960, 1970, 1980, 1990, 2000, 2010]

  /// A radio from the song playing now.
  private var playingRadio: HomeItem? {
    guard let current = app.snapshot.session.current, let track = app.summary(of: current) else { return nil }
    return .radio(RadioSummary(seed: "track", id: track.id, title: track.title, subtitle: "Radio from this song", albumId: track.album?.id, artwork: track.album?.artwork))
  }

  /// Home's stations and radios, then radios of the artists it suggests: six at most, each once.
  private var suggestions: [HomeItem] {
    let sections = home.value?.sections ?? []
    var seen = Set<String>()
    var items: [HomeItem] = []
    for section in sections {
      for item in section.cards {
        switch item {
        case .station, .radio: if seen.insert(item.id).inserted { items.append(item) }
        default: continue
        }
      }
    }
    for section in sections {
      for case .artist(let artist) in section.cards where !artist.blocked && items.count < 6 {
        let radio = HomeItem.radio(RadioSummary(seed: "artist", id: artist.id, title: artist.name, subtitle: "Artist radio", albumId: nil, artwork: artist.image))
        if seen.insert(radio.id).inserted { items.append(radio) }
      }
    }
    return Array(items.prefix(6))
  }
}

/// How a preset station is drawn: its glyph and colours.
private enum PresetStyle {
  case mood(String)
  case deepCuts

  var symbol: String {
    switch self {
    case .mood("chill"): "cloud.fill"
    case .mood("focus"): "scope"
    case .mood("energetic"): "bolt.fill"
    case .mood("late_night"): "moon.stars.fill"
    case .mood("upbeat"): "sun.max.fill"
    case .mood: "sparkles"
    case .deepCuts: "waveform.path.ecg"
    }
  }

  var colors: [Color] {
    switch self {
    case .mood("chill"): [Color(red: 0.13, green: 0.42, blue: 0.55), Color(red: 0.24, green: 0.62, blue: 0.66)]
    case .mood("focus"): [Color(red: 0.16, green: 0.2, blue: 0.5), Color(red: 0.33, green: 0.38, blue: 0.78)]
    case .mood("energetic"): [Color(red: 0.62, green: 0.16, blue: 0.12), Color(red: 0.9, green: 0.42, blue: 0.14)]
    case .mood("late_night"): [Color(red: 0.1, green: 0.08, blue: 0.3), Color(red: 0.36, green: 0.2, blue: 0.56)]
    case .mood("upbeat"): [Color(red: 0.7, green: 0.24, blue: 0.42), Color(red: 0.93, green: 0.6, blue: 0.24)]
    case .mood: [Color(red: 0.23, green: 0.18, blue: 0.48), Color(red: 0.56, green: 0.53, blue: 0.88)]
    case .deepCuts: [Color(red: 0.08, green: 0.34, blue: 0.24), Color(red: 0.2, green: 0.56, blue: 0.4)]
    }
  }

  var subtitle: String {
    switch self {
    case .mood: "Mood station"
    case .deepCuts: "Songs you rarely hear"
    }
  }
}

/// A mood or deep-cuts station as a card: its glyph, its name, a play mark; a tap starts it.
private struct PresetCard: View {
  let preset: RadioPreset
  let style: PresetStyle
  @Environment(AppModel.self) private var app
  @State private var starting = false

  var body: some View {
    Button(action: start) {
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .top) {
          Image(systemName: style.symbol)
            .font(.system(size: 21, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 46, height: 46)
            .background(.white.opacity(0.16), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
          Spacer(minLength: 4)
          StartMark(starting: starting, tint: style.colors[1])
        }
        Spacer(minLength: 8)
        Text(preset.title).font(.headline).foregroundStyle(.white).lineLimit(1)
        Text(style.subtitle).font(.footnote).foregroundStyle(.white.opacity(0.72)).lineLimit(1)
      }
      .padding(11)
      .frame(maxWidth: .infinity, minHeight: 108, alignment: .leading)
      .background(StationGradient(colors: style.colors))
      .contentShape(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
      .edgeScaling()
    }
    .buttonStyle(PlainRowStyle())
    .disabled(starting || app.isOffline)
    .opacity(app.isOffline ? 0.5 : 1)
    .accessibilityElement(children: .combine)
    .accessibilityLabel("\(preset.title), \(style.subtitle)")
    .accessibilityHint("Plays the station")
  }

  private func start() {
    starting = true
    Haptics.tap()
    Task {
      await app.startRadio(.preset(preset))
      starting = false
    }
  }
}

/// A decade's station: the years large on a warm gradient, half a card wide.
private struct DecadeTile: View {
  let decade: Int
  @Environment(AppModel.self) private var app
  @State private var starting = false

  var body: some View {
    let colors = Self.colors(decade)
    Button(action: start) {
      ZStack(alignment: .bottomLeading) {
        StationGradient(colors: colors)
        Text(verbatim: "’\(String(decade).suffix(2))s")
          .font(.system(.title2, design: .rounded, weight: .bold))
          .foregroundStyle(.white)
          .minimumScaleFactor(0.6)
          .lineLimit(1)
          .padding(9)
        if starting {
          ProgressView().controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topTrailing).padding(7)
        }
      }
      .frame(height: 64)
      .contentShape(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
    }
    .buttonStyle(PlainRowStyle())
    .disabled(starting || app.isOffline)
    .opacity(app.isOffline ? 0.5 : 1)
    .accessibilityLabel("\(decade)s radio")
    .accessibilityHint("Plays the station")
  }

  private func start() {
    starting = true
    Haptics.tap()
    Task {
      await app.startRadio(.preset(.decade(decade)))
      starting = false
    }
  }

  /// Each decade its own hue, walking round the wheel.
  static func colors(_ decade: Int) -> [Color] {
    let step = Double((decade - 1960) / 10)
    let hue = (0.92 + step * 0.13).truncatingRemainder(dividingBy: 1)
    return [Color(hue: hue, saturation: 0.7, brightness: 0.42), Color(hue: (hue + 0.06).truncatingRemainder(dividingBy: 1), saturation: 0.6, brightness: 0.72)]
  }
}

/// A station card's backdrop: its two colours on a diagonal, lit from the top.
private struct StationGradient: View {
  let colors: [Color]

  var body: some View {
    ZStack {
      LinearGradient(colors: colors, startPoint: .bottomLeading, endPoint: .topTrailing)
      LinearGradient(colors: [.white.opacity(0.12), .clear, .black.opacity(0.2)], startPoint: .top, endPoint: .bottom)
    }
    .clipShape(RoundedRectangle(cornerRadius: Theme.cardRadius, style: .continuous))
  }
}

/// The glass play mark in a station card's corner; a spinner while the station is made.
private struct StartMark: View {
  var starting: Bool
  var tint: Color

  var body: some View {
    ZStack {
      if starting { ProgressView().controlSize(.small) } else { Image(systemName: "play.fill").font(.system(size: 11, weight: .bold)) }
    }
    .frame(width: 26, height: 26)
    .glassEffect(.regular.tint(tint.opacity(0.35)), in: Circle())
    .accessibilityHidden(true)
  }
}
