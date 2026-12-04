import SwiftUI
import os

/// `-CaneiSelfTest`: the app opens every tab the way a reviewer does and writes
/// down what it saw.
///
/// WHY THE APP TESTS ITSELF. 1.1 (15) and 1.1 (16) were rejected because every
/// tab was blank, and nothing this project ran could have said so beforehand:
/// the simulator flows checked the tab BAR and the absence of the word
/// "offline", both true on a blank screen, and could not reliably read inside a
/// web view at all. The page can describe itself; only the app can ask it.
///
/// What it does, launched by tests/ios-gate/run.sh on a fresh simulator:
///   1. selects each tab in turn — `selection`, the same path a tap takes, so
///      RootView's `onChange` → `AppState.didSelect` runs exactly as it would;
///   2. waits for the first page to finish, a named error, or 25 s;
///   3. asks the page where it is, how much visible text it has and whether
///      the sign-in form is in it (a fresh install is signed out, so every tab
///      must be on the sign-in page), and saves the web view's own snapshot;
///   4. drops `NN-<tab>.ready` so the gate can photograph the WHOLE screen —
///      overlays, error screen and tab bar included — and waits for it;
///   5. writes `results.json` and `done`.
/// Files go to Documents/selftest; the gate reads them from the simulator's
/// container. tests/ios-gate/check.py judges.
///
/// INERT FOR EVERYONE ELSE. Launch arguments cannot be passed to an app opened
/// from the home screen, so this never runs on a phone in someone's pocket. It
/// reads nothing that is not already on the screen, and it never signs in.
@MainActor
enum SelfTest {
    static var isRequested: Bool {
        ProcessInfo.processInfo.arguments.contains("-CaneiSelfTest")
    }

    private static var started = false
    private static let trace = Logger(subsystem: "com.caneisubirats.erp", category: "selftest")

    private struct TabResult: Encodable {
        let index: Int
        let tab: String
        let status: String
        let ms: Int
        let phase: String
        let code: String
        let path: String
        let login: Bool
        let text: Int
        let ready: String
    }

    private struct Report: Encodable {
        let tabs: [TabResult]
        let language: String
        let build: String
    }

    static func startIfRequested(_ app: AppState) {
        guard isRequested, !started else { return }
        started = true
        Task { @MainActor in await run(app) }
    }

    private static func run(_ app: AppState) async {
        let files = FileManager.default
        guard let docs = files.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let dir = docs.appendingPathComponent("selftest", isDirectory: true)
        try? files.removeItem(at: dir)
        try? files.createDirectory(at: dir, withIntermediateDirectories: true)
        let tabCount = app.tabs.count
        trace.notice("selftest start tabs=\(tabCount, privacy: .public)")

        var results: [TabResult] = []
        let ids = app.tabs.map(\.id)
        for (offset, id) in ids.enumerated() {
            let index = offset + 1
            // The first tab is timed from launch: that is the reviewer's wait.
            let started = offset == 0 ? app.launchedAt : Date()
            if app.selection != id { app.selection = id }
            let store = app.store(for: id)

            let deadline = started.addingTimeInterval(25)
            while Date() < deadline && !store.didFinishFirstLoad && !store.hasError {
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
            let ms = Int(Date().timeIntervalSince(started) * 1000)
            let status = store.hasError ? "error" : (store.didFinishFirstLoad ? "finished" : "timeout")

            // A beat for the page to paint before anything is measured.
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            let page: WebViewStore.PageProbe? = await withCheckedContinuation { done in
                store.probe { done.resume(returning: $0) }
            }
            let png: Data? = await withCheckedContinuation { done in
                store.snapshotPNG { done.resume(returning: $0) }
            }
            let name = String(format: "%02d-", index) + id
            if let png {
                try? png.write(to: dir.appendingPathComponent(name + "-web.png"))
            }

            let result = TabResult(
                index: index,
                tab: id,
                status: status,
                ms: ms,
                phase: store.firstLoad.name,
                code: store.errorDetail?.code ?? "",
                path: page?.path ?? "",
                login: page?.login ?? false,
                text: page?.text ?? -1,
                ready: page?.ready ?? ""
            )
            results.append(result)
            let login = result.login
            let text = result.text
            trace.notice("selftest tab=\(id, privacy: .public) status=\(status, privacy: .public) ms=\(ms, privacy: .public) login=\(login, privacy: .public) text=\(text, privacy: .public)")

            files.createFile(atPath: dir.appendingPathComponent(name + ".ready").path, contents: Data())
            // Long enough for the gate to photograph the whole screen.
            try? await Task.sleep(nanoseconds: 4_000_000_000)
        }

        let report = Report(
            tabs: results,
            language: Config.uiLanguage,
            build: (Bundle.main.infoDictionary?["CFBundleVersion"] as? String) ?? "?"
        )
        if let data = try? JSONEncoder().encode(report) {
            try? data.write(to: dir.appendingPathComponent("results.json"))
        }
        files.createFile(atPath: dir.appendingPathComponent("done").path, contents: Data())
        trace.notice("selftest done")
    }
}
