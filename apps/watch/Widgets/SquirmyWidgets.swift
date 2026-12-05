import SwiftUI
import WidgetKit

@main
struct SquirmyWidgetBundle: WidgetBundle {
  var body: some Widget { SquirmyLauncherWidget() }
}

struct SquirmyLauncherEntry: TimelineEntry { let date: Date }

struct SquirmyLauncherProvider: TimelineProvider {
  func placeholder(in context: Context) -> SquirmyLauncherEntry { .init(date: .now) }
  func getSnapshot(in context: Context, completion: @escaping @Sendable (SquirmyLauncherEntry) -> Void) { completion(.init(date: .now)) }
  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<SquirmyLauncherEntry>) -> Void) {
    completion(Timeline(entries: [.init(date: .now)], policy: .never))
  }
}

struct SquirmyLauncherWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "SquirmyLauncher", provider: SquirmyLauncherProvider()) { _ in
      Image(systemName: "music.note").containerBackground(.black, for: .widget)
    }
    .configurationDisplayName("Squirmy")
    .description("Open Squirmy.")
    .supportedFamilies([.accessoryCircular, .accessoryCorner, .accessoryInline, .accessoryRectangular])
  }
}
