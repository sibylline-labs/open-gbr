import SwiftUI

struct AcceptanceView: View {
    var original: String
    var alternative: Journey
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Ticket check") {
            let o = store.tripsOriginal(original)
            let v = verdict(o?.booking, o?.journey)
            let block = store.bookingBlock(alternative)
            VStack(alignment: .leading, spacing: 8) {
                Text(block.map(unavailable) ?? v.title).font(.screenTitle).accessibilityAddTraits(.isHeader)
                if block == nil { Text(v.detail).font(.bodyText) }
            }
            .contentTransition(.opacity).motion(v.title)
            VStack(alignment: .leading, spacing: 4) {
                Text(alternative.tripsRoute).font(.rowTitle)
                Text("\(Fmt.day(alternative.departure, now: store.state.now)) · \(alternative.tripsTimes)")
                    .font(.support).monospacedDigit()
                if alternative.changes > 0 { Text(alternative.changesText).font(.support) }
            }
            VStack(spacing: 10) {
                if block == nil {
                    Button("Track this train") {
                        alternative.legs.forEach(store.track)
                        router.open(.trips, .trackedTrip(serviceID: alternative.legs[0].service.id))
                    }
                    .buttonStyle(.primary)
                    Text("Tracking does not buy or change a ticket.").font(.support)
                }
                Button("Keep my original journey") {
                    router.open(.trips, o?.booking.map { .bookedTrip($0.reference) } ?? .trackedTrip(serviceID: original))
                }
                .buttonStyle(.secondary)
            }
        }
    }

    private func unavailable(_ e: BookingError) -> String {
        switch e {
        case .soldOut: "This train is sold out"
        case .cancelled: "This train has been cancelled"
        default: "This train has left"
        }
    }

    /// Says a ticket covers another train only where the fare's own terms do.
    private func verdict(_ booking: Booking?, _ journey: Journey?) -> (title: String, detail: String) {
        guard let booking, let journey, ![.refunded, .replaced, .expired].contains(booking.ticketState) else {
            return ("No ticket for this train", "We have no usable ticket for this train. Check you have a valid one before you travel.")
        }
        // Outward and return can be on different fares.
        let direction: Direction = booking.inbound == journey ? .inbound : .outbound
        let fareName = booking.fareName(direction)
        let permitted = booking.fare(direction)?.permitted
        if permitted == "Any train on the day", Demo.calendar.isDate(alternative.departure, inSameDayAs: journey.departure) {
            return ("Covered by your ticket", "Your \(fareName) allows any train on the day.")
        }
        let disrupted = store.tripsMoment(journey).isDisrupted
        if permitted == "Only the train you choose", !disrupted {
            return ("New fare needed", "Your \(fareName) is for the \(Fmt.time(journey.departure)) only.")
        }
        return ("Needs confirmation", "Check with station or train staff before you board. We can’t confirm that your ticket is accepted on this train.")
    }
}
