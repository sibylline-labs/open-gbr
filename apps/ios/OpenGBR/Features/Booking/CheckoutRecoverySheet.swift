import SwiftUI

/// What stops the held order from being booked as shown.
enum CheckoutIssue: Equatable {
    case blocked(BookingError), unavailable, priceChanged(Checkout)

    static func find(_ store: AppStore) -> CheckoutIssue? {
        guard let c = store.state.checkout else { return nil }
        if let block = CheckoutBlockNotice.block(c, store) { return .blocked(block) }
        func current(_ j: Journey, _ f: Fare) -> Fare? {
            // Trains on other days are not in the current timetable, so the held one is used.
            let latest = Demo.journeys.first { $0.id == j.id } ?? j
            return latest.soldOut ? nil : latest.fares.first { $0.id == f.id }
        }
        var revised = c
        guard let out = current(c.outbound, c.fare) else { return .unavailable }
        revised.fare = out
        if let back = c.inbound, let held = c.inboundFare {
            guard let f = current(back, held) else { return .unavailable }
            revised.inboundFare = f
        }
        guard c.totalPence != nil, revised.totalPence != nil else { return .unavailable }
        return revised.totalPence == c.totalPence ? nil : .priceChanged(revised)
    }
}

struct CheckoutRecoverySheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var checked = false
    @State private var shakes = 0

    var body: some View {
        SheetScreen(title: "Booking help") {
            ZStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 20) {
                    if let c = store.state.checkout {
                        if store.state.orderPending {
                            Notice(kind: .warning, title: "We couldn’t confirm your order",
                                   message: "Do not book again until you have checked. Your choices are saved.")
                                .shake(shakes)
                            if checked && store.state.offline {
                                Text("Still offline. Reconnect, then check again.").font(.rowTitle)
                            }
                            Button("Check order status") {
                                if store.state.offline { checked = true; shakes += 1 } else { store.state.orderPending = false; checked = true }
                            }
                            .buttonStyle(.primary)
                        } else {
                            switch CheckoutIssue.find(store) {
                            case .blocked(let block):
                                Notice(kind: .problem, title: blockTitle(block), message: "No booking was made. Your travellers are saved.")
                                    .shake(shakes)
                                Button("Choose another train") { router.backToTrains(); dismiss() }.buttonStyle(.primary)
                            case .unavailable:
                                Notice(kind: .problem, title: "That fare is no longer available",
                                       message: "No booking was made. Your travellers are saved.")
                                    .shake(shakes)
                                Button("Choose again", action: reselect).buttonStyle(.primary)
                            case .priceChanged(let revised):
                                Notice(kind: .warning, title: "The price has changed", message: "No booking was made.")
                                ValueRow(label: "Previous total", value: Fmt.money(c.totalPence))
                                ValueRow(label: "New total", value: Fmt.money(revised.totalPence))
                                Button("Accept \(Fmt.money(revised.totalPence))") { store.state.checkout = revised; dismiss() }.buttonStyle(.primary)
                                Button("Choose another fare", action: reselect).buttonStyle(.secondary)
                            case nil:
                                Notice(title: "No booking was made", message: "Your choices are saved.")
                                Button("Back to checkout") { dismiss() }.buttonStyle(.primary)
                            }
                        }
                    } else if let b = store.lastConfirmed {
                        Notice(title: "Your booking is made", message: "Reference \(b.reference). There is no need to book again.")
                        Button("View booking") { store.state.orderPending = false; router.showCheckoutConfirmation(b.reference) }.buttonStyle(.primary)
                    } else {
                        Notice(title: "There is no order to check", message: "Your bookings are in Tickets.")
                        Button("Go to Tickets") { store.state.orderPending = false; router.popToRoot(); router.open(.tickets) }.buttonStyle(.primary)
                    }
                }
                .id(store.state.orderPending)
            }
            .motion(store.state.orderPending).motion(checked)
            // Failures shake once, after the sheet has arrived; success gets the drawn tick instead.
            .task {
                try? await Task.sleep(for: .milliseconds(350))
                if !Task.isCancelled { shakes += 1 }
            }
        }
    }

    private func blockTitle(_ block: BookingError) -> String {
        switch block {
        case .cancelled: "This train was cancelled"
        case .departed: "This train has left"
        default: "This train is sold out"
        }
    }

    private func reselect() {
        router.paths[router.tab]?.removeAll { $0 == .review || $0 == .checkout }
        if router.currentPath.isEmpty { router.push(.results) }
        dismiss()
    }
}
