import SwiftUI

/// One story, laid out like the site's story page: «آخر ما ورد», «تسلسل القصة» with each
/// source and its link, «من غطّاها», and «كيف جمعنا القصة؟». The app adds the reader's
/// read line marks new arrivals at their original place in the timeline.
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
            if let card, card.developments > 1 {
                VStack(alignment: .leading, spacing: 10) {
                    Text("آخر ما ورد").font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundStyle(Theme.latestAction)
                    Text(card.latest.title).font(.plex(20, relativeTo: .title3)).foregroundStyle(Theme.latestTitle)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("آخر تطور \(Words.ago(card.latest.at)) / \(Words.devs(card.developments - 1))")
                        .font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.latestCaption)
                        .padding(.top, 4)
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.latestBackground, in: RoundedRectangle(cornerRadius: 18))
                .padding(.bottom, 26)
            }
            if let card, card.developments > 1 {
                Text("تسلسل القصة").font(.plex(22, bold: true, relativeTo: .title2)).foregroundStyle(Theme.ink)
                    .padding(.bottom, 14)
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
        let new = newDevs(d)
        let newIds = Set(new.map(\.id))
        // StoryDetail orders the timeline by publication time, then by article ID.
        let openingID = d.opening?.id
        let latest = d.developments.last { $0.id != openingID } ?? d.opening
        let history = d.developments.reversed().filter { $0.id != latest?.id }
        let newest = d.developments.map(\.fetchedAt).max()
        let startedAt = d.developments.first?.at ?? d.createdAt
        let contributors = d.contributingOutlets

        VStack(alignment: .leading, spacing: 0) {
            Text("يتحرك الآن").font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
                .padding(.top, 4)
            Text(d.title)
                .font(.plex(26, bold: true, relativeTo: .title))
                .foregroundStyle(Theme.ink)
                .padding(.top, 6).padding(.bottom, 14)
                .accessibilityAddTraits(.isHeader)

            FollowHead(id: id, newest: newest).padding(.bottom, 18)

            StoryContext(startedAt: startedAt, outlets: contributors.count)
                .padding(.bottom, 18)

            if let opening = latest, history.isEmpty {
                CardBox {
                    Text("بداية القصة").font(.plex(17, bold: true, relativeTo: .headline))
                        .foregroundStyle(Theme.ink).accessibilityAddTraits(.isHeader)
                    Text("لم يرد تطور جديد بعد.").font(.plex(14, relativeTo: .subheadline))
                        .foregroundStyle(Theme.muted).padding(.top, 3).padding(.bottom, 14)
                    EventView(dev: opening, isNew: false, storyId: id, isOpening: true,
                              showTitle: opening.title != d.title)
                }
                .id(opening.id)
            } else if let latest {
                LatestCard(latest: latest, storyId: id,
                           isUnread: newIds.contains(latest.id))
                    .padding(.bottom, 26)
            }

            if d.developments.count > 1, !history.isEmpty {
                Text("تسلسل القصة")
                    .font(.plex(22, bold: true, relativeTo: .title2))
                    .foregroundStyle(Theme.ink)
                    .padding(.bottom, 12)
                    .accessibilityAddTraits(.isHeader)
                Timeline(devs: history, newIDs: newIds, storyId: id, openingID: openingID)
            }

            if !contributors.isEmpty {
                OutletMixBox(mix: contributors).padding(.top, 26)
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
                .foregroundStyle(Theme.brand)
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

/// The story's frame of reference stays separate from its updates: one start date, then the
/// latest change, then the dated source-by-source history.
private struct StoryContext: View {
    let startedAt: Date
    let outlets: Int

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            ContextFact(label: "بداية التغطية", value: AbsoluteDate.string(startedAt))
            ContextFact(label: "التغطية", value: "\(Words.outlets(outlets))")
        }
        .padding(.vertical, 12)
        .padding(.horizontal, 8)
        .frame(maxWidth: .infinity)
        .background(Theme.soft.opacity(0.72), in: RoundedRectangle(cornerRadius: 14))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("بداية التغطية \(AbsoluteDate.string(startedAt))، \(Words.outlets(outlets))")
    }
}

private struct ContextFact: View {
    let label: String
    let value: String

    var body: some View {
        VStack(alignment: .center, spacing: 3) {
            Text(label).font(.plex(11.5, relativeTo: .caption)).foregroundStyle(Theme.muted)
            Text(value).font(.plex(13.5, bold: true, relativeTo: .footnote)).foregroundStyle(Theme.ink)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
    }
}

/// «آخر ما ورد»: the latest development and its lead, in the featured panel.
private struct LatestCard: View {
    @Environment(\.openURL) private var openURL
    let latest: Development
    let storyId: String
    let isUnread: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(isUnread ? "منذ قراءتك" : "آخر تغيير")
                    .font(.plex(13.5, bold: true, relativeTo: .footnote))
                    .foregroundStyle(Theme.latestAction)
                Spacer(minLength: 0)
                Text(Words.clock(latest.at))
                    .font(.plex(12.5, relativeTo: .caption))
                    .foregroundStyle(Theme.latestCaption)
            }
            Text(latest.title).font(.plex(20, relativeTo: .title3)).foregroundStyle(Theme.latestTitle)
                .fixedSize(horizontal: false, vertical: true)
            if let summary = latest.summary {
                Text(summary).font(.plex(15, relativeTo: .body)).foregroundStyle(Theme.latestSummary)
                    .lineSpacing(5)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let line = latest.line {
                Text("ما أضافه: \(line)")
                    .font(.plex(14.5, relativeTo: .body))
                    .foregroundStyle(Theme.latestBody)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 12) {
                (Text("في ") + Text(latest.source).bold())
                    .font(.plex(14, relativeTo: .subheadline))
                    .foregroundStyle(Theme.latestBody)
                if let s = latest.url, let url = URL(string: s) {
                    Button {
                        if let sourceID = latest.sourceId { API.count("source_clicked", outlet: sourceID) }
                        openURL(url)
                    } label: {
                        Text("اقرأ لدى المصدر ↗")
                            .font(.plex(14, bold: true, relativeTo: .subheadline))
                            .foregroundStyle(Theme.latestAction)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("اقرأ الخبر لدى \(latest.source)")
                }
            }
            Text("ظهر في التطبيق: \(AbsoluteDate.string(latest.fetchedAt))")
                .font(.plex(12.5, relativeTo: .caption)).foregroundStyle(Theme.latestCaption)
            HStack(spacing: 16) {
                ShareLink(item: DevelopmentShareText.make(storyID: storyId, development: latest)) {
                    Label("شارك التغيير", systemImage: "square.and.arrow.up")
                }
                .accessibilityLabel("شارك هذا التغيير")
                ReportDevelopmentButton(storyId: storyId, articleId: latest.id, onLatestCard: true)
            }
            .font(.plex(13.5, bold: true, relativeTo: .footnote))
            .foregroundStyle(Theme.latestAction)
            .padding(.top, 2)
        }
        .id(latest.id)
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.latestBackground, in: RoundedRectangle(cornerRadius: 18))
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

/// Developments newest first by publication time, with explicit Riyadh day groups.
private struct Timeline: View {
    let devs: [Development]
    let newIDs: Set<String>
    let storyId: String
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
                    HStack(alignment: .top, spacing: 12) {
                        VStack(spacing: 0) {
                            Circle()
                                .strokeBorder(newIDs.contains(dev.id) ? Theme.brand : Theme.timelineDot, lineWidth: 2.5)
                                .background(Circle().fill(newIDs.contains(dev.id) ? Theme.brand : Theme.paper))
                                .frame(width: 18, height: 18)
                            if !isLast {
                                Rectangle().fill(Theme.timelineRule).frame(width: 2).frame(maxHeight: .infinity)
                            }
                        }
                        .padding(.top, 2)
                        EventView(dev: dev, isNew: newIDs.contains(dev.id), storyId: storyId, isOpening: dev.id == openingID)
                            .id(dev.id)
                            .padding(.bottom, 22)
                    }
                }
            }
        }
    }
}

private struct EventView: View {
    @Environment(\.openURL) private var openURL
    let dev: Development
    let isNew: Bool
    let storyId: String
    let isOpening: Bool
    var showTitle = true

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("نشر المصدر: \(Words.clock(dev.at))")
                    .font(.plex(13, relativeTo: .footnote))
                    .foregroundStyle(Theme.muted)
                if isNew {
                    Text("منذ قراءتك").font(.plex(11.5, bold: true, relativeTo: .caption2)).foregroundStyle(Theme.timelineBadgeText)
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Theme.timelineBadgeBackground, in: RoundedRectangle(cornerRadius: 5))
                }
            }
            if showTitle {
                Text(dev.title)
                    .font(.plex(17, bold: true, relativeTo: .headline))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !isOpening, let line = dev.line {
                (Text("ما أضافه: ").bold().foregroundColor(Theme.dark) + Text(line))
                    .font(.plex(15, relativeTo: .subheadline))
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let summary = dev.summary {
                Text(summary)
                    .font(.plex(14, relativeTo: .subheadline))
                    .foregroundStyle(Theme.bodySecondary)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if abs(dev.fetchedAt.timeIntervalSince(dev.at)) >= 60 {
                Text("ظهر في التطبيق: \(AbsoluteDate.string(dev.fetchedAt))")
                    .font(.plex(12.5, relativeTo: .caption))
                    .foregroundStyle(Theme.muted)
            }
            HStack(spacing: 14) {
                (Text("في ") + Text(dev.source).bold())
                    .font(.plex(14, relativeTo: .subheadline)).foregroundStyle(Theme.ink)
                if let s = dev.url, let url = URL(string: s) {
                    Button {
                        if let id = dev.sourceId { API.count("source_clicked", outlet: id) }
                        openURL(url)
                    } label: {
                        Text("اقرأ لدى المصدر ↗").font(.plex(14, bold: true, relativeTo: .subheadline)).foregroundStyle(Theme.brand)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("اقرأ الخبر لدى \(dev.source)")
                }
                ReportDevelopmentButton(storyId: storyId, articleId: dev.id, isOpening: isOpening)
                ShareLink(item: DevelopmentShareText.make(storyID: storyId, development: dev, isOpening: isOpening)) {
                    Text("شارك")
                        .font(.plex(13.5, bold: true, relativeTo: .subheadline))
                        .foregroundStyle(Theme.brand)
                }
                .accessibilityLabel(isOpening ? "شارك بداية القصة" : "شارك هذا التغيير")
            }
            .padding(.top, 2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ReportDevelopmentButton: View {
    let storyId: String
    let articleId: String
    var onLatestCard = false
    var isOpening = false
    @State private var state: State = .idle

    enum State { case idle, sending, sent, failed }

    var body: some View {
        Button {
            guard state == .idle || state == .failed else { return }
            state = .sending
            Task {
                let ok = await API.report(storyId: storyId, articleId: articleId)
                state = ok ? .sent : .failed
            }
        } label: {
            Text(label)
                .font(.plex(12.5, bold: true, relativeTo: .caption))
                .foregroundStyle(state == .failed ? (onLatestCard ? Theme.latestAlert : Theme.alert) : (onLatestCard ? Theme.latestAction : Theme.brand))
        }
        .buttonStyle(.plain)
        .disabled(state == .sending || state == .sent)
        .accessibilityLabel(state == .idle ? (isOpening ? "أبلغ عن هذه المادة" : "أبلغ عن هذا التطور") : label)
    }

    private var label: String {
        switch state {
        case .idle: "بلاغ"
        case .sending: "جارٍ الإرسال…"
        case .sent: "وصل البلاغ"
        case .failed: "فشل، أعد المحاولة"
        }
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
                            Capsule().fill(Theme.chartTrack)
                            Capsule().fill(Theme.brand).frame(width: geo.size.width * CGFloat(m.n) / CGFloat(peak))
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
            Text("نعرض الخبر الأول ثم ما تضيفه المصادر من معلومات جديدة. نقل الخبر نفسه لا يُحتسب تطورًا. الفرز آلي وقد يخطئ.")
                .font(.plex(14.5, relativeTo: .body)).foregroundStyle(Theme.muted).lineSpacing(4)
                .padding(.bottom, 16)
            if sent {
                Text("شكرًا، وصلنا بلاغك.").font(.plex(15, bold: true)).foregroundStyle(Theme.brand)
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
