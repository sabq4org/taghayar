import SwiftUI

/// The site's mark: the same polygon styles.css clips `.mark` with, filled in the brand color.
struct BrandMark: View {
    var size: CGFloat = 30

    private static let points: [(CGFloat, CGFloat)] = [
        (0, 0.65), (0.25, 0.65), (0.25, 0.42), (0.49, 0.42), (0.49, 0.18), (0.83, 0.18), (0.83, 0),
        (1, 0), (1, 0.40), (0.71, 0.40), (0.71, 0.64), (0.46, 0.64), (0.46, 0.87), (0.17, 0.87),
        (0.17, 1), (0, 1),
    ]

    var body: some View {
        Canvas { ctx, sz in
            var p = Path()
            for (i, pt) in Self.points.enumerated() {
                let q = CGPoint(x: pt.0 * sz.width, y: pt.1 * sz.height)
                if i == 0 { p.move(to: q) } else { p.addLine(to: q) }
            }
            p.closeSubpath()
            ctx.fill(p, with: .color(Theme.brand))
            ctx.clip(to: p)
            ctx.fill(Path(CGRect(x: sz.width * 0.71, y: 0, width: sz.width * 0.29, height: sz.height * 0.40)), with: .color(Theme.markCut))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Logo and name, as the site's masthead shows them.
struct BrandBar: View {
    var body: some View {
        HStack(spacing: 5) {
            BrandMark(size: 37)
            (Text("وش تغيّر") + Text("؟").foregroundColor(Theme.brandInk))
                .font(.plex(34, bold: true, relativeTo: .largeTitle))
                .foregroundStyle(Theme.ink)
            Spacer()
        }
        .padding(.top, 4)
        .padding(.bottom, 4)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("وش تغيّر؟")
        .accessibilityAddTraits(.isHeader)
    }
}

/// White card with the site's hairline border.
struct CardBox<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) { content }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).stroke(Theme.rule))
    }
}

/// «الجديد:» / «آخر تطور:» box: a tinted panel with a bar on its trailing edge.
struct DeltaBox: View {
    let label: String?
    let text: String
    let by: String?
    var badge: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let badge, !badge.isEmpty {
                Text(badge)
                    .font(.plex(11.5, bold: true, relativeTo: .caption2))
                    .foregroundStyle(Theme.dark)
                    .padding(.horizontal, 7).padding(.vertical, 1)
                    .background(Theme.soft, in: RoundedRectangle(cornerRadius: 5))
            }
            (label.map { Text("\($0) ").bold().foregroundColor(Theme.dark) } ?? Text(""))
                .font(.plex(15, relativeTo: .subheadline))
            + Text(text).font(.plex(15, relativeTo: .subheadline)).foregroundColor(Theme.ink)
            if let by {
                Text(by).font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
            }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 14).padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.updateBackground)
        .overlay(alignment: .trailing) {
            Rectangle().fill(Theme.updateEdge).frame(width: 3)
        }
        .clipShape(RoundedRectangle(cornerRadius: 4))
    }
}

/// «تابع القصة» / «تتابعها»: outline when not following, accent when following (as on the site).
struct FollowChip: View {
    @Environment(AppModel.self) private var model
    let id: String
    let newest: Date?

    var body: some View {
        let on = model.isFollowing(id)
        Button {
            if on { model.unfollow(id) } else { model.follow(id, newest: newest) }
        } label: {
            Text(on ? "تتابعها" : "تابع القصة")
                .font(.plex(15, bold: true))
                .foregroundStyle(Theme.dark)
                .padding(.horizontal, 18).padding(.vertical, 10)
                .background(on ? Theme.accent : Color.clear, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(on ? Color.clear : Theme.rule, lineWidth: 1.5))
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.selection, trigger: on)
        .accessibilityHint(on ? "يوقف متابعة القصة" : "يعلّم لك الجديد فيها ويرسل تنبيهًا عند كل تطور")
    }
}

/// Outline button in the site's secondary style.
struct SecondaryButton: View {
    let title: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.plex(15, bold: true))
                .foregroundStyle(Theme.dark)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 13)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.rule, lineWidth: 1.5))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
