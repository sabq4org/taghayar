import SwiftUI

/// One story: the header with its facts line, then one sequence (newest first, the opening
/// last) where each entry names its source and links to it, then the sources and the report
/// link. The reader's read line marks new arrivals at their place in the sequence.
struct StoryView: View {
    @Environment(AppModel.self) private var model
    let id: String
    var handlesAlertOpen = false

    private struct AlertDestination: Equatable {
        let requestID: UUID
        let developmentID: String
    }

    @State private var destination: AlertDestination?
    @State private var detail: StoryDetail?
    @State private var failed = false

    var body: some View {
        ScrollViewReader { proxy in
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
            .onChange(of: destination) { _, target in
                guard let target, target.requestID == alertRequestID else { return }
                withAnimation(.easeOut(duration: 0.35)) {
                    proxy.scrollTo(target.developmentID, anchor: .top)
                }
                model.consumeAlertOpenRequest(id: target.requestID)
            }
            .task(id: alertRequestID) {
                if alertRequestID != nil { await load() }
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
                    API.count("dev_read_story")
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
            if alertRequestID == nil { await load() }
        }
        .refreshable { await load() }
        .arabic()
    }

    private var alertRequestID: UUID? {
        guard handlesAlertOpen, let request = model.alertOpenRequest, request.storyId == id else { return nil }
        return request.id
    }

    private func load() async {
        let requestID = alertRequestID
        if detail == nil { detail = model.storyCache[id] }
        do {
            let fresh = try await API.story(id)
            guard !Task.isCancelled else { return }
            detail = fresh
            model.storyCache[id] = fresh
            failed = false
            if let requestID, requestID == alertRequestID {
                if let target = alertTarget(in: fresh, requestID: requestID) {
                    destination = target
                } else {
                    model.consumeAlertOpenRequest(id: requestID)
                }
            }
        } catch {
            failed = detail == nil
            if let requestID, requestID == alertRequestID, let cached = detail {
                if let target = alertTarget(in: cached, requestID: requestID) {
                    destination = target
                } else {
                    model.consumeAlertOpenRequest(id: requestID)
                }
            }
        }
    }

    /// A digest notification may name a particular article. Prefer it when this story still
    /// contains it; older notifications without that field retain the original earliest-unread
    /// behavior.
    private func alertTarget(in d: StoryDetail, requestID: UUID) -> AlertDestination? {
        guard let request = model.alertOpenRequest, request.id == requestID else { return nil }
        if let developmentID = request.developmentId,
           d.developments.contains(where: { $0.id == developmentID }) {
            return AlertDestination(requestID: requestID, developmentID: developmentID)
        }
        guard let firstUnread = newDevs(d).last else { return nil }
        return AlertDestination(requestID: requestID, developmentID: firstUnread.id)
    }


    /// While the story loads: what the card already showed (title, latest development), so the
    /// page opens at once instead of on a blank screen; the sequence follows.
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
            if let card, card.developments > 1 {
                Text("ما أضافته المصادر").font(.plex(22, bold: true, relativeTo: .title2)).foregroundStyle(Theme.ink)
                    .padding(.bottom, 12)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("آخر ما ورد").font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundStyle(Theme.brandInk)
                    Text("\(Words.ago(card.latest.at)) / \(Words.clock(card.latest.at))")
                        .font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                }
                .padding(.bottom, 6)
                Text(card.latest.line ?? card.latest.title)
                    .font(.plex(16.5, relativeTo: .body)).foregroundStyle(Theme.ink)
                    .lineSpacing(4)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 14).padding(.vertical, 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.updateBackground)
                    .overlay(alignment: .leading) { Rectangle().fill(Theme.updateEdge).frame(width: 3) }
                    .clipShape(UnevenRoundedRectangle(topLeadingRadius: 0, bottomLeadingRadius: 0,
                                                      bottomTrailingRadius: 10, topTrailingRadius: 10))
                    .padding(.bottom, 18)
            }
            ProgressView().frame(maxWidth: .infinity).padding(.top, title == nil ? 80 : 8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func newDevs(_ d: StoryDetail) -> [Development] {
        guard model.isFollowing(id), let line = model.readUpTo(id) else { return [] }
        let openingID = d.opening?.id
        return d.developments
            .filter { $0.id != openingID && $0.fetchedAt > line }
            .sorted { a, b in
                if a.fetchedAt != b.fetchedAt { return a.fetchedAt > b.fetchedAt }
                return a.at > b.at
            }
    }

    @ViewBuilder private func content(_ d: StoryDetail) -> some View {
        let newIds = Set(newDevs(d).map(\.id))
        let opening = d.opening
        // StoryDetail orders developments by publication time, oldest first. The sequence runs
        // newest first and always ends with the story's opening.
        let developments = d.developments.reversed().filter { $0.id != opening?.id }
        let sequence = developments + (opening.map { [$0] } ?? [])
        let newest = d.developments.map(\.fetchedAt).max()
        let startedAt = d.developments.first?.at ?? d.createdAt
        let contributors = d.contributingOutlets
        let facts = factsLine(startedAt: startedAt, outlets: contributors.count, developments: developments.count)

        VStack(alignment: .leading, spacing: 0) {
            Text("يتحرك الآن").font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                .padding(.top, 4)
            Text(d.title)
                .font(.plex(26, bold: true, relativeTo: .title))
                .foregroundStyle(Theme.ink)
                .padding(.top, 6).padding(.bottom, 8)
                .accessibilityAddTraits(.isHeader)
            Text(facts)
                .font(.plex(13.5, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                .padding(.bottom, 14)

            FollowHead(id: id, newest: newest).padding(.bottom, 16)
            Rectangle().fill(Theme.rule).frame(height: 1).padding(.bottom, 18)

            if let brief = d.brief, !brief.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .center, spacing: 8) {
                        Text("الخلاصة الآن")
                            .font(.plex(13.5, bold: true, relativeTo: .footnote))
                            .foregroundStyle(Theme.brandInk)
                            .accessibilityAddTraits(.isHeader)
                        Spacer(minLength: 0)
                        if let keyFact = d.keyFact, !keyFact.isEmpty {
                            Text(keyFact)
                                .font(.plex(12, bold: true, relativeTo: .caption))
                                .foregroundStyle(Theme.dark)
                                .padding(.horizontal, 8).padding(.vertical, 2)
                                .background(Theme.updateBackground, in: RoundedRectangle(cornerRadius: 6))
                                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Theme.rule))
                        }
                    }
                    Text(brief)
                        .font(.plex(16, relativeTo: .body))
                        .foregroundStyle(Theme.ink)
                        .lineSpacing(4)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 16).padding(.vertical, 14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(alignment: .leading) {
                    Rectangle().fill(Theme.brandInk).frame(width: 4)
                }
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.rule))
                .padding(.bottom, 20)
            }

            if !sequence.isEmpty {
                Text(developments.isEmpty ? "ما ورد حتى الآن" : "ما أضافته المصادر")
                    .font(.plex(22, bold: true, relativeTo: .title2))
                    .foregroundStyle(Theme.ink)
                    .padding(.bottom, 10)
                    .accessibilityAddTraits(.isHeader)
                Timeline(devs: sequence, newIDs: newIds, storyId: id, storyTitle: d.title, openingID: opening?.id)
                if developments.isEmpty {
                    Text("لم يرد تطور جديد بعد.").font(.plex(14, relativeTo: .subheadline))
                        .foregroundStyle(Theme.muted).padding(.top, 2)
                }
            }

            StoryFooter(storyId: id, outlets: contributors).padding(.top, 22)
        }
    }

    /// «بدأت قبل ساعة / 3 مصادر / تطوران»: one muted line instead of a context box.
    private func factsLine(startedAt: Date, outlets: Int, developments: Int) -> String {
        var parts = ["بدأت \(Words.ago(startedAt))"]
        if outlets > 0 { parts.append(Words.outlets(outlets)) }
        if developments > 0 { parts.append(Words.devs(developments)) }
        return parts.joined(separator: " / ")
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
                    Image(systemName: confirmedEnabled ? "bell.fill" : "bell.slash")
                        .accessibilityHidden(true)
                    Text(status)
                    Spacer(minLength: 0)
                    switch model.alertStatus {
                    case .notDetermined:
                        Button("فعّلها") { model.askForAlerts = true }
                    case .denied:
                        Button("إعدادات الجهاز") {
                            if let settings = URL(string: UIApplication.openSettingsURLString) {
                                UIApplication.shared.open(settings)
                            }
                        }
                    case .authorized, .provisional, .ephemeral:
                        modeMenu
                    default:
                        EmptyView()
                    }
                }
                .font(.plex(14, bold: true, relativeTo: .subheadline))
                .foregroundStyle(Theme.brandInk)
            }
        }
    }

    private var confirmedEnabled: Bool {
        [.authorized, .provisional, .ephemeral].contains(model.alertStatus)
            && model.storyAlertsEnabled(id) == true && model.alertMode(id) != .mute
    }

    private var modeMenu: some View {
        Menu {
            Button {
                model.setStoryAlertMode(id, mode: .instant)
            } label: {
                Label("فوري — عند كل تطور", systemImage: model.alertMode(id) == .instant ? "checkmark" : "bell")
            }
            Button {
                model.setStoryAlertMode(id, mode: .daily)
            } label: {
                Label("الموجز اليومي · ٦ مساءً بتوقيت الرياض", systemImage: model.alertMode(id) == .daily ? "checkmark" : "calendar")
            }
            .disabled(!model.dailyAlertsSupported)
            Button {
                model.setStoryAlertMode(id, mode: .mute)
            } label: {
                Label("مكتوم — بلا تنبيهات", systemImage: model.alertMode(id) == .mute ? "checkmark" : "bell.slash")
            }
        } label: {
            Text(model.alertMode(id).label)
                .font(.plex(14, bold: true, relativeTo: .subheadline))
        }
        .accessibilityLabel("تواتر تنبيهات القصة: \(model.alertMode(id).label)")
        .accessibilityHint(model.dailyAlertsSupported ? "اختر فوريًا أو ملخصًا يوميًا أو كتم التنبيهات" : "الملخص اليومي غير متاح حاليًا")
    }

    private var status: String {
        switch model.alertStatus {
        case .denied: return "التنبيهات مطفأة من إعدادات الجهاز"
        case .notDetermined: return "لم يُطلب إذن التنبيهات بعد"
        default:
            let mode = model.alertMode(id)
            if model.storyAlertsEnabled(id) == nil {
                switch mode {
                case .instant: return "جارٍ تأكيد التنبيه الفوري…"
                case .daily: return "جارٍ تأكيد الموجز اليومي…"
                case .mute: return "جارٍ تأكيد الكتم…"
                }
            }
            switch mode {
            case .instant: return confirmedEnabled ? "تنبيه فوري لهذه القصة" : "التنبيه الفوري غير مؤكد"
            case .daily: return model.dailyAlertsSupported ? "الموجز اليومي · ٦ مساءً بتوقيت الرياض" : "الموجز اليومي غير متاح"
            case .mute: return "تنبيهات هذه القصة مكتومة"
            }
        }
    }
}

private extension AlertMode {
    var label: String {
        switch self {
        case .instant: return "فوري"
        case .daily: return "الموجز اليومي"
        case .mute: return "مكتوم"
        }
    }
}

private enum DevelopmentShareText {
    static func make(storyID: String, development: Development, isOpening: Bool = false) -> String {
        let trimmed = development.line?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let change = isOpening || trimmed.isEmpty ? development.title : trimmed
        let label = isOpening ? "بداية القصة" : "تغيّر"
        return "\(label): \(change)\n\(development.source) · \(AbsoluteDate.string(development.at))\nhttps://taghayar.com/story/\(storyID)#dev-\(development.id)"
    }
}

private enum AbsoluteDate {
    private static let formatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Words.locale
        f.timeZone = Words.riyadh
        f.dateFormat = "d MMMM yyyy، h:mm a"
        return f
    }()

    static func string(_ date: Date) -> String { formatter.string(from: date) }
}

/// One sequence, newest first, with explicit Riyadh day groups. The opening is the last entry.
private struct Timeline: View {
    let devs: [Development]
    let newIDs: Set<String>
    let storyId: String
    let storyTitle: String
    let openingID: String?

    private struct DayGroup: Identifiable {
        let id: Date
        let title: String
        var devs: [Development]
    }

    private static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Words.locale
        f.timeZone = Words.riyadh
        f.dateFormat = "EEEE، d MMMM yyyy"
        return f
    }()

    private var groups: [DayGroup] {
        var result: [DayGroup] = []
        for dev in devs {
            let key = Self.calendar.startOfDay(for: dev.at)
            if result.last?.id == key {
                result[result.count - 1].devs.append(dev)
            } else {
                result.append(DayGroup(id: key, title: Self.dayFormatter.string(from: dev.at), devs: [dev]))
            }
        }
        return result
    }

    private static let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = Words.riyadh
        return calendar
    }()

    private func kind(of dev: Development) -> EventView.Kind {
        if dev.id == openingID { return .opening }
        return dev.id == devs.first?.id ? .latest : .development
    }

    var body: some View {
        let days = groups
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(days.enumerated()), id: \.element.id) { groupIndex, group in
                Text(group.title)
                    .font(.plex(12.5, bold: true, relativeTo: .caption))
                    .foregroundStyle(Theme.muted)
                    .padding(.top, groupIndex == 0 ? 0 : 12)
                    .padding(.bottom, 8)
                    .accessibilityAddTraits(.isHeader)
                ForEach(Array(group.devs.enumerated()), id: \.element.id) { itemIndex, dev in
                    let isLast = groupIndex == days.count - 1 && itemIndex == group.devs.count - 1
                    let entryKind = kind(of: dev)
                    HStack(alignment: .top, spacing: 12) {
                        VStack(spacing: 0) {
                            Circle()
                                .strokeBorder(entryKind == .latest ? Theme.brandInk : Theme.timelineDot, lineWidth: 2.5)
                                .background(Circle().fill(entryKind == .latest ? Theme.brandInk : Theme.paper))
                                .frame(width: 18, height: 18)
                            if !isLast {
                                Rectangle().fill(Theme.timelineRule).frame(width: 2).frame(maxHeight: .infinity)
                            }
                        }
                        .padding(.top, 1)
                        EventView(dev: dev, kind: entryKind, isNew: newIDs.contains(dev.id),
                                  storyId: storyId, storyTitle: storyTitle)
                            .id(dev.id)
                            .padding(.bottom, 22)
                    }
                }
            }
        }
    }
}

private struct EventView: View {
    enum Kind { case latest, development, opening }
    enum ReportState { case idle, sending, sent, failed }

    @Environment(\.openURL) private var openURL
    let dev: Development
    let kind: Kind
    let isNew: Bool
    let storyId: String
    let storyTitle: String
    @State private var report: ReportState = .idle
    @State private var sharing = false

    private var isOpening: Bool { kind == .opening }

    /// The opening shows the publisher's summary when there is one; a development shows what it added.
    private var mainText: String {
        let preferred = isOpening ? dev.summary : dev.line
        let trimmed = preferred?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? dev.title : trimmed
    }

    private var shareText: String {
        DevelopmentShareText.make(storyID: storyId, development: dev, isOpening: isOpening)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            timeRow
            if kind == .latest {
                VStack(alignment: .leading, spacing: 8) {
                    mainView
                    sourceLine
                }
                .padding(.horizontal, 14).padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.updateBackground)
                .overlay(alignment: .leading) { Rectangle().fill(Theme.updateEdge).frame(width: 3) }
                .clipShape(UnevenRoundedRectangle(topLeadingRadius: 0, bottomLeadingRadius: 0,
                                                  bottomTrailingRadius: 10, topTrailingRadius: 10))
            } else {
                mainView
                sourceLine
            }
            if let caption = reportCaption {
                Text(caption)
                    .font(.plex(12.5, relativeTo: .caption))
                    .foregroundStyle(report == .failed ? Theme.alert : Theme.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .contextMenu {
            ShareLink(item: shareText) { Label("شارك", systemImage: "square.and.arrow.up") }
            Button { sendReport() } label: { Label("بلاغ", systemImage: "exclamationmark.bubble") }
                .disabled(report == .sending || report == .sent)
        }
        .accessibilityAction(named: isOpening ? "شارك بداية القصة" : "شارك هذا التغيير") { sharing = true }
        .accessibilityAction(named: isOpening ? "أبلغ عن هذه المادة" : "أبلغ عن هذا التطور") { sendReport() }
        .sheet(isPresented: $sharing) {
            ActivitySheet(text: shareText).presentationDetents([.medium, .large])
        }
    }

    // The day heading above carries the date, so an entry shows the hour alone.
    private var timeRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            switch kind {
            case .latest:
                Text("آخر ما ورد").font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundStyle(Theme.brandInk)
                if let label = dev.changeLabel, !label.isEmpty {
                    Text(label)
                        .font(.plex(11.5, bold: true, relativeTo: .caption2))
                        .foregroundStyle(Theme.dark)
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Theme.soft, in: RoundedRectangle(cornerRadius: 5))
                }
                Text("\(Words.ago(dev.at)) / \(Words.clock(dev.at, now: dev.at))")
                    .font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
            case .opening:
                Text("بداية القصة").font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundStyle(Theme.ink)
                Text(Words.clock(dev.at, now: dev.at)).font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
            case .development:
                if let label = dev.changeLabel, !label.isEmpty {
                    Text(label)
                        .font(.plex(11.5, bold: true, relativeTo: .caption2))
                        .foregroundStyle(Theme.dark)
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Theme.soft, in: RoundedRectangle(cornerRadius: 5))
                }
                Text(Words.clock(dev.at, now: dev.at)).font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
            if isNew {
                Text("منذ قراءتك").font(.plex(11.5, bold: true, relativeTo: .caption2)).foregroundStyle(Theme.timelineBadgeText)
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Theme.timelineBadgeBackground, in: RoundedRectangle(cornerRadius: 5))
            }
        }
    }

    private var mainView: some View {
        Text(mainText)
            .font(.plex(kind == .latest ? 17 : 16, relativeTo: .body))
            .foregroundStyle(Theme.ink)
            .lineSpacing(4)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// Source name, the source's own headline, then ↗; the whole line opens the source.
    @ViewBuilder private var sourceLine: some View {
        let repeated = dev.title == storyTitle || dev.title == mainText
        let label = Text(dev.source).font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundColor(Theme.brandInk)
            + Text(" \(repeated ? "اقرأ لدى المصدر" : dev.title) ↗")
                .font(.plex(13.5, relativeTo: .footnote)).foregroundColor(Theme.muted)
        if let s = dev.url, let url = URL(string: s) {
            Button {
                if let id = dev.sourceId { API.count("source_clicked", outlet: id) }
                openURL(url)
            } label: {
                label.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("اقرأ الخبر لدى \(dev.source)")
        } else {
            label.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var reportCaption: String? {
        switch report {
        case .idle: nil
        case .sending: "جارٍ الإرسال…"
        case .sent: "وصل البلاغ"
        case .failed: "فشل، أعد المحاولة"
        }
    }

    private func sendReport() {
        guard report == .idle || report == .failed else { return }
        report = .sending
        let articleId = dev.id
        Task {
            let ok = await API.report(storyId: storyId, articleId: articleId)
            report = ok ? .sent : .failed
        }
    }
}

/// Lets VoiceOver reach «شارك» without the context menu (a ShareLink cannot be triggered by code).
private struct ActivitySheet: UIViewControllerRepresentable {
    let text: String

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [text], applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

/// Who covered the story, how the page is built, and the wrong-place report.
private struct StoryFooter: View {
    let storyId: String
    let outlets: [OutletCount]
    @State private var sent = false
    @State private var sending = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if !outlets.isEmpty {
                (Text("المصادر: ").font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundColor(Theme.ink)
                    + Text(outlets.map { $0.n > 1 ? "\($0.name) (\($0.n))" : $0.name }.joined(separator: "، "))
                        .font(.plex(13.5, relativeTo: .footnote)).foregroundColor(Theme.muted))
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text("نعرض الخبر الأول ثم ما تضيفه المصادر من جديد. الفرز آلي وقد يخطئ.")
                .font(.plex(13.5, relativeTo: .footnote)).foregroundStyle(Theme.muted).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
            if sent {
                Text("شكرًا، وصلنا بلاغك.").font(.plex(15, bold: true)).foregroundStyle(Theme.brandInk)
            } else {
                Button {
                    guard !sending else { return }
                    sending = true
                    Task {
                        sent = await API.report(storyId: storyId)
                        sending = false
                    }
                } label: {
                    Text("أبلغ عن خبر في غير مكانه")
                        .font(.plex(13.5, relativeTo: .footnote)).underline()
                        .foregroundStyle(Theme.muted)
                }
                .buttonStyle(.plain)
                .opacity(sending ? 0.5 : 1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 14)
        .overlay(alignment: .top) { Rectangle().fill(Theme.rule).frame(height: 1) }
    }
}
