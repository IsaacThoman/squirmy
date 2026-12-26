import SwiftUI

/// Opened by the Library's plus or Add to Playlist anywhere in the guest UI.
/// The server decides which playlists belong to the host and may be edited.
struct JamPlaylistSheet: View {
  let tracks: [TrackSummary]
  let open: (JamPlaylist) -> Void
  @EnvironmentObject private var client: JamClient
  @Environment(\.dismiss) private var dismiss
  @State private var writing = false
  @State private var creating = false
  @State private var name = ""
  @State private var error: String?
  @FocusState private var naming: Bool

  init(picker: JamPlaylistPicker, open: @escaping (JamPlaylist) -> Void) {
    tracks = picker.tracks
    self.open = open
    _creating = State(initialValue: picker.newName != nil)
    _name = State(initialValue: picker.newName ?? "")
  }

  private var newList: Bool { creating || tracks.isEmpty }
  private var clean: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    NavigationStack {
      Group {
        if newList {
          Form {
            Section {
              TextField("Playlist Name", text: $name)
                .focused($naming).onAppear { naming = true }
                .submitLabel(.done).onSubmit(create)
            } footer: {
              Text("Creates a private playlist in \(client.hostLibrary).")
            }
            failure
          }
        } else {
          JamPaged(load: { try await $0.playlists(cursor: $1) }) { lists, footer in
            List {
              Section(client.hostLibrary) {
                Button { creating = true } label: { Label("New Playlist", systemImage: "plus") }
                ForEach(lists.filter(\.editable)) { playlist in
                  Button { add(playlist) } label: {
                    HStack(spacing: 12) {
                      JamLibraryArt(item: .playlist(playlist.summary, playedAt: nil, pinned: false), size: 42)
                      VStack(alignment: .leading, spacing: 2) {
                        Text(playlist.name).foregroundStyle(Color.jamText)
                        Text(plural(playlist.trackCount, "song")).font(.footnote).foregroundStyle(Color.jamMuted)
                      }
                    }
                  }
                }
                footer
              }
              failure
            }
          }
        }
      }
      .disabled(writing || !client.canEditLibrary)
      .navigationTitle(newList ? "New Playlist" : "Add to Playlist")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }.disabled(writing)
        }
        ToolbarItem(placement: .confirmationAction) {
          if writing { ProgressView() }
          else if newList {
            Button("Create", action: create)
              .disabled(!client.canEditLibrary || clean.isEmpty || clean.utf16.count > 120)
          }
        }
      }
    }
    .interactiveDismissDisabled(writing)
  }

  @ViewBuilder private var failure: some View {
    if let error { Text(error).font(.footnote).foregroundStyle(.red) }
  }

  private func create() {
    guard !writing, client.canEditLibrary, !clean.isEmpty, clean.utf16.count <= 120 else { return }
    writing = true
    error = nil
    Task {
      guard let playlist = await client.editLibrary({ try await $0.createPlaylist(name: clean) }) else {
        writing = false
        error = client.notice
        return
      }
      if tracks.isEmpty {
        dismiss()
        open(playlist)
      } else {
        // If the second request fails, let the guest retry the add without
        // creating another playlist with the same name.
        creating = false
        await append(to: playlist)
      }
    }
  }

  private func add(_ playlist: JamPlaylist) {
    guard !writing, client.canEditLibrary, playlist.editable else { return }
    writing = true
    error = nil
    Task { await append(to: playlist) }
  }

  private func append(to playlist: JamPlaylist) async {
    let added: Void? = await client.editLibrary { try await $0.add(tracks, to: playlist.id) }
    if added != nil { dismiss() }
    else { error = client.notice }
    writing = false
  }
}
