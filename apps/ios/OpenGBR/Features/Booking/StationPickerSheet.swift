import SwiftUI

struct StationPickerSheet: View {
    @Environment(AppStore.self) private var store
    var field: StationField
    @State private var query = ""
    @State private var picked: Station?
    /// API matches for the text they were asked for.
    @State private var remote: (query: String, stations: [Station]) = ("", [])

    private var current: Station { field == .from ? store.state.draft.from : store.state.draft.to }
    private var other: Station { field == .from ? store.state.draft.to : store.state.draft.from }
    private var changed: Bool { picked != nil && picked != current }

    var body: some View {
        SheetScreen(title: field == .from ? "From" : "To", confirm: "Done", confirmDisabled: !changed, onConfirm: apply) {
            TextField("Station name or code", text: $query, prompt: Text("Station name or code").foregroundStyle(Color.secondaryInk))
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .padding(12).frame(minHeight: Metric.tap)
                .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.outline))
            SearchFareWarning(changed: changed)
            let q = query.trimmingCharacters(in: .whitespaces)
            if q.isEmpty {
                section("Pinned", store.state.pinnedStations)
                section("Recent", recent)
                section("Station groups", Demo.stations.filter(\.isGroup))
                section("All stations", Demo.stations.filter { !$0.isGroup }.sorted { $0.name < $1.name })
            } else {
                let local = Demo.stations.filter { $0.name.localizedStandardContains(q) || $0.code.localizedCaseInsensitiveCompare(q) == .orderedSame }
                let found = local + (remote.query == q ? remote.stations.filter { s in !local.contains { $0.code == s.code } } : [])
                if found.isEmpty && q.count >= 2 && remote.query != q {
                    LoadingRow(text: "Searching")
                } else if found.isEmpty {
                    Notice(title: "No station found", message: "Check the spelling or enter a three-letter code.", action: "Clear search") { query = "" }
                } else {
                    section("Matches", found)
                }
            }
        }
        .task(id: query) {
            let q = query.trimmingCharacters(in: .whitespaces)
            guard q.count >= 2 else { return }
            // Newer typing cancels this wait.
            do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
            let found = await store.stations(matching: q)
            if !Task.isCancelled { remote = (q, found) }
        }
    }

    private var recent: [Station] {
        var seen: [Station] = []
        for s in store.state.recents.flatMap({ [$0.from, $0.to] }) where !seen.contains(s) && !store.state.pinnedStations.contains(s) { seen.append(s) }
        return Array(seen.prefix(4))
    }

    @ViewBuilder private func section(_ title: String, _ all: [Station]) -> some View {
        // Browsing leaves out the other end of the journey. A typed search still shows it, so it does not look missing.
        let stations = query.isEmpty ? all.filter { !SearchInfo.overlaps($0, other) } : all
        if !stations.isEmpty {
            LazyVStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: title)
                ForEach(stations) { s in
                    let clash = SearchInfo.overlaps(s, other)
                    let kind = s.isGroup ? "Station group · \(s.members.count) stations" : s.code
                    SearchChoiceRow(title: s.name, detail: clash ? "Already chosen as your \(field == .from ? "destination" : "start")" : kind,
                                    selected: (picked ?? current) == s) { picked = s }
                        .disabled(clash)
                    Hairline()
                }
            }
        }
    }

    private func apply() {
        guard let picked, changed, !SearchInfo.overlaps(picked, other) else { return }
        if field == .from { store.state.draft.from = picked } else { store.state.draft.to = picked }
        store.state.checkout = nil
    }
}

/// Flat single-choice row. The tick, not colour, marks the selection.
struct SearchChoiceRow: View {
    @Environment(\.isEnabled) private var enabled
    var title: String
    var detail: String?
    var selected: Bool
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle").foregroundStyle(Color.accentInk).accessibilityHidden(true)
                    .contentTransition(.symbolEffect(.replace)).motion(selected)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.rowTitle)
                    if let detail { Text(detail).font(.support).foregroundStyle(Color.secondaryInk) }
                }
                Spacer(minLength: 0)
            }
            .multilineTextAlignment(.leading).frame(minHeight: Metric.tap).padding(.vertical, 6).contentShape(.rect)
        }
        .buttonStyle(.plain).opacity(enabled ? 1 : 0.5)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// Tells the passenger before an edit throws away the fare they chose.
struct SearchFareWarning: View {
    @Environment(AppStore.self) private var store
    var changed: Bool
    var body: some View {
        if changed && store.state.checkout != nil {
            Notice(kind: .warning, title: "Your chosen fare will be cleared", message: "Search again to choose a fare for the new journey.")
        }
    }
}
