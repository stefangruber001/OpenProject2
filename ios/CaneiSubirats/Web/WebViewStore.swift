import SwiftUI
import UIKit
import WebKit
import Combine
import Network
import os

/// Owns a single long-lived `WKWebView` for one tab and publishes its state to
/// SwiftUI. Keeping the web view in an `ObservableObject` (created once) means
/// SwiftUI redraws never tear down and reload the page — scroll position,
/// in-page state and IndexedDB all survive tab switches, exactly like a
/// best-in-class native app.
@MainActor
extension Notification.Name {
    /// Posted by whichever tab completed a sign-in, so the rest stop showing
    /// their own stale copy of the login page.
    static let caneiSignedIn = Notification.Name("caneiSignedIn")

    /// Posted when a page reports an account whose role differs from the one
    /// the tab bar was built for. `userInfo["role"]` is the new role, absent
    /// for an account that has none. `AppState` rebuilds the bar.
    static let caneiRoleChanged = Notification.Name("caneiRoleChanged")
}

final class WebViewStore: NSObject, ObservableObject {

    /// True while this tab is displaying the sign-in page.
    ///
    /// Declared here rather than beside the navigation callbacks that maintain
    /// it, because those live in the `WKNavigationDelegate` extension and Swift
    /// does not allow stored properties in an extension.
    private(set) var showingLogin = false

    // Published UI state
    @Published var isLoading = false
    @Published var estimatedProgress: Double = 0
    @Published var canGoBack = false
    @Published var canGoForward = false
    @Published var hasError = false

    /// WHY the load failed, in words, and in the operator's face rather than in
    /// a log nobody can reach.
    ///
    /// Every failure used to draw the same screen: "You're offline". App Review
    /// rejected 1.1 (15) with "the app did not load content on any tab" and
    /// noted, pointedly, "Internet Connection: Active" — which is what somebody
    /// writes when an app has just told them their connection is down and they
    /// can see that it is not. That report cost a review cycle and named no
    /// cause, because the app had made every cause look identical: a refused
    /// certificate, a name that will not resolve, a server returning nothing and
    /// an aeroplane all produced the same four words.
    ///
    /// A device we cannot reach has to be able to describe itself. This is not
    /// diagnostics for developers — it is the difference between a rejection
    /// that says nothing and a screenshot that says what broke.
    @Published var errorDetail: LoadFailure?

    struct LoadFailure: Equatable {
        /// Which failure this is — chooses the icon, and lets code ask without
        /// comparing sentences that are now translated.
        enum Kind: Equatable {
            case offline, address, certificate, timeout, refused
            case stalled, redirected, server, notAPage, crashed, other
        }
        let kind: Kind
        /// What to tell whoever is holding the device.
        let headline: String
        let detail: String
        /// The underlying identifiers, shown small. A reviewer photographs the
        /// screen; these are what make that photograph worth something.
        let code: String
        /// True only when the device genuinely reports no route to the network.
        /// Everything else is a server or transport problem wearing the same
        /// mask, and saying "you're offline" to somebody who is not is how a
        /// real fault gets dismissed as the user's wifi.
        var isOffline: Bool { kind == .offline }
    }
    @Published var pageTitle = ""
    @Published var didFinishFirstLoad = false
    /// Guards the single automatic retry — see `retryOrFail`.
    private var didRetryFirstLoad = false

    /// THE STRETCH IN WHICH A BLANK SCREEN USED TO BE POSSIBLE.
    ///
    /// App Review rejected 1.1 (15) and 1.1 (16) because every tab was blank,
    /// with no error on screen. Until a tab's first page has finished there is
    /// nothing of ours on the screen: the web view paints its background and
    /// waits. Three roads kept it that way in silence —
    ///
    ///   · a request that hangs: the system's timeout is a minute and the one
    ///     retry was silent, so two minutes of nothing;
    ///   · a load that was cancelled (-999) or interrupted (WebKit 102): both
    ///     were swallowed whenever they happened, including on the first load;
    ///   · a redirect off our host: bounced to Safari, leaving this tab empty.
    ///
    /// The server's access log later showed the review device never completed
    /// a single request on 8 Oct — the first road. So the first load is now a
    /// state of its own, drawn on screen (`LoadingView`) with a deadline, and
    /// every way out of it is either the page or a named error.
    enum FirstLoad: Equatable {
        /// Nothing asked for yet.
        case idle
        /// Asked; nothing back yet — name, connection, TLS, or the server.
        case connecting
        /// The page has started arriving; its resources have not finished.
        case receiving
        /// Finished at least once. The web app owns loading from here on.
        case done
        /// A named error is on screen.
        case failed

        var name: String {
            switch self {
            case .idle: return "idle"
            case .connecting: return "connecting"
            case .receiving: return "receiving"
            case .done: return "done"
            case .failed: return "failed"
            }
        }
    }
    @Published private(set) var firstLoad: FirstLoad = .idle
    /// The first page has taken longer than `slowAfter`: the loading panel
    /// says what it is waiting for and offers a retry.
    @Published private(set) var firstLoadIsSlow = false
    /// The one automatic retry is under way — said on screen, not done quietly.
    @Published private(set) var isRetrying = false

    /// The loading panel is up: the first page is on its way and nothing has
    /// gone wrong yet.
    var showsFirstLoad: Bool {
        !didFinishFirstLoad && !hasError && (firstLoad == .connecting || firstLoad == .receiving)
    }

    /// Seconds before the panel says what it is waiting for, and before the
    /// wait becomes a named error. A request on its own gives up after
    /// `requestTimeout`; the deadline also covers a page whose resources never
    /// finish, which no single request's timeout can see.
    static let slowAfter: UInt64 = 10
    static let giveUpAfter: UInt64 = 45
    /// A server that has said nothing for 20 s is not going to. The system
    /// default is a minute, and nobody looks at a blank screen for a minute.
    static let requestTimeout: TimeInterval = 20

    private var firstLoadStartedAt: Date?
    private var watchdog: Task<Void, Never>?
    /// Set when a navigation was turned into a download, so the WebKit 102
    /// that follows is recognised as the file arriving and not as a failure.
    private var downloadStarted = false
    /// When the web content process died recently — see
    /// `webViewWebContentProcessDidTerminate`.
    private var terminations: [Date] = []
    /// The user-agent marker is in place; requests may go out.
    private var userAgentReady = false
    /// A load asked for before the marker was in place; sent the moment it is.
    private var pendingURL: URL?
    /// Status of the main document of the navigation under way.
    private var mainStatus = 0
    /// Navigation trace, readable from a simulator or a sysdiagnose:
    /// `log show --predicate 'subsystem == "com.caneisubirats.erp"'`. Paths
    /// and error codes only — never a query string, never page content.
    private let trace = Logger(subsystem: "com.caneisubirats.erp", category: "web")

    let tab: WebTab
    let webView: WKWebView

    private var observers: [NSKeyValueObservation] = []
    private let onShare: (URL) -> Void
    /// Maps an in-flight download to the temp file it is being written to, so we
    /// can hand the finished file to the share sheet ("Save to Files", AirDrop…).
    private var downloadDestinations: [WKDownload: URL] = [:]
    /// Watches connectivity so the offline screen recovers itself the moment
    /// signal returns — essential on a job site that drops in and out of range.
    private let netMonitor = NWPathMonitor()

    /// - Parameter tabCount: how many tabs the bar was drawn with when this
    ///   view was created. Handed to the page so it can tell a bar that can
    ///   reach the rest of the app from one that cannot — see the injection
    ///   below.
    init(tab: WebTab, tabCount: Int, onShare: @escaping (URL) -> Void) {
        self.tab = tab
        self.onShare = onShare

        // Shared, persistent data store so cookies / localStorage / IndexedDB
        // (the web app's project workspace) persist across launches, and are
        // shared across all tabs of the app.
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        // The marker the web app reads (`/ CaneiApp\//` in erp.html), part of
        // the user agent from the very first request. It used to be added
        // afterwards, from a JavaScript evaluation that raced the first page —
        // so the first request of every tab went out unmarked, and the
        // server's log could not tell the app from a browser on the one day
        // that mattered. Appended to whatever WebKit's default is, never
        // replacing it. See also the check after `WKWebView` is created.
        config.applicationNameForUserAgent = [config.applicationNameForUserAgent, Config.userAgentMarker]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: " ")

        // Native ⇄ web bridge (haptics, share, …).
        let contentController = WKUserContentController()
        config.userContentController = contentController

        // Mark the document as running inside the native shell as early as
        // possible (before first paint) so any `.native-app` CSS applies without
        // a flash of the web chrome.
        //
        // The count goes with it. Inside the shell the web app stands its own
        // section rail down, because the native tab bar does that job — so if
        // the native bar is a single tab and the account is not the one that
        // bar was meant for, there is no navigation on the screen at all. That
        // happened: an administrator on a phone that had once been used by a
        // site worker got one «Hours» tab and no way off it. The page uses this
        // to keep its own rail when the bar it is sitting under cannot reach
        // the rest of the app.
        let markScript = WKUserScript(
            source: """
            document.documentElement.classList.add('native-app');
            window.__caneiTabs = \(tabCount);
            """,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
        contentController.addUserScript(markScript)

        // The app already provides a premium native top bar and tab bar, so we
        // collapse the web page's own brand header inside the shell to avoid a
        // duplicated header. Injected from the app so the website stays a clean,
        // standalone product and this presentation lives in one place.
        let chromeStyle = """
        (function(){
          var css = "html.native-app header.top,html.native-app .site-logo,"
                  + "html.native-app > body > .wrap > .logo:first-child{"
                  + "display:none !important}"
                  + "html.native-app, html.native-app body{background:#eef3ea}";
          var s = document.createElement('style');
          s.setAttribute('data-native-shell','1');
          s.textContent = css;
          (document.head || document.documentElement).appendChild(s);
        })();
        """
        let chromeScript = WKUserScript(
            source: chromeStyle,
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true
        )
        contentController.addUserScript(chromeScript)

        self.webView = WKWebView(frame: .zero, configuration: config)
        super.init()

        contentController.add(MessageProxy(self), name: "native")

        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.allowsLinkPreview = true
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.isOpaque = false
        webView.backgroundColor = UIColor(hex: 0xEEF3EA)
        webView.scrollView.backgroundColor = UIColor(hex: 0xEEF3EA)
        webView.scrollView.showsHorizontalScrollIndicator = false

        // Belt and braces for the marker: an iPad web view announces a Mac, and
        // whether that desktop-class agent carries `applicationNameForUserAgent`
        // is WebKit's business, not ours. Ask the page what it will send; if
        // the marker is missing, add it. The first request waits for this
        // answer — for at most 1.5 s, so an evaluation that never comes back
        // cannot hold the page hostage.
        webView.evaluateJavaScript("navigator.userAgent") { [weak self] result, _ in
            guard let self else { return }
            if let ua = result as? String, !ua.contains("CaneiApp/") {
                self.webView.customUserAgent = ua + " " + Config.userAgentMarker
            }
            self.userAgentSettled()
        }
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            self?.userAgentSettled()
        }

        setupObservers()
        startNetworkMonitor()
    }

    deinit {
        netMonitor.cancel()
    }

    private func startNetworkMonitor() {
        netMonitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            Task { @MainActor in
                guard let self, self.hasError else { return }
                self.reload()
            }
        }
        netMonitor.start(queue: DispatchQueue(label: "com.caneisubirats.erp.net"))
    }

    private func setupObservers() {
        // Capture only the Sendable new value (not the WKWebView) into the
        // main-actor hop, so this is clean under strict concurrency / Swift 6.
        observers = [
            webView.observe(\.estimatedProgress, options: [.new]) { [weak self] _, change in
                guard let value = change.newValue else { return }
                Task { @MainActor in self?.estimatedProgress = value }
            },
            webView.observe(\.isLoading, options: [.new]) { [weak self] _, change in
                guard let value = change.newValue else { return }
                Task { @MainActor in self?.isLoading = value }
            },
            webView.observe(\.canGoBack, options: [.new]) { [weak self] _, change in
                guard let value = change.newValue else { return }
                Task { @MainActor in self?.canGoBack = value }
            },
            webView.observe(\.canGoForward, options: [.new]) { [weak self] _, change in
                guard let value = change.newValue else { return }
                Task { @MainActor in self?.canGoForward = value }
            },
            webView.observe(\.title, options: [.new]) { [weak self] _, change in
                let value = (change.newValue ?? nil) ?? ""
                Task { @MainActor in self?.pageTitle = value }
            }
        ]
    }

    // MARK: Actions
    func loadInitial() {
        guard webView.url == nil, pendingURL == nil else { return }
        load(tab.url)
    }

    func load(_ url: URL) {
        hasError = false
        errorDetail = nil
        if !didFinishFirstLoad { startFirstLoadClock() }
        guard userAgentReady else {
            pendingURL = url
            return
        }
        send(url)
    }

    private func send(_ url: URL) {
        mainStatus = 0
        let request = URLRequest(url: url, cachePolicy: .useProtocolCachePolicy,
                                 timeoutInterval: Self.requestTimeout)
        let id = tab.id
        let path = url.path
        trace.info("start tab=\(id, privacy: .public) path=\(path, privacy: .public)")
        webView.load(request)
    }

    private func userAgentSettled() {
        guard !userAgentReady else { return }
        userAgentReady = true
        if let url = pendingURL {
            pendingURL = nil
            send(url)
        }
    }

    func reload() {
        hasError = false
        errorDetail = nil
        if !didFinishFirstLoad {
            // A tab that has never shown its page starts over from its own
            // address, with a fresh clock and its one automatic retry back.
            didRetryFirstLoad = false
            resetFirstLoadClock()
            load(tab.url)
            return
        }
        if webView.url == nil {
            load(tab.url)
        } else {
            webView.reloadFromOrigin()
        }
    }

    // MARK: First load — visible, and with a deadline

    private func startFirstLoadClock() {
        // An automatic retry keeps the clock it started with: the deadline is
        // about what the person holding the phone has waited, not per attempt.
        if firstLoad == .connecting || firstLoad == .receiving { return }
        firstLoad = .connecting
        firstLoadIsSlow = false
        firstLoadStartedAt = Date()
        watchdog?.cancel()
        watchdog = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: WebViewStore.slowAfter * 1_000_000_000)
            guard let self, !Task.isCancelled, self.showsFirstLoad else { return }
            self.firstLoadIsSlow = true
            let id = self.tab.id
            let phase = self.firstLoad.name
            self.trace.notice("slow tab=\(id, privacy: .public) phase=\(phase, privacy: .public)")

            try? await Task.sleep(nanoseconds: (WebViewStore.giveUpAfter - WebViewStore.slowAfter) * 1_000_000_000)
            guard !Task.isCancelled, self.showsFirstLoad else { return }
            self.fail(WebViewStore.stalled(self.firstLoad, seconds: WebViewStore.giveUpAfter))
            self.webView.stopLoading()
        }
    }

    private func resetFirstLoadClock() {
        watchdog?.cancel()
        watchdog = nil
        firstLoad = didFinishFirstLoad ? .done : .idle
        firstLoadIsSlow = false
        isRetrying = false
        firstLoadStartedAt = nil
    }

    private var firstLoadMillis: Int {
        guard let started = firstLoadStartedAt else { return -1 }
        return Int(Date().timeIntervalSince(started) * 1000)
    }

    /// One automatic retry on a tab that has not shown its page yet — shown on
    /// screen as "Retrying…" — and after that the named error.
    ///
    /// The retry exists because a cold launch on a device that joined a network
    /// seconds ago makes ordinary transient failures. It is bounded to one per
    /// tab because a retry loop against a server that is genuinely refusing is
    /// a worse failure than the screen it would be hiding.
    private func retryOrFail(_ failure: LoadFailure) {
        guard !didRetryFirstLoad else {
            fail(failure)
            return
        }
        didRetryFirstLoad = true
        isRetrying = true
        let id = tab.id
        let code = failure.code
        trace.notice("retry tab=\(id, privacy: .public) after=\(code, privacy: .public)")
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard let self, !self.didFinishFirstLoad, !self.hasError else { return }
            self.load(self.tab.url)
        }
    }

    private func fail(_ failure: LoadFailure) {
        watchdog?.cancel()
        watchdog = nil
        isRetrying = false
        firstLoadIsSlow = false
        if !didFinishFirstLoad { firstLoad = .failed }
        let id = tab.id
        let code = failure.code
        trace.error("error-screen tab=\(id, privacy: .public) code=\(code, privacy: .public)")
        errorDetail = failure
        hasError = true
        Haptics.warning()
    }

    // MARK: What is on the page (the self-test, and the empty-page check)

    struct PageProbe: Decodable {
        let path: String
        let ready: String
        let text: Int
        let login: Bool
    }

    /// The page's own account of itself: where it is, whether it has finished
    /// parsing, how much visible text it holds, and whether the sign-in form is
    /// in it. Nothing of the content leaves this method — a length, not text.
    func probe(_ done: @escaping (PageProbe?) -> Void) {
        let js = "(function(){var b=document.body;var t=b?((b.innerText||'').trim().length):-1;"
            + "return JSON.stringify({path:location.pathname,ready:document.readyState,text:t,"
            + "login:!!document.getElementById('canei-email')});})()"
        webView.evaluateJavaScript(js) { result, _ in
            guard let json = result as? String, let data = json.data(using: .utf8),
                  let page = try? JSONDecoder().decode(PageProbe.self, from: data) else {
                done(nil)
                return
            }
            done(page)
        }
    }

    /// The web view's own rendering, as a PNG — what the page actually drew.
    func snapshotPNG(_ done: @escaping (Data?) -> Void) {
        webView.takeSnapshot(with: nil) { image, _ in
            done(image?.pngData())
        }
    }

    func goBack() {
        if webView.canGoBack { webView.goBack() }
    }

    /// Return to the tab's home page.
    func goHome() {
        load(tab.url)
    }

    /// Smoothly scroll the current page to the top. Used when the already-active
    /// tab is tapped again — the best-in-class behaviour that preserves in-page
    /// state (never nukes a half-filled form with a reload).
    func scrollToTop() {
        let top = CGPoint(x: 0, y: -webView.scrollView.adjustedContentInset.top)
        webView.scrollView.setContentOffset(top, animated: true)
    }

    fileprivate func handleBridge(_ body: Any) {
        guard let dict = body as? [String: Any],
              let action = dict["action"] as? String else { return }
        switch action {
        case "haptic":
            switch dict["type"] as? String {
            case "success": Haptics.success()
            case "warning": Haptics.warning()
            case "soft":    Haptics.soft()
            default:        Haptics.light()
            }
        case "role":
            // Who the web layer is signed in as. Acted on, not merely stored.
            //
            // This used to write the value and stop, because the tab bar was
            // built once at launch and could not change. It also refused to
            // write an empty role, so signing out left the previous account's
            // role on the device — and an administrator signing in afterwards
            // was handed the site worker's single tab. Both halves are the same
            // mistake: a cache that is only ever written forward.
            //
            // Now an empty role clears it (see `Config.erpRole`) and any change
            // is announced, so the bar follows the account that is signed in
            // rather than the one that used the phone first.
            let role = (dict["role"] as? String) ?? ""
            let known = Config.erpRole ?? ""
            if role != known {
                var info: [AnyHashable: Any] = [:]
                if !role.isEmpty { info["role"] = role }
                NotificationCenter.default.post(
                    name: .caneiRoleChanged, object: nil, userInfo: info
                )
            }
        case "share":
            if let s = dict["url"] as? String, let u = URL(string: s) {
                onShare(u)
            } else if let u = webView.url {
                onShare(u)
            }
        default:
            break
        }
    }
}

// MARK: - Navigation
extension WebViewStore: WKNavigationDelegate {

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {

        guard let url = navigationAction.request.url else {
            decisionHandler(.allow); return
        }

        // Anchor tags with a `download` attribute (the web app's ZIP / PDF /
        // .eml exports) → turn into a native download we can save or share.
        if navigationAction.shouldPerformDownload {
            downloadStarted = true
            decisionHandler(.download); return
        }

        // Non-web schemes (mailto, tel, sms, maps) → hand to the system.
        if let scheme = url.scheme, !["http", "https", "about", "blob", "data", "file"].contains(scheme) {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }

        // Links that leave our site (or explicit target=_blank) open in the
        // system browser so the app never traps the user on a foreign page.
        if let host = url.host, !Config.internalHosts.contains(host) {
            // EXCEPT WHEN NOBODY TAPPED ANYTHING. A tab whose own first page is
            // being sent to another host — a captive portal, a filtering proxy's
            // block page — used to bounce that address to Safari and stay blank
            // behind it, with nothing on screen to say why. That is a failure of
            // this tab's load, and it is named as one.
            let mainFrame = navigationAction.targetFrame?.isMainFrame ?? false
            if mainFrame && !didFinishFirstLoad && navigationAction.navigationType != .linkActivated {
                decisionHandler(.cancel)
                fail(Self.redirected(to: host))
                return
            }
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }

        decisionHandler(.allow)
    }

    // Responses the web view can't render (e.g. an octet-stream export) become
    // downloads rather than a blank page.
    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame, let http = navigationResponse.response as? HTTPURLResponse {
            mainStatus = http.statusCode
        }
        if navigationResponse.canShowMIMEType {
            decisionHandler(.allow)
            return
        }
        // A tab's own first page is never a file. Turning it into a download
        // would end the navigation with WebKit 102 and leave the tab blank —
        // say what arrived instead.
        if navigationResponse.isForMainFrame && !didFinishFirstLoad {
            decisionHandler(.cancel)
            fail(Self.notAPage(navigationResponse.response.mimeType ?? "?"))
            return
        }
        downloadStarted = true
        decisionHandler(.download)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        // A retry after the page had started arriving is connecting again.
        if !didFinishFirstLoad && firstLoad == .receiving { firstLoad = .connecting }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        guard !didFinishFirstLoad, firstLoad == .connecting else { return }
        firstLoad = .receiving
        let id = tab.id
        let status = mainStatus
        let ms = firstLoadMillis
        trace.info("commit tab=\(id, privacy: .public) http=\(status, privacy: .public) ms=\(ms, privacy: .public)")
    }

    func webView(_ webView: WKWebView,
                 navigationAction: WKNavigationAction,
                 didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView,
                 navigationResponse: WKNavigationResponse,
                 didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        // A server error with nothing to show is not a page. Caddy's own 502 —
        // what this address answers while the application behind it restarts —
        // has an EMPTY body: the old blank screen by another road. On a tab's
        // first page, look before calling it finished.
        if !didFinishFirstLoad && mainStatus >= 500 {
            let status = mainStatus
            probe { [weak self] page in
                guard let self else { return }
                if (page?.text ?? 0) > 0 {
                    self.pageFinished()
                } else {
                    self.retryOrFail(WebViewStore.serverError(status))
                }
            }
            return
        }
        pageFinished()
    }

    private func pageFinished() {
        hasError = false
        errorDetail = nil
        if !didFinishFirstLoad {
            didFinishFirstLoad = true
            Haptics.soft()
            let id = tab.id
            let path = webView.url?.path ?? ""
            let ms = firstLoadMillis
            let retried = didRetryFirstLoad
            trace.info("finish tab=\(id, privacy: .public) path=\(path, privacy: .public) ms=\(ms, privacy: .public) retried=\(retried, privacy: .public)")
        }
        watchdog?.cancel()
        watchdog = nil
        firstLoad = .done
        firstLoadIsSlow = false
        isRetrying = false

        // ONE SIGN-IN FOR THE WHOLE APP.
        //
        // Each tab owns a long-lived web view so its page keeps state, and they
        // all share one cookie store — so the session was never actually
        // per-tab. What was per-tab was the STALE PAGE: every tab loads once,
        // and the ones that loaded before sign-in were left displaying their
        // own copy of the login screen forever, because `loadInitial()` will not
        // reload a view that already has a URL. The operator read that,
        // reasonably, as being asked to sign in seven times.
        //
        // So the moment any tab leaves the login page, the others are told. Each
        // reloads only if it is itself sitting on the login page, which makes
        // this cheap and idempotent: it cannot disturb a tab holding real work.
        let wasLogin = showingLogin
        showingLogin = Self.isLoginURL(webView.url)
        if wasLogin && !showingLogin {
            NotificationCenter.default.post(name: .caneiSignedIn, object: nil)
        }
    }

    static func isLoginURL(_ url: URL?) -> Bool {
        guard let path = url?.path else { return false }
        return path == "/login" || path.hasSuffix("/login")
    }

    /// Reload only if this tab is stuck on the sign-in page.
    ///
    /// `load(tab.url)`, not `reload()`. A tab sitting on the login page has
    /// `/login?next=…` as its current URL, so reloading asks for the login page
    /// again — which is precisely what it was already showing. The tab has to be
    /// sent back to its OWN page; the session cookie then carries it through.
    ///
    /// The server-side half of this matters more (an authenticated visitor to
    /// /login is now redirected onward), and either fix alone is enough. Both
    /// are here because they are each correct on their own terms, and because
    /// this one also covers a tab whose `next` was lost.
    func reloadIfShowingLogin() {
        guard showingLogin || webView.url == nil else { return }
        load(tab.url)
    }

    /// Ask the page to open this section's panel — the same white sheet the web
    /// shows when a section is tapped there.
    ///
    /// The shell keeps one web view per tab, each already parked on its
    /// section's landing screen, so selecting a tab navigates nothing and the
    /// page had no reason to open anything. Without this the app answered a tab
    /// tap with a screen where the web answers it with a choice of screens.
    ///
    /// Safe against an old page: `caneiOpenSection` is guarded on the JS side,
    /// so a shell newer than the server simply does nothing here. The id comes
    /// from the bundled manifest and is matched against the page's own section
    /// list before use, but it is still passed as a quoted literal with the two
    /// characters that could end that literal removed — an injection through a
    /// file we ship ourselves is not the point; not building a string that can
    /// break the expression is.
    func openSection(_ id: String) {
        call("caneiOpenSection", id)
    }

    /// Open the section sheet, or dismiss it if it is already showing. Bound to
    /// a re-tap of the active tab, where the same gesture has to do both.
    func toggleSection(_ id: String) {
        call("caneiToggleSection", id)
    }

    /// "Are you still the account you were built for?"
    ///
    /// This shell keeps ONE LONG-LIVED WEB VIEW PER TAB, which is what makes
    /// switching tabs instant — and also means six pages each hold the identity
    /// they booted with. Signing out and in reloads the tab you did it in and
    /// leaves the other five showing the previous account: reported from a
    /// phone signed in as a site worker, where two tabs were still displaying
    /// the administrator's quotes and labour costs.
    ///
    /// The page re-checks on a timer by itself, so this is not what makes it
    /// correct — it is what makes it IMMEDIATE, on the tab about to be looked
    /// at, instead of up to a minute later. Guarded on the JS side, so a shell
    /// newer than the server does nothing.
    func recheckSession() {
        webView.evaluateJavaScript(
            "window.caneiRecheckSession && window.caneiRecheckSession()",
            completionHandler: nil
        )
    }

    /// One place that builds these calls, so the escaping rule is stated once.
    /// The id comes from the bundled manifest and the page checks it against
    /// its own section list before use, but it is still stripped to letters,
    /// digits, `-` and `_` here: the point is not to defend against a file we
    /// ship ourselves, it is never to build a string that can break out of the
    /// expression. A page older than the shell simply does nothing — both
    /// names are guarded on the JS side.
    private func call(_ fn: String, _ id: String) {
        let safe = id.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" }
        guard !safe.isEmpty else { return }
        webView.evaluateJavaScript("window.\(fn) && window.\(fn)('\(safe)')", completionHandler: nil)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleFailure(error as NSError)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        handleFailure(error as NSError)
    }

    private func handleFailure(_ ns: NSError) {
        let id = tab.id
        let domain = ns.domain
        let code = ns.code
        let first = !didFinishFirstLoad
        trace.error("fail tab=\(id, privacy: .public) \(domain, privacy: .public) \(code, privacy: .public) first=\(first, privacy: .public)")

        let cancelled = ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled
        let interrupted = ns.domain == "WebKitErrorDomain" && ns.code == 102
        if cancelled || interrupted {
            // Routine once the tab has shown a page: -999 is a load that a newer
            // one replaced (a quick second tap, a reload), and 102 is what a
            // download that began as a navigation looks like — the file is
            // arriving and nothing is wrong.
            if didFinishFirstLoad || downloadStarted {
                downloadStarted = false
                return
            }
            // On a tab's FIRST load they were swallowed too, and that was one of
            // the roads to a blank tab. They are harmless only if something else
            // is already loading in their place — so look again in a moment
            // rather than guess now.
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard let self, !self.didFinishFirstLoad, !self.hasError,
                      !self.webView.isLoading, self.pendingURL == nil else { return }
                self.retryOrFail(WebViewStore.describe(ns))
            }
            return
        }
        if !didFinishFirstLoad {
            retryOrFail(Self.describe(ns))
            return
        }
        fail(Self.describe(ns))
    }

    /// Turn an NSError into something a person can act on and a reviewer can
    /// photograph.
    ///
    /// THE CASES ARE SEPARATED BECAUSE THEY HAVE DIFFERENT ANSWERS. "Turn your
    /// wifi on" is useless advice to somebody whose wifi is on and whose device
    /// has refused our certificate; and a certificate refusal is invisible from
    /// the outside — it passes every check a server can run on itself, because
    /// the judgement is made in the trust store of a device we do not have.
    ///
    /// In the operator's language (es / ca / en, like the tab bar); the code
    /// line stays as the system wrote it, because that line is for whoever
    /// reads the photograph.
    static func describe(_ ns: NSError) -> LoadFailure {
        let code = "\(ns.domain) \(ns.code)"
        switch (ns.domain, ns.code) {
        case (NSURLErrorDomain, NSURLErrorNotConnectedToInternet),
             (NSURLErrorDomain, NSURLErrorNetworkConnectionLost):
            return LoadFailure(
                kind: .offline,
                headline: UIText.pick(en: "No connection", es: "Sin conexión", ca: "Sense connexió"),
                detail: UIText.pick(
                    en: "This device reports no route to the network. Reconnect and try again.",
                    es: "Este dispositivo indica que no tiene acceso a la red. Vuelve a conectarte e inténtalo de nuevo.",
                    ca: "Aquest dispositiu indica que no té accés a la xarxa. Torna't a connectar i torna-ho a provar."),
                code: code
            )
        case (NSURLErrorDomain, NSURLErrorCannotFindHost),
             (NSURLErrorDomain, NSURLErrorDNSLookupFailed):
            return LoadFailure(
                kind: .address,
                headline: UIText.pick(en: "Address not found", es: "Dirección no encontrada", ca: "Adreça no trobada"),
                detail: UIText.pick(
                    en: "The workspace address could not be resolved on this network. The connection is working; the name is not answering.",
                    es: "La dirección del espacio de trabajo no se ha podido resolver en esta red. La conexión funciona; el nombre no responde.",
                    ca: "L'adreça de l'espai de treball no s'ha pogut resoldre en aquesta xarxa. La connexió funciona; el nom no respon."),
                code: code
            )
        case (NSURLErrorDomain, NSURLErrorSecureConnectionFailed),
             (NSURLErrorDomain, NSURLErrorServerCertificateUntrusted),
             (NSURLErrorDomain, NSURLErrorServerCertificateHasBadDate),
             (NSURLErrorDomain, NSURLErrorServerCertificateHasUnknownRoot),
             (NSURLErrorDomain, NSURLErrorServerCertificateNotYetValid),
             (NSURLErrorDomain, NSURLErrorClientCertificateRejected),
             (NSURLErrorDomain, NSURLErrorAppTransportSecurityRequiresSecureConnection):
            return LoadFailure(
                kind: .certificate,
                headline: UIText.pick(en: "Secure connection refused", es: "Conexión segura rechazada", ca: "Connexió segura rebutjada"),
                detail: UIText.pick(
                    en: "This device did not accept the workspace's security certificate. The connection is working and the server answered.",
                    es: "Este dispositivo no ha aceptado el certificado de seguridad del espacio de trabajo. La conexión funciona y el servidor ha respondido.",
                    ca: "Aquest dispositiu no ha acceptat el certificat de seguretat de l'espai de treball. La connexió funciona i el servidor ha respost."),
                code: code
            )
        case (NSURLErrorDomain, NSURLErrorTimedOut):
            // NOT "the address was reached", which is what this used to say: a
            // name that never resolves and a connection that never opens time
            // out exactly like a server that never answers.
            return LoadFailure(
                kind: .timeout,
                headline: UIText.pick(en: "The server did not answer", es: "El servidor no ha respondido", ca: "El servidor no ha respost"),
                detail: UIText.pick(
                    en: "Nothing came back from the workspace in time. This network may not be able to reach its address.",
                    es: "No ha llegado respuesta del espacio de trabajo a tiempo. Puede que esta red no llegue a su dirección.",
                    ca: "No ha arribat resposta de l'espai de treball a temps. Potser aquesta xarxa no arriba a la seva adreça."),
                code: code
            )
        case (NSURLErrorDomain, NSURLErrorCannotConnectToHost):
            return LoadFailure(
                kind: .refused,
                headline: UIText.pick(en: "Server unreachable", es: "Servidor inaccesible", ca: "Servidor inaccessible"),
                detail: UIText.pick(
                    en: "The address resolved, but the server refused the connection.",
                    es: "La dirección se ha resuelto, pero el servidor ha rechazado la conexión.",
                    ca: "L'adreça s'ha resolt, però el servidor ha rebutjat la connexió."),
                code: code
            )
        default:
            return LoadFailure(
                kind: .other,
                headline: UIText.pick(en: "The workspace did not load", es: "El espacio de trabajo no se ha cargado", ca: "L'espai de treball no s'ha carregat"),
                detail: ns.localizedDescription,
                code: code
            )
        }
    }

    /// The first page did not finish within `giveUpAfter` and no request said
    /// why — the case a timeout alone cannot see, because a page can arrive and
    /// then wait forever on what it asked for.
    static func stalled(_ phase: FirstLoad, seconds: UInt64) -> LoadFailure {
        if phase == .receiving {
            return LoadFailure(
                kind: .stalled,
                headline: UIText.pick(en: "The page did not finish loading", es: "La página no ha terminado de cargarse", ca: "La pàgina no ha acabat de carregar-se"),
                detail: UIText.pick(
                    en: "The page arrived, but its resources were still loading after \(seconds) s.",
                    es: "La página ha llegado, pero sus recursos seguían cargándose después de \(seconds) s.",
                    ca: "La pàgina ha arribat, però els seus recursos encara s'estaven carregant després de \(seconds) s."),
                code: "Stalled · receiving · \(seconds) s"
            )
        }
        return LoadFailure(
            kind: .stalled,
            headline: UIText.pick(en: "The server did not answer", es: "El servidor no ha respondido", ca: "El servidor no ha respost"),
            detail: UIText.pick(
                en: "No answer from the workspace after \(seconds) s. This network may not be able to reach its address.",
                es: "Sin respuesta del espacio de trabajo después de \(seconds) s. Puede que esta red no llegue a su dirección.",
                ca: "Sense resposta de l'espai de treball després de \(seconds) s. Potser aquesta xarxa no arriba a la seva adreça."),
            code: "Stalled · connecting · \(seconds) s"
        )
    }

    static func redirected(to host: String) -> LoadFailure {
        LoadFailure(
            kind: .redirected,
            headline: UIText.pick(en: "Sent away from Canei", es: "Desviado fuera de Canei", ca: "Desviat fora de Canei"),
            detail: UIText.pick(
                en: "The request went to «\(host)» instead of the workspace. A network filter may be blocking the workspace address.",
                es: "La petición ha ido a «\(host)» en lugar de al espacio de trabajo. Puede que un filtro de red esté bloqueando su dirección.",
                ca: "La petició ha anat a «\(host)» en comptes de a l'espai de treball. Potser un filtre de xarxa està bloquejant la seva adreça."),
            code: "Redirect → \(host)"
        )
    }

    static func serverError(_ status: Int) -> LoadFailure {
        LoadFailure(
            kind: .server,
            headline: UIText.pick(en: "The server answered with an error", es: "El servidor ha respondido con un error", ca: "El servidor ha respost amb un error"),
            detail: UIText.pick(
                en: "HTTP \(status), and an empty page. It is usually a restart in progress — try again in a minute.",
                es: "HTTP \(status) y una página vacía. Suele ser un reinicio en curso: vuelve a intentarlo en un minuto.",
                ca: "HTTP \(status) i una pàgina buida. Sol ser un reinici en curs: torna-ho a provar d'aquí a un minut."),
            code: "HTTP \(status)"
        )
    }

    static func notAPage(_ mime: String) -> LoadFailure {
        LoadFailure(
            kind: .notAPage,
            headline: UIText.pick(en: "A file arrived instead of the page", es: "Ha llegado un archivo en lugar de la página", ca: "Ha arribat un fitxer en comptes de la pàgina"),
            detail: UIText.pick(
                en: "The workspace address answered with «\(mime)».",
                es: "La dirección del espacio de trabajo ha respondido con «\(mime)».",
                ca: "L'adreça de l'espai de treball ha respost amb «\(mime)»."),
            code: "MIME \(mime)"
        )
    }

    static func crashed(_ times: Int) -> LoadFailure {
        LoadFailure(
            kind: .crashed,
            headline: UIText.pick(en: "The page keeps stopping", es: "La página se detiene una y otra vez", ca: "La pàgina s'atura una vegada i una altra"),
            detail: UIText.pick(
                en: "The page's process ended \(times) times in a minute.",
                es: "El proceso de la página ha terminado \(times) veces en un minuto.",
                ca: "El procés de la pàgina ha acabat \(times) vegades en un minut."),
            code: "WebContent terminated ×\(times) / 60 s"
        )
    }

    // If the web content process is jettisoned under memory pressure, reload so
    // the user never lands on a blank page — a hallmark of a robust shell.
    //
    // `reloadFromOrigin()` alone did nothing for a tab whose first page had not
    // arrived yet (there is nothing to reload), which left exactly the blank it
    // was meant to prevent; such a tab now asks for its own page again. Three
    // deaths in a minute is a loop, not bad luck, and is named rather than
    // repeated.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let now = Date()
        terminations = terminations.filter { now.timeIntervalSince($0) < 60 } + [now]
        let id = tab.id
        let count = terminations.count
        trace.error("web-content-terminated tab=\(id, privacy: .public) count60s=\(count, privacy: .public)")
        if count >= 3 {
            fail(Self.crashed(count))
            return
        }
        if webView.url == nil || !didFinishFirstLoad {
            load(tab.url)
        } else {
            webView.reloadFromOrigin()
        }
    }
}

// MARK: - UI delegate (target=_blank, new windows)
extension WebViewStore: WKUIDelegate {
    func webView(_ webView: WKWebView,
                 createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        // target=_blank: load in the same web view if same-site, else system.
        if let url = navigationAction.request.url {
            if let host = url.host, Config.internalHosts.contains(host) {
                webView.load(navigationAction.request)
            } else {
                UIApplication.shared.open(url)
            }
        }
        return nil
    }
}

// MARK: - Downloads (exports: ZIP project folder, PDFs, .eml drafts)
extension WebViewStore: WKDownloadDelegate {
    func download(_ download: WKDownload,
                  decideDestinationUsing response: URLResponse,
                  suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("exports/\(UUID().uuidString)", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let name = suggestedFilename.isEmpty ? "Canei-export" : suggestedFilename
        let dest = dir.appendingPathComponent(name)
        downloadDestinations[download] = dest
        completionHandler(dest)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let url = downloadDestinations.removeValue(forKey: download) else { return }
        Haptics.success()
        // Present the native share sheet so the user can Save to Files, AirDrop,
        // or send the exported document straight from the app.
        onShare(url)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadDestinations.removeValue(forKey: download)
        Haptics.warning()
    }
}

/// Weak proxy so the message handler does not retain the store (avoids a
/// retain cycle through WKUserContentController).
private final class MessageProxy: NSObject, WKScriptMessageHandler {
    weak var store: WebViewStore?
    init(_ store: WebViewStore) { self.store = store }
    func userContentController(_ userContentController: WKUserContentController,
                               didReceive message: WKScriptMessage) {
        // Script-message callbacks arrive on the main thread; assert that so we
        // can touch the main-actor store synchronously without a Sendable hop.
        let body = message.body
        MainActor.assumeIsolated { self.store?.handleBridge(body) }
    }
}
