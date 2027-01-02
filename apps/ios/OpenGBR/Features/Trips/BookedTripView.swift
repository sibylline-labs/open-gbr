import SwiftUI

struct BookedTripView: View {
    var reference: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Your journey") {
            if let b = store.booking(reference), let j = b.journey(direction(b)) {
                content(b, direction(b), j)
            } else {
                Notice(title: "Journey not available", message: "This booking is no longer saved on this device.",
                       action: "Go to Trips") { router.open(.trips) }
            }
        }
        .motion(store.state.boardedServiceID).motion(store.booking(reference).map(direction))
    }

    /// Stays on the outward journey until it has really finished, late running included.
    private func direction(_ b: Booking) -> Direction {
        guard b.inbound != nil else { return .outbound }
        switch store.phase(b.outbound) {
        case .finished: return .inbound
        case .disrupted: return store.currentDirection(b)
        default: return .outbound
        }
    }

    @ViewBuilder private func content(_ b: Booking, _ d: Direction, _ j: Journey) -> some View {
        let moment = store.tripsMoment(j)
        let leg = store.currentLeg(j)
        let id = leg.service.id
        OfflineNotice()
        TripsHero(journey: j)
        Text("\(b.inbound == nil ? "" : "\(d.rawValue) journey\n")Coach \(b.coach) · \(b.party.count > 1 ? "Seats" : "Seat") \(b.seat)")
            .font(.support).monospacedDigit()
        if b.tripType == .openReturn, b.inbound == nil, store.hasEnded(b.outbound) {
            Text("Return open until \(Fmt.weekday(store.openReturnExpiry(b)))").font(.support)
        }

        // The ticket button keeps this position in every phase.
        VStack(spacing: 10) {
            if moment.isDisrupted || moment == .arrived {
                ticketButton(b, d).buttonStyle(.secondary)
            } else {
                ticketButton(b, d).buttonStyle(.primary)
            }
            if moment.isDisrupted {
                Button("Find alternatives") { router.push(.alternatives(serviceID: id)) }.buttonStyle(.primary)
            }
            if moment == .arrived {
                Button("Arrival summary") { router.push(.afterTravel(b.reference)) }.buttonStyle(.primary)
            }
            if moment != .cancelled, moment != .arrived, store.state.boardedServiceID != id,
               store.state.now >= (store.expected(leg.departure, id) ?? leg.departure).addingTimeInterval(-15 * 60) {
                Button("I’m on this train") { store.confirmBoarded(id) }.buttonStyle(.secondary)
            }
        }

        SectionHeader(title: "Journey")
        TripsTimeline(journey: j)

        VStack(alignment: .leading, spacing: 0) {
            if j.changes > 0 {
                let i = min(j.legs.firstIndex(of: leg) ?? 0, j.changes - 1)
                NavRow(icon: "arrow.triangle.swap", title: "Connection at \(j.legs[i].to.name)",
                       detail: moment == .atRisk ? nil : store.transferMinutes(j, after: i).map { "\($0) min to change" } ?? "Transfer time not known") { router.push(.connection(j)) }
                Hairline()
            }
            if d == .inbound, store.hasEnded(b.outbound) {
                NavRow(icon: "checkmark.circle", title: "Outbound journey summary") { router.push(.afterTravel(b.reference)) }
                Hairline()
            }
            if moment != .arrived {
                NavRow(icon: "bell", title: "Journey alerts") { router.push(.journeyAlerts(serviceID: id)) }
                Hairline()
            }
            if moment == .cancelled {
                NavRow(icon: "questionmark.circle", title: "Get booking help") { router.push(.supportSummary(b.reference)) }
                Hairline()
            }
            NavRow(icon: "doc.text", title: "Manage booking") { router.push(.manageBooking(b.reference)) }
            Hairline()
            ShareLink(item: "I’m travelling from \(j.from.name) to \(j.to.name). The \(Fmt.time(j.departure)) is due to arrive at \(Fmt.time(store.expected(j.arrival, j.legs[j.legs.count - 1].service.id) ?? j.arrival))\(moment == .cancelled ? ", but it is affected by a cancellation" : "").") {
                Label("Share journey", systemImage: "square.and.arrow.up").font(.rowTitle)
                    .foregroundStyle(Color.ink).frame(maxWidth: .infinity, minHeight: Metric.tap, alignment: .leading)
            }
        }
        if store.pastBookings.contains(where: { $0.reference == b.reference }) {
            TripsAgainActions(booking: b)
        }
    }

    private func ticketButton(_ b: Booking, _ d: Direction) -> some View {
        let ready = b.ticketState == .ready || b.ticketState == .expired
        return Button(ready ? "Show ticket" : "Sort out your ticket") {
            if ready, let t = b.tickets.first(where: { $0.direction == d }) { router.ticket = t }
            else { router.push(.ticketRecovery(b.reference)) }
        }
    }
}
