import SwiftUI
import WebKit

/// «نبض الإنفاق» stays the site's page for now: its charts are built server-side from SAMA data.
/// The site's own header, tabs and footer are hidden, since the app has its own.
struct SpendingView: View {
    var body: some View {
        NavigationStack {
            WebPage(url: API.spendingPage)
                .ignoresSafeArea(edges: .bottom)
                .background(Theme.paper)
                .navigationTitle("نبض الإنفاق")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

private struct WebPage: UIViewRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator(home: url) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // Through the CSSOM: the site's CSP forbids injected <style> blocks.
        let js = "document.querySelectorAll('header.masthead,footer.footer').forEach(function(e){e.style.setProperty('display','none','important')});"
        config.userContentController.addUserScript(
            WKUserScript(source: js, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = UIColor(Theme.paper)
        web.navigationDelegate = context.coordinator
        context.coordinator.web = web
        // Pull to refresh, as on the other tabs.
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.pulled(_:)), for: .valueChanged)
        web.scrollView.refreshControl = refresh
        web.load(URLRequest(url: url))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    /// Stays on the spending pages; anything else (a story, a source) opens in Safari.
    final class Coordinator: NSObject, WKNavigationDelegate {
        let home: URL
        weak var web: WKWebView?
        init(home: URL) { self.home = home }

        @objc func pulled(_ control: UIRefreshControl) {
            guard let web else { return control.endRefreshing() }
            web.reload()
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            webView.scrollView.refreshControl?.endRefreshing()
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            webView.scrollView.refreshControl?.endRefreshing()
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            webView.scrollView.refreshControl?.endRefreshing()
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let target = action.request.url else { return .cancel }
            let sameSite = target.host == home.host && target.port == home.port
            if sameSite && target.path.hasPrefix("/spending") { return .allow }
            if action.navigationType == .linkActivated {
                await UIApplication.shared.open(target)
                return .cancel
            }
            return sameSite ? .allow : .cancel
        }
    }
}
