import UserNotifications

/// The follow alert's category and its three actions (the server sets `category`).
enum AlertAction {
    static let category = "STORY_UPDATE"
    static let digestCategory = "DAILY_DIGEST"
    static let read = "READ"
    static let open = "OPEN"
    static let stop = "STOP"

    static func register() {
        let read = UNNotificationAction(identifier: read, title: "قرأتها", options: [],
                                        icon: UNNotificationActionIcon(systemImageName: "checkmark"))
        let open = UNNotificationAction(identifier: open, title: "افتح عند ما استجد", options: [.foreground],
                                        icon: UNNotificationActionIcon(systemImageName: "arrow.up.forward.app"))
        let stop = UNNotificationAction(identifier: stop, title: "أوقف تنبيهات هذه القصة", options: [.destructive],
                                        icon: UNNotificationActionIcon(systemImageName: "bell.slash"))
        let cat = UNNotificationCategory(identifier: category, actions: [read, open, stop], intentIdentifiers: [],
                                         options: [])
        let digest = UNNotificationCategory(identifier: digestCategory, actions: [], intentIdentifiers: [], options: [])
        UNUserNotificationCenter.current().setNotificationCategories([cat, digest])
    }

    static func isDigest(_ notification: UNNotification) -> Bool {
        notification.request.content.categoryIdentifier == digestCategory
    }

    /// Removes every delivered alert of one story (they share thread-id `story-<id>`).
    static func clearDelivered(storyId: String) async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications()
            .filter { $0.request.content.threadIdentifier == "story-\(storyId)" || ($0.request.content.userInfo["storyId"] as? String) == storyId }
            .map(\.request.identifier)
        center.removeDeliveredNotifications(withIdentifiers: ids)
    }
}
