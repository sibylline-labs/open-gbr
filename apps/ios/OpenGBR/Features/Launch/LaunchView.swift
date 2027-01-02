import SwiftUI

/// A01. Shows briefly, then hands over to Welcome or, for a returning session, the app.
struct LaunchView: View {
    /// Read by Welcome: `hasLaunched` is already true by the time it appears.
    static var isRepeatLaunch = false
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @State private var drawn = false
    @State private var settled = false

    var body: some View {
        // Reduced motion starts on the finished picture.
        let still = systemReduceMotion || store.state.prefs.reduceMotion
        ZStack {
            Color.pine
            LaunchTracks(progress: still || drawn ? 1 : 0)
            Wordmark(symbol: .lime, text: .warmWhite, height: 46)
                .opacity(still || settled ? 1 : 0)
                .offset(y: still || settled ? 0 : 8)
        }
        .ignoresSafeArea()
        .task {
            Self.isRepeatLaunch = store.state.hasLaunched
            // Runs after a demo reset too; this lives outside the store, so close the planner here.
            HomePlanning.shared.isPlanning = false
            if !still {
                withAnimation(.easeInOut(duration: 1.2)) { drawn = true }
                withAnimation(.easeOut(duration: 0.7).delay(0.9)) { settled = true }
            }
            // Moving: 1.6 s of animation and a short hold. RootView's crossfade follows.
            try? await Task.sleep(for: .milliseconds(still ? 800 : 2000))
            guard !Task.isCancelled else { return }
            if store.state.identity != nil, let tab = store.state.lastTab { router.tab = tab }
            router.phase = store.state.identity == nil ? .welcome : .main
            store.state.hasLaunched = true
        }
    }
}
