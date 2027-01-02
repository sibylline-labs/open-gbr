import SwiftUI

/// W02 and W03. Presented full screen. Works offline: everything comes from the saved booking.
struct TicketViewer: View {
    var ticket: TicketRef
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    /// Local, so clock or live changes never move the ticket being shown.
    @State private var selection: TicketRef?
    /// Presented from here: RootView cannot show a sheet while this cover is up.
    @State private var showWallet = false

    private var current: TicketRef { selection ?? ticket }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text("Ticket").font(.sectionTitle).accessibilityAddTraits(.isHeader)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button { router.ticket = nil } label: {
                    Image(systemName: "xmark").font(.system(size: 20, weight: .semibold))
                        .frame(width: Metric.tap, height: Metric.tap).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityLabel("Close ticket")
            }
            .padding(.horizontal, Metric.gutter).padding(.vertical, 8)
            Hairline()
            if let b = store.booking(ticket.booking), b.ticketState == .ready || b.ticketState == .expired, let index = b.tickets.firstIndex(of: current) {
                TabView(selection: Binding(get: { current }, set: { selection = $0 })) {
                    ForEach(b.tickets) { t in
                        ScrollView { page(b, t).padding(Metric.gutter).frame(maxWidth: Metric.maxContent).frame(maxWidth: .infinity) }
                            .tag(t)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: .never))
                if b.tickets.count > 1 { pager(b.tickets, index) }
            } else {
                ScrollView {
                    Notice(kind: .warning, title: "This ticket is not available to show",
                           message: "Check its status.", action: "See what to do") {
                        router.open(.tickets, .ticketRecovery(ticket.booking))
                    }
                    .padding(Metric.gutter)
                }
            }
        }
        .background(Color.page)
        .foregroundStyle(Color.ink)
        .sheet(isPresented: $showWallet) { WalletHandoffSheet(reference: ticket.booking).environment(store).environment(router) }
    }

    private func pager(_ tickets: [TicketRef], _ i: Int) -> some View {
        let previous = Button("Previous ticket") { move(to: tickets[i - 1]) }.buttonStyle(.secondary).disabled(i == 0)
        let next = Button("Next ticket") { move(to: tickets[i + 1]) }.buttonStyle(.secondary).disabled(i == tickets.count - 1)
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { previous; next }
            VStack(spacing: 8) { previous; next }
        }
        .padding(.horizontal, Metric.gutter).padding(.vertical, 8)
    }

    private func move(to t: TicketRef) {
        withAnimation(systemReduceMotion || store.state.prefs.reduceMotion ? nil : .easeOut(duration: 0.2)) { selection = t }
    }

    @ViewBuilder private func page(_ b: Booking, _ t: TicketRef) -> some View {
        if let j = b.journey(t.direction), let p = b.party.firstIndex(where: { $0.id == t.traveller }) {
            let traveller = b.party[p]
            let fare = b.fare(t.direction)
            let expired = store.ticketsExpired(b, t.direction)
            VStack(alignment: .leading, spacing: 16) {
                OfflineNotice()
                if b.tickets.count > 1 {
                    Text([b.party.count > 1 ? "Passenger \(p + 1) of \(b.party.count)" : nil,
                          b.directions.count > 1 ? "\(t.direction.rawValue) journey" : nil].compactMap { $0 }.joined(separator: " · "))
                        .font(.rowTitle)
                }
                TicketCard(booking: b, traveller: traveller, direction: t.direction, expired: expired)
                if !expired, let card = traveller.railcard {
                    Notice(title: "Railcard reminder", message: "Carry the \(card.rawValue) for \(traveller.name).")
                }
                Hairline()
                ValueRow(label: "Ticket", value: (fare?.travelClass ?? b.travelClass).label(b.fareName(t.direction)))
                if let fare { ValueRow(label: "Trains", value: fare.permitted) }
                if b.tripType == .openReturn {
                    Text("Open return: no return train is selected.").font(.support)
                    ValueRow(label: "Return before", value: Fmt.weekday(store.openReturnExpiry(b)))
                }
                ForEach(j.legs) { leg in
                    Hairline()
                    VStack(alignment: .leading, spacing: 6) {
                        // A direct train is already stated in the panel above.
                        if j.legs.count > 1 {
                            Text("\(Fmt.time(leg.departure)) \(leg.from.name)").font(.rowTitle)
                            Text("\(Fmt.time(leg.arrival)) \(leg.to.name)").font(.rowTitle)
                        }
                        Text(leg.service.operatorName).font(.support).foregroundStyle(Color.secondaryInk)
                        if !expired, let p = platform(leg) { ValueRow(label: "Platform", value: p) }
                        let state = store.serviceState(leg.service.id)
                        if !expired, state != .onTime { StatusLabel(state: state) }
                        if !expired, case .late = state, let e = store.expected(leg.departure, leg.service.id) {
                            Text("Expected to leave at \(Fmt.time(e))").font(.rowTitle).monospacedDigit()
                        }
                    }
                }
                if let split = fare?.split, !split.isEmpty {
                    Hairline()
                    Text("Split tickets").font(.rowTitle)
                    ForEach(split) { s in
                        Text("\(s.from.name) to \(s.to.name)\(boundary(s))").font(.support)
                    }
                }
                Hairline()
                wallet(b, t.direction)
            }
        }
    }

    private func platform(_ leg: Leg) -> String? {
        let l = store.live(leg.service.id)
        guard leg.from == leg.service.origin, let p = l.platform else { return nil }
        let changed = l.previousPlatform.flatMap { $0 == p ? nil : ", changed from \($0)" } ?? ""
        return p + changed + (l.platformConfirmed ? "" : ", not confirmed")
    }

    private func boundary(_ s: SplitSegment) -> String {
        switch s.boundary {
        case .stayOnTrain: ". Stay on the train at \(s.to.name)."
        case .changeSeat: ". Change seat at \(s.to.name)."
        case .changeTrain: ". Change train at \(s.to.name)."
        case nil: ""
        }
    }

    @ViewBuilder private func wallet(_ b: Booking, _ direction: Direction) -> some View {
        if TicketsSpecimen.url != nil, direction == .outbound, store.matchesSpecimen(b) {
            if store.specimenExpired() {
                Text("Apple Wallet pass expired").font(.sectionTitle)
                Button("File help") { showWallet = true }.buttonStyle(.secondary)
            } else {
                Button("Add to Apple Wallet") { showWallet = true }.buttonStyle(.primary)
            }
        }
    }
}
