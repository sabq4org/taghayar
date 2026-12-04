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
        static let askedForAlerts = "askedForAlerts"
        static let alertPreferences = "alertPreferences" // [storyId: Bool], false means muted
        static let alertModes = "alertModes" // [storyId: String], instant/daily/mute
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
        setAlertMode(storyId, mode: nil)
    }

    /// Records this visit and returns the start of the preceding one, including across launches.
    static func noteOpen(now: Date = .now) -> Date? {
        let last = defaults.double(forKey: Key.lastOpen)
        defaults.set(now.timeIntervalSince1970, forKey: Key.lastOpen)
        return last > 0 ? Date(timeIntervalSince1970: last) : nil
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

    static func alertPreference(_ storyId: String) -> Bool? {
        (defaults.dictionary(forKey: Key.alertPreferences) as? [String: Bool])?[storyId]
    }

    static func setAlertPreference(_ storyId: String, enabled: Bool?) {
        var all = defaults.dictionary(forKey: Key.alertPreferences) as? [String: Bool] ?? [:]
        if let enabled { all[storyId] = enabled } else { all[storyId] = nil }
        defaults.set(all, forKey: Key.alertPreferences)
    }

    /// The mode is kept separately from the legacy boolean so an old install
    /// remains instant while a newer server can persist daily per follow.
    static func alertMode(_ storyId: String) -> String {
        if let mode = (defaults.dictionary(forKey: Key.alertModes) as? [String: String])?[storyId] {
            return mode
        }
        return alertPreference(storyId) == false ? "mute" : "instant"
    }

    static func setAlertMode(_ storyId: String, mode: String?) {
        var all = defaults.dictionary(forKey: Key.alertModes) as? [String: String] ?? [:]
        if let mode { all[storyId] = mode } else { all[storyId] = nil }
        defaults.set(all, forKey: Key.alertModes)
        if let mode {
            setAlertPreference(storyId, enabled: mode != "mute")
        }
    }
}
