import SwiftUI

/**
 * Where it plays. A working stub until the designed page replaces it: this watch and every
 * Squirmy Connect device; picking one moves playback there. Shown in the sheet over Now
 * Playing (`navigator.openPlayer(.devices)`).
 */
struct DevicesView: View {
  @Environment(AppModel.self) private var app
  @Environment(Navigator.self) private var navigator

  var body: some View {
    let snapshot = app.snapshot
    let active = snapshot.session.activeDeviceId
    List {
      ForEach(devices(snapshot.devices)) { device in
        Button {
          app.transfer(to: device.id)
          navigator.dismissSheet()
        } label: {
          HStack(spacing: 8) {
            Image(systemName: deviceKindSymbol(device.kind)).frame(width: 22)
            Text(device.id == app.deviceId ? "This Watch" : device.name).lineLimit(2)
            Spacer(minLength: 0)
            if device.id == active { Image(systemName: "checkmark").foregroundStyle(Theme.accent) }
          }
        }
        .accessibilityIdentifier("device-\(device.id == app.deviceId ? "This Watch" : device.name)")
      }
      if app.phone.isReachable && !snapshot.devices.contains(where: { $0.kind == .ios }) {
        Button { Task { await app.playOnPhone() } } label: { NavigationRow(title: "iPhone", symbol: "iphone") }
      }
    }
  }

  /// This watch first, then the others that can play.
  private func devices(_ list: [DeviceInfo]) -> [DeviceInfo] {
    var result = list.filter { $0.canPlay }
    if !result.contains(where: { $0.id == app.deviceId }) {
      result.insert(DeviceInfo(id: app.deviceId, name: "This Watch", kind: .watch, canPlay: true), at: 0)
    }
    return result.sorted { ($0.id == app.deviceId ? 0 : 1) < ($1.id == app.deviceId ? 0 : 1) }
  }
}
