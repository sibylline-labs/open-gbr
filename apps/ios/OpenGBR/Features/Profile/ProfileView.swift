import SwiftUI

/// P01. Opened from the avatar on Home.
struct ProfileView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Profile") {
            identity
            group("Travel") {
                row("creditcard", "Railcards", .railcards)
                row("slider.horizontal.3", "Journey defaults", .journeyDefaults)
            }
            group("App") {
                row("bell", "Notifications", .notifications)
                row("accessibility", "Accessibility", .accessibility)
                row("circle.lefthalf.filled", "Theme", .languageTheme, value: store.state.prefs.theme)
                row("person.crop.circle", "Account", .account)
            }
            group("Help") {
                row("questionmark.circle", "Help and claims", .help)
                row("doc.text", "Terms and privacy", .terms)
            }
        }
    }

    @ViewBuilder private var identity: some View {
        if store.state.identity == .sample {
            HStack(spacing: 16) {
                Text(store.initials ?? "").font(.sectionTitle).padding(16)
                    .background(Color.avatar, in: .circle).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(store.firstName ?? "").font(.screenTitle)
                    if store.state.travellers.first?.railcard != nil {
                        Text("Railcard holder").font(.support).foregroundStyle(Color.secondaryInk)
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .contentShape(.rect).onLongPressGesture(minimumDuration: 1.5) { router.push(.demoControls) }
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text("Guest").font(.screenTitle)
                    .contentShape(.rect).onLongPressGesture(minimumDuration: 1.5) { router.push(.demoControls) }
                Button("See sign-in options") { router.reset(); router.phase = .welcome }.buttonStyle(.secondary)
            }
        }
    }

    private func group(_ title: String, @ViewBuilder rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: title)
            rows()
        }
    }

    @ViewBuilder private func row(_ icon: String, _ title: String, _ route: Route, value: String? = nil) -> some View {
        NavRow(icon: icon, title: title, detail: value) { router.push(route) }
        Hairline()
    }
}
