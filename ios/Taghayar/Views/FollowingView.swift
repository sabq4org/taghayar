import SwiftUI

/// «أتابعها»: followed stories, the ones with something new first.
struct FollowingView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.followingPath) {
            List {
                Section {
                    BrandBar().listRowSeparator(.hidden)
                    Text("أتابعها")
                        .font(.plex(32, bold: true, relativeTo: .largeTitle))
                        .foregroundStyle(Theme.ink)
                        .listRowSeparator(.hidden)
                        .accessibilityAddTraits(.isHeader)
                    alertsRow.listRowSeparator(.hidden)
                }
                .listRowBackground(Theme.paper)
                if model.follows.isEmpty {
                    Text("لا تتابع أي قصة بعد. افتح قصة واضغط «تابع هذه القصة»، فتظهر هنا مع ما يستجد فيها.")
                        .font(.plex(15)).foregroundStyle(Theme.muted)
                        .listRowSeparator(.hidden)
                        .listRowBackground(Theme.paper)
                } else {
                    ForEach(ordered, id: \.self) { id in
                        NavigationLink(value: id) { FollowedRowView(id: id) }
                            .listRowBackground(Theme.paper)
                            .swipeActions {
                                Button("إلغاء المتابعة", role: .destructive) { model.unfollow(id) }
                            }
                    }
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .background(Theme.paper)
            .refreshable { await model.loadFollowed() }
            .navigationTitle("أتابعها")
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { StoryView(id: $0) }
        }
    }

    private var ordered: [String] {
        let unread = Set(model.unreadStories)
        return model.follows.filter { unread.contains($0) } + model.follows.filter { !unread.contains($0) }
    }

    @ViewBuilder private var alertsRow: some View {
        switch model.alertStatus {
        case .denied:
            VStack(alignment: .leading, spacing: 6) {
                Text("التنبيهات مطفأة لهذا التطبيق من إعدادات الجهاز.").font(.plex(14)).foregroundStyle(Theme.muted)
                Button("افتح الإعدادات") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
                .font(.plex(14, bold: true))
            }
        case .notDetermined where !model.follows.isEmpty:
            Button("فعّل التنبيهات لما تتابعه") { model.askForAlerts = true }
                .font(.plex(14, bold: true))
        default:
            EmptyView()
        }
    }
}

private struct FollowedRowView: View {
    @Environment(AppModel.self) private var model
    let id: String

    var body: some View {
        let row = model.followedRows[id]
        let new = model.unread(id)
        VStack(alignment: .leading, spacing: 4) {
            Text(row?.title ?? "…")
                .font(.plex(15.5, bold: true, relativeTo: .headline)).foregroundStyle(Theme.ink)
            if let latest = row?.developments.first {
                Text(latest.title).font(.plex(13.5, relativeTo: .subheadline)).foregroundStyle(Theme.ink).lineLimit(2)
                if new.isEmpty {
                    Meta(parts: [row?.developments.count == 1 ? "قرأت بداية القصة" : "قرأت آخر تطور", Words.ago(latest.at)])
                } else {
                    Meta(parts: [Words.ago(latest.at)], highlight: "\(Words.devs(new.count)) منذ قراءتك")
                }
            }
        }
        .padding(.vertical, 6)
    }
}
