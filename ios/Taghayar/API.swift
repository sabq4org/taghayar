import Foundation

/// The news engine's JSON (server.js). Simulator Debug uses the local engine. Physical devices and Release use taghayar.com.
struct API {
    static let base: URL = {
        let s = Bundle.main.object(forInfoDictionaryKey: "TaghayarBaseURL") as? String ?? ""
        return URL(string: s).flatMap { $0.scheme == nil ? nil : $0 } ?? URL(string: "https://taghayar.com")!
    }()

    enum Failure: Error { case status(Int) }

    enum AlertMode: String, CaseIterable, Codable, Sendable {
        case instant
        case daily
        case mute
    }

    struct AlertStatus: Sendable {
        let stories: [String]
        let modes: [String: AlertMode]
        let dailySupported: Bool
    }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 15
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: c)
    }()

    private static func get<T: Decodable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
        try ISODate.decoder.decode(T.self, from: await raw(path, query: query))
    }

    private static func raw(_ path: String, query: [URLQueryItem] = []) async throws -> Data {
        var comps = URLComponents(url: base.appending(path: path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { comps.queryItems = query }
        let url = comps.url!
        // Unstructured on purpose: SwiftUI cancels a pull-to-refresh task as soon as the list it
        // belongs to redraws, and a cancelled URLSession request would end the refresh empty.
        let (data, response) = try await Task { try await session.data(from: url) }.value
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard code == 200 else { throw Failure.status(code) }
        return data
    }

    static func now() async throws -> NowResponse { try await get("api/app/now") }

    /// The feed with its raw bytes, so the app can keep the last copy for when the network is gone.
    static func nowWithData() async throws -> (NowResponse, Data) {
        let data = try await raw("api/app/now")
        return (try ISODate.decoder.decode(NowResponse.self, from: data), data)
    }
    static func story(_ id: String) async throws -> StoryDetail { try await get("api/app/story/\(id)") }
    static func followed(_ ids: [String]) async throws -> [FollowedRow] {
        var rows: [FollowedRow] = []
        for start in stride(from: 0, to: ids.count, by: 100) {
            let chunk = ids[start..<min(start + 100, ids.count)]
            let batch: [FollowedRow] = try await get("api/stories", query: [URLQueryItem(name: "ids", value: chunk.joined(separator: ","))])
            rows.append(contentsOf: batch)
        }
        return rows
    }

    static func archive(page: Int) async throws -> ArchivePage {
        try await get("api/app/archive", query: [URLQueryItem(name: "page", value: String(page))])
    }

    static func today() async throws -> TodayResponse {
        try await get("api/app/today")
    }

    static func search(_ query: String) async throws -> SearchResponse {
        try await get("api/app/search", query: [URLQueryItem(name: "q", value: query)])
    }

    /// «أبلغ عن خبر في غير مكانه», the same endpoint the site uses. True when it was received.
    static func report(storyId: String, articleId: String? = nil) async -> Bool {
        var req = URLRequest(url: base.appending(path: "api/stories/\(storyId)/report"))
        req.httpMethod = "POST"
        if let articleId {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: ["articleId": articleId])
        }
        guard let (_, response) = try? await session.data(for: req) else { return false }
        return (response as? HTTPURLResponse)?.statusCode == 204
    }

    /// One trial counter (lib/metrics.js): the kind of event, never the reader or the story.
    /// Fire and forget; a lost count costs nothing.
    static func count(_ kind: String, outlet: String? = nil) {
        Task { await sendCount(kind, outlet: outlet) }
    }

    static func sendCount(_ kind: String, outlet: String? = nil) async {
        var body: [String: String] = ["kind": kind, "platform": "ios"]
        if let outlet { body["outlet"] = outlet }
        var req = URLRequest(url: base.appending(path: "api/app/event"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        _ = try? await session.data(for: req)
    }

    static func storyPage(_ id: String) -> URL { base.appending(path: "story/\(id)") }
    static var spendingPage: URL { base.appending(path: "spending") }

    /// Which APNs environment issued this device's token. It follows how the build was signed,
    /// not Debug/Release: a Release build signed for development still gets sandbox tokens,
    /// and sending those to production would get the device dropped as BadDeviceToken.
    static let sandbox: Bool = {
        #if targetEnvironment(simulator)
        return true
        #else
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url),
              let text = String(data: data, encoding: .isoLatin1),
              let key = text.range(of: "<key>aps-environment</key>") else {
            return false // no profile: App Store build, production
        }
        let rest = text[key.upperBound...].prefix(80)
        return rest.contains("<string>development</string>")
        #endif
    }()

    /// Follow alerts on this device. 404 means alerts are off on the server; the follow still
    /// works on the device. Returns whether the server took the request.
    @discardableResult
    static func alerts(_ action: String, token: String, storyIds: [String]? = nil, storyId: String? = nil, mode: AlertMode? = nil) async -> Data? {
        var body: [String: Any] = ["token": token, "sandbox": sandbox]
        if let storyIds { body["storyIds"] = storyIds }
        if let storyId { body["storyId"] = storyId }
        if let mode { body["mode"] = mode.rawValue }
        var req = URLRequest(url: base.appending(path: "api/apns/\(action)"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "content-type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        guard let (data, response) = try? await session.data(for: req),
              let code = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(code) else { return nil }
        return data
    }

    /// The stories the server alerts this device about, or nil when it can't say.
    static func alertedStories(token: String) async -> [String]? {
        await alertStatus(token: token)?.stories
    }

    /// Legacy servers return only `stories`; daily mode is deliberately false
    /// unless the server explicitly advertises the capability.
    static func alertStatus(token: String) async -> AlertStatus? {
        guard let data = await alerts("status", token: token),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let stories = obj["stories"] as? [String] else { return nil }
        let rawModes = obj["modes"] as? [String: String] ?? [:]
        let modes = Dictionary(uniqueKeysWithValues: stories.map { ($0, AlertMode(rawValue: rawModes[$0] ?? "instant") ?? .instant) })
        let capabilities = obj["capabilities"] as? [String: Any]
        let daily = capabilities?["daily"] as? Bool == true
        return AlertStatus(stories: stories, modes: modes, dailySupported: daily)
    }
}
