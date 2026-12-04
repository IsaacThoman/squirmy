import SwiftUI
import WatchKit

@MainActor
final class WatchAppDelegate: NSObject, WKApplicationDelegate {
    func applicationDidFinishLaunching() {
        WatchConnection.shared.start()
    }

    func handle(_ backgroundTasks: Set<WKRefreshBackgroundTask>) {
        WatchConnection.shared.handle(backgroundTasks)
    }
}

@main
struct SquirmyWatchApp: App {
    @WKApplicationDelegateAdaptor(WatchAppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var connection = WatchConnection.shared

    var body: some Scene {
        WindowGroup {
            WatchHome(connection: connection, player: connection.player)
                .tint(Color(red: 0.80, green: 0.76, blue: 1))
                .task(id: scenePhase) {
                    guard scenePhase == .active else { return }
                    connection.foreground()
                    // Squirmy on the phone may suspend its live connection while another device plays.
                    while !Task.isCancelled {
                        do { try await Task.sleep(for: .seconds(20)) }
                        catch { break }
                        connection.refresh()
                    }
                }
        }
    }
}
