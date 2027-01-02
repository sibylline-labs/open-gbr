import SwiftUI

extension AppStore {
    func tripsIsSaved(from: Station, to: Station) -> Bool {
        state.savedRoutes.contains { $0.from == from && $0.to == to }
    }
}

/// Saved trips on the Trips tab, favourites first.
struct SavedTripsSection: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var adding = false
    @State private var renaming: SavedRoute?
    @State private var name = ""
    @State private var removed: (route: SavedRoute, index: Int)?

    private var routes: [SavedRoute] {
        store.state.savedRoutes.filter(\.pinned) + store.state.savedRoutes.filter { !$0.pinned }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Saved trips", action: "Add trip") { adding = true }
            if let removed {
                Notice(title: "Trip removed", message: removed.route.homeTitle, action: "Undo") {
                    // The same trip may have been saved again since.
                    if !store.tripsIsSaved(from: removed.route.from, to: removed.route.to) {
                        store.state.savedRoutes.insert(removed.route, at: min(removed.index, store.state.savedRoutes.count))
                    }
                    self.removed = nil
                }
                .padding(.vertical, 8)
            }
            if routes.isEmpty {
                Text("Save a journey you make often to see its next trains here.")
                    .font(.support).foregroundStyle(Color.secondaryInk).padding(.vertical, 8)
            }
            ForEach(routes) { r in
                SavedTripRow(route: r) { menu(r) }
                Hairline()
            }
        }
        .motion(store.state.savedRoutes)
        .sheet(isPresented: $adding) { SavedTripSheet() }
        .alert("Rename trip", isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } }), presenting: renaming) { r in
            TextField("Name", text: $name)
            Button("Save") {
                let new = name.trimmingCharacters(in: .whitespaces)
                update(r) { $0.name = new.isEmpty ? nil : new }
            }
            Button("Cancel", role: .cancel) {}
        }
    }

    private func menu(_ r: SavedRoute) -> some View {
        let group = routes.filter { $0.pinned == r.pinned }
        let i = group.firstIndex(of: r) ?? 0
        return Menu {
            Button("Rename", systemImage: "pencil") { name = r.name ?? ""; renaming = r }
            Button("Swap direction", systemImage: "arrow.up.arrow.down") {
                // A custom name belongs to the old direction.
                update(r) { ($0.from, $0.to) = ($0.to, $0.from); $0.name = nil }
            }
            .disabled(store.tripsIsSaved(from: r.to, to: r.from))
            if i > 0 { Button("Move up", systemImage: "arrow.up") { swap(r, group[i - 1]) } }
            if i < group.count - 1 { Button("Move down", systemImage: "arrow.down") { swap(r, group[i + 1]) } }
            Button("Remove", systemImage: "trash", role: .destructive) {
                guard let index = store.state.savedRoutes.firstIndex(of: r) else { return }
                removed = (r, index)
                store.state.savedRoutes.remove(at: index)
            }
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 20)).frame(width: Metric.tap, height: Metric.tap).contentShape(.rect)
        }
        .accessibilityLabel("Options for \(r.from.name) to \(r.to.name)")
    }

    private func update(_ r: SavedRoute, _ change: (inout SavedRoute) -> Void) {
        guard let i = store.state.savedRoutes.firstIndex(where: { $0.id == r.id }) else { return }
        change(&store.state.savedRoutes[i])
    }
    private func swap(_ a: SavedRoute, _ b: SavedRoute) {
        guard let i = store.state.savedRoutes.firstIndex(of: a), let j = store.state.savedRoutes.firstIndex(of: b) else { return }
        store.state.savedRoutes.swapAt(i, j)
    }
}

private struct SavedTripRow<Options: View>: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.motionOff) private var motionOff
    var route: SavedRoute
    @ViewBuilder var options: Options

    var body: some View {
        let times = route.homeTimes(store) ?? "No upcoming trains"
        HStack(spacing: 0) {
            Button {
                if store.homeOpen(from: route.from, to: route.to, router: router) { router.open(.home) }
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Text(route.homeTitle).font(.rowTitle)
                    Text(times).font(.support).monospacedDigit().foregroundStyle(Color.secondaryInk)
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, minHeight: Metric.tap, alignment: .leading).padding(.vertical, 12).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel([route.name, "\(route.from.name) to \(route.to.name)", times].compactMap { $0 }.joined(separator: ", "))
            Button {
                if let i = store.state.savedRoutes.firstIndex(where: { $0.id == route.id }) { store.state.savedRoutes[i].pinned.toggle() }
            } label: {
                Image(systemName: route.pinned ? "star.fill" : "star").font(.system(size: 22))
                    .contentTransition(.symbolEffect(.replace))
                    .symbolEffect(.bounce, value: reduceMotion || motionOff ? false : route.pinned)
                    .foregroundStyle(Color.accentInk)
                    .frame(width: Metric.tap, height: Metric.tap).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .sensoryFeedback(.selection, trigger: route.pinned)
            .accessibilityLabel("Favourite \(route.from.name) to \(route.to.name)")
            .accessibilityAddTraits(route.pinned ? .isSelected : [])
            options
        }
    }
}

private struct SavedTripSheet: View {
    @Environment(AppStore.self) private var store
    @State private var from: Station?
    @State private var to: Station?
    @State private var field = StationField.from
    @State private var query = ""

    private var saved: Bool {
        guard let from, let to else { return false }
        return store.tripsIsSaved(from: from, to: to)
    }

    var body: some View {
        SheetScreen(title: "New saved trip", confirm: "Save", confirmDisabled: from == nil || to == nil || from == to || saved, onConfirm: {
            if let from, let to { store.state.savedRoutes.append(SavedRoute(from: from, to: to)) }
        }) {
            VStack(spacing: 0) {
                end(.from, "From", from)
                Hairline()
                end(.to, "To", to)
                Hairline()
            }
            if saved { Notice(title: "Already saved", message: "This trip is in your saved trips.") }
            TextField("Station name or code", text: $query, prompt: Text("Station name or code").foregroundStyle(Color.secondaryInk))
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .padding(12).frame(minHeight: Metric.tap)
                .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.outline))
            let q = query.trimmingCharacters(in: .whitespaces)
            let found = Demo.stations.filter {
                !$0.isGroup && (q.isEmpty || $0.name.localizedStandardContains(q) || $0.code.localizedCaseInsensitiveCompare(q) == .orderedSame)
            }.sorted { $0.name < $1.name }
            if found.isEmpty {
                Notice(title: "No station found", message: "Check the spelling or enter a three-letter code.", action: "Clear search") { query = "" }
            }
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(found) { s in
                    let clash = s == (field == .from ? to : from)
                    SearchChoiceRow(title: s.name, detail: clash ? "Already chosen as your \(field == .from ? "destination" : "start")" : s.code,
                                    selected: s == (field == .from ? from : to)) { pick(s) }
                        .disabled(clash)
                    Hairline()
                }
            }
        }
    }

    private func end(_ f: StationField, _ label: String, _ station: Station?) -> some View {
        SearchChoiceRow(title: "\(label): \(station?.name ?? "choose a station")", selected: field == f) { field = f; query = "" }
    }

    private func pick(_ s: Station) {
        if field == .from { from = s; if to == nil { field = .to } } else { to = s; if from == nil { field = .from } }
        query = ""
    }
}
