import SwiftUI

/// L04. Same station list as the planner picker, but it opens a board and leaves the search draft alone.
struct FindStationView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var query = ""

    private var matches: [Station] {
        let q = query.trimmingCharacters(in: .whitespaces)
        return Demo.stations
            .filter { !$0.isGroup && (q.isEmpty || $0.name.localizedStandardContains(q) || $0.code.localizedCaseInsensitiveCompare(q) == .orderedSame) }
            .sorted { $0.name < $1.name }
    }

    var body: some View {
        Screen(title: "Find a station") {
            TextField("Station name or code", text: $query, prompt: Text("Station name or code").foregroundStyle(Color.secondaryInk))
                .font(.bodyText).autocorrectionDisabled().submitLabel(.search)
                .padding(.horizontal, 12).frame(minHeight: Metric.tap)
                .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.outline))
                .accessibilityLabel("Station name or code")
            if query.isEmpty {
                let pinned = store.state.pinnedStations
                let recent = store.state.recentBoards.filter { !pinned.contains($0) }
                if !pinned.isEmpty { list("Pinned stations", pinned) }
                if !recent.isEmpty { list("Recently viewed", recent) }
                list("All stations", matches)
            } else if matches.isEmpty {
                Notice(title: "No station found", message: "Check the spelling or try a three-letter code.", action: "Clear search") { query = "" }
            } else {
                list("Results", matches)
            }
        }
    }

    private func list(_ title: String, _ stations: [Station]) -> some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: title)
            ForEach(stations) { s in
                NavRow(title: s.name) { router.push(.board(s)) }
                Hairline()
            }
        }
    }
}
