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
    @State private var query = ""
    @State private var searchResults: [ArchivePage.Story]?
    @State private var searching = false
    @State private var searchFailed = false

    private var trimmedQuery: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }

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
                        .padding(.top, 6).padding(.bottom, 14)

                    HStack(spacing: 8) {
                        Image(systemName: "magnifyingglass")
                            .font(.system(size: 15, weight: .medium))
                            .foregroundStyle(Theme.muted)
                            .accessibilityHidden(true)
                        TextField("ابحث عن قصة أو جهة أو موضوع...", text: $query)
                            .font(.plex(15.5, relativeTo: .body))
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled(false)
                            .submitLabel(.search)
                        if !query.isEmpty {
                            Button {
                                query = ""
                                searchResults = nil
                                searchFailed = false
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .foregroundStyle(Theme.muted)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("مسح البحث")
                        }
                    }
                    .padding(.horizontal, 14).padding(.vertical, 11)
                    .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.rule, lineWidth: 1.5))
                    .padding(.bottom, 18)

                    if !trimmedQuery.isEmpty {
                        if searching {
                            ProgressView().frame(maxWidth: .infinity).padding(.vertical, 24)
                        } else if searchFailed {
                            VStack(alignment: .leading, spacing: 10) {
                                Text("تعذّر البحث الآن").font(.plex(17, bold: true))
                                Button("حاول مرة أخرى") { Task { await runSearch(trimmedQuery) } }.font(.plex(15, bold: true))
                            }
                        } else if let results = searchResults {
                            if results.isEmpty {
                                CardBox {
                                    Text("لا نتائج لـ «\(trimmedQuery)»").font(.plex(17, bold: true))
                                    Text("جرّب كلمة أقصر أو اسم الجهة أو المدينة.")
                                        .font(.plex(14.5)).foregroundStyle(Theme.muted).padding(.top, 4)
                                }
                            } else {
                                Text("\(Words.counted(results.count, ("نتيجة واحدة", "نتيجتان", "نتائج", "نتيجة"))) لـ «\(trimmedQuery)»")
                                    .font(.plex(13.5, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                                    .padding(.bottom, 12)
                                ForEach(results) { s in
                                    ArchiveCard(story: s).padding(.bottom, 14)
                                }
                            }
                        }
                    } else {
                        ForEach(stories.filter { $0.developments > 1 && ($0.contributingOutlets ?? 2) >= 2 }) { s in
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
                }
                .padding(.horizontal, 18)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .background(Theme.paper)
            .refreshable {
                if trimmedQuery.isEmpty { await reload() } else { await runSearch(trimmedQuery) }
            }
            .task { if stories.isEmpty { await loadNext() } }
            .task(id: trimmedQuery) {
                let q = trimmedQuery
                guard !q.isEmpty else {
                    searchResults = nil
                    searchFailed = false
                    searching = false
                    return
                }
                try? await Task.sleep(for: .milliseconds(300))
                guard !Task.isCancelled else { return }
                await runSearch(q)
            }
            .navigationTitle("الأرشيف")
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: String.self) { StoryView(id: $0) }
        }
    }

    private func runSearch(_ q: String) async {
        searching = true
        searchFailed = false
        defer { searching = false }
        do {
            let res = try await API.search(q)
            if trimmedQuery == q {
                searchResults = res.stories
            }
        } catch {
            if !Task.isCancelled && trimmedQuery == q {
                searchFailed = true
            }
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
                    if developmentCount == 0 {
                        Text("بداية القصة")
                            .font(.plex(15, bold: true, relativeTo: .subheadline)).foregroundStyle(Theme.muted)
                    } else {
                        Text(verbatim: "\(developmentCount)")
                            .font(.plex(22, bold: true, relativeTo: .title3)).foregroundStyle(Theme.muted)
                        Text(developmentCount == 1 ? "تطور" : developmentCount == 2 ? "تطوران" : "تطورات")
                            .font(.plex(13.5, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                    }
                }
                .padding(.bottom, 8)
                Text(story.title)
                    .font(.plex(19, bold: true, relativeTo: .headline)).foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, story.keyFact == nil ? 12 : 8)
                if let keyFact = story.keyFact, !keyFact.isEmpty {
                    Text(keyFact)
                        .font(.plex(12.5, bold: true, relativeTo: .caption))
                        .foregroundStyle(Theme.dark)
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .background(Theme.updateBackground, in: RoundedRectangle(cornerRadius: 6))
                        .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.rule))
                        .padding(.bottom, 10)
                }
                DeltaBox(label: developmentCount == 0 ? "بداية القصة:" : "آخر تطور:", text: story.brief ?? story.latest.title,
                         by: "في \(story.latest.source) / \(Words.clock(story.latest.at))")
                    .padding(.bottom, 12)
                Text(meta)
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

    private var developmentCount: Int { max(0, story.developments - 1) }

    private var outletText: String {
        story.contributingOutlets.map(Words.outlets) ?? ""
    }

    private var meta: String {
        ([outletText].filter { !$0.isEmpty } + ["بدأت \(Words.ago(story.createdAt))"] +
            (developmentCount > 0 ? [Words.devs(developmentCount)] : [])).joined(separator: " / ")
    }
}
