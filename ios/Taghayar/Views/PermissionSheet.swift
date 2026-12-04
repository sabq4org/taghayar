import SwiftUI

/// Shown after the first follow, before the system prompt: the alert rules, in the server's own terms.
struct PermissionSheet: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                Text("نخبرك حين تتغير هذه القصة")
                    .font(.plex(22, bold: true, relativeTo: .title2))
                    .padding(.bottom, 6)
                Text("تابعت القصة. إن سمحت بالتنبيهات يصلك تطورها الجديد فقط، أما الخبر نفسه حين يتكرر في مصادر أخرى فلا يصلك عنه تنبيه.")
                    .font(.plex(14.5)).foregroundStyle(Theme.muted)
                    .padding(.bottom, 14)
                VStack(spacing: 0) {
                    rule("clock", "تنبيه واحد كل 30 دقيقة كحد أقصى", "ما يصل خلالها يُجمع في التنبيه التالي.")
                    Divider().overlay(Theme.rule)
                    rule("moon", "لا شيء من 12 ليلًا إلى 7 صباحًا", "ما يجدّ ليلًا يصلك في تنبيه واحد عند السابعة.")
                    Divider().overlay(Theme.rule)
                    rule("minus.circle", "تتوقف بعد 7 أيام بلا تطور", "لا تبقى قصة انتهت ترسل لك تنبيهات.")
                }
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(Theme.rule))
                .padding(.bottom, 18)
                PrimaryButton(title: "اسمح بالتنبيهات") { Task { await model.requestAlerts() } }
                Button { model.declineAlerts() } label: {
                    Text("ليس الآن").font(.plex(16, bold: true)).foregroundStyle(Theme.brandInk)
                        .frame(maxWidth: .infinity).padding(.vertical, 10)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 22).padding(.top, 26)
        }
        .background(Theme.paper)
        .foregroundStyle(Theme.ink)
    }

    private func rule(_ icon: String, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: icon).foregroundStyle(Theme.brandInk).font(.system(size: 18)).frame(width: 22).padding(.top, 2)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.plex(14.5, bold: true))
                Text(detail).font(.plex(13, relativeTo: .footnote)).foregroundStyle(Theme.muted)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
    }
}
