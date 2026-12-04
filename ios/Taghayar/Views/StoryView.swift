import SwiftUI

/// One story: what arrived since the reader's read line on top, then the line, then the rest.
struct StoryView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    let id: String

    @State private var detail: StoryDetail?
    @State private var failed = false

    var body: some View {
        ScrollView {
            if let detail {
                content(detail)
                    .padding(.horizontal, 18)
                    .padding(.bottom, 24)
            } else if failed {
                VStack(spacing: 10) {
                    Text("تعذّر فتح القصة").font(.plex(17, bold: true))
                    Button("حاول مرة أخرى") { Task { await load() } }.font(.plex(15, bold: true))
                }
                .padding(.top, 80)
            } else {
                ProgressView().padding(.top, 80)
            }
        }
        .background(Theme.paper)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                ShareLink(item: API.storyPage(id)) { Image(systemName: "square.and.arrow.up") }
                    .accessibilityLabel("شارك القصة")
            }
        }
        .safeAreaInset(edge: .bottom) {
            if let detail, !newDevs(detail).isEmpty, model.isFollowing(id) {
                PrimaryButton(title: "قرأت ما استجد") {
                    if let newest = detail.developments.map(\.fetchedAt).max() {
                        model.markRead(id, upTo: newest)
                    }
                }
                .padding(.horizontal, 18).padding(.top, 10).padding(.bottom, 6)
                .background(Theme.paper.opacity(0.96))
            }
        }
        .task { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        do {
            detail = try await API.story(id)
            failed = false
        } catch {
            failed = detail == nil
        }
    }

    private func newDevs(_ d: StoryDetail) -> [Development] {
        guard model.isFollowing(id), let line = model.readUpTo(id) else { return [] }
        return d.developments.filter { $0.fetchedAt > line }.reversed()
    }

    @ViewBuilder private func content(_ d: StoryDetail) -> some View {
        let new = newDevs(d)
        let newIds = Set(new.map(\.id))
        let old = Array(d.developments.filter { !newIds.contains($0.id) }.reversed())
        let following = model.isFollowing(id)

        VStack(alignment: .leading, spacing: 0) {
            Text(d.title)
                .font(.plex(22, bold: true, relativeTo: .title2))
                .foregroundStyle(Theme.ink)
                .padding(.top, 4).padding(.bottom, 6)
                .accessibilityAddTraits(.isHeader)
            Meta(parts: [Words.outlets(d.outlets), Words.devs(d.developments.count), "بدأت \(Words.clock(d.createdAt))"])
                .padding(.bottom, 12)
            FollowBar(id: id, newest: d.developments.map(\.fetchedAt).max())
                .padding(.bottom, 16)

            if !new.isEmpty {
                Marker(text: "منذ قراءتك · \(Words.devs(new.count))", strong: true)
                ForEach(new) { dev in EventView(dev: dev, isNew: true) { open(dev) } }
            }
            if following, !new.isEmpty, let last = old.first {
                Marker(text: "قرأت حتى هنا · \(Words.clock(last.at))", strong: false)
            }
            ForEach(old) { dev in EventView(dev: dev, isNew: false) { open(dev) } }
        }
    }

    private func open(_ dev: Development) {
        if let s = dev.url, let url = URL(string: s) { openURL(url) }
    }
}

private struct Marker: View {
    let text: String
    let strong: Bool

    var body: some View {
        HStack(spacing: 8) {
            Text(text).font(.plex(12.5, bold: true, relativeTo: .caption))
            Rectangle().frame(height: 1).opacity(0.35)
        }
        .foregroundStyle(strong ? Theme.green : Theme.muted)
        .padding(.bottom, 8)
    }
}

private struct EventView: View {
    let dev: Development
    let isNew: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 10) {
                Circle()
                    .strokeBorder(isNew ? Theme.green : Color(hex: 0x9AA79F), lineWidth: 2)
                    .background(Circle().fill(isNew ? Theme.green : Theme.paper))
                    .frame(width: 12, height: 12)
                    .padding(.top, 5)
                VStack(alignment: .leading, spacing: 2) {
                    (Text(Words.clock(dev.at)).bold().foregroundColor(Theme.ink) + Text(" · \(dev.source)"))
                        .font(.plex(12.5, relativeTo: .caption)).foregroundStyle(Theme.muted)
                    Text(dev.title)
                        .font(.plex(15, bold: true, relativeTo: .body))
                        .foregroundStyle(Theme.ink)
                        .multilineTextAlignment(.leading)
                    if let summary = dev.summary {
                        Text(summary)
                            .font(.plex(13.5, relativeTo: .subheadline))
                            .foregroundStyle(Color(hex: 0x3C4A42))
                            .lineSpacing(3)
                            .lineLimit(isNew ? 4 : 2)
                            .multilineTextAlignment(.leading)
                            .padding(.top, 2)
                    }
                    if !dev.repeats.isEmpty {
                        Text("ونقله أيضًا: \(Set(dev.repeats.map(\.source)).sorted().joined(separator: "، "))")
                            .font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.muted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(isNew ? 11 : 0)
            .padding(.bottom, isNew ? 0 : 14)
            .background {
                if isNew {
                    RoundedRectangle(cornerRadius: 10).fill(Theme.card)
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(Theme.rule))
                }
            }
            .padding(.bottom, isNew ? 10 : 0)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(dev.url == nil ? "" : "يفتح الخبر لدى \(dev.source)")
    }
}

private struct FollowBar: View {
    @Environment(AppModel.self) private var model
    let id: String
    let newest: Date?

    var body: some View {
        if model.isFollowing(id) {
            HStack {
                Image(systemName: model.alertStatus == .authorized ? "bell.fill" : "bookmark.fill")
                    .foregroundStyle(Theme.green)
                VStack(alignment: .leading, spacing: 0) {
                    Text("تتابعها").font(.plex(14, bold: true)).foregroundStyle(Theme.green)
                    Text(status).font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.muted)
                }
                Spacer()
                Button("إيقاف") { model.unfollow(id) }
                    .font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                    .accessibilityLabel("أوقف متابعة القصة")
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.rule))
        } else {
            PrimaryButton(title: "تابع هذه القصة") { model.follow(id, newest: newest) }
        }
    }

    private var status: String {
        switch model.alertStatus {
        case .authorized, .provisional, .ephemeral: "يصلك تنبيه عند كل تطور"
        case .denied: "التنبيهات مطفأة من إعدادات الجهاز"
        default: "دون تنبيهات"
        }
    }
}
