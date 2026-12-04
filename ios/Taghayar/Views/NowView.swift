import SwiftUI

/// «الأخبار التي تتحرك الآن»: the site's home page, card for card.
struct NowView: View {
    @Environment(AppModel.self) private var model
    @State private var pulls = 0 // a light tap when a pull-to-refresh lands
    @State private var revealed = 0 // a light tap when the «قصة جديدة» pill is tapped
    @State private var section: String? // nil: every section

    var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.nowPath) {
            ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    BrandBar().id(Self.top)
                    Text("الأخبار التي تتحرك الآن")
                        .font(.plex(30, bold: true, relativeTo: .largeTitle))
                        .foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    if let feed = model.feed {
                        Text("نجمع نسخ الخبر الواحد من \(Words.outlets(feed.outlets))، ونعرض لك ما استجدّ فقط.")
                            .font(.plex(15.5, relativeTo: .body)).foregroundStyle(Theme.muted)
                            .padding(.top, 6)
                    }
                    UpdatedLine().padding(.top, 8)
                    SinceCard().padding(.top, 18)
                    content.padding(.top, 22)
                }
                .padding(.horizontal, 18)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .background(Theme.paper)
            .refreshable { await refresh() }
            .overlay(alignment: .top) {
                if model.pendingNewCount + model.pendingUpdatedCount > 0 {
                    Button {
                        let first = model.showPendingFeed()
                        // A section filter must not hide the story the reader asked to see.
                        if let first, section != nil, first.section != section { section = nil }
                        revealed += 1
                        // Scroll once the new cards exist; the first new one lands under the pill.
                        Task { @MainActor in
                            withAnimation(.snappy) {
                                proxy.scrollTo(first?.id ?? Self.top, anchor: .top)
                            }
                        }
                    } label: {
                        Label(pillText,
                              systemImage: "arrow.up")
                            .font(.plex(14.5, bold: true, relativeTo: .subheadline))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 16).padding(.vertical, 9)
                            .background(Theme.green, in: Capsule())
                            .shadow(color: .black.opacity(0.15), radius: 8, y: 3)
                    }
                    .buttonStyle(.plain)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .accessibilityHint("يعرض الجديد في أعلى الصفحة")
                }
            }
            .animation(.snappy, value: model.pendingNewCount + model.pendingUpdatedCount)
            .sensoryFeedback(.impact(weight: .light), trigger: pulls)
            .sensoryFeedback(.impact(weight: .light), trigger: revealed)
            }
            .navigationTitle("يتحرك الآن")
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { StoryView(id: $0) }
        }
    }

    private static let top = "top"

    /// «قصتان جديدتان» / «تحديث جديد» / «قصة جديدة وتحديثان».
    private var pillText: String {
        let new = model.pendingNewCount, updated = model.pendingUpdatedCount
        let stories = Words.counted(new, ("قصة جديدة", "قصتان جديدتان", "قصص جديدة", "قصة جديدة"))
        let updates = Words.counted(updated, ("تحديث جديد", "تحديثان جديدان", "تحديثات جديدة", "تحديثًا جديدًا"))
        if updated == 0 { return stories }
        if new == 0 { return updates }
        return stories + " و" + Words.counted(updated, ("تحديث", "تحديثان", "تحديثات", "تحديثًا"))
    }

    private func refresh() async {
        await model.loadFeed()
        await model.loadFollowed()
        pulls += 1
    }

    @ViewBuilder private var content: some View {
        if let feed = model.feed {
            HStack(alignment: .firstTextBaseline) {
                Text("يتحرك الآن").font(.plex(20, bold: true, relativeTo: .title3)).foregroundStyle(Theme.ink)
                Spacer()
                Text("الترتيب حسب عدد التطورات في آخر ساعتين")
                    .font(.plex(12.5, relativeTo: .caption)).foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.trailing)
            }
            .padding(.bottom, 12)
            SectionChips(feed: feed, selected: $section).padding(.bottom, 12)
            if feed.stories.isEmpty {
                CardBox {
                    Text("لا قصص بعد").font(.plex(18, bold: true))
                    Text("لم تصل أخبار من مصدرين أو أكثر عن حدث واحد خلال آخر يوم. نجمع الأخبار كل خمس دقائق.")
                        .font(.plex(14.5)).foregroundStyle(Theme.muted).padding(.top, 4)
                }
            } else {
                ForEach(feed.stories.filter { section == nil || $0.section == section }) { story in
                    StoryCard(story: story).padding(.bottom, 14).id(story.id)
                }
            }
            SecondaryButton(title: "تصفح أرشيف القصص") { model.tab = .archive }
                .padding(.top, 6)
        } else if model.feedError {
            VStack(alignment: .leading, spacing: 10) {
                Text("تعذّر الوصول إلى الأخبار").font(.plex(17, bold: true))
                Text("تأكد من الاتصال، ثم حاول مرة أخرى.").font(.plex(14)).foregroundStyle(Theme.muted)
                Button("حاول مرة أخرى") { Task { await model.loadFeed() } }
                    .font(.plex(15, bold: true))
            }
            .padding(.vertical, 30)
        } else {
            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 40)
        }
    }
}

/// One story as the site's row: pulse, title, what is new and who said it, then the follow button.
struct StoryCard: View {
    @Environment(AppModel.self) private var model
    let story: NowStory

    var body: some View {
        let moving = story.recentDevs > 0
        let tag: String? = model.freshIDs.contains(story.id) ? "جديدة"
            : model.updatedIDs.contains(story.id) ? "تحديث" : nil
        let fresh = tag != nil
        CardBox {
            HStack(alignment: .center, spacing: 8) {
                Text(verbatim: "\(story.recentDevs)")
                    .font(.plex(22, bold: true, relativeTo: .title3))
                    .foregroundStyle(moving ? Theme.green : Theme.muted)
                Text(pulseLabel).font(.plex(13.5, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                if let tag {
                    Text(tag)
                        .font(.plex(12.5, bold: true, relativeTo: .caption))
                        .foregroundStyle(Theme.dark)
                        .padding(.horizontal, 7).padding(.vertical, 1)
                        .background(Theme.mint, in: RoundedRectangle(cornerRadius: 6))
                }
                Spacer()
                if moving { PulseBars(hourly: story.hourly, showsLabel: false) }
            }
            .padding(.bottom, 8)

            NavigationLink(value: story.id) {
                Text(story.title)
                    .font(.plex(19, bold: true, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .buttonStyle(.plain)
            .padding(.bottom, 12)

            delta.padding(.bottom, 12)

            Text(meta).font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                .padding(.bottom, 14)

            FollowChip(id: story.id, newest: story.devsFetchedAt ?? story.latest.fetchedAt)
        }
        .overlay {
            if fresh { RoundedRectangle(cornerRadius: 18).stroke(Theme.green, lineWidth: 2) }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .contain)
    }

    private var pulseLabel: String {
        switch story.recentDevs {
        case 1: "تطور في آخر ساعتين"
        case 2: "تطوران في آخر ساعتين"
        default: "تطورات في آخر ساعتين"
        }
    }

    @ViewBuilder private var delta: some View {
        let by = "في \(story.latest.source) / \(Words.ago(story.latest.at))"
        if story.recentDevs > 0 {
            DeltaBox(label: "الجديد:", text: story.latest.line ?? story.latest.title, by: by)
        } else if let n = story.repeatsSince, n > 0 {
            let since = Words.ago(story.lastDevelopmentAt).replacingOccurrences(of: "قبل ", with: "")
            DeltaBox(label: nil,
                     text: "لا جديد منذ \(since). وصلت \(Words.counted(n, ("نسخة واحدة", "نسختان", "نسخ", "نسخة"))) أخرى دون معلومة إضافية، فجمعناها هنا.",
                     by: "آخر تطور: \(story.latest.title)")
        } else {
            DeltaBox(label: "آخر تطور:", text: story.latest.line ?? story.latest.title, by: by)
        }
    }

    private var meta: String {
        var parts = [Words.outlets(story.outlets)]
        if let c = story.createdAt { parts.append("بدأت \(Words.ago(c))") }
        parts.append(Words.devs(story.developments))
        return parts.joined(separator: " / ")
    }
}

/// Followed stories with developments past the reader's read line.
struct SinceCard: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        let ids = model.unreadStories
        if !ids.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline) {
                    Text("منذ قراءتك").font(.plex(17, bold: true))
                    Spacer()
                    if let prev = SharedStore.previousOpen {
                        Text("فتحت التطبيق \(Words.ago(prev))").font(.plex(12.5, relativeTo: .caption)).foregroundStyle(Theme.onGreenMuted)
                    }
                }
                .padding(.bottom, 4)
                ForEach(Array(ids.enumerated()), id: \.element) { i, id in
                    if i > 0 { Rectangle().fill(.white.opacity(0.14)).frame(height: 1) }
                    row(id)
                }
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 6)
            .background(Theme.green, in: RoundedRectangle(cornerRadius: 18))
        }
    }

    private func row(_ id: String) -> some View {
        let new = model.unread(id)
        let title = model.followedRows[id]?.title ?? ""
        let newest = new.first
        let source = model.feed?.stories.first { $0.id == id && $0.latest.id == newest?.id }?.latest.source
        return Button {
            model.open(storyId: id)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Text(verbatim: "+\(new.count)")
                    .environment(\.layoutDirection, .leftToRight)
                    .font(.plex(12.5, bold: true, relativeTo: .caption))
                    .foregroundStyle(Theme.dark)
                    .padding(.horizontal, 7).padding(.vertical, 1)
                    .background(Theme.mint, in: RoundedRectangle(cornerRadius: 6))
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 1) {
                    Text(title).font(.plex(14.5, relativeTo: .subheadline)).lineLimit(2).multilineTextAlignment(.leading)
                    if let newest {
                        Text(source.map { "آخرها في \($0) / \(Words.ago(newest.at))" } ?? "آخرها \(Words.ago(newest.at))")
                            .font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.onGreenMuted)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 9)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title)، \(Words.devs(new.count)) منذ قراءتك")
    }
}

/// «حُدّث قبل دقيقتين», or, when the last refresh failed, that the page shows the last copy.
private struct UpdatedLine: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let at = model.feedUpdatedAt, model.feed != nil {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                HStack(spacing: 6) {
                    if model.feedStale {
                        Image(systemName: "wifi.slash").font(.system(size: 12, weight: .semibold))
                        Text("تعذّر التحديث. هذه آخر نسخة، \(Words.updated(at, now: context.date)).")
                    } else {
                        Text(Words.updated(at, now: context.date))
                    }
                }
                .font(.plex(12.5, relativeTo: .caption))
                .foregroundStyle(model.feedStale ? Theme.ink : Theme.muted)
                .padding(.horizontal, model.feedStale ? 10 : 0)
                .padding(.vertical, model.feedStale ? 6 : 0)
                .background(model.feedStale ? Theme.mint.opacity(0.6) : .clear, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// «الكل / محلي / دولي …»: filters the feed by the sections the server gave its stories.
/// Hidden until stories carry sections; a section with no story today is left out.
private struct SectionChips: View {
    let feed: NowResponse
    @Binding var selected: String?

    var body: some View {
        let present = Set(feed.stories.compactMap(\.section))
        let shown = (feed.sections ?? []).filter { present.contains($0.key) || $0.key == selected }
        if !shown.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    chip("الكل", on: selected == nil) { selected = nil }
                    ForEach(shown, id: \.key) { s in
                        chip(s.label, on: selected == s.key) { selected = s.key }
                    }
                }
            }
            .sensoryFeedback(.selection, trigger: selected)
        }
    }

    private func chip(_ label: String, on: Bool, action: @escaping () -> Void) -> some View {
        Button(action: { withAnimation(.snappy) { action() } }) {
            Text(label)
                .font(.plex(14, bold: on, relativeTo: .subheadline))
                .foregroundStyle(on ? .white : Theme.ink)
                .padding(.horizontal, 14).padding(.vertical, 6)
                .background(on ? Theme.dark : Color.clear, in: Capsule())
                .overlay(Capsule().stroke(on ? Color.clear : Theme.rule, lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
