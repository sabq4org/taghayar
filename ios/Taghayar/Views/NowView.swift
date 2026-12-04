import SwiftUI

/// «يتحرك الآن»: stories two or more outlets covered in the last day, most active first.
struct NowView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.nowPath) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    Text("يتحرك الآن")
                        .font(.plex(32, bold: true, relativeTo: .largeTitle))
                        .foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    if let feed = model.feed {
                        Text("\(Words.outlets(feed.outlets)) · قصص غطّاها مصدران أو أكثر")
                            .font(.plex(13.5, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                            .padding(.bottom, 14)
                    }
                    SinceCard().padding(.bottom, 16)
                    content
                }
                .padding(.horizontal, 18)
                .padding(.top, 8)
            }
            .background(Theme.paper)
            .refreshable { await refresh() }
            .navigationTitle("الآن")
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { StoryView(id: $0) }
        }
    }

    private func refresh() async {
        await model.loadFeed()
        await model.loadFollowed()
    }

    @ViewBuilder private var content: some View {
        if let feed = model.feed {
            if feed.stories.isEmpty {
                Text("لا قصة غطّاها مصدران أو أكثر خلال آخر 24 ساعة.")
                    .font(.plex(15)).foregroundStyle(Theme.muted).padding(.vertical, 30)
            } else {
                let busy = feed.stories.contains { $0.recentDevs > 0 }
                Text(busy ? "الأكثر حركة في آخر ساعتين" : "تحرّكت خلال آخر 24 ساعة")
                    .font(.plex(13, bold: true, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                    .padding(.bottom, 4)
                ForEach(Array(feed.stories.enumerated()), id: \.element.id) { i, story in
                    if i > 0 { Divider().overlay(Theme.rule) }
                    NavigationLink(value: story.id) { StoryRow(story: story) }
                        .buttonStyle(.plain)
                }
            }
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

struct StoryRow: View {
    @Environment(AppModel.self) private var model
    let story: NowStory

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(story.title)
                    .font(.plex(15.5, bold: true, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                (Text("الجديد: ").foregroundColor(Theme.green).bold() + Text(story.latest.title))
                    .font(.plex(13.5, relativeTo: .subheadline))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Meta(parts: ["\(story.latest.source)، \(Words.ago(story.latest.at))", Words.outlets(story.outlets)],
                     highlight: model.isFollowing(story.id) ? "تتابعها" : nil)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            PulseBars(hourly: story.hourly).padding(.top, 4)
        }
        .padding(.vertical, 13)
        .contentShape(Rectangle())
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
                    Text("منذ قراءتك").font(.plex(16, bold: true))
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
            .background(Theme.green, in: RoundedRectangle(cornerRadius: 16))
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
                    Text(title).font(.plex(14, relativeTo: .subheadline)).lineLimit(2).multilineTextAlignment(.leading)
                    if let newest {
                        Text(source.map { "آخرها من \($0)، \(Words.clock(newest.at))" } ?? "آخرها \(Words.clock(newest.at))")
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
