import SwiftUI
import UIKit

/// P07. Theme only: there is one language, so there is nothing to choose.
struct LanguageThemeView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @Environment(\.motionOff) private var motionOff

    var body: some View {
        @Bindable var store = store
        Screen(title: "Theme") {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(["System", "Light", "Dark"], id: \.self) { theme in
                    let on = store.state.prefs.theme == theme
                    Button { choose(theme) } label: {
                        HStack {
                            Text(theme).font(.rowTitle)
                            Spacer()
                            if on { Image(systemName: "checkmark").accessibilityHidden(true) }
                        }
                        .frame(minHeight: Metric.tap).contentShape(.rect)
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
                    Hairline()
                }
            }
        }
    }

    /// preferredColorScheme can't be animated, so a picture of the old theme fades out over the new one.
    private func choose(_ theme: String) {
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        if !systemReduceMotion, !motionOff, theme != store.state.prefs.theme,
           let window, let old = window.snapshotView(afterScreenUpdates: false) {
            old.isUserInteractionEnabled = false
            window.addSubview(old)
            // The short delay lets the new theme draw underneath first.
            UIView.animate(withDuration: 0.25, delay: 0.05, options: [.curveEaseOut, .allowUserInteraction],
                           animations: { old.alpha = 0 }, completion: { _ in old.removeFromSuperview() })
        }
        store.state.prefs.theme = theme
    }
}
