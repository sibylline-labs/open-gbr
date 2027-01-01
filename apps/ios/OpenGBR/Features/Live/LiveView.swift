import SwiftUI

/// L00. Tab root, so it draws its own header.
struct LiveView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                header
                FeedLabel()
                OfflineNotice()
                searchRow
                yourTrain
                stations("Pinned stations", store.state.pinnedStations)
                stations("Recently viewed", store.state.recentBoards.filter { !store.state.pinnedStations.contains($0) })
                nearby
            }
            .padding(.horizontal, Metric.gutter).padding(.vertical, 12)
            .frame(maxWidth: Metric.maxContent, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Color.page)
        .foregroundStyle(Color.ink)
        .toolbar(.hidden, for: .navigationBar)
    }

    private var header: some View {
        HStack(spacing: 4) {
            Text("Live").font(.screenTitle).accessibilityAddTraits(.isHeader)
            Spacer()
            TabActions()
        }
    }

    private var searchRow: some View {
        Button { router.push(.findStation) } label: {
            HStack(spacing: 10) {
                Image(systemName: "magnifyingglass").accessibilityHidden(true)
                Text("Station name or code")
                Spacer(minLength: 0)
            }
            .font(.bodyText).foregroundStyle(Color.secondaryInk).multilineTextAlignment(.leading)
            .padding(.horizontal, 12).frame(minHeight: Metric.tap)
            .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.outline))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Find a station")
    }

    @ViewBuilder private var yourTrain: some View {
        if let b = store.currentBooking, let journey = b.journey(store.currentDirection(b)) {
            let leg = store.currentLeg(journey)
            let today = Demo.calendar.isDate(leg.departure, inSameDayAs: store.state.now)
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Your train")
                TrainRow(service: leg.service, time: leg.departure, title: leg.to.name, station: leg.from,
                         note: today ? nil : Fmt.weekday(leg.departure)) {
                    router.push(.serviceDetail(serviceID: leg.service.id, at: leg.from))
                }
                Hairline()
            }
        }
    }

    private var nearby: some View {
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Nearby stations")
            ForEach(Demo.nearby, id: \.station) { n in
                HStack(spacing: 8) {
                    NavRow(title: n.station.name,
                           detail: [String(format: "%.1f miles", n.miles), nextDeparture(n.station)].compactMap { $0 }.joined(separator: " · ")) {
                        router.push(.board(n.station))
                    }
                    PinButton(station: n.station, label: n.station.name).foregroundStyle(Color.accentInk)
                }
                Hairline()
            }
        }
    }

    /// Same cut-off as the station board, so the row never names a train the board has dropped.
    private func nextDeparture(_ station: Station) -> String? {
        let now = store.state.offline ? store.state.lastRefreshed : store.state.now
        let next = Demo.services.compactMap { s -> (Date, Station)? in
            guard let planned = s.stop(station.code)?.departure, !store.live(s.id).cancelled else { return nil }
            let t = store.expected(planned, s.id) ?? planned
            return t >= now ? (t, s.destination) : nil
        }.min { $0.0 < $1.0 }
        return next.map { "Next \(Fmt.time($0.0)) to \($0.1.name)" }
    }

    @ViewBuilder private func stations(_ title: String, _ list: [Station]) -> some View {
        if !list.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: title)
                ForEach(list) { s in
                    NavRow(title: s.name) { router.push(.board(s)) }
                    Hairline()
                }
            }
        }
    }
}
