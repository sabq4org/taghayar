import SwiftUI
import UserNotifications

enum Tab: Hashable { case now, spending, archive, following }
typealias AlertMode = API.AlertMode

/// One place for what the screens share: the feed, follows, read lines and alert state.
@Observable
final class AppModel {
    var previousOpen: Date?

    // Feed
    var feed: NowResponse? = FeedCache.load().map { AppModel.publicFeed($0.feed) }
    var feedError = false
    var loadingFeed = false
    /// When the feed on screen was fetched. Survives launches with the cached copy.
    var feedUpdatedAt: Date? = FeedCache.load()?.at
    /// The last refresh failed while an older feed is on screen.
    var feedStale = false
    /// A newer feed fetched in the background that brings stories the reader has not seen, or a
    /// new development in one already on the page; it waits behind the pill so the page does not
    /// jump under the reader.
    var pendingFeed: NowResponse?
    var pendingNewCount = 0     // stories not on the page yet
    var pendingUpdatedCount = 0 // stories on the page with a newer development
    /// What the pill brought in: shown first, marked «جديدة» / «تحديث», until the reader pulls.
    var freshIDs: Set<String> = []
    var updatedIDs: Set<String> = []
    /// Stories opened in this session, so reopening one shows it at once while it refreshes.
    var storyCache: [String: StoryDetail] = [:]

    // Follows («أتابعها»), newest follow first, with their latest developments
    private(set) var follows: [String] = SharedStore.follows
    var followedRows: [String: FollowedRow] = [:]
    private(set) var readVersion = 0 // bumps when a read line moves, so views re-read the store

    // Navigation
    var tab: Tab = .now
    var nowPath: [String] = []
    var followingPath: [String] = []
    var archivePath: [String] = []

    // Alerts
    var alertStatus: UNAuthorizationStatus = .notDetermined
    var deviceToken: String? = SharedStore.deviceToken
    var askForAlerts = false // shows the sheet that explains the rules
    /// Server-confirmed per-story alert state. Missing means unknown, never enabled.
    private(set) var serverAlertState: [String: Bool] = [:]
    private(set) var serverAlertModes: [String: AlertMode] = [:]
    /// Legacy servers do not advertise this capability, so the UI never claims
    /// that a daily preference is active until it is confirmed.
    private(set) var dailyAlertsSupported = false
    private var alertIntentVersion = 0
    private var alertSyncTask: Task<Void, Never>?
    struct AlertOpenRequest: Equatable {
        let storyId: String
        let developmentId: String?
        let id: UUID
    }
    private(set) var alertOpenRequest: AlertOpenRequest?

    // MARK: Feed

    /// `quietly`: a background refresh (returning to the app). New stories then wait behind the
    /// pill instead of reshuffling the page; a pull or a first load shows them at once.
    func loadFeed(quietly: Bool = false) async {
        loadingFeed = true
        defer { loadingFeed = false }
        do {
            let (rawFresh, data) = try await API.nowWithData()
            let fresh = Self.publicFeed(rawFresh)
            let now = Date.now
            FeedCache.save(data, at: now)
            feedUpdatedAt = now
            feedError = false
            feedStale = false
            let change = changes(from: feed, to: fresh)
            if quietly, feed != nil, !(change.added.isEmpty && change.updated.isEmpty) {
                pendingFeed = fresh
                pendingNewCount = change.added.count
                pendingUpdatedCount = change.updated.count
            } else {
                if !quietly {
                    freshIDs = []
                    updatedIDs = []
                }
                feed = markedFirst(fresh)
                pendingFeed = nil
                pendingNewCount = 0
                pendingUpdatedCount = 0
            }
        } catch {
            feedError = feed == nil
            feedStale = feed != nil
        }
    }

    /// The pill was tapped: show the waiting feed with what it brought at the top (new stories,
    /// then stories with a new development), and return the first of them.
    @discardableResult
    func showPendingFeed() -> NowStory? {
        guard let pendingFeed else { return nil }
        let change = changes(from: feed, to: pendingFeed)
        freshIDs = change.added
        updatedIDs = change.updated
        feed = markedFirst(pendingFeed)
        self.pendingFeed = nil
        pendingNewCount = 0
        pendingUpdatedCount = 0
        // Ranked feeds are curated: retain their server order, but scroll to
        // the first item that actually caused the pill to appear.
        if pendingFeed.selectionVersion == 1 {
            return feed?.stories.first { freshIDs.contains($0.id) || updatedIDs.contains($0.id) }
        }
        return feed?.stories.first
    }

    /// Stories in `new` that are not in `old`, and stories in both with a newer latest development.
    /// Newer, not just different: when the server files a development as a repeat («لا جديد»),
    /// the latest falls back to an older one, and that is no update.
    private func changes(from old: NowResponse?, to new: NowResponse) -> (added: Set<String>, updated: Set<String>) {
        let before = Dictionary((old?.stories ?? []).map { ($0.id, $0.latest) }, uniquingKeysWith: { a, _ in a })
        var added = Set<String>(), updated = Set<String>()
        for s in new.stories {
            if let was = before[s.id] {
                if was.id != s.latest.id && s.latest.at > was.at { updated.insert(s.id) }
            } else {
                added.insert(s.id)
            }
        }
        return (added, updated)
    }

    /// The server's order, except that marked stories come first: new ones, then updated ones.
    private func markedFirst(_ r: NowResponse) -> NowResponse {
        guard !(freshIDs.isEmpty && updatedIDs.isEmpty) else { return r }
        guard r.selectionVersion != 1 else { return r }
        let added = r.stories.filter { freshIDs.contains($0.id) }
        let updated = r.stories.filter { updatedIDs.contains($0.id) && !freshIDs.contains($0.id) }
        let rest = r.stories.filter { !freshIDs.contains($0.id) && !updatedIDs.contains($0.id) }
        return NowResponse(outlets: r.outlets, stories: added + updated + rest, selectionVersion: r.selectionVersion, sections: r.sections)
    }

    /// The server selects the current feed. Older versions use a two-contributor eligibility rule.
    private static func publicFeed(_ response: NowResponse) -> NowResponse {
        NowResponse(
            outlets: response.outlets,
            stories: response.selectionVersion == 1
                ? response.stories
                : response.stories.filter {
                    $0.developments > 1 && ($0.contributingOutlets ?? 2) >= 2
                },
            selectionVersion: response.selectionVersion,
            sections: response.sections
        )
    }

    // MARK: Read line

    func readUpTo(_ id: String) -> Date? {
        _ = readVersion
        return SharedStore.readUpTo(id)
    }

    func markRead(_ id: String, upTo: Date) {
        SharedStore.markRead(id, upTo: upTo)
        readVersion += 1
        Task {
            await AlertAction.clearDelivered(storyId: id)
            await updateBadge()
        }
    }

    /// Developments the reader has not seen, from the followed rows (up to 10 per story).
    func unread(_ id: String) -> [FollowedRow.Item] {
        guard let row = followedRows[id] else { return [] }
        guard let line = readUpTo(id) else { return [] }
        // A singleton response is the opening item, not a development. Older
        // servers do not identify it separately, so never surface it as unread.
        guard row.developments.count > 1 else { return [] }
        return row.developments.filter { $0.isOpening != true && $0.fetchedAt > line }
    }

    var unreadStories: [String] { follows.filter { !unread($0).isEmpty } }

    /// The store can change behind the app's back (the extension's «قرأتها»).
    func reloadFromStore() {
        follows = SharedStore.follows
        readVersion += 1
    }

    // MARK: Follow

    func isFollowing(_ id: String) -> Bool { follows.contains(id) }

    /// Following starts the read line at the newest development, as on the site.
    func follow(_ id: String, newest: Date?) {
        guard !isFollowing(id) else { return }
        follows.insert(id, at: 0)
        SharedStore.follows = follows
        SharedStore.markRead(id, upTo: newest ?? .now)
        SharedStore.setAlertMode(id, mode: AlertMode.instant.rawValue)
        serverAlertState[id] = nil
        serverAlertModes[id] = nil
        alertIntentVersion += 1
        readVersion += 1
        API.count("followed")
        requestAlertSync()
        Task { await loadFollowed() }
        if alertStatus == .notDetermined && !SharedStore.askedForAlerts { askForAlerts = true }
    }

    func unfollow(_ id: String) {
        Task { await unfollowNow(id) }
    }

    /// Remove the local follow immediately, then reconcile the alert subscription.
    func unfollowNow(_ id: String) async {
        alertIntentVersion += 1
        SharedStore.forget(id)
        follows = SharedStore.follows
        followedRows[id] = nil
        SharedStore.setAlertPreference(id, enabled: nil)
        serverAlertState[id] = nil
        readVersion += 1
        requestAlertSync()
        await AlertAction.clearDelivered(storyId: id)
        await updateBadge()
        await alertSyncTask?.value
    }

    func loadFollowed() async {
        let requested = follows
        guard let rows = try? await API.followed(requested), requested == follows else { return }
        followedRows = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
        await updateBadge()
    }

    // MARK: Alerts

    func refreshAlertStatus() async {
        alertStatus = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        if alertStatus == .authorized || alertStatus == .provisional {
            UIApplication.shared.registerForRemoteNotifications()
        }
    }

    func requestAlerts() async {
        SharedStore.askedForAlerts = true
        askForAlerts = false
        let granted = (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        await refreshAlertStatus()
        if granted { UIApplication.shared.registerForRemoteNotifications() }
    }

    func declineAlerts() {
        SharedStore.askedForAlerts = true
        askForAlerts = false
    }

    func gotToken(_ token: String) {
        if deviceToken != token {
            deviceToken = token
            SharedStore.deviceToken = token
            serverAlertState.removeAll()
            serverAlertModes.removeAll()
            dailyAlertsSupported = false
            alertIntentVersion += 1
        }
        requestAlertSync()
    }

    func storyAlertsEnabled(_ id: String) -> Bool? { serverAlertState[id] }

    func wantsStoryAlerts(_ id: String) -> Bool {
        _ = alertIntentVersion // Observe changes to the preference kept in the shared store.
        return SharedStore.alertMode(id) != "mute"
    }

    func alertMode(_ id: String) -> AlertMode {
        _ = alertIntentVersion
        return serverAlertModes[id] ?? AlertMode(rawValue: SharedStore.alertMode(id)) ?? .instant
    }

    func setStoryAlerts(_ id: String, enabled: Bool) {
        setStoryAlertMode(id, mode: enabled ? .instant : .mute)
    }

    func setStoryAlertMode(_ id: String, mode: AlertMode) {
        guard isFollowing(id) else { return }
        guard mode != .daily || dailyAlertsSupported else { return }
        SharedStore.setAlertMode(id, mode: mode.rawValue)
        serverAlertState[id] = nil
        serverAlertModes[id] = nil
        alertIntentVersion += 1
        requestAlertSync()
    }

    /// A notification action may run only until this async method returns.
    func setStoryAlertsNow(_ id: String, enabled: Bool) async {
        setStoryAlerts(id, enabled: enabled)
        await alertSyncTask?.value
    }

    func setStoryAlertModeNow(_ id: String, mode: AlertMode) async {
        setStoryAlertMode(id, mode: mode)
        await alertSyncTask?.value
    }

    func syncAlerts() async {
        requestAlertSync()
        await alertSyncTask?.value
    }

    func updateBadge() async {
        // Launched in the background by an alert action, the rows aren't loaded yet:
        // counting now would wrongly clear the badge.
        if !follows.isEmpty && followedRows.isEmpty { return }
        try? await UNUserNotificationCenter.current().setBadgeCount(unreadStories.count)
    }

    /// Only a notification tap requests a scroll to the first unread development.
    func open(storyId: String, fromAlert: Bool = false, developmentId: String? = nil) {
        tab = .now
        nowPath = [storyId]
        alertOpenRequest = (fromAlert || developmentId != nil)
            ? AlertOpenRequest(storyId: storyId, developmentId: developmentId, id: UUID())
            : nil
    }

    func openFollowingFromAlert() {
        tab = .following
        followingPath = []
        Task { await loadFollowed() }
    }

    func consumeAlertOpenRequest(id: UUID) {
        if alertOpenRequest?.id == id { alertOpenRequest = nil }
    }

    // MARK: Alert synchronization

    private func requestAlertSync() {
        guard alertSyncTask == nil else { return }
        alertSyncTask = Task { [weak self] in
            await self?.runAlertSyncLoop()
        }
    }

    private func runAlertSyncLoop() async {
        defer { alertSyncTask = nil }
        while let token = deviceToken {
            let version = alertIntentVersion
            let status = await API.alertStatus(token: token)
            guard version == alertIntentVersion else { continue }
            guard let status else {
                serverAlertState.removeAll()
                serverAlertModes.removeAll()
                dailyAlertsSupported = false
                return
            }

            dailyAlertsSupported = status.dailySupported
            let desiredModes = Dictionary(uniqueKeysWithValues: follows.map { id in
                let local = AlertMode(rawValue: SharedStore.alertMode(id)) ?? .instant
                return (id, local)
            })
            let actual = Set(status.stories)
            let desired = Set(status.dailySupported ? follows : follows.filter { desiredModes[$0] == .instant })
            let remove = actual.subtracting(desired)
            let add = Array(desired.subtracting(actual))
            var confirmed = actual
            var confirmedModes = status.modes

            for id in remove {
                guard version == alertIntentVersion else { break }
                _ = await API.alerts("unfollow", token: token, storyId: id)
            }
            for mode in AlertMode.allCases {
                let ids = add.filter { desiredModes[$0] == mode }
                for start in stride(from: 0, to: ids.count, by: 100) {
                    guard version == alertIntentVersion else { break }
                    let chunk = Array(ids[start..<min(start + 100, ids.count)])
                    _ = await API.alerts("follow", token: token, storyIds: chunk, mode: mode)
                }
            }
            let changeMode = desired.intersection(actual).filter { (confirmedModes[$0] ?? .instant) != desiredModes[$0] }
            for id in changeMode {
                guard version == alertIntentVersion else { break }
                _ = await API.alerts("mode", token: token, storyId: id, mode: desiredModes[id])
            }
            guard version == alertIntentVersion else { continue }
            if !remove.isEmpty || !add.isEmpty || !changeMode.isEmpty {
                let updated = await API.alertStatus(token: token)
                guard version == alertIntentVersion else { continue }
                guard let updated else {
                    serverAlertState.removeAll()
                    serverAlertModes.removeAll()
                    return
                }
                confirmed = Set(updated.stories)
                confirmedModes = updated.modes
                dailyAlertsSupported = updated.dailySupported
            }

            var states = [String: Bool]()
            var modes = [String: AlertMode]()
            for id in follows where confirmed.contains(id) == desired.contains(id) {
                guard let requested = desiredModes[id] else { continue }
                if !confirmed.contains(id) {
                    // Old servers represent a mute by removing the subscription.
                    states[id] = false
                    modes[id] = requested
                } else if (confirmedModes[id] ?? .instant) == requested {
                    states[id] = requested != .mute
                    modes[id] = requested
                }
            }
            serverAlertState = states
            serverAlertModes = modes
            return // Unconfirmed changes remain local and retry on the next foreground sync.
        }
        serverAlertState.removeAll()
        serverAlertModes.removeAll()
        dailyAlertsSupported = false
    }
}

/// The last feed the app fetched, kept in Caches so a launch without network still shows news.
enum FeedCache {
    private static var url: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "now.json")
    }

    static func save(_ data: Data, at date: Date) {
        try? data.write(to: url, options: .atomic)
        try? FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: url.path)
    }

    static func load() -> (feed: NowResponse, at: Date)? {
        guard let data = try? Data(contentsOf: url),
              let feed = try? ISODate.decoder.decode(NowResponse.self, from: data) else { return nil }
        let at = (try? FileManager.default.attributesOfItem(atPath: url.path)[.modificationDate] as? Date) ?? .distantPast
        return (feed, at)
    }
}
