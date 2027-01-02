import SwiftUI

/// W05. The only change offered is a seat move; it never touches times or money.
struct ManageBookingView: View {
    var reference: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var confirming = false
    @State private var changed = false

    var body: some View {
        Screen(title: "Manage booking") {
            if let b = store.booking(reference) {
                content(b)
            } else {
                Notice(kind: .problem, title: "Booking not found", message: "It may have been cleared.",
                       action: "View tickets") { router.open(.tickets) }
            }
        }
    }

    @ViewBuilder private func content(_ b: Booking) -> some View {
        let upcoming = store.upcomingBookings.contains { $0.id == b.id }
        if b.ticketState == .ready, upcoming, let t = b.tickets.first(where: { $0.direction == store.currentDirection(b) }) {
            Button("Show ticket") { router.ticket = t }.buttonStyle(.primary)
        } else if b.ticketState != .ready {
            Button("Check ticket status") { router.push(.ticketRecovery(b.reference)) }.buttonStyle(.primary)
        }
        ValueRow(label: "Booking reference", value: b.reference)
        if b.ticketState != .ready { ValueRow(label: "Ticket status", value: b.ticketState.rawValue) }
        ValueRow(label: "Total", value: Fmt.money(b.totalPence))
        ForEach(b.directions, id: \.self) { d in
            if let j = b.journey(d) {
                let fare = b.fare(d)
                Hairline()
                VStack(alignment: .leading, spacing: 4) {
                    if b.directions.count > 1 { Text("\(d.rawValue) journey").font(.support).foregroundStyle(Color.secondaryInk) }
                    Text("\(j.from.name) to \(j.to.name)").font(.rowTitle)
                    Text(Fmt.longDate(j.departure)).font(.support)
                    Text("\(Fmt.time(j.departure)) to \(Fmt.time(j.arrival))").font(.support)
                }
                ValueRow(label: "Fare", value: (fare?.travelClass ?? b.travelClass).label(b.fareName(d)))
                ValueRow(label: "Refunds", value: fare?.refund ?? "Terms unknown")
                ValueRow(label: "Changes", value: fare?.changeTerms ?? "Terms unknown")
            }
        }
        Hairline()
        SectionHeader(title: "Travelling")
        ForEach(Array(b.party.enumerated()), id: \.element.id) { i, t in
            ValueRow(label: "\(t.name) · \(t.isChild ? "Child" : t.railcard?.rawValue ?? "Adult")",
                     value: "Coach \(b.coach), seat \(b.ticketsSeat(i))")
        }
        if upcoming, b.ticketState == .ready { seatChange(b) }
        VStack(spacing: 0) {
            Hairline()
            NavRow(icon: "doc.text", title: "Receipt") { router.push(.receipt(b.reference)) }
            Hairline()
            NavRow(icon: "questionmark.circle", title: "Help, refunds and claims") { router.push(.help) }
            Hairline()
            NavRow(icon: "person.wave.2", title: "Support summary") { router.push(.supportSummary(b.reference)) }
            Hairline()
        }
    }

    @ViewBuilder private func seatChange(_ b: Booking) -> some View {
        if let new = Self.movedSeats(b.seat) {
            let many = b.party.count > 1
            Button(many ? "Change seats" : "Change seat") { changed = false; confirming = true }
                .buttonStyle(.secondary)
                .alert(many ? "Change your seats?" : "Change your seat?", isPresented: $confirming) {
                    Button(many ? "Change seats" : "Change seat") {
                        store.updateBooking(b.reference) { $0.seat = new }
                        changed = true
                    }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("Coach \(b.coach), \(many ? "seats" : "seat") \(new).")
                }
            if changed { Text(many ? "Your seats have changed." : "Your seat has changed.").font(.support) }
        }
    }

    /// Shifts the whole party past its highest seat: each traveller gets their own seat, none of them one already held.
    static func movedSeats(_ seats: String) -> String? {
        let parts = seats.components(separatedBy: ", "), n = parts.compactMap { Int($0) }
        guard n.count == parts.count, let low = n.min(), let high = n.max() else { return nil }
        return n.map { String($0 + high - low + 1) }.joined(separator: ", ")
    }
}
