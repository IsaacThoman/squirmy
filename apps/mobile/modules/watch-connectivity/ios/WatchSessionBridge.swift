import Foundation
import OSLog
import WatchConnectivity

/// Implemented by the app target, which owns the React Native surface.
@objc public protocol SquirmyWatchReactHosting {
  @MainActor static func start()
}

/// Owns the session for the life of the phone process, including when iOS wakes it for transfers.
/// Its serial queue orders JavaScript's context changes, transfers, and WatchConnectivity callbacks.
final class WatchSessionBridge: NSObject, WCSessionDelegate {
  static let shared = WatchSessionBridge()
  let queue = DispatchQueue(label: "com.squirmy.watch-connectivity", qos: .userInitiated)
  private let logger = Logger(subsystem: "com.squirmy", category: "watch-connectivity")
  private let contextKey = "SquirmyWatchContextV1"
  private let files = FileManager.default
  // After the system sends a file, allow another attempt if the watch never confirms it.
  private let acknowledgementWindow: TimeInterval = 60 * 60
  private var session: WCSession?
  private lazy var context = UserDefaults.standard.dictionary(forKey: contextKey) ?? ["schema": 1]
  private var directory: URL?
  private var transfers: [String: WatchTransfer] = [:]

  private typealias Reply = ([String: Any]) -> Void
  private struct Request {
    let action: String
    let accountId: String?
    let deadline: DispatchTime
    let reply: Reply
    var delivered = false

    var isRefresh: Bool { action == "refresh" }
  }
  private var pending: [String: Request] = [:]
  private var owner: UUID?
  private var emit: ((String, [String: Any]) -> Void)?
  private var listening = false

  func start() {
    queue.async {
      guard self.session == nil, WCSession.isSupported() else { return }
      let session = WCSession.default
      self.session = session
      session.delegate = self
      session.activate()
    }
  }

  func attach(_ owner: UUID, emit: @escaping (String, [String: Any]) -> Void) {
    self.owner = owner
    self.emit = emit
    listening = false
  }

  func detach(_ owner: UUID) {
    guard self.owner == owner else { return }
    failPendingRequests { $0.delivered }
    self.owner = nil
    emit = nil
    listening = false
  }

  func setListening(_ listening: Bool, owner: UUID) {
    guard self.owner == owner else { return }
    self.listening = listening
    if listening {
      for id in Array(pending.keys) { deliver(id) }
    } else {
      // While React restores its state, keep messages it hasn't yet received.
      failPendingRequests { $0.delivered }
    }
  }

  func setContext(_ payload: [String: Any]) throws {
    // The phone's state is property-list data. Optional JS values can reach Swift as NSNull.
    var clean = propertyList(payload)
    for key in ["blockedArtistIds", "blockedTrackIds"] {
      // A flat byte buffer uses less room than a property-list object for every track ID.
      if let ids = clean[key] as? [String], ids.count > 100 {
        clean[key] = try JSONEncoder().encode(ids)
      }
    }
    if let account = clean["accountId"] as? String { clean["pendingDownloads"] = pendingDownloads(for: account) }
    let accountChanged = accountId != (clean["accountId"] as? String)
    if !NSDictionary(dictionary: context).isEqual(to: clean) {
      context = clean
      UserDefaults.standard.set(clean, forKey: contextKey)
    }
    if accountChanged {
      failPendingRequests { !$0.isRefresh }
      cancelPreviousAccountTransfers()
      emitStatus()
    }
    if accountId == nil, context["knownAccountIds"] != nil {
      failPendingRequests { $0.isRefresh }
    }
    publishLatestContext()
  }

  private var accountId: String? { context["accountId"] as? String }

  private var paired: Bool {
    session?.activationState == .activated && session?.isPaired == true
  }

  private var installed: Bool {
    paired && session?.isWatchAppInstalled == true
  }

  func status() -> [String: Any] {
    expireUnconfirmedTransfers()
    let ownTransfers = transfers.values.filter { $0.accountId == accountId }
    return [
      "isPaired": paired,
      "isWatchAppInstalled": installed,
      "isReachable": installed && session?.isReachable == true,
      "transfers": ownTransfers.map(\.payload)
    ]
  }

  func enqueueFile(_ uri: String, track: [String: Any]) throws -> String {
    guard let session, installed, let directory else {
      throw WatchConnectivityFailure.watchUnavailable
    }
    guard let accountId, accountId == track["accountId"] as? String else {
      throw WatchConnectivityFailure.accountChanged
    }
    guard let url = URL(string: uri), url.isFileURL,
          let ext = track["filenameExtension"] as? String,
          ["m4a", "aac", "mp3"].contains(ext),
          let id = track["id"] as? String else { throw WatchConnectivityFailure.invalidAudio }

    expireUnconfirmedTransfers()
    if let existing = transfers.values.first(where: {
      $0.accountId == accountId && $0.id == id && ($0.state == .queued || $0.state == .sent)
    }) {
      return existing.transferId
    }

    // Publish the account before asking the system to deliver its audio.
    try publishContext()

    let source = url.resolvingSymlinksInPath().standardizedFileURL
    let container = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true).resolvingSymlinksInPath()
    guard source.path.hasPrefix(container.path + "/"),
          let values = try? source.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
          values.isRegularFile == true, (values.fileSize ?? 0) > 0 else {
      throw WatchConnectivityFailure.invalidAudio
    }

    let transferId = UUID().uuidString
    var metadata = propertyList(track)
    metadata["schema"] = 1
    metadata["transferId"] = transferId
    guard let transfer = WatchTransfer(metadata: metadata) else { throw WatchConnectivityFailure.invalidAudio }

    let stage = directory.appendingPathComponent(transferId).appendingPathExtension(ext)
    do {
      try files.copyItem(at: source, to: stage)
    } catch {
      try? files.removeItem(at: stage)
      throw error
    }
    // The background transfer must be able to read the copy after the phone has locked.
    try? files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: stage.path)
    guard installed else {
      try? files.removeItem(at: stage)
      throw WatchConnectivityFailure.watchUnavailable
    }
    session.transferFile(stage, metadata: metadata)
    transfers = transfers.filter { $0.value.accountId != accountId || $0.value.id != id }
    transfers[transferId] = transfer
    saveTransfers()
    emitStatus()
    return transferId
  }

  func respond(_ requestId: String, ok: Bool, owner: UUID) {
    guard self.owner == owner, let request = pending[requestId], request.delivered else { return }
    finish(requestId, ok: ok && DispatchTime.now() < request.deadline)
  }

  private func publishContext(force: Bool = false) throws {
    guard let session, installed else { return }
    guard force || !NSDictionary(dictionary: session.applicationContext).isEqual(to: context) else { return }
    try session.updateApplicationContext(context)
  }

  private func publishLatestContext(force: Bool = false) {
    do {
      try publishContext(force: force)
    } catch {
      // Interactive requests can still use the context held here.
      logger.error("Could not publish watch context: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func pendingDownloads(for account: String) -> Int {
    transfers.values.filter { $0.accountId == account && ($0.state == .queued || $0.state == .sent) }.count
  }

  private func emitStatus() {
    let status = status()
    if let accountId {
      let count = pendingDownloads(for: accountId)
      if context["pendingDownloads"] as? Int != count {
        context["pendingDownloads"] = count
        UserDefaults.standard.set(context, forKey: contextKey)
        publishLatestContext()
      }
    }
    emit?("onStatus", status)
  }

  private func finish(_ requestId: String, ok: Bool) {
    guard let request = pending.removeValue(forKey: requestId) else { return }
    request.reply(request.isRefresh ? context : ["ok": ok])
  }

  private func failPendingRequests(where matches: (Request) -> Bool = { _ in true }) {
    for (id, request) in pending where matches(request) { finish(id, ok: false) }
  }

  private func deliver(_ requestId: String) {
    guard listening, let emit, var request = pending[requestId], !request.delivered else { return }
    let now = DispatchTime.now()
    guard now < request.deadline, request.isRefresh || request.accountId == accountId else {
      finish(requestId, ok: false)
      return
    }
    request.delivered = true
    pending[requestId] = request
    let remainingMs = Double(request.deadline.uptimeNanoseconds - now.uptimeNanoseconds) / 1_000_000
    var payload: [String: Any] = [
      "action": request.action,
      "requestId": requestId,
      "expiresAtMs": Date().timeIntervalSince1970 * 1000 + remainingMs
    ]
    payload["accountId"] = request.accountId
    emit("onCommand", payload)
  }

  private func receive(_ message: [String: Any], reply: @escaping Reply) {
    guard message["schema"] as? Int == 1, let action = message["action"] as? String else {
      reply(["ok": false])
      return
    }
    let requestedAccount = message["accountId"] as? String
    let requestId: String
    if action == "refresh" {
      if accountId == nil, context["knownAccountIds"] != nil {
        reply(context)
        return
      }
      requestId = UUID().uuidString
    } else if ["play", "pause", "previous", "next"].contains(action),
              let requestedAccount, requestedAccount == accountId,
              let incomingId = message["requestId"] as? String, pending[incomingId] == nil {
      requestId = incomingId
    } else {
      reply(["ok": false])
      return
    }

    let deadline = DispatchTime.now() + 6
    pending[requestId] = Request(action: action, accountId: requestedAccount, deadline: deadline, reply: reply)
    queue.asyncAfter(deadline: deadline) { [weak self] in self?.finish(requestId, ok: false) }
    if listening {
      deliver(requestId)
    } else {
      // An interactive request can wake a process before its scene (and React) has started.
      // It stays tied to this reply and expires instead of executing as a background transfer.
      DispatchQueue.main.async {
        let host = NSClassFromString("SquirmyWatchReactHost") as? SquirmyWatchReactHosting.Type
        host?.start()
      }
    }
  }

  private func cancelPreviousAccountTransfers() {
    guard let session, session.activationState == .activated else { return }
    var changed = false
    for transfer in session.outstandingFileTransfers {
      guard let metadata = transfer.file.metadata, let record = WatchTransfer(metadata: metadata),
            record.accountId != accountId else { continue }
      transfer.cancel()
      try? files.removeItem(at: transfer.file.fileURL)
      transfers.removeValue(forKey: record.transferId)
      changed = true
    }
    if changed { saveTransfers() }
  }

  private func synchronizeWatch() {
    let next = installed ? session?.watchDirectoryURL?.appendingPathComponent("SquirmyTransfers", isDirectory: true) : nil
    let watchChanged = directory != next
    if watchChanged {
      directory = next
      transfers = [:]
      if let next {
        do {
          try files.createDirectory(at: next, withIntermediateDirectories: true,
                                    attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
          var directoryURL = next
          var resources = URLResourceValues()
          resources.isExcludedFromBackup = true
          try? directoryURL.setResourceValues(resources)
          if let bytes = try? Data(contentsOf: ledgerURL(next)) {
            transfers = (try? PropertyListDecoder().decode([String: WatchTransfer].self, from: bytes)) ?? [:]
          }
          reconcileTransfers(next)
        } catch {
          logger.error("Could not open watch transfer directory: \(error.localizedDescription, privacy: .public)")
          directory = nil
        }
      }
    }
    cancelPreviousAccountTransfers()
    publishLatestContext(force: watchChanged)
    emitStatus()
  }

  private func reconcileTransfers(_ directory: URL) {
    let outstanding = session?.outstandingFileTransfers ?? []
    var queuedFiles = Set<String>()
    for file in outstanding {
      guard let metadata = file.file.metadata, let transfer = WatchTransfer(metadata: metadata) else { continue }
      queuedFiles.insert(transfer.transferId)
      if transfers[transfer.transferId] == nil { transfers[transfer.transferId] = transfer }
    }
    // Remove abandoned staging copies (for example if the process stopped before queueing).
    if let entries = try? files.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) {
      for file in entries where file != ledgerURL(directory) && !queuedFiles.contains(file.deletingPathExtension().lastPathComponent) {
        try? files.removeItem(at: file)
      }
    }
    // The system may already have sent, or stopped, a file while this process was down.
    // The completion callback and the watch's receipt can still refine this record.
    for (id, var transfer) in transfers where transfer.state == .queued && !queuedFiles.contains(id) {
      transfer.state = .sent
      transfer.sentAt = Date()
      transfers[id] = transfer
    }
    saveTransfers()
  }

  private func expireUnconfirmedTransfers() {
    let cutoff = Date().addingTimeInterval(-acknowledgementWindow)
    var changed = false
    for (id, var transfer) in transfers where transfer.state == .sent && (transfer.sentAt ?? .distantPast) < cutoff {
      transfer.state = .failed
      transfer.error = "Your Apple Watch hasn’t confirmed this download. Try again."
      transfers[id] = transfer
      changed = true
    }
    if changed { saveTransfers() }
  }

  private func ledgerURL(_ directory: URL) -> URL {
    directory.appendingPathComponent("Transfers.plist")
  }

  private func saveTransfers() {
    guard let directory else { return }
    do {
      let data = try PropertyListEncoder().encode(transfers)
      try data.write(to: ledgerURL(directory), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    } catch {
      logger.error("Could not save watch transfers: \(error.localizedDescription, privacy: .public)")
    }
  }

  private func propertyList(_ values: [String: Any]) -> [String: Any] {
    values.compactMapValues { value in
      if let child = value as? [String: Any] { return propertyList(child) }
      if value is NSNumber || value is String || value is [String] { return value }
      return nil
    }
  }

  func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    queue.async { self.synchronizeWatch() }
  }

  func sessionDidBecomeInactive(_ session: WCSession) {
    queue.async {
      self.failPendingRequests()
      self.emitStatus()
    }
  }

  func sessionDidDeactivate(_ session: WCSession) {
    queue.async {
      self.directory = nil
      self.transfers = [:]
      session.activate()
    }
  }

  func sessionWatchStateDidChange(_ session: WCSession) {
    queue.async {
      if session.activationState == .activated { self.synchronizeWatch() }
    }
  }

  func sessionReachabilityDidChange(_ session: WCSession) {
    queue.async { self.emitStatus() }
  }

  func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
    queue.async { self.receive(message, reply: replyHandler) }
  }

  func session(_ session: WCSession, didFinish fileTransfer: WCSessionFileTransfer, error: Error?) {
    queue.async {
      guard let metadata = fileTransfer.file.metadata, let record = WatchTransfer(metadata: metadata) else { return }
      defer { try? self.files.removeItem(at: fileTransfer.file.fileURL) }
      guard var transfer = self.transfers[record.transferId], transfer.state == .queued || transfer.state == .sent else { return }
      transfer.state = error == nil ? .sent : .failed
      if error == nil {
        transfer.sentAt = Date()
      } else if (error as? WCError)?.code == .insufficientSpace {
        transfer.error = "Free some space on your Apple Watch and try again."
      } else {
        transfer.error = "The file could not be sent to your Apple Watch. Try again."
      }
      self.transfers[record.transferId] = transfer
      self.saveTransfers()
      self.emitStatus()
    }
  }

  func session(_ session: WCSession, didReceiveUserInfo receipt: [String: Any]) {
    queue.async {
      guard receipt["schema"] as? Int == 1,
            let id = receipt["id"] as? String, let accountId = receipt["accountId"] as? String else { return }
      if receipt["removed"] as? Bool == true {
        guard let transferId = receipt["transferId"] as? String, let transfer = self.transfers[transferId],
              transfer.id == id, transfer.accountId == accountId else { return }
        self.transfers.removeValue(forKey: transferId)
      } else {
        guard let record = WatchTransfer(metadata: receipt), let success = receipt["ok"] as? Bool else { return }
        // A successful import can outlive the ledger write that recorded the original transfer.
        if self.transfers[record.transferId] == nil {
          guard success, !self.transfers.values.contains(where: { $0.id == id && $0.accountId == accountId }) else { return }
        }
        var transfer = self.transfers[record.transferId] ?? record
        guard transfer.id == id, transfer.accountId == accountId else { return }
        transfer.state = success ? .downloaded : .failed
        transfer.error = success ? nil : "Your Apple Watch could not save this song. Try again."
        self.transfers[transfer.transferId] = transfer
      }
      self.saveTransfers()
      self.emitStatus()
    }
  }
}
