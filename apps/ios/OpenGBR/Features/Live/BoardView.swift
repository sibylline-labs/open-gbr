import SwiftUI

/// Platform in words, or nil when there is nothing to say. Only the starting station has one.
func livePlatform(_ service: Service, at station: Station, _ store: AppStore) -> String? {
    let l = store.live(service.id)
    guard station == service.origin, !l.cancelled else { return nil }
    guard let p = l.platform else { return "Platform not announced" }
    if !l.platformConfirmed { return "Platform \(p), not confirmed" }
    if let old = l.previousPlatform, old != p { return "Platform \(p), changed from \(old)" }
    return "Platform \(p)"
}

/// Planned time, with the expected time beside it when they differ.
struct LiveTimes: View {
    @Environment(AppStore.self) private var store
    var planned: Date
    var serviceID: String

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 8) { times }
            VStack(alignment: .leading, spacing: 2) { times }
        }
        .accessibilityElement(children: .combine)
    }
    @ViewBuilder private var times: some View {
        Text(Fmt.time(planned)).font(.timeText).strikethrough(store.live(serviceID).cancelled)
            .accessibilityLabel("Scheduled \(Fmt.time(planned))")
        if let e = store.expected(planned, serviceID), e != planned {
            Text("Exp \(Fmt.time(e))").font(.rowTitle).monospacedDigit().foregroundStyle(Color.amber).contentTransition(.numericText())
                .accessibilityLabel("Expected \(Fmt.time(e))")
        }
    }
}

struct LiveUpdated: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        Text("Last updated \(Fmt.time(store.state.lastRefreshed))").font(.support).foregroundStyle(Color.secondaryInk)
            .contentTransition(.numericText()).motion(store.state.lastRefreshed)
    }
}

/// L01.
struct BoardView: View {
    var station: Station
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var arrivals = false
    @State private var calling: Station?

    private struct Row: Identifiable {
        var service: Service
        var time: Date
        var others: [Station]
        var id: String { service.id }
    }

    /// Today's trains not yet gone. Offline, "now" is the last update so the known board stays put.
    private var all: [Row] {
        let now = store.state.offline ? store.state.lastRefreshed : store.state.now
        return Demo.services.compactMap { s -> Row? in
            guard let i = s.stops.firstIndex(where: { $0.station == station }),
                  let t = arrivals ? s.stops[i].arrival : s.stops[i].departure,
                  (store.expected(t, s.id) ?? t) >= now else { return nil }
            let others = arrivals ? s.stops[..<i] : s.stops[(i + 1)...]
            return Row(service: s, time: t, others: others.map(\.station))
        }
        .sorted { $0.time < $1.time }
    }

    private func open(_ service: Service) { router.push(.serviceDetail(serviceID: service.id, at: station)) }

    var body: some View {
        let all = all
        let rows = all.filter { r in calling.map(r.others.contains) ?? true }
        let choices = Set(all.flatMap(\.others)).sorted { $0.name < $1.name }
        let operators = Set(rows.map(\.service.operatorName))
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(station.name).font(.screenTitle).accessibilityAddTraits(.isHeader)
                // The offline notice already gives the time of the last update.
                if !store.state.offline { LiveUpdated() }
                FeedLabel()
                OfflineNotice()
                Picker("Board", selection: $arrivals) {
                    Text("Departures").tag(false)
                    Text("Arrivals").tag(true)
                }
                .pickerStyle(.segmented).frame(minHeight: Metric.tap)
                .onChange(of: arrivals) { calling = nil }
                if !choices.isEmpty {
                    Picker(arrivals ? "Calling from" : "Calling at", selection: $calling) {
                        Text(arrivals ? "Calling from: any station" : "Calling at: any station").tag(Station?.none)
                        ForEach(choices) { Text((arrivals ? "Calling from: " : "Calling at: ") + $0.name).tag(Optional($0)) }
                    }
                    .pickerStyle(.menu).frame(minHeight: Metric.tap).padding(.leading, -12)
                }
                if rows.isEmpty {
                    Notice(title: arrivals ? "No more arrivals" : "No more departures",
                           message: "There are no other trains listed at the moment.",
                           action: "Find a station") { router.push(.findStation) }
                } else {
                    // Flaps cannot grow with the text, so the largest sizes keep the plain list.
                    if typeSize.isAccessibilitySize {
                        VStack(spacing: 0) {
                            Hairline()
                            ForEach(rows) { r in
                                TrainRow(service: r.service, time: r.time,
                                         title: arrivals ? "From \(r.service.origin.name)" : r.service.destination.name,
                                         station: station) { open(r.service) }
                                Hairline()
                            }
                        }
                    } else {
                        FlapBoard(trains: rows.map { r in
                            .init(service: r.service, time: r.time, place: (arrivals ? r.service.origin : r.service.destination).name)
                        }, station: station, arrivals: arrivals, open: open)
                    }
                    if operators.count == 1, let name = operators.first {
                        Text("All trains run by \(name)").font(.support).foregroundStyle(Color.secondaryInk)
                    }
                }
                Button { router.push(.stationAccess(station)) } label: { Label("Station access", systemImage: "figure.roll") }
                    .buttonStyle(.secondary)
            }
            .padding(.horizontal, 12).padding(.bottom, 16)
            .frame(maxWidth: Metric.maxContent, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(FlapBoard.background).foregroundStyle(Color.ink)
        // The sign is black in both appearances, so everything on it uses the dark colours.
        .environment(\.colorScheme, .dark)
        .navigationTitle(station.name).navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(FlapBoard.background, for: .navigationBar).toolbarBackground(.visible, for: .navigationBar)
        .toolbarColorScheme(.dark, for: .navigationBar)
        .motion(arrivals).motion(calling)
        .toolbar {
            // The name is on the board itself. The title stays set for the back button's menu.
            ToolbarItem(placement: .principal) { Color.clear.accessibilityHidden(true) }
            // In light mode the glass behind the pin turns pale and hides it, so it sits straight on the black.
            if #available(iOS 26, *) {
                ToolbarItem(placement: .primaryAction) { PinButton(station: station) }.sharedBackgroundVisibility(.hidden)
            } else {
                ToolbarItem(placement: .primaryAction) { PinButton(station: station) }
            }
        }
        .onAppear {
            let recent = [station] + store.state.recentBoards.filter { $0 != station }
            store.state.recentBoards = Array(recent.prefix(5))
        }
    }
}

struct PinButton: View {
    var station: Station
    /// Named in VoiceOver where several pin buttons share a screen.
    var label = "station"
    @Environment(AppStore.self) private var store

    var body: some View {
        let pinned = store.state.pinnedStations.contains(station)
        Button {
            if pinned { store.state.pinnedStations.removeAll { $0 == station } }
            else { store.state.pinnedStations.append(station) }
        } label: {
            Image(systemName: pinned ? "pin.fill" : "pin").contentTransition(.symbolEffect(.replace)).motion(pinned)
                .frame(minWidth: Metric.tap, minHeight: Metric.tap).contentShape(.rect)
        }
        .accessibilityLabel("\(pinned ? "Unpin" : "Pin") \(label)")
    }
}

/// One train in one line: time, place, platform. A second line only for exceptions.
struct TrainRow: View {
    var service: Service
    var time: Date
    var title: String
    var station: Station
    var note: String?
    var action: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let live = store.live(service.id)
        let state = store.serviceState(service.id)
        let origin = station == service.origin
        let platform = live.cancelled ? nil : origin ? live.platform : service.stop(station.code)?.platform
        var notes: [String] = []
        if let note { notes.append(note) }
        if case .late = state, let e = store.expected(time, service.id) { notes.append("Expected \(Fmt.time(e))") }
        if origin, let p = platform {
            if !live.platformConfirmed { notes.append("Platform \(p), not confirmed") }
            else if let old = live.previousPlatform, old != p { notes.append("Platform changed from \(old)") }
        }
        if service.isReplacementBus { notes.append("Replacement bus") }
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))

        return Button(action: action) {
            HStack(spacing: 8) {
                layout {
                    Text(Fmt.time(time)).font(.timeText).strikethrough(live.cancelled)
                        .fixedSize().accessibilityLabel("Scheduled \(Fmt.time(time))")
                    VStack(alignment: .leading, spacing: 3) {
                        Text(title).font(.rowTitle)
                        if state != .onTime || !notes.isEmpty {
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: 10) { exceptions(state, notes) }
                                VStack(alignment: .leading, spacing: 2) { exceptions(state, notes) }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if let platform {
                        Text(typeSize.isAccessibilitySize ? "Platform \(platform)" : "Plat \(platform)")
                            .font(.support).monospacedDigit().fixedSize().contentTransition(.numericText())
                            .accessibilityLabel("Platform \(platform)")
                    }
                }
                Chevron()
            }
            .multilineTextAlignment(.leading).frame(minHeight: Metric.tap).padding(.vertical, 8).contentShape(.rect)
        }
        .buttonStyle(.plain).foregroundStyle(Color.ink)
        // Keyed to this train only, so rows never animate for the clock or for each other.
        .motion(live)
    }

    @ViewBuilder private func exceptions(_ state: ServiceState, _ notes: [String]) -> some View {
        if state != .onTime { StatusLabel(state: state) }
        ForEach(notes, id: \.self) { Text($0).font(.support).foregroundStyle(Color.secondaryInk) }
    }
}
