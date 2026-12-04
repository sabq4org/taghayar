import SwiftUI
import UserNotifications

@main
struct TaghayarApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase

    init() { Plex.register() }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(delegate.model)
                .arabic()
                .tint(Theme.green)
                .onChange(of: phase, initial: true) { _, p in
                    guard p == .active else { return }
                    SharedStore.noteOpen()
                    delegate.model.reloadFromStore()
                    Task {
                        await delegate.model.refreshAlertStatus()
                        async let a: () = delegate.model.loadFeed(quietly: true)
                        async let b: () = delegate.model.loadFollowed()
                        _ = await (a, b)
                    }
                }
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let model = AppModel()

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        AlertAction.register()
        #if DEBUG
        seedForTesting()
        #endif
        return true
    }

    #if DEBUG
    /// Simulator testing only: `-seedRead <storyId>=<ISO>` follows a story with its read line
    /// at that time, as if the reader had followed it then (see scripts/apns-preview.js).
    private func seedForTesting() {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: "-seedRead"), i + 1 < args.count else { return }
        let parts = args[i + 1].split(separator: "=", maxSplits: 1).map(String.init)
        guard parts.count == 2, let date = ISODate.parse(parts[1]) else { return }
        var follows = SharedStore.follows
        if !follows.contains(parts[0]) { follows.insert(parts[0], at: 0); SharedStore.follows = follows }
        SharedStore.forgetReadLine(parts[0])
        SharedStore.markRead(parts[0], upTo: date)
        model.reloadFromStore()
    }
    #endif

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        model.gotToken(deviceToken.map { String(format: "%02x", $0) }.joined())
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        print("remote notifications unavailable: \(error.localizedDescription)")
    }

    // An alert while the app is open still shows, so the reader sees what moved.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async
        -> UNNotificationPresentationOptions {
        Task { await model.loadFollowed() }
        return [.banner, .list, .sound]
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        guard let payload = AlertPayload(userInfo: response.notification.request.content.userInfo) else { return }
        switch response.actionIdentifier {
        case AlertAction.read:
            API.count("dev_read")
            if let upTo = payload.newestFetch { model.markRead(payload.storyId, upTo: upTo) }
        case AlertAction.stop:
            await model.unfollowNow(payload.storyId)
        case UNNotificationDismissActionIdentifier:
            break
        default: // tap, or «افتح عند ما استجد»
            API.count("alert_opened")
            model.reloadFromStore()
            model.open(storyId: payload.storyId)
        }
    }
}
