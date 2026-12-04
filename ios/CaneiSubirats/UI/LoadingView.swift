import SwiftUI

/// What a tab shows until its first page has arrived — never a blank.
///
/// App Review rejected 1.1 (15) and 1.1 (16) with a screenshot of every tab
/// empty and light green: the web view's own background, painted while it
/// waited for a page that never came. The server's access log later showed the
/// review device had not completed a single request. A hang draws nothing, so
/// for up to two minutes nothing said "loading", nothing said "failed", and
/// nothing offered a way out — the reviewer was looking at a screen that gave
/// them no reason to wait.
///
/// So the wait is drawn: the mark, a spinner and what is being waited for. At
/// `WebViewStore.slowAfter` it says plainly what has not happened yet and offers
/// a retry; at `giveUpAfter` the store replaces it with the named error. The
/// address goes with it in small type, for the same reason the error screen
/// shows it: a photograph of this screen should say which server it was.
struct LoadingView: View {
    let phase: WebViewStore.FirstLoad
    let slow: Bool
    let retrying: Bool
    let onRetry: () -> Void

    private var headline: String {
        retrying
            ? UIText.pick(en: "Retrying…", es: "Reintentando…", ca: "Tornant-ho a provar…")
            : UIText.pick(en: "Loading Canei…", es: "Cargando Canei…", ca: "Carregant Canei…")
    }

    private var detail: String {
        switch (phase, slow) {
        case (.receiving, false):
            return UIText.pick(en: "Receiving the page…", es: "Recibiendo la página…", ca: "Rebent la pàgina…")
        case (.receiving, true):
            return UIText.pick(
                en: "The page arrived; its resources are still loading.",
                es: "La página ha llegado; sus recursos aún se están cargando.",
                ca: "La pàgina ha arribat; els seus recursos encara s'estan carregant.")
        case (_, true):
            return UIText.pick(
                en: "The server has not answered yet.",
                es: "El servidor aún no ha respondido.",
                ca: "El servidor encara no ha respost.")
        default:
            return UIText.pick(
                en: "Connecting to the server…",
                es: "Conectando con el servidor…",
                ca: "Connectant amb el servidor…")
        }
    }

    var body: some View {
        VStack(spacing: 18) {
            BrandMark(size: 64)
                .shadow(color: .black.opacity(0.12), radius: 14, y: 8)

            ProgressView()
                .progressViewStyle(.circular)
                .tint(Theme.green)
                .scaleEffect(1.15)

            VStack(spacing: 6) {
                Text(headline)
                    .font(Theme.serif(20, weight: .semibold))
                    .foregroundStyle(Theme.ink)
                Text(detail)
                    .font(Theme.sans(15))
                    .foregroundStyle(Theme.body)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8)
            }

            if slow {
                Button {
                    Haptics.light()
                    onRetry()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "arrow.clockwise")
                        Text(UIText.pick(en: "Try again", es: "Reintentar", ca: "Torna-ho a provar"))
                            .fontWeight(.semibold)
                    }
                    .font(Theme.sans(16, weight: .semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 26)
                    .padding(.vertical, 14)
                    .background(Capsule().fill(Theme.green))
                }
                .buttonStyle(.plain)
                .transition(.opacity)

                Text(Config.baseURL.host ?? "")
                    .font(.system(size: 11, weight: .regular, design: .monospaced))
                    .foregroundStyle(Theme.muted)
                    .textSelection(.enabled)
            }
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
        .animation(.easeInOut(duration: 0.25), value: slow)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("first-load")
    }
}
