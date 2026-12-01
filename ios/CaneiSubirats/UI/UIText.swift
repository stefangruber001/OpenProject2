import Foundation

/// The shell's own sentences, in the operator's language: Spanish, Catalan or
/// English — the same three the tab bar speaks, chosen the same way
/// (`Config.uiLanguage`: the language picked in the app, else the device's).
///
/// No .strings files, deliberately: this project has none, the handful of
/// sentences the native layer owns are all on two screens (loading and error),
/// and three translations side by side at the call site are harder to let
/// drift than a key in one file and its values in three others.
enum UIText {
    static func pick(en: String, es: String, ca: String) -> String {
        switch Config.uiLanguage {
        case "es": return es
        case "ca": return ca
        default: return en
        }
    }
}
