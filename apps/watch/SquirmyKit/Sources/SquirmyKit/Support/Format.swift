import Foundation

/// Formatting shared with the other apps, ported from client-core's `format.ts`.
///
/// A number and its unit are joined by a no-break space (`nbsp`), so a line never breaks
/// between them ("98 / KB free").

/// U+00A0, which keeps a figure with its unit on one line.
public let nbsp = "\u{00A0}"

/// A track time as `m:ss`. Minutes are not wrapped into hours (`75:00`).
public func formatDuration(_ ms: Double) -> String {
  let seconds: Int
  if ms.isFinite, ms > 0 {
    let raw = (ms / 1000).rounded(.down)
    seconds = raw >= Double(Int.max) ? Int.max : Int(raw)
  } else {
    seconds = 0
  }
  let remainder = seconds % 60
  return "\(seconds / 60):\(remainder < 10 ? "0" : "")\(remainder)"
}

public func formatDuration(_ ms: Int) -> String { formatDuration(Double(ms)) }

/// Time left, `−1:23` with a Unicode minus, rounded up to the second.
public func formatRemaining(positionMs: Double, durationMs: Double) -> String {
  let raw = durationMs - positionMs
  let left = raw.isFinite ? max(0, raw) : 0
  return "−\(formatDuration((left / 1000).rounded(.up) * 1000))"
}

/// A total length for headers: `42 min`, `1 hr 5 min`, `2 hr`.
public func formatTotalDuration(_ ms: Int) -> String {
  let minutes = max(1, Int((Double(ms) / 60_000).rounded()))
  let hours = minutes / 60
  let rest = minutes % 60
  if hours == 0 { return "\(rest)\(nbsp)min" }
  return rest > 0 ? "\(hours)\(nbsp)hr \(rest)\(nbsp)min" : "\(hours)\(nbsp)hr"
}

/// `1 song`, `1,234 songs`.
public func plural(_ count: Int, _ one: String, _ many: String? = nil) -> String {
  let number = count.formatted(.number)
  return "\(number)\(nbsp)\(count == 1 ? one : many ?? "\(one)s")"
}

/// `12 songs · 48 min`.
public func songCountLabel(_ count: Int, durationMs: Int, complete: Bool = true) -> String {
  if !complete { return "\(count)+ songs" }
  return "\(plural(count, "song")) · \(formatTotalDuration(durationMs))"
}

/// A size in 1024s, one decimal under ten: `512 B`, `2.4 KB`, `118 MB`, `1.2 GB`.
public func formatBytes(_ bytes: Int64) -> String {
  let units = ["B", "KB", "MB", "GB", "TB"]
  var value = Double(max(0, bytes))
  var unit = 0
  while value >= 1024 && unit < units.count - 1 {
    value /= 1024
    unit += 1
  }
  let digits = value < 10 && unit > 0 ? 1 : 0
  return "\(String(format: "%.\(digits)f", value))\(nbsp)\(units[unit])"
}

/// A release type as a word: `Album`, `EP`; `other` reads `Release`.
public func albumTypeLabel(_ type: AlbumType) -> String {
  switch type {
  case .album: "Album"
  case .ep: "EP"
  case .single: "Single"
  case .compilation: "Compilation"
  case .live: "Live"
  case .soundtrack: "Soundtrack"
  case .other: "Release"
  }
}

/// `2021 · Album`, or the type alone.
public func releaseSubtitle(year: Int?, type: AlbumType) -> String {
  [year.map(String.init), albumTypeLabel(type)].compactMap { $0 }.joined(separator: " · ")
}

/// A stored release date (`2021`, `2021-11`, `2021-11-22`) as `Nov 22, 2021`, `Nov 2021` or `2021`.
public func formatReleaseDate(_ date: String) -> String? {
  let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
  let parts = date.prefix(10).split(separator: "-", omittingEmptySubsequences: false).map(String.init)
  func asciiDigits(_ text: String) -> Bool { !text.isEmpty && text.allSatisfy { $0.isASCII && $0.isNumber } }
  guard let year = parts.first, year.count == 4, asciiDigits(year) else { return nil }
  guard parts.count > 1, asciiDigits(parts[1]), let month = Int(parts[1]), (1...12).contains(month) else { return year }
  let name = months[month - 1]
  if parts.count > 2, asciiDigits(parts[2]), let day = Int(parts[2]), (1...31).contains(day) { return "\(name) \(day), \(year)" }
  return "\(name) \(year)"
}

/// What a device is called in lists: its name, or what it is when it has none.
public func deviceKindLabel(_ kind: DeviceKind) -> String {
  switch kind {
  case .ios: "iPhone"
  case .ipad: "iPad"
  case .android: "Android"
  case .tv: "TV"
  case .web: "Web"
  case .desktop: "Computer"
  case .speaker: "Speaker"
  case .watch: "Apple Watch"
  case .other: "Speaker"
  }
}

/// The SF Symbol for a device kind, as the iPhone app draws them.
public func deviceKindSymbol(_ kind: DeviceKind) -> String {
  switch kind {
  case .ios: "iphone"
  case .ipad: "ipad"
  case .android: "smartphone"
  case .tv: "appletv"
  case .web: "globe"
  case .desktop: "desktopcomputer"
  case .speaker: "hifispeaker"
  case .watch: "applewatch"
  case .other: "hifispeaker"
  }
}
