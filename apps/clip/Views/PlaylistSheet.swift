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
  @State private var failureMessage = ""

  private var libraryEditable: Bool {
    JamPlaylistFeedback.shouldKeepOpen(ended: client.ended != nil, allowLibraryEdits: client.live?.allowLibraryEdits)
  }

  func body(content: Content) -> some View {
    content
      .tint(.jamAccent)
      .onChange(of: client.playlistPicker?.id) {
        guard let picker = client.playlistPicker else { return }
        client.playlistPicker = nil
        guard libraryEditable else { return }
        if saving {
          client.notice = "Still saving the new playlist. Try again in a moment."
          return
        }
        guard client.canEditLibrary else {
          client.notice = "Reconnecting to the host. Try again in a moment."
          return
        }
        if picker.tracks.isEmpty || picker.newName != nil {
          prepare(picker)
          if picker.snapshot { saving = true } else { asking = true }
        } else {
          sheet = picker
        }
      }
      .sheet(item: $sheet, onDismiss: {
        if naming != nil && libraryEditable { asking = true }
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
        TextField("Playlist Name", text: $name)
        Button("Cancel", role: .cancel, action: reset)
        Button("Create") {
          name = JamPlaylistPicker.name(name)
          guard !name.isEmpty, client.canEditLibrary else { return }
          UISelectionFeedbackGenerator().selectionChanged()
          saving = true
        }
        .keyboardShortcut(.defaultAction)
        .disabled(JamPlaylistPicker.name(name).isEmpty || !client.canEditLibrary)
      } message: {
        if client.disconnected { Text("Reconnecting…") }
      }
      .alert(created.map { "Made “\($0.name)”" } ?? "Couldn’t Create the Playlist", isPresented: $failed) {
        Button("Cancel", role: .cancel, action: reset)
        Button("Try Again") {
          if created == nil && naming?.snapshot != true { asking = true } else { saving = true }
        }
        .keyboardShortcut(.defaultAction)
        .disabled(!client.canEditLibrary)
      } message: {
        Text(failureMessage)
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
      .onChange(of: libraryEditable) {
        if !libraryEditable {
          sheet = nil
          reset()
        }
      }
  }

  private func prepare(_ picker: JamPlaylistPicker) {
    naming = picker
    name = picker.suggestedName
    created = nil
    failureMessage = ""
  }

  private func reset() {
    naming = nil
    name = ""
    asking = false
    saving = false
    created = nil
    failed = false
    failureMessage = ""
  }

  // The alert owns the retry, including an already-created playlist. Do
  // not leave a second, generic error over the page behind the alert.
  private func creationFailed(_ error: Error?) {
    if created == nil {
      failureMessage = JamPlaylistFeedback.createFailure(error)
    } else {
      failureMessage = JamPlaylistFeedback.addFailure(error, trackCount: naming?.tracks.count)
    }
    failed = true
    saving = false
  }

  private func create(_ picker: JamPlaylistPicker) async {
    // Retrying an unsuccessful add reuses the playlist we already created.
    if created == nil {
      let playlist = await client.editLibrary(onFailure: creationFailed) { try await $0.createPlaylist(name: name) }
      guard !Task.isCancelled else { return }
      guard libraryEditable else { return reset() }
      guard let playlist else {
        if !failed { creationFailed(nil) }
        return
      }
      created = playlist
    }
    guard let playlist = created else { return }
    if picker.tracks.isEmpty {
      open(playlist)
    } else {
      let added = await client.editLibrary(onFailure: creationFailed) {
        try await $0.add(picker.tracks, to: playlist.id, skipDuplicates: JamPlaylistPicker.skipDuplicatesOnNewPlaylist)
      }
      guard !Task.isCancelled else { return }
      guard libraryEditable else { return reset() }
      guard added != nil else {
        if !failed { creationFailed(nil) }
        return
      }
      client.savedPlaylist(playlist)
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
  @State private var skippedPlaylists: [String] = []
  @State private var skippedMessage: String?
  @State private var error: String?

  private var busy: Bool { step != nil }
  private var libraryEditable: Bool {
    JamPlaylistFeedback.shouldKeepOpen(ended: client.ended != nil, allowLibraryEdits: client.live?.allowLibraryEdits)
  }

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
            skippedPlaylists = []
            error = nil
            step = .check(id)
          } label: {
            Image(systemName: "checkmark")
              .font(.system(size: 24))
              .foregroundStyle(chosen.isEmpty || busy || !client.canEditLibrary ? Color.jamMuted : .white)
          }
          .accessibilityLabel(busy ? "Adding to playlist" : chosen.count > 1 ? "Add to \(chosen.count) Playlists" : "Add")
          .buttonStyle(.glassProminent)
          .tint(scheme == .dark ? Color(RGB(106, 80, 196)) : .jamAccent)
          .disabled(chosen.isEmpty || busy || !client.canEditLibrary)
        }
      }
    }
    .alert(duplicates?.title ?? "", isPresented: $asking, presenting: duplicates) { prompt in
      Button("Don’t Add", role: .cancel) { advance(added: false) }
      if !prompt.remaining.isEmpty { Button("Skip") { append(anyway: false) } }
      Button("Add Anyway") { append(anyway: true) }
    } message: { Text($0.message) }
    .alert("Already in Playlist",
           isPresented: Binding(get: { skippedMessage != nil }, set: { if !$0 { skippedMessage = nil } }),
           presenting: skippedMessage) { _ in
      Button("OK") {
        skippedMessage = nil
        if addedAny { dismiss() }
      }
    } message: { Text($0) }
    .task(id: step) {
      guard let step else { return }
      guard client.canEditLibrary else {
        if libraryEditable { fail(nil, disconnected: true) }
        return
      }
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
    let interactive = !busy && client.canEditLibrary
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
      if client.disconnected {
        Section {
          HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("Reconnecting…").font(.footnote).foregroundStyle(Color.jamMuted)
          }
          .listRowBackground(Color.clear)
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
            .disabled(!interactive)
        }
      }
      Section {
        Button {
          guard step == nil, client.canEditLibrary else { return }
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
          .opacity(interactive ? 1 : 0.45)
        }
        .buttonStyle(.plain)
        .disabled(!interactive)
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
    .onChange(of: owned.map(\.id)) { _, ids in
      if footer.complete, step == nil { chosen.removeAll { !ids.contains($0.id) } }
    }
  }

  private func row(_ playlist: JamPlaylist) -> some View {
    let selected = chosen.contains { $0.id == playlist.id }
    let active = busy && chosen.first?.id == playlist.id
    let dimmed = (busy && !active) || !client.canEditLibrary
    return Button {
      guard step == nil, client.canEditLibrary else { return }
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
        if active {
          ProgressView()
        } else if selected {
          Image(systemName: "checkmark").font(.system(size: 16)).foregroundStyle(Color.jamAccent)
        }
      }
      .frame(minHeight: 30)
      .contentShape(Rectangle())
      .opacity(dimmed ? 0.45 : 1)
    }
    .buttonStyle(.plain)
    .disabled(busy || !client.canEditLibrary)
    .accessibilityLabel("\(playlist.name), \(plural(playlist.trackCount, "song"))")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }

  private func check(_ id: String) async {
    do {
      let playlist = try await client.api.playlist(id)
      guard !Task.isCancelled else { return }
      guard client.canEditLibrary else {
        if libraryEditable { fail(nil, disconnected: true) }
        return
      }
      guard playlist.editable else { return fail(nil) }
      duplicates = JamPlaylistDuplicates(picker.tracks, in: playlist)
      if duplicates != nil { asking = true } else { append(anyway: false) }
    } catch {
      if !Task.isCancelled, libraryEditable { fail(error, disconnected: !client.canEditLibrary) }
    }
  }

  private func append(anyway: Bool) {
    if let id = chosen.first?.id { step = .append(id, anyway: anyway) }
  }

  private func send(_ id: String, anyway: Bool) async {
    let tracks = duplicates.map { anyway ? $0.requested : $0.remaining } ?? picker.tracks
    var failureError: Error?
    let result = await client.editLibrary(onFailure: { failureError = $0 }) {
      try await $0.add(tracks, to: id, skipDuplicates: !anyway)
    }
    guard !Task.isCancelled else { return }
    guard let result else {
      if libraryEditable { fail(failureError, disconnected: !client.canEditLibrary) }
      return
    }
    guard libraryEditable else { return }
    if !anyway, let name = chosen.first?.name {
      if let prompt = JamPlaylistDuplicates(tracks, after: result, name: name) {
        duplicates = prompt
        asking = true
        return
      }
      if result.skipped == true {
        skippedPlaylists.append(name)
      }
    }
    advance(added: true)
  }

  private func fail(_ error: Error?, disconnected: Bool = false) {
    if disconnected {
      self.error = "Disconnected while saving. Try again once reconnected."
    } else {
      self.error = JamPlaylistFeedback.addFailure(error, playlist: chosen.first?.name)
    }
    UIAccessibility.post(notification: .announcement, argument: self.error)
    step = nil
  }

  private func advance(added: Bool) {
    addedAny = addedAny || added
    duplicates = nil
    if !chosen.isEmpty { chosen.removeFirst() }
    step = chosen.first.map { .check($0.id) }
    if step == nil {
      if let message = JamPlaylistFeedback.skippedDuplicates(playlists: skippedPlaylists) {
        skippedMessage = message
        skippedPlaylists = []
      } else if addedAny {
        dismiss()
      }
    }
  }
}
