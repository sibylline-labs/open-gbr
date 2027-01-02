import SwiftUI

/// H03.
struct RecentSearchesView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var confirmingClear = false

    var body: some View {
        Screen(title: "Recent searches") {
            if store.state.recents.isEmpty {
                Notice(title: "No recent searches", message: "Your searches will appear here.", action: "Plan a journey") { router.open(.home) }
            } else {
                VStack(spacing: 0) {
                    ForEach(store.state.recents) { r in
                        HStack(spacing: 8) {
                            NavRow(icon: "clock", title: "\(r.from.name) → \(r.to.name)", detail: summary(r)) {
                                if store.homeOpen(from: r.from, to: r.to, party: r.party, router: router) { router.open(.home) }
                            }
                            .accessibilityLabel(["\(r.from.name) to \(r.to.name)", summary(r)].compactMap { $0 }.joined(separator: ", "))
                            Button { store.state.recents.removeAll { $0.id == r.id } } label: {
                                Image(systemName: "xmark").frame(width: Metric.tap, height: Metric.tap).contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Clear search \(r.from.name) to \(r.to.name)")
                        }
                        Hairline()
                    }
                }
                Button("Clear all") { confirmingClear = true }
                    .buttonStyle(.secondary)
                    .confirmationDialog("Clear all recent searches?", isPresented: $confirmingClear, titleVisibility: .visible) {
                        Button("Clear all", role: .destructive) { store.state.recents = [] }
                    }
            }
        }
        .motion(store.state.recents)
    }

    /// Nil for one adult with no Railcard, the usual case.
    private func summary(_ r: RecentSearch) -> String? {
        if r.party.count == 1, !r.party[0].isChild, r.party[0].railcard == nil { return nil }
        var d = store.state.draft
        d.party = r.party
        return d.partySummary
    }
}
