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

    private static let babyBlueOverrides = """
    :root {
      --paper: #F7FAFD !important;
      --ink: #14283F !important;
      --muted: #485C70 !important;
      --rule: #D6E1ED !important;
      --green: #234775 !important;
      --dark: #172F54 !important;
      --mint: #93C5FD !important;
      --soft: #E8F1FC !important;
      --c1: #234775 !important;
      --c0: #D6E1ED !important;
      --bar: #93C5FD !important;
      --bar-strong: #234775 !important;
    }
    body { background: #F7FAFD !important; color: #14283F !important; }
    .masthead, .footer { background: #F7FAFD !important; }
    .pulse-hero { background: #234775 !important; }
    .ph-label { color: #E8F1FC !important; }
    .ph-label .tag { background: #93C5FD !important; color: #172F54 !important; }
    .ph-change, .ph-stats span { color: #E8F1FC !important; }
    .ph-reading { border-top-color: #93C5FD !important; }
    .ph-reading p { color: #E8F1FC !important; }
    .ph-stats > div { background: #FFFFFF24 !important; }
    .ph-stats small { color: #D6E1ED !important; }
    .panel-s { background: #FFFFFF !important; border-color: #D6E1ED !important; }
    .chart .grid { stroke: #D6E1ED !important; }
    .chart .base { stroke: #B8C9DA !important; }
    .chart .bar.last rect:not(.hit) { fill: #234775 !important; stroke: #14283F !important; }
    .chart .pt.city { fill: #234775 !important; stroke: #F7FAFD !important; }
    .pattern { background: #E8F1FC !important; border-inline-start-color: #93C5FD !important; }
    .hl { background: #E8F1FC !important; }
    table.cities thead th, .as-table thead th { background: #E8F1FC !important; }
    details.more-cities summary, details.as-table summary,
    .datacard dt, .datacard a { color: #234775 !important; }
    """

    func makeCoordinator() -> Coordinator { Coordinator(home: url) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // Through a constructed stylesheet: the site's CSP forbids injected <style> blocks.
        let hideChrome = "document.querySelectorAll('header.masthead,footer.footer').forEach(function(e){e.style.setProperty('display','none','important')});"
        config.userContentController.addUserScript(
            WKUserScript(source: hideChrome, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        if Theme.usesBabyBlue, let encodedURL = try? JSONEncoder().encode(url.absoluteString) {
            let pageURL = String(decoding: encodedURL, as: UTF8.self)
            let babyBlueScript = """
            (() => {
              if (location.origin !== new URL(\(pageURL)).origin) return;
              if (location.pathname !== '/spending' && !location.pathname.startsWith('/spending/')) return;
              const sheet = new CSSStyleSheet();
              sheet.replaceSync(`\(Self.babyBlueOverrides)`);
              document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
            })();
            """
            config.userContentController.addUserScript(
                WKUserScript(source: babyBlueScript, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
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
