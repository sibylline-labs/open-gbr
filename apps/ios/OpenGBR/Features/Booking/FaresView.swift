import SwiftUI

struct FaresView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize
    var journey: Journey
    @State private var chosen: Fare?

    private var party: [Traveller] { store.state.draft.party }
    private var selected: Fare? {
        chosen ?? SearchInfo.cheapest(journey.fares.filter { $0.travelClass == store.state.prefs.travelClass })
            ?? SearchInfo.cheapest(journey.fares)
    }

    var body: some View {
        Screen(title: "Fares") {
            OfflineNotice()
            VStack(alignment: .leading, spacing: 4) {
                Text(SearchInfo.times(journey)).font(.timeText)
                Text(party.isEmpty ? "No travellers" : store.state.draft.partySummary).font(.support)
            }
            if let problem = store.draftProblem {
                Notice(kind: .problem, title: "Check your search", message: problem, action: "Edit travellers") { router.sheet = .travellers }
            }
            if let block = store.bookingBlock(journey) {
                Notice(kind: .warning, title: block.trainLabel, message: "You can’t book this train.",
                       action: "Choose another train") { router.backToTrains() }
            } else {
                if selected == nil {
                    Notice(kind: .warning, title: "Price unavailable", message: "There is no fare data for this train.", action: "Choose another train") { router.pop() }
                }
                ForEach(TravelClass.allCases) { c in
                    VStack(alignment: .leading, spacing: 0) {
                        SectionHeader(title: c.rawValue)
                        ForEach(journey.fares.filter { $0.travelClass == c }) { f in row(f) }
                    }
                }
                if selected != nil {
                    VStack(spacing: 0) {
                        NavRow(icon: "chair", title: "Choose seats", detail: seatDetail) { begin(); router.push(.seatMap) }
                            .disabled(store.draftProblem != nil)
                        Hairline()
                    }
                }
            }
            if typeSize.isAccessibilitySize { footer }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if !typeSize.isAccessibilitySize {
                footer.padding(.horizontal, Metric.gutter).padding(.vertical, 8).frame(maxWidth: Metric.maxContent)
                    .frame(maxWidth: .infinity).background(Color.page).overlay(alignment: .top) { Hairline() }
            }
        }
    }

    @ViewBuilder private var footer: some View {
        if selected != nil && store.bookingBlock(journey) == nil {
            VStack(alignment: .leading, spacing: 8) {
                if store.state.draft.tripType != .single {
                    Text("Outbound only. The return is added next.").font(.support)
                }
                Button("Continue") {
                    begin()
                    if store.state.draft.tripType == .single { SearchNav.review(router) } else { router.push(.returnSelection) }
                }
                .buttonStyle(.primary).disabled(store.draftProblem != nil)
            }
            .foregroundStyle(Color.ink)
        }
    }

    /// Seats already picked on this train. They are in one class and cover everyone, so they go when either changes.
    private var heldSeats: [SeatChoice] {
        guard let c = store.state.checkout, c.outbound.id == journey.id, c.fare.travelClass == selected?.travelClass,
              c.seatChoices.count == party.count else { return [] }
        return c.seatChoices
    }

    private var seatDetail: String {
        if !heldSeats.isEmpty { return heldSeats.summary }
        guard let c = selected?.travelClass, let pence = SeatMap(serviceID: journey.legs[0].service.id).cheapest(c) else { return "Optional" }
        return "From \(Fmt.shortMoney(pence))"
    }

    /// Starts the checkout, keeping any seats already picked on this train.
    private func begin() {
        guard let fare = selected, store.bookingBlock(journey) == nil else { return }
        let held = heldSeats
        store.beginCheckout(journey, fare: fare)
        store.state.checkout?.seatChoices = held
    }

    @ViewBuilder private func row(_ fare: Fare) -> some View {
        let total = Pricing.party(fare, party)
        let isSelected = selected?.id == fare.id
        VStack(alignment: .leading, spacing: 4) {
            SearchChoiceRow(title: "\(fare.name) · \(Fmt.money(total))",
                            detail: fare.split.isEmpty ? fare.permitted : "\(fare.split.count) tickets. \(fare.permitted)",
                            selected: isSelected) { chosen = fare }
                .disabled(total == nil)
                .contentTransition(.numericText()).motion(total)
            if isSelected, let saving = saving(fare) {
                Text(saving).font(.sectionTitle).foregroundStyle(Color.white)
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(Color.panel, in: .rect(cornerRadius: Metric.buttonRadius))
                    .padding(.bottom, 8)
            }
            if !fare.split.isEmpty {
                Button("How the split works") { router.sheet = .splitBreakdown(fare) }
                    .font(.rowTitle).foregroundStyle(Color.accentInk).frame(minHeight: Metric.tap)
            }
            Hairline()
        }
        .padding(.bottom, 8)
        .motion(isSelected)
    }

    /// What is saved against the flexible or through fare.
    private func saving(_ fare: Fare) -> String? {
        let same = journey.fares.filter { $0.travelClass == fare.travelClass && $0.id != fare.id && $0.split.isEmpty }
        let reference = same.first { $0.name == (fare.split.isEmpty ? "Anytime Single" : "Advance Single") }
        guard let total = Pricing.party(fare, party), let reference, let full = Pricing.party(reference, party), full > total else { return nil }
        return "Saves \(Fmt.shortMoney(full - total)) on \(reference.name)"
    }
}

extension Fmt {
    /// Leaves out ".00" from a round number of pounds.
    static func shortMoney(_ pence: Int) -> String { pence % 100 == 0 ? String(money(pence).dropLast(3)) : money(pence) }
}

/// Goes back to an open review instead of stacking a second one.
enum SearchNav {
    static func review(_ router: Router) {
        if let i = router.currentPath.lastIndex(of: .review) {
            router.paths[router.tab] = Array(router.currentPath.prefix(i + 1))
        } else {
            router.push(.review)
        }
    }
}

extension Router {
    /// Drops the screens about one train and lands on the list of trains.
    func backToTrains() {
        paths[tab]?.removeAll {
            switch $0 {
            case .journeyDetails, .fares, .returnSelection, .seatMap, .review, .checkout: true
            default: false
            }
        }
        if !currentPath.contains(.results) { push(.results) }
    }
}
