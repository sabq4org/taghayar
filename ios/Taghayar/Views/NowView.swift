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
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        BrandBar()
                        UpdatedLine()
                    }.id(Self.top)
                    SinceCard().padding(.top, 14)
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
                            .background(Theme.brand, in: Capsule())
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
            .navigationDestination(for: String.self) { StoryView(id: $0, handlesAlertOpen: true) }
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
                Text("آخر التطورات").font(.plex(22, bold: true, relativeTo: .title3)).foregroundStyle(Theme.ink)
                Spacer()
                Text(feed.selectionVersion == 1 ? "الأهم أولًا" : "الأحدث والأنشط أولًا")
                    .font(.plex(12.5, relativeTo: .caption)).foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.trailing)
            }
            .padding(.bottom, 12)
            SectionChips(feed: feed, selected: $section).padding(.bottom, 12)
            if feed.stories.isEmpty {
                CardBox {
                    Text("لا قصص بعد").font(.plex(18, bold: true))
                    Text(feed.selectionVersion == 1
                         ? "لا قصص جديدة الآن. نتحقق من الأخبار كل خمس دقائق."
                         : "لم تصل أخبار من مصدرين أو أكثر عن حدث واحد خلال آخر يوم. نجمع الأخبار كل خمس دقائق.")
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

/// A story card separates recent activity from the total number of subsequent developments.
struct StoryCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dynamicTypeSize) private var typeSize
    let story: NowStory

    var body: some View {
        let tag: String? = model.freshIDs.contains(story.id) ? "جديدة"
            : model.updatedIDs.contains(story.id) ? "تحديث" : nil
        let header = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
        CardBox {
            header {
                if let tag {
                    Text(tag)
                        .font(.plex(12.5, bold: true, relativeTo: .caption))
                        .foregroundStyle(Theme.dark)
                        .padding(.horizontal, 7).padding(.vertical, 1)
                        .background(Theme.accent, in: RoundedRectangle(cornerRadius: 6))
                }
                Text(activityText)
                    .font(.plex(13.5, relativeTo: .footnote))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if developmentCount > 0 {
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 2) }
                    Text(verbatim: "الإجمالي \(developmentCount)")
                        .font(.plex(13, relativeTo: .footnote))
                        .monospacedDigit()
                        .foregroundStyle(Theme.brand)
                        .accessibilityLabel("إجمالي تطورات القصة")
                        .accessibilityValue(Words.devs(developmentCount))
                }
            }
            .padding(.bottom, 4)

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

            if !meta.isEmpty {
                Text(meta).font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                    .padding(.bottom, 14)
            }

            FollowChip(id: story.id, newest: story.devsFetchedAt ?? story.latest.fetchedAt)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .contain)
    }

    private var activityText: String {
        guard developmentCount > 0 else { return "بداية القصة" }
        let count = recentDevelopmentCount
        return count > 0 ? "\(Words.devs(count)) في آخر ساعتين" : "لا جديد في آخر ساعتين"
    }

    /// The API's development count includes the opening item. Keep the
    /// opening visible, but reserve «تطور» for follow-up developments.
    private var developmentCount: Int { max(0, story.developments - 1) }

    /// `recentDevs` is a server-side two-hour count that may include the
    /// opening. We can identify that item from existing timestamps: for a
    /// one-item story use its fetched time; for older payloads use createdAt.
    private var recentDevelopmentCount: Int {
        let openingDate = story.developments <= 1 ? story.latest.fetchedAt : (story.createdAt ?? story.latest.fetchedAt)
        let openingIsRecent = openingDate > Date().addingTimeInterval(-2 * 60 * 60)
        return min(developmentCount, max(0, story.recentDevs - (openingIsRecent ? 1 : 0)))
    }

    @ViewBuilder private var delta: some View {
        let by = "في \(story.latest.source) / \(Words.ago(story.latest.at))"
        if developmentCount == 0 {
            DeltaBox(label: "بداية القصة:", text: story.latest.line ?? story.latest.title, by: by)
        } else if recentDevelopmentCount > 0 {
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
        var parts: [String] = []
        if let outlets = story.contributingOutlets {
            parts.append(Words.outlets(outlets))
        }
        if let c = story.createdAt { parts.append("بدأت \(Words.ago(c))") }
        return parts.joined(separator: " / ")
    }
}

/// Followed stories with developments past the reader's read line.
struct SinceCard: View {
    @Environment(AppModel.self) private var model

    private struct Entry: Identifiable {
        let id: String
        let title: String
        let development: FollowedRow.Item
    }

    private var entries: [Entry] {
        model.follows.compactMap { id -> Entry? in
            guard let story = model.followedRows[id],
                  let newest = model.unread(id).max(by: { $0.fetchedAt < $1.fetchedAt }) else { return nil }
            return Entry(id: id, title: story.title, development: newest)
        }.sorted {
            if $0.development.fetchedAt != $1.development.fetchedAt {
                return $0.development.fetchedAt > $1.development.fetchedAt
            }
            return $0.id < $1.id
        }
    }

    var body: some View {
        let rows = entries
        if !rows.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline) { heading; Spacer(); visit }
                    VStack(alignment: .leading, spacing: 2) { heading; visit }
                }
                .padding(.bottom, 6)
                ForEach(rows.prefix(3)) { row in
                    Divider().overlay(Theme.onBrandMuted.opacity(0.35))
                    CatchUpRow(storyID: row.id, title: row.title, development: row.development)
                }
                if rows.count > 3 {
                    Divider().overlay(Theme.onBrandMuted.opacity(0.35))
                    Button("عرض كل المتابعات") {
                        model.followingPath = []
                        model.tab = .following
                    }
                    .font(.plex(14, bold: true)).padding(.vertical, 12)
                }
            }
            .foregroundStyle(.white)
            .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 4)
            .background(Theme.brand, in: RoundedRectangle(cornerRadius: 18))
        }
    }

    private var heading: some View {
        Text("منذ قراءتك").font(.plex(17, bold: true))
            .foregroundStyle(Theme.onBrandHeading).accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var visit: some View {
        if let prev = model.previousOpen {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text("فتحك السابق \(Words.ago(prev, now: context.date))")
                    .font(.plex(12.5, relativeTo: .caption)).foregroundStyle(Theme.onBrandMuted)
            }
        }
    }
}

private struct CatchUpRow: View {
    @Environment(AppModel.self) private var model
    let storyID: String
    let title: String
    let development: FollowedRow.Item
    @State private var detail: Development?

    var body: some View {
        let latest = model.feed?.stories.first { $0.id == storyID && $0.latest.id == development.id }?.latest
        let matching = detail?.id == development.id ? detail : nil
        let source = development.source ?? latest?.source ?? matching?.source
        let line = development.line ?? latest?.line ?? matching?.line ?? development.title
        Button {
            model.open(storyId: storyID, developmentId: development.id)
        } label: {
            HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    if title != line {
                        Text(title).font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.onBrandMuted)
                    }
                    Text(line).font(.plex(15, bold: true, relativeTo: .body))
                    Text([source, Words.ago(development.at)].compactMap { $0 }.joined(separator: " · "))
                        .font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.onBrandMuted)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.forward").font(.caption).accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 10)
            .multilineTextAlignment(.leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("يفتح هذا التطور في تسلسل القصة")
        .task(id: development.id) {
            // Older servers omit the publisher on the compact follows response.
            guard development.source == nil, latest == nil else { return }
            if let cached = model.storyCache[storyID]?.developments.first(where: { $0.id == development.id }) {
                detail = cached
            } else if let story = try? await API.story(storyID), !Task.isCancelled {
                detail = story.developments.first { $0.id == development.id }
            }
        }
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
                .background(model.feedStale ? Theme.accent.opacity(0.6) : .clear, in: RoundedRectangle(cornerRadius: 8))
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
