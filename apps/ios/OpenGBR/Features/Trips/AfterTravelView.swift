import SwiftUI

struct AfterTravelView: View {
    var reference: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "After travel") {
            if let b = store.booking(reference) { content(b) }
            else {
                Notice(title: "Journey not available", message: "This booking is no longer saved on this device.",
                       action: "Go to Trips") { router.open(.trips) }
            }
        }
    }

    @ViewBuilder private func content(_ b: Booking) -> some View {
        // Whatever has finished or been cancelled; before that, the outward journey.
        let done = b.directions.filter { d in
            b.journey(d).map { store.hasEnded($0) || $0.legs.contains { store.live($0.service.id).cancelled } } ?? false
        }
        ForEach(done.isEmpty ? [.outbound] : done, id: \.self) { d in
            if let j = b.journey(d) { outcome(j) }
        }

        if let back = b.inbound {
            if !store.hasEnded(back) {
                Button("View your return") { router.push(.bookedTrip(b.reference)) }.buttonStyle(.primary)
            }
        } else if b.tripType == .openReturn, store.state.now < store.openReturnExpiry(b) {
            // Already paid for, so show departures rather than selling another ticket.
            Text("Return open until \(Fmt.weekday(store.openReturnExpiry(b)))").font(.rowTitle)
            Button("See return departures") { router.open(.live, .board(b.outbound.to)) }.buttonStyle(.primary)
        } else {
            Button("Plan return") {
                store.prefill(from: b.outbound.to, to: b.outbound.from, party: b.party)
                store.state.draft.tripType = .single
                store.recordSearch()
                router.open(.home, .results)
            }
            .buttonStyle(.primary)
        }

        TripsAgainActions(booking: b)

        VStack(spacing: 0) {
            NavRow(icon: "doc.text", title: "Receipt") { router.push(.receipt(b.reference)) }
            Hairline()
        }
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Help")
            NavRow(title: "Cancellations") { router.push(.manageBooking(b.reference)) }
            Hairline()
            NavRow(title: "Refunds") { router.push(.help) }
            Hairline()
            NavRow(title: "Delay claims") { router.push(.supportSummary(b.reference)) }
            Hairline()
        }
    }

    private func outcome(_ j: Journey) -> some View {
        let last = j.legs[j.legs.count - 1]
        let cancelled = j.legs.contains { store.live($0.service.id).cancelled }
        let expected = store.expected(j.arrival, last.service.id)
        let done = store.state.now >= (expected ?? j.arrival)
        return VStack(alignment: .leading, spacing: 6) {
            Text("\(Fmt.weekday(j.departure)) · \(j.tripsRoute)").font(.rowTitle).foregroundStyle(Color.secondaryInk)
            Text(cancelled ? "Cancelled" : "\(expected == nil ? "Scheduled" : done ? "Arrived" : "Due") \(Fmt.time(expected ?? j.arrival))").font(.platformText)
            if cancelled {
                Text("Your train did not run as booked.")
            } else if expected == nil {
                Text("Scheduled time. No live record is available.")
            } else if expected != j.arrival {
                Text("Originally \(Fmt.time(j.arrival)).")
            }
        }
        .contentTransition(.numericText()).motion([cancelled, done]).motion(expected)
        .accessibilityElement(children: .combine)
    }
}
