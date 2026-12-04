import SwiftUI
import UIKit
import UserNotifications
import UserNotificationsUI
import os

private let log = Logger(subsystem: "com.taghayar.app.notify", category: "card")

/// Long-press on a follow alert shows `AlertCard` instead of the plain title and body.
final class NotificationViewController: UIViewController, UNNotificationContentExtension {
    private var host: UIHostingController<AnyView>?

    override func viewDidLoad() {
        super.viewDidLoad()
        Plex.register()
        view.backgroundColor = .clear
    }

    func didReceive(_ notification: UNNotification) {
        let info = notification.request.content.userInfo
        guard let payload = AlertPayload(userInfo: info) else {
            log.error("payload not readable: \(String(describing: info.keys), privacy: .public)")
            return
        }
        log.info("card for story \(payload.storyId, privacy: .public), devs \(payload.devs.count)")
        let card = AlertCard(payload: payload, readUpTo: SharedStore.readUpTo(payload.storyId))
        show(AnyView(card))
    }

    /// «قرأتها» works without opening the app: the read line moves here, the story's
    /// alerts leave the lock screen, and the app catches up the next time it runs.
    func didReceive(_ response: UNNotificationResponse) async -> UNNotificationContentExtensionResponseOption {
        let info = response.notification.request.content.userInfo
        if response.actionIdentifier == AlertAction.read, let payload = AlertPayload(userInfo: info),
           let upTo = payload.newestFetch {
            SharedStore.markRead(payload.storyId, upTo: upTo)
            await AlertAction.clearDelivered(storyId: payload.storyId)
        }
        return .dismissAndForwardAction
    }

    private func show(_ content: AnyView) {
        host?.view.removeFromSuperview()
        host?.removeFromParent()
        let h = UIHostingController(rootView: content)
        h.view.backgroundColor = .clear
        addChild(h)
        view.addSubview(h.view)
        h.view.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            h.view.topAnchor.constraint(equalTo: view.topAnchor),
            h.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            h.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            h.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        h.didMove(toParent: self)
        host = h
        fitHeight()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        fitHeight()
    }

    /// The card is as tall as its text; the system sizes the panel from this.
    private func fitHeight() {
        guard let host else { return }
        let width = view.bounds.width > 0 ? view.bounds.width : 360
        let height = host.sizeThatFits(in: CGSize(width: width, height: .greatestFiniteMagnitude)).height
        log.debug("fit width \(width) height \(height)")
        if abs(preferredContentSize.height - height) > 0.5 {
            preferredContentSize = CGSize(width: width, height: height)
        }
    }
}
