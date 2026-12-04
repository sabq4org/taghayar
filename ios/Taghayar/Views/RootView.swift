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
        (Text(joined) + Text(highlight.map { " · \($0)" } ?? "").foregroundColor(Theme.brandInk).bold())
            .font(.plex(12, relativeTo: .caption))
            .foregroundStyle(Theme.muted)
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
                .background(Theme.brand, in: RoundedRectangle(cornerRadius: 13))
        }
        .buttonStyle(.plain)
    }
}
