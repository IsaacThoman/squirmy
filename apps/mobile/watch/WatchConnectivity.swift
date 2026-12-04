import Foundation
import os
import WatchConnectivity
import WatchKit

struct PhonePlayback {
    let title: String
    let artist: String
    let artwork: URL?
    let deviceName: String?
    let isPlaying: Bool
    let duration: Double?
    let position: Double
    let updatedAt: Date
    let rate: Double
    let canTogglePlay: Bool
    let canSkipBack: Bool
    let canSkipForward: Bool

    init?(_ raw: [String: Any]?) {
        guard let raw, let title = raw["title"] as? String,
              let isPlaying = raw["isPlaying"] as? Bool else { return nil }
        self.title = title
        self.artist = raw["artist"] as? String ?? ""
        self.artwork = (raw["artworkURL"] as? String).flatMap(URL.init(string:)).flatMap { $0.scheme == "https" ? $0 : nil }
        self.deviceName = raw["deviceName"] as? String
        self.isPlaying = isPlaying
        self.duration = (raw["durationMs"] as? Double).flatMap { $0.isFinite && $0 > 0 ? $0 / 1000 : nil }
        self.position = max(0, (raw["positionMs"] as? Double ?? 0) / 1000)
        let timestamp = raw["updatedAtMs"] as? Double ?? 0
        self.updatedAt = timestamp.isFinite && timestamp > 0 ? Date(timeIntervalSince1970: timestamp / 1000) : .now
        let rate = raw["rate"] as? Double ?? 1
        self.rate = isPlaying && rate.isFinite ? max(0, rate) : 0
        self.canTogglePlay = raw["canTogglePlay"] as? Bool ?? true
        self.canSkipBack = raw["canSkipBack"] as? Bool ?? false
        self.canSkipForward = raw["canSkipForward"] as? Bool ?? false
    }

    func elapsed(at date: Date) -> Double {
        let elapsed = position + max(0, date.timeIntervalSince(updatedAt)) * rate
        return min(duration ?? elapsed, elapsed)
    }
}

enum WatchTransport: String {
    case previous, next, play, pause
}

@MainActor
final class WatchConnection: NSObject, ObservableObject {
    static let shared = WatchConnection()
    let player = OfflinePlayer()

    @Published private(set) var account: String?
    @Published private(set) var remote: PhonePlayback?
    @Published private(set) var reachable = false
    @Published private(set) var downloads: [WatchSong] = []
    @Published private(set) var pendingDownloads = 0
    @Published private(set) var songs: [WatchSong] = []
    @Published private(set) var disconnectedAt = Date.now
    @Published private(set) var sending = false
    @Published private(set) var libraryError = false
    @Published private(set) var remoteError: String?

    private var policy = WatchPolicy()
    private let policyKey = "watch.policies.v1"
    private let knownAccountsKey = "watch.knownAccounts.v1"
    private let retiredAccountsKey = "watch.retiredAccounts.v1"
    private let unseenAccountsKey = "watch.unseenAccounts.v1"
    private let session = WCSession.default
    private let library = WatchLibrary(
        root: URL.applicationSupportDirectory.appendingPathComponent("SquirmyDownloads", isDirectory: true)
    )
    private var observations: [NSKeyValueObservation] = []
    private nonisolated let pendingDeliveries = OSAllocatedUnfairLock(initialState: 0)
    private let receiptKey = "watch.pendingReceipts.v1"
    private var backgroundTasks: [WKWatchConnectivityRefreshBackgroundTask] = []
    private var refreshInFlight = false
    private var contextRevision = 0

    func start() {
        guard WCSession.isSupported(), session.delegate == nil else { return }
        session.delegate = self
        observations = [
            session.observe(\.activationState) { [weak self] _, _ in
                Task { @MainActor in self?.completeBackgroundTasksIfReady() }
            },
            session.observe(\.hasContentPending) { [weak self] _, _ in
                Task { @MainActor in self?.completeBackgroundTasksIfReady() }
            },
        ]
        session.activate()
    }

    func foreground() {
        start()
        refresh()
    }

    func handle(_ tasks: Set<WKRefreshBackgroundTask>) {
        start()
        for task in tasks {
            guard let connectivityTask = task as? WKWatchConnectivityRefreshBackgroundTask else {
                task.setTaskCompletedWithSnapshot(false)
                continue
            }
            backgroundTasks.append(connectivityTask)
            // Let the system reclaim the task if connectivity never finishes activating.
            Task {
                try? await Task.sleep(for: .seconds(12))
                completeBackgroundTask(connectivityTask)
            }
        }
        completeBackgroundTasksIfReady()
    }

    private func completeBackgroundTasksIfReady() {
        guard session.activationState == .activated,
              !session.hasContentPending, pendingDeliveries.withLock({ $0 == 0 }) else { return }
        let tasks = backgroundTasks
        for task in tasks { completeBackgroundTask(task) }
    }

    private func completeBackgroundTask(_ task: WKWatchConnectivityRefreshBackgroundTask) {
        guard let index = backgroundTasks.firstIndex(where: { $0 === task }) else { return }
        backgroundTasks.remove(at: index)
        task.setTaskCompletedWithSnapshot(false)
    }

    private func apply(_ context: [String: Any]) {
        guard context["schema"] as? Int == 1 else { return }
        contextRevision += 1
        let next = context["accountId"] as? String
        let accountChanged = next != account
        if accountChanged {
            player.stop()
            account = next
            remoteError = nil
        }
        let defaults = UserDefaults.standard
        let savedPolicies = defaults.dictionary(forKey: policyKey) as? [String: Data] ?? [:]
        var policies = savedPolicies
        if let knownAccounts = context["knownAccountIds"] as? [String] {
            let previous = Set(defaults.stringArray(forKey: knownAccountsKey) ?? [])
            let previouslyRetired = Set(defaults.stringArray(forKey: retiredAccountsKey) ?? [])
            let unseen = defaults.dictionary(forKey: unseenAccountsKey) as? [String: Date] ?? [:]
            // Files may arrive before account context. Allow time for the separate delivery
            // channels to converge before pruning a file whose account was never announced.
            let expired = unseen.filter { $0.value.timeIntervalSinceNow < -86_400 }.keys
            let retired = previouslyRetired.union(previous).union(expired).subtracting(knownAccounts)
            let remaining = unseen.filter { !knownAccounts.contains($0.key) && !retired.contains($0.key) }
            if remaining != unseen { defaults.set(remaining, forKey: unseenAccountsKey) }
            if previous != Set(knownAccounts) { defaults.set(knownAccounts, forKey: knownAccountsKey) }
            if retired != previouslyRetired {
                defaults.set(Array(retired), forKey: retiredAccountsKey)
            }
            for forgotten in retired {
                try? library.removeAccount(forgotten)
                policies.removeValue(forKey: forgotten)
            }
        }
        let storedPolicy = next.flatMap { policies[$0] }.flatMap { try? JSONDecoder().decode(WatchPolicy.self, from: $0) }
        policy = (storedPolicy ?? WatchPolicy()).applying(context)
        if let next, policy != storedPolicy {
            policies[next] = try? JSONEncoder().encode(policy)
        }
        if policies != savedPolicies {
            defaults.set(policies, forKey: policyKey)
        }

        remote = next == nil ? nil : PhonePlayback(context["nowPlaying"] as? [String: Any])
        pendingDownloads = next == nil ? 0 : max(0, context["pendingDownloads"] as? Int ?? 0)
        if accountChanged { reloadSongs() } else { filterSongs() }
    }

    private func reloadSongs() {
        do {
            downloads = try account.map { try library.presentSongs(for: $0) } ?? []
            libraryError = false
        } catch {
            downloads = []
            libraryError = true
        }
        filterSongs()
    }

    private func filterSongs() {
        let playable = downloads.filter(isPlayable)
        if playable != songs {
            songs = playable
            player.restrict(to: playable)
        }
    }

    func isPlayable(_ song: WatchSong) -> Bool {
        policy.allows(song)
    }

    func fileURL(for song: WatchSong) -> URL? {
        guard let account, let current = songs.first(where: { $0.id == song.id }) else { return nil }
        return library.url(for: current, account: account)
    }

    func remove(_ song: WatchSong) {
        guard let account, let current = downloads.first(where: { $0.id == song.id }) else { return }
        do {
            try library.remove(current, account: account)
            reloadSongs()
            sendReceipt(["schema": 1, "accountId": account, "id": current.id,
                         "transferId": current.transferId, "removed": true, "ok": true])
        } catch {
            libraryError = true
        }
    }

    func send(_ command: WatchTransport) {
        guard let account, reachable, !sending else { return }
        let requestedAt = contextRevision
        sending = true
        remoteError = nil
        session.sendMessage(
            ["schema": 1, "accountId": account, "action": command.rawValue, "requestId": UUID().uuidString],
            replyHandler: { [weak self] reply in
                let accepted = reply["ok"] as? Bool == true
                Task { @MainActor in
                    guard let self else { return }
                    self.sending = false
                    if self.account == account {
                        self.remoteError = accepted ? nil : "Open Squirmy on iPhone and try again."
                    }
                    if accepted, self.contextRevision == requestedAt { self.refresh() }
                }
            },
            errorHandler: { [weak self] _ in
                Task { @MainActor in
                    self?.sending = false
                    if self?.account == account {
                        self?.remoteError = "Open Squirmy on iPhone and try again."
                    }
                }
            }
        )
    }

    func refresh() {
        guard reachable, !refreshInFlight else { return }
        refreshInFlight = true
        let revision = contextRevision
        session.sendMessage(["schema": 1, "action": "refresh"], replyHandler: { [weak self] reply in
            Task { @MainActor in
                guard let self else { return }
                self.refreshInFlight = false
                if revision == self.contextRevision { self.apply(reply) }
            }
        }, errorHandler: { [weak self] _ in
            Task { @MainActor in self?.refreshInFlight = false }
        })
    }

    private func receive(_ song: WatchSong, staged: URL?, account: String, transfer: String) {
        defer { if let staged { try? FileManager.default.removeItem(at: staged) } }
        var ok = false
        if let staged {
            do {
                guard !((UserDefaults.standard.stringArray(forKey: retiredAccountsKey) ?? []).contains(account)) else {
                    throw CocoaError(.fileWriteNoPermission)
                }
                try library.receive(song, from: staged, account: account)
                let defaults = UserDefaults.standard
                if !(defaults.stringArray(forKey: knownAccountsKey) ?? []).contains(account) {
                    var unseen = defaults.dictionary(forKey: unseenAccountsKey) as? [String: Date] ?? [:]
                    if unseen[account] == nil {
                        unseen[account] = .now
                        defaults.set(unseen, forKey: unseenAccountsKey)
                    }
                }
                ok = true
            } catch {
                if account == self.account { libraryError = true }
            }
        } else if account == self.account {
            libraryError = true
        }
        if ok, account == self.account { reloadSongs() }
        sendReceipt(["schema": 1, "accountId": account, "id": song.id, "transferId": transfer, "ok": ok])
    }

    private func sendReceipt(_ payload: [String: Any]) {
        if session.activationState == .activated {
            session.transferUserInfo(payload)
        } else {
            let defaults = UserDefaults.standard
            let pending = defaults.array(forKey: receiptKey) ?? []
            defaults.set(pending + [payload], forKey: receiptKey)
        }
    }

    private func flushReceipts() {
        let defaults = UserDefaults.standard
        for receipt in defaults.array(forKey: receiptKey) as? [[String: Any]] ?? [] {
            session.transferUserInfo(receipt)
        }
        defaults.removeObject(forKey: receiptKey)
    }

    private func finishDelivery() {
        pendingDeliveries.withLock { $0 -= 1 }
        completeBackgroundTasksIfReady()
    }
}

extension WatchConnection: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        DispatchQueue.main.async {
            if activationState == .activated {
                self.flushReceipts()
                self.apply(self.session.receivedApplicationContext)
                self.reachable = self.session.isReachable
                self.refresh()
            }
            self.completeBackgroundTasksIfReady()
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        DispatchQueue.main.async {
            self.reachable = self.session.isReachable
            if !self.reachable { self.disconnectedAt = .now }
            if self.reachable {
                self.remoteError = nil
                self.refresh()
            }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        pendingDeliveries.withLock { $0 += 1 }
        DispatchQueue.main.async {
            self.apply(applicationContext)
            self.finishDelivery()
        }
    }

    nonisolated func session(_ session: WCSession, didReceive file: WCSessionFile) {
        guard let metadata = file.metadata,
              let account = metadata["accountId"] as? String, !account.isEmpty,
              let transfer = metadata["transferId"] as? String else { return }
        pendingDeliveries.withLock { $0 += 1 }
        guard let song = WatchSong(metadata: metadata) else {
            DispatchQueue.main.async {
                if let id = metadata["id"] as? String {
                    self.sendReceipt(["schema": 1, "accountId": account, "id": id, "transferId": transfer, "ok": false])
                }
                self.finishDelivery()
            }
            return
        }
        // The system-owned URL expires as soon as this delegate call returns.
        let target = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let staged = (try? FileManager.default.moveItem(at: file.fileURL, to: target)) == nil ? nil : target
        DispatchQueue.main.async {
            self.receive(song, staged: staged, account: account, transfer: transfer)
            self.finishDelivery()
        }
    }
}
