import SwiftUI

private enum WelcomeDestination: Hashable {
    case provider(String), email, terms
}

extension AppStore {
    /// Ends the welcome flow. Nothing signs in: this only records which demo identity was chosen.
    func launchEnter(as identity: Identity, router: Router) {
        state.identity = identity
        router.open(.home)
        router.phase = .main
    }
}

/// A02.
struct WelcomeView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var destination: WelcomeDestination?

    var body: some View {
        GeometryReader { geo in
            let top = geo.safeAreaInsets.top
            // Fills the screen when it fits; scrolls at large text sizes or on short screens.
            ViewThatFits(in: .vertical) {
                page { art(top: top).frame(minHeight: 200 + top, maxHeight: .infinity) }
                ScrollView { page { art(top: top).frame(height: 230 + top) } }
            }
            .ignoresSafeArea(edges: .top)
        }
        .background(Color.page.ignoresSafeArea())
        .foregroundStyle(Color.ink)
        .toolbar(.hidden, for: .navigationBar)
        .navigationTitle("Welcome")
        .navigationDestination(item: $destination) {
            switch $0 {
            case .provider(let name): ProviderPreviewView(provider: name)
            case .email: EmailEntryView()
            case .terms: TermsView()
            }
        }
    }

    private func page(@ViewBuilder art: () -> some View) -> some View {
        VStack(spacing: -28) {
            art()
            sheet.entrance { view, shown in view.offset(y: shown ? 0 : 60) }
        }
    }

    private func art(top: CGFloat) -> some View {
        WelcomeIllustration()
            .entrance(.draw) { _, shown in WelcomeIllustration(arrival: shown || LaunchView.isRepeatLaunch ? 1 : 0) }
            .overlay(alignment: .topLeading) {
                // Pine on the artwork's light sky in both appearances.
                Wordmark(symbol: .pine, text: .pine, height: 28)
                    .padding(.top, top + 16).padding(.leading, 24)
            }
    }

    private var sheet: some View {
        VStack(spacing: 12) {
            Text("Sign in").font(.system(.largeTitle, weight: .bold))
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, 6)
            Button { destination = .provider("Apple") } label: {
                label("Continue with Apple") { Image(systemName: "apple.logo").font(.title3) }
            }
            .buttonStyle(WelcomeAppleStyle())
            Button { destination = .provider("Google") } label: {
                label("Continue with Google") { WelcomeGoogleMark() }
            }
            .buttonStyle(.secondary)
            Button { destination = .email } label: {
                label("Continue with username or email") { Image(systemName: "envelope").font(.title3) }
            }
            .buttonStyle(.secondary)
            Button { store.launchEnter(as: .guest, router: router) } label: {
                label("Continue as guest", trailing: true) { Image(systemName: "arrow.right") }
                    .font(.rowTitle).frame(maxWidth: .infinity, minHeight: Metric.tap).contentShape(.rect)
            }
            .buttonStyle(.plain)
            legal("Terms and privacy")
            .font(.support).foregroundStyle(Color.secondaryInk)
        }
        .padding(.horizontal, 24).padding(.top, 24).padding(.bottom, 4)
        .frame(maxWidth: Metric.maxContent)
        .frame(maxWidth: .infinity)
        .background(Color.page, in: UnevenRoundedRectangle(topLeadingRadius: 28, topTrailingRadius: 28))
    }

    private func label(_ title: String, trailing: Bool = false, @ViewBuilder icon: () -> some View) -> some View {
        HStack(spacing: 12) {
            if !trailing { icon().accessibilityHidden(true) }
            Text(title).multilineTextAlignment(.center)
            if trailing { icon().accessibilityHidden(true) }
        }
    }

    private func legal(_ title: String) -> some View {
        Button { destination = .terms } label: {
            Text(title).frame(minWidth: Metric.tap, minHeight: Metric.tap).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }
}

/// The dark pine button from the reference. Not `.primary`, which is lime.
private struct WelcomeAppleStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.rowTitle).foregroundStyle(Color.warmWhite)
            .frame(maxWidth: .infinity, minHeight: 50).padding(.horizontal, 12)
            .background(Color.panel.opacity(configuration.isPressed ? 0.85 : 1), in: .rect(cornerRadius: Metric.buttonRadius))
            .contentShape(.rect).pressFeel(configuration.isPressed)
    }
}

/// Four-colour G, drawn so no image asset is needed.
private struct WelcomeGoogleMark: View {
    var body: some View {
        Canvas { context, size in
            let centre = CGPoint(x: size.width / 2, y: size.height / 2)
            let width = size.width * 0.2, radius = (size.width - width) / 2
            // Degrees run clockwise from three o'clock.
            for (from, to, colour) in [(0.0, 45.0, 0x4285F4), (45, 150, 0x34A853), (150, 210, 0xFBBC05), (210, 318, 0xEA4335)] {
                var arc = Path()
                arc.addArc(center: centre, radius: radius, startAngle: .degrees(from), endAngle: .degrees(to), clockwise: false)
                context.stroke(arc, with: .color(Color(hex: UInt32(colour))), lineWidth: width)
            }
            context.fill(Path(CGRect(x: centre.x, y: centre.y - width / 2, width: size.width / 2, height: width)),
                         with: .color(Color(hex: 0x4285F4)))
        }
        .frame(width: 20, height: 20)
    }
}
