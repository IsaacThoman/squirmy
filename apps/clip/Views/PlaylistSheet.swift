import SwiftUI

extension View {
  func jamPlaylistPicker(overPlayer: Bool, open: @escaping (JamPlaylist) -> Void) -> some View {
    modifier(JamPlaylistPresenter(overPlayer: overPlayer, open: open))
  }
}

/// The plus in Library goes straight to the native name alert. When reached
/// from the picker, wait for the sheet to close before presenting that alert.
private struct JamPlaylistPresenter: ViewModifier {
  let overPlayer: Bool
  let open: (JamPlaylist) -> Void
  @EnvironmentObject private var client: JamClient
  @State private var sheet: JamPlaylistPicker?
  @State private var naming: JamPlaylistPicker?
  @State private var name = ""
  @State private var asking = false
  @State private var saving = false
  @State private var created: JamPlaylist?
  @State private var failed = false

  func body(content: Content) -> some View {
    content
      .tint(.jamAccent)
      .onChange(of: client.playlistPicker?.id) {
        guard let picker = client.playlistPicker else { return }
        client.playlistPicker = nil
        guard client.canEditLibrary, !saving else { return }
        if picker.tracks.isEmpty || picker.newName != nil {
          prepare(picker)
          if picker.snapshot { saving = true } else { asking = true }
        } else {
          sheet = picker
        }
      }
      .sheet(item: $sheet, onDismiss: {
        if naming != nil && client.canEditLibrary { asking = true }
      }) { picker in
        JamPlaylistSheet(picker: picker) {
          prepare(picker)
          sheet = nil
        }
        .presentationDetents([.fraction(0.5), .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Color(uiColor: .systemGroupedBackground))
        .jamSystemSheet()
        .tint(.primary)
      }
      .alert("New Playlist", isPresented: $asking) {
        TextField("", text: $name)
        Button("Cancel", role: .cancel, action: reset)
        Button("Create") {
          name = JamPlaylistPicker.name(name)
          guard !name.isEmpty, client.canEditLibrary else { return reset() }
          UISelectionFeedbackGenerator().selectionChanged()
          saving = true
        }
        .keyboardShortcut(.defaultAction)
      }
      .alert(created.map { "Made “\($0.name)”" } ?? "Couldn’t Create the Playlist", isPresented: $failed) {
        Button("Cancel", role: .cancel, action: reset)
        Button("Try Again") {
          if created == nil && naming?.snapshot != true { asking = true } else { saving = true }
        }
        .keyboardShortcut(.defaultAction)
      } message: {
        if created == nil { Text("Check your connection and try again.") }
        else { Text("Couldn’t add \(naming?.tracks.count == 1 ? "the song" : "the songs") to it. Try again.") }
      }
      // Use the window accent for the default button and cursor. An explicit
      // SwiftUI tint also recolors the labels inside the system alert.
      .tint(nil as Color?)
      // Release the player's status bar override as the picker starts closing.
      // UIKit chooses the alert and keyboard appearance before onDismiss.
      .preferredColorScheme(overPlayer && naming == nil ? .dark : nil)
      .task(id: saving) {
        if saving, let naming { await create(naming) }
      }
      .onChange(of: client.canEditLibrary) {
        if !client.canEditLibrary {
          sheet = nil
          reset()
        }
      }
  }

  private func prepare(_ picker: JamPlaylistPicker) {
    naming = picker
    name = picker.suggestedName
    created = nil
  }

  private func reset() {
    naming = nil
    name = ""
    asking = false
    saving = false
    created = nil
    failed = false
  }

  // The alert owns the retry, including an already-created playlist. Do
  // not leave a second, generic error over the page behind the alert.
  private func creationFailed(_: Error) {
    failed = true
    saving = false
  }

  private func create(_ picker: JamPlaylistPicker) async {
    // Retrying an unsuccessful add reuses the playlist we already created.
    if created == nil {
      let playlist = await client.editLibrary(onFailure: creationFailed) { try await $0.createPlaylist(name: name) }
      guard client.canEditLibrary, !Task.isCancelled else { return }
      created = playlist
    }
    guard let playlist = created else { return }
    if picker.tracks.isEmpty {
      open(playlist)
    } else {
      let added = await client.editLibrary(onFailure: creationFailed) {
        try await $0.add(picker.tracks, to: playlist.id, skipDuplicates: true)
      }
      guard client.canEditLibrary, !Task.isCancelled, added != nil else { return }
      if picker.snapshot { client.savedPlaylist(playlist) }
    }
    reset()
  }
}

private struct JamPlaylistSheet: View {
  let picker: JamPlaylistPicker
  let create: () -> Void
  @EnvironmentObject private var client: JamClient
  @Environment(\.dismiss) private var dismiss
  @Environment(\.colorScheme) private var scheme
  @Environment(\.dynamicTypeSize) private var type
  @State private var query = ""
  @State private var chosen: [(id: String, name: String)] = []
  @State private var step: Step?
  @State private var duplicates: JamPlaylistDuplicates?
  @State private var asking = false
  @State private var addedAny = false
  @State private var error: String?

  /// A duplicate question suspends this step. Its buttons resume the same
  /// playlist or advance to the next. Closing the sheet cancels the task.
  private enum Step: Equatable {
    case check(String), append(String, anyway: Bool)
  }

  var body: some View {
    NavigationStack {
      JamPaged(load: { try await $0.playlists(cursor: $1) }) { lists, footer in
        form(lists.filter(\.editable), footer: footer)
      }
      .navigationTitle("Add to Playlist")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .close) { dismiss() }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button {
            guard let id = chosen.first?.id, client.canEditLibrary, step == nil else { return }
            UISelectionFeedbackGenerator().selectionChanged()
            addedAny = false
            error = nil
            step = .check(id)
          } label: {
            Image(systemName: "checkmark")
              .font(.system(size: 24))
              .foregroundStyle(chosen.isEmpty || step != nil ? Color.jamMuted : .white)
          }
          .accessibilityLabel(chosen.count > 1 ? "Add to \(chosen.count) Playlists" : "Add")
          .buttonStyle(.glassProminent)
          .tint(scheme == .dark ? Color(RGB(106, 80, 196)) : .jamAccent)
          .disabled(chosen.isEmpty || step != nil || !client.canEditLibrary)
        }
      }
    }
    .alert(duplicates?.title ?? "", isPresented: $asking, presenting: duplicates) { prompt in
      Button("Don’t Add", role: .cancel) { advance(added: false) }
      if !prompt.remaining.isEmpty { Button("Skip") { append(anyway: false) } }
      Button("Add Anyway") { append(anyway: true) }
    } message: { Text($0.message) }
    .task(id: step) {
      guard let step, client.canEditLibrary else { return }
      switch step {
      case .check(let id): await check(id)
      case .append(let id, let anyway): await send(id, anyway: anyway)
      }
    }
  }

  private func form(_ owned: [JamPlaylist], footer: JamPageFooter) -> some View {
    let many = owned.count > 8 || footer.more
    let filter = JamLibraryQuery(many ? query : "")
    let matches = owned.filter { filter.matches($0.name) }
    return Form {
      if let album = picker.album {
        Section {
          HStack(spacing: 12) {
            JamLibraryArt(item: .album(album, playedAt: nil, pinned: false), size: 48)
            VStack(alignment: .leading, spacing: 2) {
              Text(album.title).font(.headline).lineLimit(type.isAccessibilitySize ? nil : 2)
              Text("\(album.artistCredit) · \(plural(picker.tracks.count, "song"))")
                .font(.subheadline).foregroundStyle(Color.jamMuted).lineLimit(type.isAccessibilitySize ? nil : 2)
            }
            Spacer(minLength: 0)
          }
          .accessibilityElement(children: .combine)
        }
      }
      if let error {
        Section { Text(error).font(.footnote).foregroundStyle(.red).listRowBackground(Color.clear) }
      }
      if many {
        Section {
          TextField("Find a playlist", text: $query)
            .accessibilityLabel("Find a playlist")
            .submitLabel(.done)
        }
      }
      Section {
        Button {
          guard step == nil else { return }
          UISelectionFeedbackGenerator().selectionChanged()
          create()
        } label: {
          HStack(spacing: 14) {
            Image(systemName: "plus").font(.system(size: 19)).frame(width: 26).foregroundStyle(Color.jamMuted)
            Text("New Playlist").foregroundStyle(Color.jamText)
            Spacer(minLength: 8)
          }
          .frame(minHeight: 30)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
      if !matches.isEmpty || !footer.complete {
        Section {
          ForEach(matches) { playlist in row(playlist) }
          if !footer.complete {
            footer.task(id: footer.loadMore != nil) { footer.loadMore?() }
          }
        }
      } else if many {
        Section { Text("No matching playlists.").foregroundStyle(Color.jamMuted) }
      }
    }
    .listSectionSpacing(.compact)
    .scrollDismissesKeyboard(.interactively)
    .disabled(!client.canEditLibrary)
    .onChange(of: owned.map(\.id)) { _, ids in
      if footer.complete, step == nil { chosen.removeAll { !ids.contains($0.id) } }
    }
  }

  private func row(_ playlist: JamPlaylist) -> some View {
    let selected = chosen.contains { $0.id == playlist.id }
    return Button {
      guard step == nil else { return }
      UISelectionFeedbackGenerator().selectionChanged()
      if selected { chosen.removeAll { $0.id == playlist.id } }
      else { chosen.append((playlist.id, playlist.name)) }
    } label: {
      HStack(spacing: 12) {
        JamLibraryArt(item: .playlist(playlist.summary, playedAt: nil, pinned: false), size: 40)
        VStack(alignment: .leading, spacing: 2) {
          Text(playlist.name).foregroundStyle(Color.jamText).lineLimit(type.isAccessibilitySize ? nil : 1)
          Text(plural(playlist.trackCount, "song")).font(.subheadline).foregroundStyle(Color.jamMuted)
        }
        Spacer(minLength: 8)
        if step != nil, chosen.first?.id == playlist.id {
          ProgressView()
        } else if selected {
          Image(systemName: "checkmark").font(.system(size: 16)).foregroundStyle(Color.jamAccent)
        }
      }
      .frame(minHeight: 30)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(playlist.name), \(plural(playlist.trackCount, "song"))")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func check(_ id: String) async {
    do {
      let playlist = try await client.api.playlist(id)
      guard !Task.isCancelled, client.canEditLibrary else { return }
      guard playlist.editable else { return fail() }
      duplicates = JamPlaylistDuplicates(picker.tracks, in: playlist)
      if duplicates != nil { asking = true } else { append(anyway: false) }
    } catch {
      if !Task.isCancelled { fail() }
    }
  }

  private func append(anyway: Bool) {
    if let id = chosen.first?.id { step = .append(id, anyway: anyway) }
  }

  private func send(_ id: String, anyway: Bool) async {
    let tracks = duplicates.map { anyway ? $0.requested : $0.remaining } ?? picker.tracks
    let result = await client.editLibrary(onFailure: { _ in fail() }) {
      try await $0.add(tracks, to: id, skipDuplicates: !anyway)
    }
    guard !Task.isCancelled, client.canEditLibrary, let result else { return }
    if !anyway, let name = chosen.first?.name, let prompt = JamPlaylistDuplicates(tracks, after: result, name: name) {
      duplicates = prompt
      asking = true
      return
    }
    advance(added: true)
  }

  private func fail() {
    error = chosen.first.map { "Couldn’t add to “\($0.name)”. Try again." } ?? "Couldn’t add to the playlist. Try again."
    UIAccessibility.post(notification: .announcement, argument: error)
    step = nil
  }

  private func advance(added: Bool) {
    addedAny = addedAny || added
    duplicates = nil
    if !chosen.isEmpty { chosen.removeFirst() }
    step = chosen.first.map { .check($0.id) }
    if step == nil && addedAny { dismiss() }
  }
}
