import SwiftUI
import CoreText

/// The first value is the classic palette. Disable the trial to restore it throughout the app.
enum Theme {
    static let usesBabyBlue = false

    private static func color(_ classic: UInt32, _ blue: UInt32) -> Color {
        Color(hex: usesBabyBlue ? blue : classic)
    }

    static let ink = color(0x1A2420, 0x14283F)
    static let muted = color(0x5C675F, 0x485C70)
    static let paper = color(0xF6F5F1, 0xF7FAFD)
    static let rule = color(0xE4E1D8, 0xD6E1ED)
    static let brand = color(0x164E40, 0x234775)
    static let dark = color(0x103E34, 0x172F54)
    static let accent = color(0xE7F2EA, 0x93C5FD)
    static let signal = color(0x1F6B45, 0x3B82C4)
    static let card = Color.white
    static let soft = color(0xEEECE6, 0xE8F1FC)
    static let onBrandMuted = color(0xD7E8DF, 0xC9DFF9)
    static let onBrandHeading = usesBabyBlue ? accent : Color.white
    static let alert = color(0xB42318, 0x8E221B)

    static let latestBackground = brand
    static let latestTitle = Color.white
    static let latestBody = Color.white.opacity(0.9)
    static let latestSummary = Color.white.opacity(0.88)
    static let latestCaption = usesBabyBlue ? Color.white.opacity(0.85) : onBrandMuted
    static let latestAction = usesBabyBlue ? Color.white : accent
    static let latestAlert = usesBabyBlue ? Color(hex: 0xFFD6D1) : alert
    static let timelineBadgeBackground = brand
    static let timelineBadgeText = Color.white
    static let updateBackground = color(0xE7F2EA, 0xEEF6FF)
    static let updateEdge = signal
    static let timelineDot = color(0x1F6B45, 0x7189A2)
    static let timelineRule = color(0xC9DDD0, 0xB5C9E1)
    static let bodySecondary = color(0x3A4640, 0x3C5066)
    static let chartTrack = color(0xE6E4DC, 0xE3ECF6)
    static let earlierAlertText = color(0x4B5A51, 0x485C70)
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

enum Plex {
    /// Registers the bundled fonts once per process (the app and the extension each call it).
    static func register() {
        for name in ["IBMPlexSansArabic-Regular", "IBMPlexSansArabic-Bold"] {
            guard let url = Bundle.main.url(forResource: name, withExtension: "ttf") else { continue }
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }
}

extension Font {
    /// Plex at a base size that still follows Dynamic Type.
    static func plex(_ size: CGFloat, bold: Bool = false, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom(bold ? "IBMPlexSansArabic-Bold" : "IBMPlexSansArabic-Regular", size: size, relativeTo: style)
    }
}

extension View {
    /// Arabic, right to left, Latin digits: the three rules of every screen.
    func arabic() -> some View {
        environment(\.layoutDirection, .rightToLeft)
            .environment(\.locale, Words.locale)
    }
}
