import SwiftUI

struct TripsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                header
                OfflineNotice()
                if store.upcomingBookings.isEmpty && store.activeTracked.isEmpty { empty }
                if !store.upcomingBookings.isEmpty { upcoming }
                if !store.activeTracked.isEmpty { tracked }
                SavedTripsSection()
                if !store.pastBookings.isEmpty { past }
            }
            .padding(.horizontal, Metric.gutter).padding(.vertical, 16)
            .frame(maxWidth: Metric.maxContent, alignment: .leading)
            .frame(maxWidth: .infinity)
            .motion(store.activeTracked.map(\.id)).motion(store.upcomingBookings.map(\.reference))
        }
        .background(Color.page)
        .foregroundStyle(Color.ink)
        .toolbar(.hidden, for: .navigationBar)
    }

    private var header: some View {
        HStack {
            Text("Trips").font(.screenTitle).accessibilityAddTraits(.isHeader)
            Spacer()
            TabActions()
        }
    }

    private var empty: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("No trips coming up").font(.sectionTitle)
            Text("Book a journey, or follow a train without buying a ticket.").font(.bodyText)
            Button("Find trains") { router.open(.home) }.buttonStyle(.primary)
            Button("Track a train") { router.open(.live) }.buttonStyle(.secondary)
        }
    }

    private var upcoming: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Upcoming")
            ForEach(store.upcomingBookings) { b in
                row(.bookedTrip(b.reference)) { bookingSummary(b) }
            }
        }
    }

    @ViewBuilder private func bookingSummary(_ b: Booking) -> some View {
        Text(b.outbound.tripsRoute).font(.rowTitle)
        if b.tripType == .openReturn, b.inbound == nil, store.hasEnded(b.outbound) {
            Text("Return open until \(Fmt.weekday(store.openReturnExpiry(b)))").font(.support)
        } else {
            ForEach(b.directions.filter { !store.hasEnded(b.journey($0)!) }, id: \.self) { d in
                if let j = b.journey(d) {
                    VStack(alignment: .leading, spacing: 2) {
                        if b.inbound != nil { Text(d.rawValue).foregroundStyle(Color.secondaryInk) }
                        Text("\(Fmt.day(j.departure, now: store.state.now)) · \(j.tripsTimes)").monospacedDigit()
                        if j.changes > 0 { Text(j.changesText) }
                    }
                    .font(.support)
                    exception(j.legs.first { store.live($0.service.id).cancelled } ?? store.currentLeg(j))
                }
            }
        }
        if b.ticketState != .ready {
            Text("Ticket: \(b.ticketState.rawValue.lowercased())").font(.support).foregroundStyle(Color.secondaryInk)
        }
    }

    /// Lists show a status only when something is wrong.
    @ViewBuilder private func exception(_ leg: Leg) -> some View {
        let state = store.serviceState(leg.service.id)
        if state != .onTime { StatusLabel(state: state) }
    }

    private var tracked: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Tracked")
            ForEach(store.activeTracked) { leg in
                row(.trackedTrip(serviceID: leg.service.id)) {
                    Text("\(leg.from.name) to \(leg.to.name)").font(.rowTitle)
                    Text("\(Fmt.day(leg.departure, now: store.state.now)) · \(store.tripsTime(leg.departure, leg.service.id))")
                        .font(.support).monospacedDigit()
                    exception(leg)
                    Text("No ticket").font(.support).foregroundStyle(Color.secondaryInk)
                }
            }
        }
    }

    private var past: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Past trips", action: "See all") { router.push(.history) }
            ForEach(store.tripsHistory.prefix(3)) { TripsHistoryRow(booking: $0) }
        }
    }

    private func row<C: View>(_ route: Route, @ViewBuilder _ content: () -> C) -> some View {
        VStack(spacing: 0) {
            Button { router.push(route) } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4, content: content)
                    Spacer(minLength: 8)
                    Chevron()
                }
                .multilineTextAlignment(.leading).frame(minHeight: Metric.tap).padding(.vertical, 12).contentShape(.rect)
            }
            .buttonStyle(.plain)
            Hairline()
        }
    }
}
