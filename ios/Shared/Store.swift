import Foundation

/// What the reader follows and how far they have read, shared with the notification
/// extension through the app group, so «قرأتها» on the lock screen and the app agree.
/// Nothing here leaves the device except the followed story ids (to the alert service).
enum SharedStore {
    static let group = "group.com.taghayar.app"
    private static var defaults: UserDefaults { UserDefaults(suiteName: group) ?? .standard }

    private enum Key {
        static let follows = "follows" // [String], newest follow first
        static let readUpTo = "readUpTo" // [storyId: seconds since 1970] of the newest development seen
        static let lastOpen = "lastOpen"
        static let previousOpen = "previousOpen"
        static let askedForAlerts = "askedForAlerts"
    }

    static var follows: [String] {
        get { defaults.stringArray(forKey: Key.follows) ?? [] }
        set { defaults.set(newValue, forKey: Key.follows) }
    }

    static func readUpTo(_ storyId: String) -> Date? {
        let all = defaults.dictionary(forKey: Key.readUpTo) as? [String: Double] ?? [:]
        return all[storyId].map(Date.init(timeIntervalSince1970:))
    }

    /// Moves the read line forward only; an older alert can never un-read a story.
    static func markRead(_ storyId: String, upTo date: Date) {
        var all = defaults.dictionary(forKey: Key.readUpTo) as? [String: Double] ?? [:]
        let t = date.timeIntervalSince1970
        if let old = all[storyId], old >= t { return }
        all[storyId] = t
        defaults.set(all, forKey: Key.readUpTo)
    }

    static func forgetReadLine(_ storyId: String) {
        var all = defaults.dictionary(forKey: Key.readUpTo) as? [String: Double] ?? [:]
        all[storyId] = nil
        defaults.set(all, forKey: Key.readUpTo)
    }

    static func forget(_ storyId: String) {
        var all = defaults.dictionary(forKey: Key.readUpTo) as? [String: Double] ?? [:]
        all[storyId] = nil
        defaults.set(all, forKey: Key.readUpTo)
        follows.removeAll { $0 == storyId }
    }

    /// The open before this one, for «منذ فتحك الأخير». Opens closer than ten minutes apart count as one.
    static func noteOpen(now: Date = .now) {
        let last = defaults.double(forKey: Key.lastOpen)
        if last == 0 || now.timeIntervalSince1970 - last > 600 {
            if last > 0 { defaults.set(last, forKey: Key.previousOpen) }
        }
        defaults.set(now.timeIntervalSince1970, forKey: Key.lastOpen)
    }

    static var previousOpen: Date? {
        let t = defaults.double(forKey: Key.previousOpen)
        return t > 0 ? Date(timeIntervalSince1970: t) : nil
    }

    /// Kept across launches: an alert action can start the app in the background, before
    /// iOS hands over the token again, and «أوقف تنبيهات هذه القصة» needs it right away.
    static var deviceToken: String? {
        get { defaults.string(forKey: "deviceToken") }
        set { defaults.set(newValue, forKey: "deviceToken") }
    }

    static var askedForAlerts: Bool {
        get { defaults.bool(forKey: Key.askedForAlerts) }
        set { defaults.set(newValue, forKey: Key.askedForAlerts) }
    }
}
