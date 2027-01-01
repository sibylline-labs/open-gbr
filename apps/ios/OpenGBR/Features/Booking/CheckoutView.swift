import SwiftUI

struct CheckoutView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Checkout") {
            if let c = store.state.checkout {
                OfflineNotice()
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(c.outbound.from.name) to \(c.outbound.to.name)").font(.rowTitle)
                    Text("\(Fmt.weekday(c.outbound.departure)), \(SearchInfo.times(c.outbound))").font(.support)
                    if let back = c.inbound {
                        Text("Return \(Fmt.weekday(back.departure)), \(SearchInfo.times(back))").font(.support)
                    }
                }
                if let back = c.inboundFare, c.inbound != nil {
                    ValueRow(label: "Outbound, \(c.fare.name)", value: Fmt.money(Pricing.party(c.fare, c.party)))
                    ValueRow(label: "Return, \(back.name)", value: Fmt.money(Pricing.party(back, c.party)))
                } else {
                    ValueRow(label: c.tripType == .openReturn ? "\(c.fare.name), open return" : c.fare.name, value: Fmt.money(c.farePence))
                }
                if !c.seatChoices.isEmpty {
                    ValueRow(label: c.seatChoices.summary, value: Fmt.money(c.seatChoices.pence))
                }
                ValueRow(label: "Total", value: Fmt.money(c.totalPence), prominent: true)
                Text("Check your journey before you pay. Your booking will be in Tickets.").font(.support)
                if store.state.orderPending {
                    Notice(kind: .warning, title: "Order not confirmed", message: "Check its status before doing anything else.")
                    Button("Check order status") { router.sheet = .checkoutRecovery }.buttonStyle(.primary)
                } else if CheckoutBlockNotice.block(c, store) != nil {
                    CheckoutBlockNotice(checkout: c)
                } else {
                    Button("Pay \(Fmt.money(c.totalPence))", action: book).buttonStyle(.primary).disabled(c.totalPence == nil)
                }
            } else {
                // No order left: either it was already booked or there never was one.
                Notice(title: "Nothing left to book", message: "Your bookings are in Tickets.", action: "Go to Tickets") {
                    router.popToRoot(); router.open(.tickets)
                }
            }
        }
    }

    /// Safe to tap twice: a booking clears the checkout, so `simulateBooking` then returns that same booking.
    private func book() {
        if CheckoutIssue.find(store) != nil { router.sheet = .checkoutRecovery; return }
        // A dropped connection leaves the outcome unknown: no retry until the status is checked.
        if store.state.offline { store.state.orderPending = true; router.sheet = .checkoutRecovery; return }
        switch store.simulateBooking() {
        case .success(let b): router.showCheckoutConfirmation(b.reference)
        case .failure: router.sheet = .checkoutRecovery
        }
    }
}

extension Router {
    /// Replaces the whole stack so Back cannot return to checkout.
    func showCheckoutConfirmation(_ reference: String) {
        sheet = nil
        paths[tab] = [.confirmation(reference)]
    }
}
