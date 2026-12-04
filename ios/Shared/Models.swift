import Foundation

// The JSON the server sends (see /api/app/* in server.js). Ids are strings, times ISO 8601.

struct Dev: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    var line: String? = nil // «الجديد» as Claude wrote it; absent until written
    let source: String
    let at: Date
    let fetchedAt: Date
}

struct NowStory: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let outlets: Int
    let developments: Int
    let recentDevs: Int
    let latest: Dev
    let hourly: [Int]
    let lastDevelopmentAt: Date
    let createdAt: Date?
    let repeatsSince: Int?
    let devsFetchedAt: Date?
    var section: String? = nil // a key of NowResponse.sections
}

struct StorySection: Codable, Hashable, Sendable {
    let key: String
    let label: String
}

struct NowResponse: Codable, Sendable {
    let outlets: Int
    let stories: [NowStory]
    var sections: [StorySection]? = nil // present once the server classifies stories
}

struct Repeat: Codable, Hashable, Sendable {
    let source: String
    var sourceId: String? = nil
    let title: String?
    let url: String?
    let at: Date
}

struct Development: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let summary: String? // the publisher's lead, absent when it only repeats the title
    let source: String
    var sourceId: String? = nil // sources.json id, for the referral count
    var line: String? = nil // what this development added, as Claude wrote it
    let url: String?
    let at: Date
    let fetchedAt: Date
    let repeats: [Repeat]
}

struct StoryDetail: Codable, Identifiable, Sendable {
    let id: String
    let title: String
    let createdAt: Date
    let outlets: Int
    let developments: [Development] // oldest first
    let outletMix: [OutletCount]? // «من غطّاها», most articles first
}

struct OutletCount: Codable, Hashable, Sendable {
    let name: String
    let n: Int
}

/// /api/app/archive: stories two or more outlets covered, newest first, 30 a page.
struct ArchivePage: Codable, Sendable {
    struct Story: Codable, Identifiable, Hashable, Sendable {
        struct Latest: Codable, Hashable, Sendable {
            let title: String
            let source: String
            let at: Date
        }
        let id: String
        let title: String
        let outlets: Int
        let developments: Int
        let createdAt: Date
        let latest: Latest
    }
    let page: Int
    let totalPages: Int
    let total: Int
    let stories: [Story]
}

/// A row of /api/stories?ids= (what «أتابعها» needs): the latest developments, newest first.
struct FollowedRow: Codable, Identifiable, Sendable {
    struct Item: Codable, Hashable, Sendable {
        let id: String
        let title: String
        let at: Date
        let fetchedAt: Date

        // Postgres json_agg writes this id as a number; everywhere else ids are strings.
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            if let n = try? c.decode(Int64.self, forKey: .id) { id = String(n) } else { id = try c.decode(String.self, forKey: .id) }
            title = try c.decode(String.self, forKey: .title)
            at = try c.decode(Date.self, forKey: .at)
            fetchedAt = try c.decode(Date.self, forKey: .fetchedAt)
        }
    }
    let id: String
    let title: String
    let developments: [Item]
}

/// The custom keys of a follow alert, next to `aps`.
struct AlertPayload: Sendable {
    let storyId: String
    let storyTitle: String
    let outlets: Int
    let developmentCount: Int
    let startedAt: Date?
    let devs: [Dev] // oldest first

    init?(userInfo: [AnyHashable: Any]) {
        guard let storyId = userInfo["storyId"] as? String else { return nil }
        self.storyId = storyId
        storyTitle = userInfo["storyTitle"] as? String ?? ""
        outlets = userInfo["outlets"] as? Int ?? 0
        developmentCount = userInfo["developmentCount"] as? Int ?? 0
        startedAt = (userInfo["startedAt"] as? String).flatMap(ISODate.parse)
        let raw = userInfo["devs"] as? [[String: Any]] ?? []
        devs = raw.compactMap { d in
            guard let id = d["id"] as? String, let title = d["title"] as? String,
                  let at = (d["at"] as? String).flatMap(ISODate.parse),
                  let fetchedAt = (d["fetchedAt"] as? String).flatMap(ISODate.parse) else { return nil }
            return Dev(id: id, title: title, source: d["source"] as? String ?? "", at: at, fetchedAt: fetchedAt)
        }
    }

    /// Newest fetch time in the alert: «قرأتها» moves the read line up to here.
    var newestFetch: Date? { devs.map(\.fetchedAt).max() }
}

/// Postgres and JavaScript write timestamps differently (micro vs milliseconds, `Z` vs `+00:00`).
enum ISODate {
    nonisolated static func parse(_ s: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = withFraction.date(from: s) { return d }
        // Trim fractions longer than milliseconds, keep the rest.
        if let dot = s.firstIndex(of: ".") {
            let digits = s[s.index(after: dot)...].prefix { $0.isNumber }
            if digits.count > 3 {
                let trimmed = String(s[..<dot]) + "." + digits.prefix(3) + s[s.index(after: dot)...].dropFirst(digits.count)
                if let d = withFraction.date(from: trimmed) { return d }
            }
        }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: s)
    }

    nonisolated static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.dateDecodingStrategy = .custom { decoder in
            let c = try decoder.singleValueContainer()
            let s = try c.decode(String.self)
            guard let date = parse(s) else {
                throw DecodingError.dataCorruptedError(in: c, debugDescription: "bad date \(s)")
            }
            return date
        }
        return d
    }()
}
