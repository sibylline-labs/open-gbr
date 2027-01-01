import SwiftUI

struct FareCalendarView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Fare calendar") {
            OfflineNotice()
            Text("\(store.state.draft.from.name) to \(store.state.draft.to.name)").font(.sectionTitle)
            Text("Cheapest single for \(store.state.draft.partySummary).")
                .font(.support)
            FeedLabel(feed: days.lazy.compactMap { journeys(on: $0).first?.feed }.first)
            VStack(spacing: 0) {
                ForEach(days, id: \.self) { day in
                    if case .loading = store.search(draft(on: day)) {
                        ValueRow(label: Fmt.day(day, now: store.state.now), value: "Loading")
                            .frame(minHeight: Metric.tap)
                    } else if let pence = cheapest(on: day) {
                        // A failed day falls back to a sample price, which must not pass for one from the API.
                        NavRow(title: Fmt.day(day, now: store.state.now), detail: "From \(Fmt.money(pence))" + (store.unreachable(draft(on: day)) ? ", sample" : "")) {
                            store.state.draft.timeMode = .departAfter
                            store.state.draft.date = max(day, store.state.now)
                            store.state.checkout = nil
                            router.push(.results)
                        }
                    } else {
                        ValueRow(label: Fmt.day(day, now: store.state.now), value: store.unreachable(draft(on: day)) ? "Couldn’t load" : "No fares left")
                            .frame(minHeight: Metric.tap)
                    }
                    Hairline()
                }
            }
        }
        .task(id: days.map { store.query(draft(on: $0)) }) {
            // One at a time, to go easy on the API.
            for day in days where !Task.isCancelled { await store.load(draft(on: day)) }
        }
    }

    private var days: [Date] {
        (0..<7).map { Demo.calendar.date(byAdding: .day, value: $0, to: Demo.calendar.startOfDay(for: store.state.now))! }
    }
    private func draft(on day: Date) -> SearchDraft {
        var d = store.state.draft
        d.timeMode = .departAfter
        d.date = day
        return d
    }
    private func journeys(on day: Date) -> [Journey] {
        guard case .journeys(let found) = store.search(draft(on: day)) else { return [] }
        return found
    }
    // shortcut: with the API this is the cheapest of the day's first 20 trains, use a fare calendar endpoint when there is one.
    private func cheapest(on day: Date) -> Int? {
        journeys(on: day).filter { !$0.soldOut && Demo.calendar.isDate($0.departure, inSameDayAs: day) }
            .compactMap { SearchInfo.price($0, store.state.draft.party) }.min()
    }
}
