import SwiftUI

struct ReturnSelectionView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var journey: Journey?
    @State private var fare: Fare?

    var body: some View {
        Screen(title: "Return") {
            OfflineNotice()
            if let c = store.state.checkout {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHeader(title: "Outbound")
                    Text("\(c.outbound.from.name) to \(c.outbound.to.name)").font(.rowTitle)
                    Text("\(Fmt.weekday(c.outbound.departure)), \(SearchInfo.times(c.outbound)) · \(c.fare.name)").font(.support)
                }
                if let block = store.bookingBlock(c.outbound) {
                    Notice(kind: .problem, title: block.trainLabel, message: "You can’t book the outbound train.",
                           action: "Choose another train") { router.backToTrains() }
                } else if c.tripType == .openReturn {
                    open(c)
                } else {
                    timed(c)
                }
            } else {
                Notice(title: "Choose your outbound train first", message: "Your earlier choice was cleared.", action: "Go back") { router.pop() }
            }
        }
        .motion(journey?.id)
        .task(id: returnDraft.flatMap(store.query)) {
            if let d = returnDraft { await store.load(d) }
        }
    }

    @ViewBuilder private func open(_ c: Checkout) -> some View {
        SectionHeader(title: "Open return")
        Text("Travel back on any permitted train within one month, for twice the outbound fare.")
            .font(.support)
        prices(c, combined: c.totalPence)
        Button("Continue") { SearchNav.review(router) }.buttonStyle(.primary).disabled(c.totalPence == nil)
    }

    @ViewBuilder private func timed(_ c: Checkout) -> some View {
        // Falls back to the saved choice when the screen is opened again from review.
        let picked = journey ?? c.inbound
        let pickedFare = journey == nil ? c.inboundFare : fare
        let total = combined(c, picked, pickedFare)

        SectionHeader(title: "Choose your return")
        Text("\(Fmt.day(store.state.draft.returnDate, now: store.state.now)), after \(Fmt.time(store.state.draft.returnDate))").font(.support)
        Text("Prices below are for the return only.").font(.support)
        let trains = returns(c)
        let query = draft(for: c)
        if case .loading = store.search(query) {
            LoadingRow(text: "Loading return trains")
        } else if trains.isEmpty && (store.unreachable(query) || c.outbound.feed != nil && store.query(query) == nil) {
            UnreachableNotice { await store.retry(query) }
        } else if trains.isEmpty {
            Notice(title: "No return trains at this time", message: "Choose a later time or another day for your return.",
                   action: "Change return time") { router.sheet = .dateTime }
        }
        if let first = trains.first { FeedLabel(feed: first.feed) }
        VStack(spacing: 0) {
            ForEach(trains) { j in
                let fares = j.fares.filter { $0.travelClass == c.fare.travelClass }
                let cheapest = SearchInfo.cheapest(fares)
                let bookable = store.bookingBlock(j) == nil
                Button {
                    journey = j
                    fare = cheapest
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: picked?.id == j.id && bookable ? "checkmark.circle.fill" : "circle")
                            .contentTransition(.symbolEffect(.replace))
                            .foregroundStyle(Color.accentInk).accessibilityHidden(true)
                        SearchJourneySummary(journey: j, price: Fmt.money(cheapest.flatMap { Pricing.party($0, c.party) }))
                    }
                    .padding(.vertical, 12).contentShape(.rect)
                }
                .buttonStyle(.plain).foregroundStyle(Color.ink)
                .disabled(!bookable || cheapest == nil)
                .accessibilityAddTraits(picked?.id == j.id ? .isSelected : [])
                if picked?.id == j.id && bookable {
                    ForEach(fares) { f in
                        SearchChoiceRow(title: "\(f.name) · \(Fmt.money(Pricing.party(f, c.party)))",
                                        detail: pickedFare?.id == f.id ? "\(f.permitted). \(f.refund). \(f.change)" : f.permitted,
                                        selected: pickedFare?.id == f.id) {
                            journey = j
                            fare = f
                        }
                        .disabled(f.adultPence == nil)
                        .padding(.leading, 24)
                    }
                }
                Hairline()
            }
        }
        let valid = picked.map { p in store.bookingBlock(p) == nil && trains.contains { $0.id == p.id } } ?? false
        prices(c, combined: valid ? total : nil)
        Button("Continue") {
            store.state.checkout?.inbound = picked
            store.state.checkout?.inboundFare = pickedFare
            SearchNav.review(router)
        }
        .buttonStyle(.primary).disabled(!valid || total == nil)
    }

    private func combined(_ c: Checkout, _ journey: Journey?, _ fare: Fare?) -> Int? {
        var priced = c
        priced.inbound = journey
        priced.inboundFare = fare
        return priced.totalPence
    }

    private func prices(_ c: Checkout, combined: Int?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ValueRow(label: "Outbound only", value: Fmt.money(Pricing.party(c.fare, c.party)))
            ValueRow(label: "Outbound and return", value: combined.map(Fmt.money) ?? "Choose a return")
        }
    }

    private var returnDraft: SearchDraft? {
        store.state.checkout.flatMap { $0.tripType == .returnTrip ? draft(for: $0) : nil }
    }
    private func draft(for c: Checkout) -> SearchDraft {
        var d = store.state.draft
        d.from = c.outbound.to
        d.to = c.outbound.from
        // Never before the outbound arrives, however late a train was chosen.
        d.date = max(d.returnDate, c.outbound.arrival)
        d.timeMode = .departAfter
        return d
    }

    private func returns(_ c: Checkout) -> [Journey] {
        guard case .journeys(let found) = store.search(draft(for: c)) else { return [] }
        // A sample train is no return for an outbound from the API.
        return found.filter { $0.departure > c.outbound.arrival && (c.outbound.feed == nil || $0.feed != nil) }
    }
}
