import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        TabView(selection: $model.tab) {
            // The site's order: يتحرك الآن، نبض الإنفاق، الأرشيف، أتابعها.
            NowView()
                .tabItem { Label("يتحرك الآن", systemImage: "waveform.path.ecg") }
                .tag(Tab.now)
            SpendingView()
                .tabItem { Label("نبض الإنفاق", systemImage: "chart.bar") }
                .tag(Tab.spending)
            ArchiveView()
                .tabItem { Label("الأرشيف", systemImage: "archivebox") }
                .tag(Tab.archive)
            FollowingView()
                .tabItem { Label("أتابعها", systemImage: "bookmark") }
                .badge(model.unreadStories.count)
                .tag(Tab.following)
        }
        .sheet(isPresented: $model.askForAlerts) {
            PermissionSheet()
                .presentationDetents([.height(480), .large])
                .presentationDragIndicator(.visible)
                .arabic()
        }
    }
}

/// Shared look for the small grey line under titles.
struct Meta: View {
    let parts: [String]
    var highlight: String? = nil

    var body: some View {
        let joined = parts.joined(separator: " · ")
        (Text(joined) + Text(highlight.map { " · \($0)" } ?? "").foregroundColor(Theme.green).bold())
            .font(.plex(12, relativeTo: .caption))
            .foregroundStyle(Theme.muted)
    }
}

/// Developments per hour over the last six hours; in RTL the newest hour sits on the left.
struct PulseBars: View {
    let hourly: [Int]
    var showsLabel = true

    var body: some View {
        let peak = max(1, hourly.max() ?? 1)
        VStack(spacing: 4) {
            HStack(alignment: .bottom, spacing: 2) {
                ForEach(Array(hourly.enumerated()), id: \.offset) { _, n in
                    RoundedRectangle(cornerRadius: 1.5)
                        .fill(n > 0 ? Theme.green : Theme.rule)
                        .frame(width: 5, height: max(2, 24 * CGFloat(n) / CGFloat(peak)))
                }
            }
            .frame(height: 26, alignment: .bottom)
            if showsLabel {
                Text("6 ساعات").font(.plex(10, relativeTo: .caption2)).foregroundStyle(Theme.muted)
            }
        }
        .frame(width: 46)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(Words.devs(hourly.reduce(0, +))) في آخر 6 ساعات")
    }
}

struct PrimaryButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.plex(16, bold: true))
                .foregroundStyle(.white)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 14)
                .background(Theme.green, in: RoundedRectangle(cornerRadius: 13))
        }
        .buttonStyle(.plain)
    }
}
