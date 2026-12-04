import SwiftUI
import UIKit
import CoreText

/// The first value is the classic palette. Disable the trial to restore it throughout the app.
/// Colors follow the system appearance. `brand` is a fill that keeps light text readable;
/// `brandInk` is the same green used as text and hairlines.
enum Theme {
    static let usesBabyBlue = false

    private static func color(_ classic: UInt32, _ blue: UInt32, dark classicDark: UInt32, darkBlue: UInt32) -> Color {
        Color(uiColor: UIColor { traits in
            let hex: UInt32
            if traits.userInterfaceStyle == .dark {
                hex = usesBabyBlue ? darkBlue : classicDark
            } else {
                hex = usesBabyBlue ? blue : classic
            }
            return UIColor(hex: hex)
        })
    }

    static let ink = color(0x1A2420, 0x14283F, dark: 0xE7EEE9, darkBlue: 0xE8EEF6)
    static let muted = color(0x5C675F, 0x485C70, dark: 0xA8B5AC, darkBlue: 0xA8B6C6)
    static let paper = color(0xF6F5F1, 0xF7FAFD, dark: 0x121614, darkBlue: 0x101418)
    static let rule = color(0xE4E1D8, 0xD6E1ED, dark: 0x2C3832, darkBlue: 0x2A3542)
    static let brand = color(0x164E40, 0x234775, dark: 0x1F6B45, darkBlue: 0x2E5F92)
    static let brandInk = color(0x164E40, 0x234775, dark: 0x9ED9BC, darkBlue: 0xA9CFF5)
    static let dark = color(0x103E34, 0x172F54, dark: 0xD7E8DF, darkBlue: 0xD6E6F6)
    static let accent = color(0xE7F2EA, 0x93C5FD, dark: 0x1A2E26, darkBlue: 0x1A2C40)
    static let signal = color(0x1F6B45, 0x3B82C4, dark: 0x3D9A68, darkBlue: 0x6AA4D4)
    static let card = color(0xFFFFFF, 0xFFFFFF, dark: 0x1C2420, darkBlue: 0x1A222C)
    static let soft = color(0xEEECE6, 0xE8F1FC, dark: 0x1A211E, darkBlue: 0x1A2128)
    static let onBrandMuted = color(0xD7E8DF, 0xC9DFF9, dark: 0xC5DDD0, darkBlue: 0xC9DFF0)
    static let onBrandHeading = Color.white
    static let alert = color(0xB42318, 0x8E221B, dark: 0xF0B2A8, darkBlue: 0xF0B2A8)
    static let markCut = color(0xE7F2EA, 0xC9DFF9, dark: 0xD7E8DF, darkBlue: 0xC9DFF9)

    static let latestBackground = brand
    static let latestTitle = Color.white
    static let latestBody = Color.white.opacity(0.9)
    static let latestSummary = Color.white.opacity(0.88)
    static let latestCaption = usesBabyBlue ? Color.white.opacity(0.85) : onBrandMuted
    static let latestAction = usesBabyBlue ? Color.white : Color(hex: 0xE7F2EA)
    static let latestAlert = color(0xB42318, 0xFFD6D1, dark: 0xFFD0C8, darkBlue: 0xFFD6D1)
    static let timelineBadgeBackground = brand
    static let timelineBadgeText = Color.white
    static let updateBackground = color(0xE7F2EA, 0xEEF6FF, dark: 0x1A2E26, darkBlue: 0x1A2836)
    static let updateEdge = signal
    static let timelineDot = color(0x1F6B45, 0x7189A2, dark: 0x3D9A68, darkBlue: 0x8AA4BC)
    static let timelineRule = color(0xC9DDD0, 0xB5C9E1, dark: 0x2F4A3C, darkBlue: 0x2A3C4A)
    static let bodySecondary = color(0x3A4640, 0x3C5066, dark: 0xC5D0C8, darkBlue: 0xC5D0D8)
    static let chartTrack = color(0xE6E4DC, 0xE3ECF6, dark: 0x24302B, darkBlue: 0x243038)
    static let earlierAlertText = color(0x4B5A51, 0x485C70, dark: 0xC5D0C8, darkBlue: 0xC5D0D8)
}

private extension UIColor {
    convenience init(hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1
        )
    }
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
