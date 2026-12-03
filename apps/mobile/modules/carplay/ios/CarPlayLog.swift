import os

/// CarPlay's native log, readable from a device's unified log (`log collect`) without a profile.
enum CarPlayLog {
  private static let subsystem = "com.isaacthoman.squirmy.carplay"
  static let runtime = Logger(subsystem: subsystem, category: "runtime")
  static let timers = Logger(subsystem: subsystem, category: "timers")
}
