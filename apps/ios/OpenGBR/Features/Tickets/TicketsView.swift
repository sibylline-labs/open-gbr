import SwiftUI

extension Booking {
    /// "11, 12, 14" holds one seat per traveller, in party order.
    func ticketsSeat(_ i: Int) -> String {
        let p = seat.components(separatedBy: ", ")
        return p.count == party.count ? p[i] : seat
    }
}

extension AppStore {
    /// An open return outlives its outward train, so that ticket stays current until the booking is over.
    func ticketsExpired(_ b: Booking, _ d: Direction) -> Bool {
        if !upcomingBookings.contains(where: { $0.id == b.id }) { return true }
        return b.tripType != .openReturn && b.journey(d).map(hasEnded) == true
    }
}

private struct TicketsEntry: Identifiable {
    var booking: Booking
    var direction: Direction
    var journey: Journey
    var expired: Bool
    var id: String { booking.reference + direction.rawValue }
}

/// W01. Tab root.
struct TicketsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    private var entries: [TicketsEntry] {
        store.state.bookings.flatMap { b in
            b.directions.compactMap { d in
                b.journey(d).map { TicketsEntry(booking: b, direction: d, journey: $0, expired: store.ticketsExpired(b, d)) }
            }
        }
        .sorted { $0.journey.departure < $1.journey.departure }
    }

    var body: some View {
        let all = entries
        let current = all.filter { !$0.expired }
        let today = current.filter { Demo.calendar.isDate($0.journey.departure, inSameDayAs: store.state.now) }
        let upcoming = current.filter { e in !today.contains { $0.id == e.id } }
        let previous = Array(all.filter(\.expired).reversed())
        // One Manage row per booking, under its next journey.
        let manage = Set(store.upcomingBookings.compactMap { b in current.first { $0.booking.id == b.id }?.id })
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                header
                OfflineNotice()
                if let b = store.currentBooking, b.ticketState == .ready,
                   let t = b.tickets.first(where: { $0.direction == store.currentDirection(b) }) {
                    Button("Show ticket") { router.ticket = t }.buttonStyle(.primary)
                }
                if current.isEmpty {
                    Notice(title: "No current tickets", message: "Your next ticket will appear here.", action: "Find a train") { router.open(.home) }
                }
                section("Today", today, manage)
                section("Upcoming", upcoming, manage)
                if !previous.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        SectionHeader(title: "Previous tickets").padding(.bottom, 8)
                        ForEach(previous) { e in
                            previousRow(e)
                            Hairline()
                        }
                    }
                }
                VStack(spacing: 0) {
                    Hairline()
                    NavRow(icon: "magnifyingglass", title: "Missing a ticket?") { router.push(.ticketRecovery(nil)) }
                    Hairline()
                }
            }
            .padding(.horizontal, Metric.gutter).padding(.vertical, 16)
            .frame(maxWidth: Metric.maxContent, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Color.page)
        .foregroundStyle(Color.ink)
        .toolbar(.hidden, for: .navigationBar)
    }

    private var header: some View {
        HStack(spacing: 4) {
            Text("Tickets").font(.screenTitle).accessibilityAddTraits(.isHeader)
            Spacer()
            TabActions()
        }
    }

    @ViewBuilder private func section(_ title: String, _ items: [TicketsEntry], _ manage: Set<String>) -> some View {
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: title)
                ForEach(items) { e in group(e, manage: manage.contains(e.id)) }
            }
        }
    }

    private func previousRow(_ e: TicketsEntry) -> some View {
        let b = e.booking, j = e.journey
        let shows = b.ticketState == .ready || b.ticketState == .expired
        let title = "\(j.from.name) to \(j.to.name)"
        let when = "\(e.direction == .inbound ? "Return · " : "")\(Fmt.day(j.departure, now: store.state.now)) at \(Fmt.time(j.departure))"
        return NavRow(title: title, detail: "\(when)\n\(b.fareName(e.direction))\n\(shows ? TicketState.expired.rawValue : b.ticketState.rawValue)") {
            if shows { router.ticket = b.tickets.first { $0.direction == e.direction } } else { router.push(.ticketRecovery(b.reference)) }
        }
    }

    private func group(_ e: TicketsEntry, manage: Bool) -> some View {
        let b = e.booking, j = e.journey
        return VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 3) {
                Text("\(j.from.name) to \(j.to.name)").font(.rowTitle)
                Text("\(e.direction == .inbound ? "Return · " : "")\(Fmt.day(j.departure, now: store.state.now)) at \(Fmt.time(j.departure))")
                    .font(.support).foregroundStyle(Color.secondaryInk)
                if b.tripType == .openReturn {
                    Text("Open return · travel back by \(Fmt.weekday(store.openReturnExpiry(b)))").font(.support)
                }
            }
            .padding(.vertical, 8).accessibilityElement(children: .combine)
            ForEach(b.tickets.filter { $0.direction == e.direction }) { t in
                let s = status(b.ticketState)
                NavRow(icon: s.icon, title: b.party.first { $0.id == t.traveller }?.name ?? "Passenger", detail: s.text) {
                    if b.ticketState == .ready { router.ticket = t } else { router.push(.ticketRecovery(b.reference)) }
                }
                Hairline()
            }
            if manage {
                NavRow(icon: "slider.horizontal.3", title: "Manage booking") { router.push(.manageBooking(b.reference)) }
                Hairline()
            }
        }
    }

    private func status(_ s: TicketState) -> (icon: String, text: String?) {
        switch s {
        case .ready: ("checkmark.circle", nil)
        case .pending: ("clock", "Not issued yet")
        case .failedDownload: ("exclamationmark.triangle", s.rawValue)
        case .collection: ("building.columns", s.rawValue)
        case .expired, .replaced, .refunded: ("xmark.octagon", s.rawValue)
        }
    }
}
