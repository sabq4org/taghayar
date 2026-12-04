import SwiftUI
import CoreText

/// The site's palette (styles.css) and its typeface, IBM Plex Sans Arabic.
enum Theme {
    static let ink = Color(hex: 0x182921)
    static let muted = Color(hex: 0x58675E)
    static let paper = Color(hex: 0xF9FAF6)
    static let rule = Color(hex: 0xD7DFD5)
    static let green = Color(hex: 0x164E40)
    static let dark = Color(hex: 0x103E34)
    static let mint = Color(hex: 0xE0EFB2)
    static let card = Color.white
    static let soft = Color(hex: 0xE9EDE7)
    static let onGreenMuted = Color(hex: 0xBFD3C6)
    static let alert = Color(hex: 0xB42318)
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
