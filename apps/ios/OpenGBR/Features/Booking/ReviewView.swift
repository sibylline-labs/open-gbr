import SwiftUI

struct ReviewView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var totalChanged = false

    var body: some View {
        Screen(title: "Review") {
            if let c = store.state.checkout {
                content(c)
            } else {
                Notice(title: "Nothing to review", message: "Choose a train and fare first.", action: "Back to Home") {
                    router.popToRoot(); router.open(.home)
                }
            }
        }
        .motion(store.state.checkout?.party)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let c = store.state.checkout, CheckoutBlockNotice.block(c, store) == nil, !typeSize.isAccessibilitySize {
                footer(c).padding(.horizontal, Metric.gutter).padding(.vertical, 8).frame(maxWidth: Metric.maxContent)
                    .frame(maxWidth: .infinity).background(Color.page).overlay(alignment: .top) { Hairline() }
            }
        }
        // Without seats, whose price the passenger has just agreed to on the seat map.
        .onChange(of: store.state.checkout?.farePence) { old, new in
            if let old, let new, old != new { totalChanged = true }
        }
    }

    /// Why Continue is off, beside the button.
    private func problem(_ c: Checkout) -> String? {
        if c.totalPence == nil { return "Choose another fare to continue." }
        if c.party.contains(where: store.hasExpiredRailcard) { return "Edit the expired Railcard to continue." }
        return c.party.contains { !$0.isChild } ? nil : "Children need an adult to travel with them."
    }

    private func footer(_ c: Checkout) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem = problem(c) { Text(problem).font(.support) }
            Button("Continue") { router.push(.checkout) }.buttonStyle(.primary).disabled(problem(c) != nil)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func content(_ c: Checkout) -> some View {
        OfflineNotice()

        CheckoutBlockNotice(checkout: c)
        CheckoutHeading(title: "Journey", action: "Change train or fare") { router.pop() }
        CheckoutJourneySummary(direction: c.inbound == nil ? nil : .outbound, journey: c.outbound)
        if let back = c.inbound { CheckoutJourneySummary(direction: .inbound, journey: back) }
        if c.tripType == .openReturn {
            Text("Open return. No return train is chosen.").font(.support)
        }
        Hairline()

        CheckoutHeading(title: "Travellers", action: "Edit") {
            store.state.draft.party = c.party
            router.sheet = .travellers
        }
        ForEach(c.party) { t in
            VStack(alignment: .leading, spacing: 4) {
                let who = "\(t.name), \(t.isChild ? "Child" : t.railcard?.rawValue ?? "No Railcard")"
                // With one traveller their price is the total, shown once below.
                if c.party.count == 1 {
                    Text(who).font(.rowTitle)
                } else {
                    ValueRow(label: who, value: Fmt.money(Checkout(outbound: c.outbound, inbound: c.inbound, tripType: c.tripType, party: [t],
                                                                   fare: c.fare, inboundFare: c.inboundFare).totalPence))
                }
                if store.hasExpiredRailcard(t) {
                    Notice(kind: .warning, title: "Railcard expired", message: "Edit this traveller’s Railcard before you continue.")
                }
            }
        }
        // Beside the change that caused it, because Continue no longer waits below the total.
        if totalChanged {
            Notice(title: "Total updated", message: "Your travellers changed. The total is now \(Fmt.money(c.totalPence)).")
        }
        Hairline()

        CheckoutHeading(title: "Seats", action: "Edit") { router.push(.seatMap) }
        if c.seatChoices.isEmpty {
            Text("No seats chosen").font(.rowTitle)
            Text("The train company will allocate your seats.").font(.support).foregroundStyle(Color.secondaryInk)
        } else {
            ValueRow(label: c.seatChoices.summary, value: Fmt.money(c.seatChoices.pence))
            if let scope = c.seatScope { Text(scope).font(.support).foregroundStyle(Color.secondaryInk) }
        }
        Hairline()

        SectionHeader(title: "Fare and conditions")
        if let back = c.inboundFare, c.inbound != nil, back.name != c.fare.name || back.travelClass != c.fare.travelClass {
            CheckoutFareTerms(direction: .outbound, fare: c.fare)
            CheckoutFareTerms(direction: .inbound, fare: back)
        } else {
            CheckoutFareTerms(fare: c.fare)
        }
        Hairline()

        if !c.seatChoices.isEmpty {
            ValueRow(label: "Tickets", value: Fmt.money(c.farePence))
            ValueRow(label: "Seats", value: Fmt.money(c.seatChoices.pence))
        }
        ValueRow(label: "Total", value: Fmt.money(c.totalPence), prominent: true)

        if c.totalPence == nil {
            Notice(kind: .problem, title: "Price unavailable", message: "Choose another fare to continue.", action: "Change train or fare") { router.pop() }
        }
        if CheckoutBlockNotice.block(c, store) == nil, typeSize.isAccessibilitySize { footer(c) }
    }
}

/// Shown on Review and Checkout when either train can no longer be booked.
struct CheckoutBlockNotice: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    var checkout: Checkout

    static func block(_ c: Checkout, _ store: AppStore) -> BookingError? {
        store.bookingBlock(c.outbound) ?? c.inbound.flatMap(store.bookingBlock)
    }

    var body: some View {
        if let block = store.bookingBlock(checkout.outbound) {
            Notice(kind: .problem, title: block.trainLabel, message: "You can’t book this train.",
                   action: "Choose another train") { router.backToTrains() }
        } else if let block = checkout.inbound.flatMap(store.bookingBlock) {
            Notice(kind: .problem, title: "Return: \(block.trainLabel.lowercased())", message: "You can’t book this return train.",
                   action: "Choose another train") { router.backToTrains() }
        }
    }
}

private struct CheckoutHeading: View {
    var title: String
    var action: String
    var onAction: () -> Void
    var body: some View {
        ViewThatFits(in: .horizontal) {
            SectionHeader(title: title, action: action, onAction: onAction)
            VStack(alignment: .leading) {
                SectionHeader(title: title)
                HeadingButton(title: action, alignment: .leading, action: onAction)
            }
        }
    }
}

struct CheckoutJourneySummary: View {
    var direction: Direction?
    var journey: Journey
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let direction { Text(direction.rawValue).font(.support).foregroundStyle(Color.secondaryInk) }
            Text(Fmt.longDate(journey.departure)).font(.support)
            Text("\(Fmt.time(journey.departure)) – \(Fmt.time(journey.arrival))").font(.timeText)
            if !Demo.calendar.isDate(journey.arrival, inSameDayAs: journey.departure) {
                Text("Arrives \(Fmt.weekday(journey.arrival))").font(.support)
            }
            Text("\(journey.from.name) to \(journey.to.name)").font(.rowTitle)
            Text("\(Fmt.duration(journey.minutes)) · \(journey.changesText)").font(.support).foregroundStyle(Color.secondaryInk)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

private struct CheckoutFareTerms: View {
    var direction: Direction?
    var fare: Fare
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text((direction.map { $0.rawValue + ": " } ?? "") + fare.travelClass.label(fare.name)).font(.rowTitle)
            ValueRow(label: "Trains", value: fare.permitted)
            ValueRow(label: "Route", value: fare.route)
            ValueRow(label: "Refunds", value: fare.refund)
            ValueRow(label: "Changes", value: fare.changeTerms)
        }
    }
}
