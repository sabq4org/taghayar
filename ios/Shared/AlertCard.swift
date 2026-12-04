import SwiftUI

/// The expanded follow alert: what you last read, then what arrived since, and who said it.
/// Split by the reader's own read line, which lives on the device, not in the alert.
struct AlertCard: View {
    let payload: AlertPayload
    let readUpTo: Date?
    var now: Date = .now

    private var split: (was: Dev?, new: [Dev]) {
        guard let line = readUpTo else {
            // Never opened: the newest is new, the one before it is the context.
            return (payload.devs.dropLast().last, payload.devs.suffix(1).reversed())
        }
        let was = payload.devs.last { $0.fetchedAt <= line }
        let new = payload.devs.filter { $0.fetchedAt > line }
        return (was, new.reversed())
    }

    var body: some View {
        let (was, new) = split
        VStack(alignment: .leading, spacing: 0) {
            Text(payload.storyTitle)
                .font(.plex(16.5, bold: true, relativeTo: .headline))
                .foregroundStyle(Theme.ink)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 12)

            if let was {
                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text("آخر ما قرأته").font(.plex(11.5, bold: true, relativeTo: .caption2))
                        Spacer()
                        Text(Words.clock(was.at, now: now)).font(.plex(11.5, bold: true, relativeTo: .caption2))
                    }
                    .foregroundStyle(Theme.muted)
                    Text(was.line ?? was.title).font(.plex(14, relativeTo: .subheadline)).foregroundStyle(Theme.earlierAlertText)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(was.source).font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.muted)
                }
                .padding(.horizontal, 12).padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.soft, in: RoundedRectangle(cornerRadius: 12))

                Image(systemName: "arrow.down")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(Theme.brandInk)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 5)
                    .accessibilityHidden(true)
            }

            if new.isEmpty {
                Text("قرأت كل ما استجد في هذه القصة.")
                    .font(.plex(14, relativeTo: .subheadline)).foregroundStyle(Theme.muted)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
            } else {
                VStack(alignment: .leading, spacing: 8) {
                    Text(readUpTo == nil ? "الجديد" : "منذ قراءتك · \(Words.devs(new.count))")
                        .font(.plex(11.5, bold: true, relativeTo: .caption2))
                        .foregroundStyle(Theme.brandInk)
                    ForEach(Array(new.prefix(3).enumerated()), id: \.element.id) { i, d in
                        if i > 0 { Divider().overlay(Theme.rule) }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(d.line ?? d.title).font(.plex(14, bold: true, relativeTo: .subheadline)).foregroundStyle(Theme.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            Text("\(d.source) · \(Words.clock(d.at, now: now))")
                                .font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.muted)
                        }
                    }
                    if new.count > 3 {
                        Text("و\(Words.devs(new.count - 3)) أقدم في القصة")
                            .font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.muted)
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.rule))
                .overlay(alignment: .leading) {
                    UnevenRoundedRectangle(topLeadingRadius: 12, bottomLeadingRadius: 12)
                        .fill(Theme.brandInk).frame(width: 3)
                }
            }

            footer
                .font(.plex(12, relativeTo: .caption)).foregroundStyle(Theme.muted)
                .padding(.top, 10)
        }
        .padding(.horizontal, 16).padding(.vertical, 12)
        .arabic()
    }

    private var footer: Text {
        var parts: [String] = []
        if payload.outlets > 0 { parts.append("\(Words.outlets(payload.outlets)) غطّت القصة") }
        if payload.developmentCount > 0 {
            let since = payload.startedAt.map { " منذ \(Words.clock($0, now: now))" } ?? ""
            parts.append(Words.devs(payload.developmentCount) + since)
        }
        return Text(parts.joined(separator: " · "))
    }
}
