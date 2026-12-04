import Foundation

/// The same wording as lib/views.js, so the app and the site say things the same way.
enum Words {
    static let locale = Locale(identifier: "ar_SA@numbers=latn;calendar=gregorian")
    static let riyadh = TimeZone(identifier: "Asia/Riyadh") ?? .current

    /// Arabic number agreement: 1, 2, 3–10, 11+ take different forms.
    static func counted(_ n: Int, _ forms: (one: String, two: String, few: String, many: String)) -> String {
        if n == 1 { return forms.one }
        if n == 2 { return forms.two }
        if n >= 3 && n <= 10 { return "\(n) \(forms.few)" }
        return "\(n) \(forms.many)"
    }

    static func outlets(_ n: Int) -> String { counted(n, ("مصدر واحد", "مصدران", "مصادر", "مصدرًا")) }
    static func devs(_ n: Int) -> String { counted(n, ("تطور واحد", "تطوران", "تطورات", "تطورًا")) }
    static func copies(_ n: Int) -> String { counted(n, ("نسخة أخرى", "نسختان أخريان", "نسخ أخرى", "نسخة أخرى")) }
    static func stories(_ n: Int) -> String { counted(n, ("قصة واحدة", "قصتان", "قصص", "قصة")) }

    /// «حُدّث الآن» / «حُدّث قبل دقيقتين».
    static func updated(_ date: Date, now: Date = .now) -> String {
        let a = ago(date, now: now)
        return "حُدّث \(a)"
    }

    static func ago(_ date: Date, now: Date = .now) -> String {
        let mins = max(0, Int((now.timeIntervalSince(date) / 60).rounded()))
        if mins < 1 { return "الآن" }
        if mins < 60 { return "قبل \(counted(mins, ("دقيقة", "دقيقتين", "دقائق", "دقيقة")))" }
        let hours = Int((Double(mins) / 60).rounded())
        if hours < 24 { return "قبل \(counted(hours, ("ساعة", "ساعتين", "ساعات", "ساعة")))" }
        let days = Int((Double(hours) / 24).rounded())
        return "قبل \(counted(days, ("يوم", "يومين", "أيام", "يومًا")))"
    }

    private static let clockFormat: DateFormatter = {
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = riyadh
        f.dateFormat = "h:mm a" // «10:40 ص», as the site writes it
        return f
    }()

    private static let dayFormat: DateFormatter = {
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = riyadh
        f.dateFormat = "d MMMM"
        return f
    }()

    /// «11:56 م», or «2 ديسمبر، 11:56 م» when it is not today in Riyadh.
    static func clock(_ date: Date, now: Date = .now) -> String {
        let t = clockFormat.string(from: date)
        return dayFormat.string(from: date) == dayFormat.string(from: now) ? t : "\(dayFormat.string(from: date))، \(t)"
    }
}
