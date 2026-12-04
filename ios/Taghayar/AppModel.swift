import SwiftUI
import UserNotifications

enum Tab: Hashable { case now, spending, archive, following }

/// One place for what the screens share: the feed, follows, read lines and alert state.
@Observable
final class AppModel {
    // Feed
    var feed: NowResponse? = FeedCache.load()?.feed
    var feedError = false
    var loadingFeed = false
    /// When the feed on screen was fetched. Survives launches with the cached copy.
    var feedUpdatedAt: Date? = FeedCache.load()?.at
    /// The last refresh failed while an older feed is on screen.
    var feedStale = false
    /// A newer feed fetched in the background that brings stories the reader has not seen;
    /// it waits behind the «قصص جديدة» pill so the page does not jump under the reader.
    var pendingFeed: NowResponse?
    var pendingNewCount = 0
    /// Stories that arrived with the last refresh, marked «جديدة» until the next one.
    var freshStoryIds: Set<String> = []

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

    // MARK: Feed

    /// `quietly`: a background refresh (returning to the app). New stories then wait behind the
    /// pill instead of reshuffling the page; a pull or a first load shows them at once.
    func loadFeed(quietly: Bool = false) async {
        loadingFeed = true
        defer { loadingFeed = false }
        do {
            let (fresh, data) = try await API.nowWithData()
            let now = Date.now
            FeedCache.save(data, at: now)
            feedUpdatedAt = now
            feedError = false
            feedStale = false
            let known = Set((feed?.stories ?? []).map(\.id))
            let added = fresh.stories.filter { !known.contains($0.id) }.count
            if quietly, feed != nil, added > 0 {
                pendingFeed = fresh
                pendingNewCount = added
            } else {
                freshStoryIds = feed == nil ? [] : Self.newIds(in: fresh, comparedTo: feed)
                feed = fresh
                pendingFeed = nil
                pendingNewCount = 0
            }
        } catch {
            feedError = feed == nil
            feedStale = feed != nil
        }
    }

    /// The pill was tapped: show the waiting feed.
    func showPendingFeed() {
        guard let pendingFeed else { return }
        freshStoryIds = Self.newIds(in: pendingFeed, comparedTo: feed)
        feed = pendingFeed
        self.pendingFeed = nil
        pendingNewCount = 0
    }

    private static func newIds(in fresh: NowResponse, comparedTo old: NowResponse?) -> Set<String> {
        let known = Set((old?.stories ?? []).map(\.id))
        return Set(fresh.stories.map(\.id).filter { !known.contains($0) })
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
        return row.developments.filter { $0.fetchedAt > line }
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
        readVersion += 1
        API.count("followed")
        if let token = deviceToken { Task { await API.alerts("follow", token: token, storyId: id) } }
        Task { await loadFollowed() }
        if alertStatus == .notDetermined && !SharedStore.askedForAlerts { askForAlerts = true }
    }

    func unfollow(_ id: String) {
        Task { await unfollowNow(id) }
    }

    /// Awaitable, so an alert action that started the app in the background can finish
    /// telling the server before iOS suspends it. A failed request is caught by `reconcile`.
    func unfollowNow(_ id: String) async {
        SharedStore.forget(id)
        follows = SharedStore.follows
        followedRows[id] = nil
        readVersion += 1
        if let token = deviceToken { await API.alerts("unfollow", token: token, storyId: id) }
        await AlertAction.clearDelivered(storyId: id)
        await updateBadge()
    }

    func loadFollowed() async {
        guard let rows = try? await API.followed(follows) else { return }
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
        deviceToken = token
        SharedStore.deviceToken = token
        Task { await reconcile(token: token) }
    }

    /// The device is the source of truth for follows: the server gets what it is missing
    /// and drops what the reader stopped following, whatever request failed before.
    func reconcile(token: String) async {
        guard let onServer = await API.alertedStories(token: token) else {
            // Status unknown (alerts off, offline): at least make sure every follow is there.
            if !follows.isEmpty { await API.alerts("follow", token: token, storyIds: Array(follows.prefix(100))) }
            return
        }
        let local = Set(follows)
        for id in onServer where !local.contains(id) {
            await API.alerts("unfollow", token: token, storyId: id)
        }
        let missing = follows.filter { !onServer.contains($0) }
        if !missing.isEmpty { await API.alerts("follow", token: token, storyIds: Array(missing.prefix(100))) }
    }

    func updateBadge() async {
        // Launched in the background by an alert action, the rows aren't loaded yet:
        // counting now would wrongly clear the badge.
        if !follows.isEmpty && followedRows.isEmpty { return }
        try? await UNUserNotificationCenter.current().setBadgeCount(unreadStories.count)
    }

    /// From an alert tap or «افتح عند ما استجد».
    func open(storyId: String) {
        tab = .now
        nowPath = [storyId]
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
