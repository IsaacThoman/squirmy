import SwiftUI

/// Radio. A working stub until the designed screen replaces it: the mood, decade and deep-cuts stations.
struct RadioView: View {
  @Environment(AppModel.self) private var app

  var body: some View {
    List {
      Section("Moods") {
        ForEach(RadioPreset.moods, id: \.id) { mood in
          Button { Task { await app.startRadio(.preset(.mood(mood.id))) } } label: { NavigationRow(title: mood.title, symbol: "sparkles") }
        }
      }
      Section("Decades") {
        ForEach([1970, 1980, 1990, 2000, 2010, 2020], id: \.self) { decade in
          Button { Task { await app.startRadio(.preset(.decade(decade))) } } label: { NavigationRow(title: "\(decade)s", symbol: "calendar") }
        }
      }
      Button { Task { await app.startRadio(.preset(.deepCuts)) } } label: { NavigationRow(title: "Deep cuts", symbol: "waveform.path.ecg") }
    }
    .navigationTitle("Radio")
  }
}
