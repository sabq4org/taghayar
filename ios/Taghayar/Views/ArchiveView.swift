import SwiftUI

/// «أرشيف القصص»: every story two or more outlets covered, newest first, as /archive shows it.
struct ArchiveView: View {
    @Environment(AppModel.self) private var model
    @State private var stories: [ArchivePage.Story] = []
    @State private var page = 0
    @State private var totalPages = 1
    @State private var total = 0
    @State private var loading = false
    @State private var failed = false

    var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.archivePath) {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    BrandBar()
                    Text("أرشيف القصص")
                        .font(.plex(30, bold: true, relativeTo: .largeTitle))
                        .foregroundStyle(Theme.ink)
                        .accessibilityAddTraits(.isHeader)
                    Text(total > 0 ? "\(Words.stories(total)) غطّاها مصدران أو أكثر، مرتبة من الأحدث." : "كل قصة غطّاها مصدران أو أكثر، مرتبة من الأحدث.")
                        .font(.plex(15.5)).foregroundStyle(Theme.muted)
                        .padding(.top, 6).padding(.bottom, 20)

                    ForEach(stories) { s in
                        ArchiveCard(story: s).padding(.bottom, 14)
                    }
                    if failed && stories.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            Text("تعذّر فتح الأرشيف").font(.plex(17, bold: true))
                            Button("حاول مرة أخرى") { Task { await loadNext() } }.font(.plex(15, bold: true))
                        }
                    } else if loading {
                        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24)
                    } else if page < totalPages {
                        SecondaryButton(title: "الأقدم") { Task { await loadNext() } }
                    }
                }
                .padding(.horizontal, 18)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .background(Theme.paper)
            .refreshable { await reload() }
            .task { if stories.isEmpty { await loadNext() } }
            .navigationTitle("الأرشيف")
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { StoryView(id: $0) }
        }
    }

    /// Pull to refresh: fetch the first page, then swap it in, so the cards stay on screen
    /// while it loads and a failed refresh keeps what the reader already had.
    private func reload() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let first = try await API.archive(page: 1)
            stories = first.stories
            page = first.page
            totalPages = first.totalPages
            total = first.total
            failed = false
        } catch {
            failed = stories.isEmpty
        }
    }

    private func loadNext() async {
        guard !loading else { return }
        loading = true
        defer { loading = false }
        do {
            let next = try await API.archive(page: page + 1)
            let seen = Set(stories.map(\.id))
            stories += next.stories.filter { !seen.contains($0.id) }
            page = next.page
            totalPages = next.totalPages
            total = next.total
            failed = false
        } catch {
            failed = true
        }
    }
}

private struct ArchiveCard: View {
    let story: ArchivePage.Story

    var body: some View {
        NavigationLink(value: story.id) {
            CardBox {
                HStack(spacing: 8) {
                    Text(verbatim: "\(story.developments)")
                        .font(.plex(22, bold: true, relativeTo: .title3)).foregroundStyle(Theme.muted)
                    Text(story.developments == 1 ? "تطور" : story.developments == 2 ? "تطوران" : "تطورات")
                        .font(.plex(13.5, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                }
                .padding(.bottom, 8)
                Text(story.title)
                    .font(.plex(19, bold: true, relativeTo: .headline)).foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 12)
                DeltaBox(label: "آخر تطور:", text: story.latest.title,
                         by: "في \(story.latest.source) / \(Words.clock(story.latest.at))")
                    .padding(.bottom, 12)
                Text("\(Words.outlets(story.outlets)) / بدأت \(Words.ago(story.createdAt)) / \(Words.devs(story.developments))")
                    .font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                    .padding(.bottom, 14)
                Text("اقرأ القصة")
                    .font(.plex(15, bold: true)).foregroundStyle(Theme.dark)
                    .padding(.horizontal, 18).padding(.vertical, 10)
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.rule, lineWidth: 1.5))
            }
        }
        .buttonStyle(.plain)
    }
}
