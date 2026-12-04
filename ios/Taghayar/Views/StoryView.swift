import SwiftUI

/// One story, laid out like the site's story page: «آخر ما ورد», «تسلسل القصة» with each
/// source and its link, «من غطّاها», and «كيف جمعنا القصة؟». The app adds the reader's
/// read line: what arrived since they last read sits on top of the timeline.
struct StoryView: View {
    @Environment(AppModel.self) private var model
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
                .frame(maxWidth: .infinity)
                .padding(.top, 80)
            } else {
                preview
                    .padding(.horizontal, 18)
                    .padding(.bottom, 24)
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
                    API.count("dev_read")
                    if let newest = detail.developments.map(\.fetchedAt).max() {
                        model.markRead(id, upTo: newest)
                    }
                }
                .padding(.horizontal, 18).padding(.top, 10).padding(.bottom, 6)
                .background(Theme.paper.opacity(0.96))
            }
        }
        .task {
            API.count("story_opened")
            await load()
        }
        .refreshable { await load() }
    }

    private func load() async {
        if detail == nil { detail = model.storyCache[id] }
        do {
            let fresh = try await API.story(id)
            detail = fresh
            model.storyCache[id] = fresh
            failed = false
        } catch {
            failed = detail == nil
        }
    }

    /// While the story loads: what the card already showed (title, latest development), so the
    /// page opens at once instead of on a blank screen; the timeline follows.
    @ViewBuilder private var preview: some View {
        let card = model.feed?.stories.first { $0.id == id }
        let title = card?.title ?? model.followedRows[id]?.title
        VStack(alignment: .leading, spacing: 0) {
            if let title {
                Text("يتحرك الآن").font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                    .padding(.top, 4)
                Text(title)
                    .font(.plex(26, bold: true, relativeTo: .title))
                    .foregroundStyle(Theme.ink)
                    .padding(.top, 6).padding(.bottom, 14)
                    .accessibilityAddTraits(.isHeader)
                FollowHead(id: id, newest: card.map { $0.devsFetchedAt ?? $0.latest.fetchedAt }).padding(.bottom, 18)
            }
            if let card {
                VStack(alignment: .leading, spacing: 10) {
                    Text("آخر ما ورد").font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundStyle(Theme.mint)
                    Text(card.latest.title).font(.plex(20, relativeTo: .title3)).foregroundStyle(.white)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("آخر تطور \(Words.ago(card.latest.at)) / \(Words.outlets(card.outlets)) / \(Words.devs(card.developments))")
                        .font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.onGreenMuted)
                        .padding(.top, 4)
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.green, in: RoundedRectangle(cornerRadius: 18))
                .padding(.bottom, 26)
            }
            if title != nil {
                Text("تسلسل القصة").font(.plex(22, bold: true, relativeTo: .title2)).foregroundStyle(Theme.ink)
                    .padding(.bottom, 14)
            }
            ProgressView().frame(maxWidth: .infinity).padding(.top, title == nil ? 80 : 8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func newDevs(_ d: StoryDetail) -> [Development] {
        guard model.isFollowing(id), let line = model.readUpTo(id) else { return [] }
        return d.developments.filter { $0.fetchedAt > line }.reversed()
    }

    @ViewBuilder private func content(_ d: StoryDetail) -> some View {
        let new = newDevs(d)
        let newIds = Set(new.map(\.id))
        let old = Array(d.developments.filter { !newIds.contains($0.id) }.reversed())
        let newest = d.developments.map(\.fetchedAt).max()

        VStack(alignment: .leading, spacing: 0) {
            Text("يتحرك الآن").font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                .padding(.top, 4)
            Text(d.title)
                .font(.plex(26, bold: true, relativeTo: .title))
                .foregroundStyle(Theme.ink)
                .padding(.top, 6).padding(.bottom, 14)
                .accessibilityAddTraits(.isHeader)

            FollowHead(id: id, newest: newest).padding(.bottom, 18)

            if let latest = d.developments.last {
                LatestCard(latest: latest, outlets: d.outlets, count: d.developments.count)
                    .padding(.bottom, 26)
            }

            Text("تسلسل القصة").font(.plex(22, bold: true, relativeTo: .title2)).foregroundStyle(Theme.ink)
                .padding(.bottom, 14)
                .accessibilityAddTraits(.isHeader)

            if !new.isEmpty {
                Marker(text: "منذ قراءتك · \(Words.devs(new.count))", strong: true)
                Timeline(devs: new, isNew: true)
                if let last = old.first {
                    Marker(text: "قرأت حتى هنا · \(Words.clock(last.at))", strong: false)
                }
            }
            Timeline(devs: old, isNew: false)

            if let mix = d.outletMix, !mix.isEmpty {
                OutletMixBox(mix: mix).padding(.top, 26)
            }
            ReportBox(storyId: id).padding(.top, 16)
        }
    }
}

/// «تابع القصة» with the site's explanation, then the alert state underneath.
private struct FollowHead: View {
    @Environment(AppModel.self) private var model
    let id: String
    let newest: Date?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 14) {
                FollowChip(id: id, newest: newest)
                Text("نعلّم لك الجديد في هذه القصة عند عودتك.")
                    .font(.plex(14, relativeTo: .subheadline)).foregroundStyle(Theme.muted)
            }
            if model.isFollowing(id) {
                HStack(spacing: 8) {
                    Image(systemName: model.alertStatus == .authorized ? "bell.fill" : "bell.slash")
                        .foregroundStyle(Theme.green)
                    Text(status).font(.plex(14, bold: true, relativeTo: .subheadline)).foregroundStyle(Theme.green)
                    if model.alertStatus == .notDetermined {
                        Button("فعّلها") { model.askForAlerts = true }
                            .font(.plex(14, bold: true)).underline()
                    }
                }
            }
        }
    }

    private var status: String {
        switch model.alertStatus {
        case .authorized, .provisional, .ephemeral: "التنبيهات مفعّلة لهذه القصة"
        case .denied: "التنبيهات مطفأة من إعدادات الجهاز"
        default: "التنبيهات غير مفعّلة"
        }
    }
}

/// «آخر ما ورد»: the latest development and its lead, on the site's dark green panel.
private struct LatestCard: View {
    let latest: Development
    let outlets: Int
    let count: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("آخر ما ورد").font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundStyle(Theme.mint)
            Text(latest.title).font(.plex(20, relativeTo: .title3)).foregroundStyle(.white)
                .fixedSize(horizontal: false, vertical: true)
            if let summary = latest.summary {
                Text(summary).font(.plex(15, relativeTo: .body)).foregroundStyle(.white.opacity(0.88))
                    .lineSpacing(5)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text("آخر تطور \(Words.ago(latest.at)) / \(Words.outlets(outlets)) / \(Words.devs(count))")
                .font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.onGreenMuted)
                .padding(.top, 4)
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.green, in: RoundedRectangle(cornerRadius: 18))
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
        .padding(.bottom, 10)
    }
}

/// Developments newest first, joined by the site's vertical line.
private struct Timeline: View {
    let devs: [Development]
    let isNew: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(devs.enumerated()), id: \.element.id) { i, dev in
                HStack(alignment: .top, spacing: 12) {
                    VStack(spacing: 0) {
                        Circle()
                            .strokeBorder(isNew ? Theme.green : Color(hex: 0x9AB09F), lineWidth: 2.5)
                            .background(Circle().fill(isNew ? Theme.green : Theme.paper))
                            .frame(width: 18, height: 18)
                        if i < devs.count - 1 {
                            Rectangle().fill(Color(hex: 0xC9D3C6)).frame(width: 2).frame(maxHeight: .infinity)
                        }
                    }
                    .padding(.top, 2)
                    EventView(dev: dev, isNew: isNew)
                        .padding(.bottom, 22)
                }
            }
        }
    }
}

private struct EventView: View {
    @Environment(\.openURL) private var openURL
    let dev: Development
    let isNew: Bool
    @State private var showCopies = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(Words.clock(dev.at)).font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                if isNew {
                    Text("منذ قراءتك").font(.plex(11.5, bold: true, relativeTo: .caption2)).foregroundStyle(Theme.dark)
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Theme.mint, in: RoundedRectangle(cornerRadius: 5))
                }
            }
            Text(dev.title)
                .font(.plex(17, bold: true, relativeTo: .headline))
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
            if let line = dev.line {
                (Text("ما أضافه: ").bold().foregroundColor(Theme.dark) + Text(line))
                    .font(.plex(15, relativeTo: .subheadline))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let summary = dev.summary {
                Text(summary)
                    .font(.plex(14, relativeTo: .subheadline))
                    .foregroundStyle(Color(hex: 0x3C4A42))
                    .lineSpacing(3)
                    .lineLimit(isNew ? 4 : 2)
            }
            HStack(spacing: 14) {
                (Text("في ") + Text(dev.source).bold())
                    .font(.plex(14, relativeTo: .subheadline)).foregroundStyle(Theme.ink)
                if let s = dev.url, let url = URL(string: s) {
                    Button {
                        if let id = dev.sourceId { API.count("source_clicked", outlet: id) }
                        openURL(url)
                    } label: {
                        Text("اقرأ لدى المصدر ↗").font(.plex(14, bold: true, relativeTo: .subheadline)).foregroundStyle(Theme.green)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("اقرأ الخبر لدى \(dev.source)")
                }
            }
            .padding(.top, 2)
            if !dev.repeats.isEmpty { copies }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The site's «و N نسخ أخرى من M مصادر جمعناها هنا», folded until tapped.
    private var copies: some View {
        let outlets = Set(dev.repeats.map(\.source)).count
        return VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.snappy) { showCopies.toggle() } } label: {
                HStack(spacing: 6) {
                    Image(systemName: showCopies ? "chevron.down" : "chevron.left").font(.system(size: 11, weight: .bold))
                    Text("و\(Words.copies(dev.repeats.count)) من \(Words.outlets(outlets)) جمعناها هنا")
                        .font(.plex(13.5, relativeTo: .footnote))
                }
                .foregroundStyle(Theme.muted)
            }
            .buttonStyle(.plain)
            if showCopies {
                ForEach(Array(dev.repeats.enumerated()), id: \.offset) { _, r in
                    Button {
                        if let s = r.url, let url = URL(string: s) {
                            if let id = r.sourceId { API.count("source_clicked", outlet: id) }
                            openURL(url)
                        }
                    } label: {
                        (Text(r.source).bold().foregroundColor(Theme.green) + Text(r.title.map { ": \($0)" } ?? ""))
                            .font(.plex(13.5, relativeTo: .footnote)).foregroundStyle(Theme.ink)
                            .multilineTextAlignment(.leading)
                    }
                    .buttonStyle(.plain)
                    .disabled(r.url == nil)
                }
            }
        }
        .padding(.top, 4)
    }
}

/// «من غطّاها»: how many articles each outlet published in this story.
private struct OutletMixBox: View {
    let mix: [OutletCount]

    var body: some View {
        let peak = max(1, mix.map(\.n).max() ?? 1)
        CardBox {
            Text("من غطّاها").font(.plex(20, bold: true, relativeTo: .title3)).foregroundStyle(Theme.ink)
                .padding(.bottom, 14)
            ForEach(mix, id: \.self) { m in
                HStack(spacing: 14) {
                    Text(m.name).font(.plex(15, relativeTo: .subheadline)).foregroundStyle(Theme.ink)
                        .frame(width: 118, alignment: .leading)
                        .lineLimit(1)
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Color(hex: 0xE6EBE3))
                            Capsule().fill(Theme.green).frame(width: geo.size.width * CGFloat(m.n) / CGFloat(peak))
                        }
                    }
                    .frame(height: 9)
                    Text(verbatim: "\(m.n)").font(.plex(15, bold: true, relativeTo: .subheadline)).foregroundStyle(Theme.ink)
                        .frame(minWidth: 18, alignment: .trailing)
                }
                .padding(.vertical, 6)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(m.name): \(m.n)")
            }
        }
    }
}

/// «كيف جمعنا القصة؟» and the report button, as on the site.
private struct ReportBox: View {
    let storyId: String
    @State private var sent = false
    @State private var sending = false

    var body: some View {
        CardBox {
            Text("كيف جمعنا القصة؟").font(.plex(20, bold: true, relativeTo: .title3)).foregroundStyle(Theme.ink)
                .padding(.bottom, 10)
            Text("نضع الخبر هنا إذا تشابه عنوانه وملخصه مع أخبار القصة. الخبر الذي يضيف كلمات أو أرقامًا جديدة يصير تطورًا، والتكرار يُضاف نسخةً تحته. الفرز آلي وقد يخطئ.")
                .font(.plex(14.5, relativeTo: .body)).foregroundStyle(Theme.muted).lineSpacing(4)
                .padding(.bottom, 16)
            if sent {
                Text("شكرًا، وصلنا بلاغك.").font(.plex(15, bold: true)).foregroundStyle(Theme.green)
            } else {
                SecondaryButton(title: "أبلغ عن خبر في غير مكانه") {
                    guard !sending else { return }
                    sending = true
                    Task {
                        sent = await API.report(storyId: storyId)
                        sending = false
                    }
                }
                .opacity(sending ? 0.5 : 1)
            }
        }
    }
}
