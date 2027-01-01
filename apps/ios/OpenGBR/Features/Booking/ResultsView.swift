import SwiftUI

/// Small derivations shared by the search screens.
enum SearchInfo {
    static func overlaps(_ a: Station, _ b: Station) -> Bool {
        a == b || a.members.contains(b.code) || b.members.contains(a.code)
    }
    /// Cheapest fare with a known price.
    static func cheapest(_ fares: [Fare]) -> Fare? {
        fares.filter { $0.adultPence != nil }.min { $0.adultPence! < $1.adultPence! }
    }
    static func price(_ j: Journey, _ party: [Traveller]) -> Int? {
        cheapest(j.fares).flatMap { Pricing.party($0, party) }
    }
    /// The worst status across the legs.
    static func state(_ j: Journey, _ store: AppStore) -> ServiceState {
        let all = j.legs.map { store.serviceState($0.service.id) }
        if all.contains(.cancelled) { return .cancelled }
        if let late = all.first(where: { if case .late = $0 { true } else { false } }) { return late }
        return all.contains(.unknown) ? .unknown : .onTime
    }
    static func times(_ j: Journey) -> String {
        let nextDay = !Demo.calendar.isDate(j.departure, inSameDayAs: j.arrival)
        return "\(Fmt.time(j.departure)) – \(Fmt.time(j.arrival))" + (nextDay ? " next day" : "")
    }
    static func summary(_ j: Journey) -> String {
        "\(Fmt.duration(j.minutes)) · \(j.changesText)"
    }
}

extension BookingError {
    /// What to call a train that cannot be booked.
    var trainLabel: String {
        switch self {
        case .soldOut: "Sold out"
        case .cancelled: "Cancelled"
        case .departed: "Already left"
        case .nothingToBook, .unknownPrice: "Unavailable"
        }
    }
}

extension Fare {
    /// The change condition without the "Changes" that its label already says.
    var changeTerms: String {
        guard change.hasPrefix("Changes ") else { return change }
        let rest = change.dropFirst(8)
        return rest.prefix(1).uppercased() + rest.dropFirst()
    }
}

/// Times, price, duration, changes and anything unusual about one train.
struct SearchJourneySummary: View {
    @Environment(AppStore.self) private var store
    var journey: Journey
    var price: String
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) { times; Spacer(minLength: 12); trailing }
                VStack(alignment: .leading) { times; trailing }
            }
            Text(SearchInfo.summary(journey)).font(.support).foregroundStyle(Color.secondaryInk)
            // Cancelled is already said where the price would be.
            let state = SearchInfo.state(journey, store)
            if state != .onTime, state != .cancelled { StatusLabel(state: state) }
            if case .late = state {
                if let first = journey.legs.first, let e = store.expected(first.departure, first.service.id), e != first.departure {
                    Text("Expected to leave at \(Fmt.time(e))").font(.support)
                }
            }
            if journey.legs.contains(where: \.service.isReplacementBus) {
                Label("Includes a replacement bus", systemImage: "bus").font(.support)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .multilineTextAlignment(.leading)
    }
    private var times: some View { Text(SearchInfo.times(journey)).font(.timeText) }
    /// The price, or why there is none to offer.
    @ViewBuilder private var trailing: some View {
        if let block = store.bookingBlock(journey) {
            Text(block.trainLabel).font(.rowTitle).foregroundStyle(block == .cancelled ? Color.danger : Color.secondaryInk)
        } else {
            Text(price).font(.timeText).accessibilityLabel(price.hasPrefix("£") ? "From \(price)" : price)
        }
    }
}

private enum SearchOrder: String, CaseIterable, Identifiable {
    case departure = "Departure time", price = "Lowest price", arrival = "Earliest arrival"
    var id: String { rawValue }
}

private struct SearchFilter: Equatable {
    var order = SearchOrder.departure
    var directOnly = false
    var minimumChange = 0

    var labels: [String] {
        (order == .departure ? [] : [order.rawValue]) + (directOnly ? ["Direct only"] : [])
            + (minimumChange == 0 ? [] : ["At least \(minimumChange) min to change"])
    }
    func apply(_ journeys: [Journey], price: (Journey) -> Int?) -> [Journey] {
        journeys.filter { j in
            if directOnly && j.changes > 0 { return false }
            return zip(j.legs, j.legs.dropFirst()).allSatisfy { a, b in
                Int(b.departure.timeIntervalSince(a.arrival) / 60) >= minimumChange
            }
        }
        .sorted { a, b in
            switch order {
            case .departure: a.departure < b.departure
            case .arrival: a.arrival < b.arrival
            case .price: (price(a) ?? .max, a.departure) < (price(b) ?? .max, b.departure)
            }
        }
    }
}

struct ResultsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var loaded: SearchDraft?
    @State private var announced = false
    @State private var filter = SearchFilter()
    @State private var filtering = false
    @State private var showEarlier = false
    @State private var limit = 5

    private var draft: SearchDraft { store.state.draft }
    private struct Reload: Equatable { var draft: SearchDraft; var query: JourneyQuery? }
    /// The same day, from its start. With the API, from two hours earlier, so its one page of trains reaches the chosen time.
    private var earlierDraft: SearchDraft {
        var d = draft
        d.date = Demo.calendar.startOfDay(for: d.date)
        if store.query(d) != nil { d.date = max(d.date, draft.date.addingTimeInterval(-2 * 3600)) }
        return d
    }

    var body: some View {
        Screen(title: "Trains") {
            if typeSize.isAccessibilitySize { header }
            OfflineNotice()
            VStack(alignment: .leading, spacing: 20) { results }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .motion(filter).motion(showEarlier).motion(limit)
        .safeAreaInset(edge: .top, spacing: 0) {
            if !typeSize.isAccessibilitySize {
                header.padding(.horizontal, Metric.gutter).frame(maxWidth: Metric.maxContent)
                    .frame(maxWidth: .infinity).background(Color.page)
            }
        }
        // Keyed on the draft, so coming back from a journey does not reset paging or lose the scroll position.
        .task(id: Reload(draft: draft, query: store.query(draft))) {
            if loaded != draft {
                showEarlier = false; limit = 5
                loaded = draft; announced = false
                if store.draftProblem == nil { store.recordSearch() }
            }
            guard store.draftProblem == nil else { return }
            await store.load(draft)
            if !Task.isCancelled && !announced { announce() }
        }
        .task(id: showEarlier ? store.query(earlierDraft) : nil) {
            if showEarlier { await store.load(earlierDraft) }
        }
        .sheet(isPresented: $filtering) { SearchFilterSheet(applied: $filter).environment(store).environment(router) }
    }

    private func announce() {
        let message: String
        switch store.search() {
        case .loading: return
        case .journeys(let found): message = found.count == 1 ? "1 train found" : "\(found.count) trains found"
        default: message = store.unreachable(draft) ? "Couldn’t reach the timetable" : "No trains found"
        }
        announced = true
        AccessibilityNotification.Announcement(message).post()
    }

    /// The search in two lines, with every edit sheet behind one menu.
    private var header: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("\(draft.from.name) to \(draft.to.name)").font(.rowTitle)
            Text("\(when) · \(draft.partySummary.components(separatedBy: " · ")[0])").font(.support)
            ViewThatFits(in: .horizontal) {
                HStack { editMenu; Spacer(); filterButton }
                VStack(alignment: .leading, spacing: 0) { editMenu; filterButton }
            }
            .font(.rowTitle).foregroundStyle(Color.accentInk)
            Hairline()
        }
        .foregroundStyle(Color.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var when: String {
        draft.timeMode == .now ? "Today, leave now"
            : "\(draft.timeMode.rawValue) \(Fmt.time(draft.date)), \(Fmt.day(draft.date, now: store.state.now))"
    }

    private var editMenu: some View {
        Menu {
            Button("Change start") { router.sheet = .stationPicker(.from) }
            Button("Change destination") { router.sheet = .stationPicker(.to) }
            Button("Change date and time") { router.sheet = .dateTime }
            Button("Change travellers") { router.sheet = .travellers }
        } label: {
            Label("Edit search", systemImage: "pencil").frame(minHeight: Metric.tap).contentShape(.rect)
        }
    }

    private var filterButton: some View {
        Button { filtering = true } label: {
            Label("Filter and sort", systemImage: "line.3.horizontal.decrease").frame(minHeight: Metric.tap).contentShape(.rect)
        }
    }

    @ViewBuilder private var results: some View {
        if let problem = store.draftProblem {
            Notice(kind: .problem, title: "Check your search", message: problem, action: "Fix it") {
                router.sheet = draft.party.contains { !$0.isChild } ? (problem.contains("return") ? .dateTime : .stationPicker(.to)) : .travellers
            }
        } else {
            switch store.search() {
            case .loading:
                LoadingRow()
            case .unsupportedRoute where store.unreachable(draft), .noTrains where store.unreachable(draft):
                UnreachableNotice { await store.retry(draft); announce() }
            case .unsupportedRoute:
                Notice(title: "No direct booking for this route yet", message: store.apiUnsupported ?? "You can book trains between London Euston and Birmingham New Street.",
                       action: "Show London to Birmingham") { store.useBirminghamDemo() }
            case .noTrains:
                Notice(title: "No matching trains", message: "Try an earlier departure or a later arrival time.",
                       action: "Change date and time") { router.sheet = .dateTime }
            case .journeys(let found):
                list(found)
            }
        }
    }

    @ViewBuilder private func list(_ found: [Journey]) -> some View {
        let earlier = earlierThan(found)
        let filtered = !filter.labels.isEmpty
        // A filter or sort applies to every train, so paging only applies to the plain list.
        let base = (showEarlier ? earlier : []) + (filtered ? found : Array(found.prefix(limit)))
        let shown = filter.apply(base) { store.bookingBlock($0) == nil ? SearchInfo.price($0, draft.party) : nil }
        let fromAPI = found.first?.feed != nil

        FeedLabel(feed: found.first?.feed)

        if filtered {
            ViewThatFits(in: .horizontal) {
                HStack { activeFilters }
                VStack(alignment: .leading) { activeFilters }
            }
        }
        if draft.tripType != .single {
            Text("Choose your outbound train. Prices here are outbound only.").font(.support)
        }
        // Late at night the next trains are in the morning.
        if let first = shown.first, !Demo.calendar.isDate(first.departure, inSameDayAs: draft.timeMode == .now ? store.state.now : draft.date) {
            Text("The next trains are on \(Fmt.longDate(first.departure)).").font(.support)
        }
        if draft.party.count > 1 {
            Text("Prices are for everyone travelling.").font(.support)
        }
        // With the API, earlier trains are only asked for when wanted, so it is not yet known whether there are any.
        if !showEarlier && (fromAPI ? draft.timeMode == .departAfter && earlierDraft.date < max(draft.date, store.state.now) : !earlier.isEmpty) {
            Button("Earlier departures") { showEarlier = true }.buttonStyle(.secondary)
        }
        if showEarlier && fromAPI {
            if case .loading = store.search(earlierDraft) {
                LoadingRow(text: "Loading earlier trains")
            } else if store.unreachable(earlierDraft) {
                UnreachableNotice { await store.retry(earlierDraft) }
            } else if earlier.isEmpty {
                Text("No earlier trains.").font(.support)
            }
        }
        if shown.isEmpty {
            Notice(title: "Filters exclude every train", message: "Remove the filters to see the trains again.",
                   action: "Reset filters") { filter = SearchFilter() }
        } else if shown.allSatisfy({ SearchInfo.price($0, draft.party) == nil }) {
            Notice(kind: .warning, title: "Fare data is missing", message: "You can still view and track these trains.",
                   action: "Search another time") { router.sheet = .dateTime }
        }
        VStack(spacing: 0) {
            ForEach(shown) { j in
                Button { router.push(.journeyDetails(j)) } label: {
                    HStack(spacing: 12) {
                        SearchJourneySummary(journey: j, price: Fmt.money(SearchInfo.price(j, draft.party)))
                        Image(systemName: "chevron.right").accessibilityHidden(true)
                    }
                    .padding(.vertical, 12).contentShape(.rect)
                }
                .buttonStyle(.plain).foregroundStyle(Color.ink)
                Hairline()
            }
        }
        if !filtered && found.count > limit {
            Button("Later departures") { limit += 5 }.buttonStyle(.secondary)
        }
    }

    @ViewBuilder private var activeFilters: some View {
        Text(filter.labels.joined(separator: ", ")).font(.support)
        Button("Reset") { filter = SearchFilter() }.font(.rowTitle).foregroundStyle(Color.accentInk)
            .frame(minWidth: Metric.tap, minHeight: Metric.tap)
    }

    /// Trains on the same day that the chosen time leaves out.
    private func earlierThan(_ found: [Journey]) -> [Journey] {
        guard draft.timeMode == .departAfter, case .journeys(let all) = store.search(earlierDraft) else { return [] }
        // By time, because another part of the day can list the same train under another id.
        let start = found.map(\.departure).min() ?? draft.date
        // Never a mix of sample and API trains.
        return all.filter { $0.departure < start && ($0.feed == nil) == (found.first?.feed == nil) }
    }
}

private struct SearchFilterSheet: View {
    @Binding var applied: SearchFilter
    @State private var edited: SearchFilter?
    private var f: SearchFilter { edited ?? applied }

    var body: some View {
        SheetScreen(title: "Filter and sort", confirm: "Apply", onConfirm: { applied = f }) {
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Sort by")
                ForEach(SearchOrder.allCases) { o in
                    SearchChoiceRow(title: o.rawValue, selected: f.order == o) { edit { $0.order = o } }
                    Hairline()
                }
            }
            Toggle("Direct only", isOn: Binding(get: { f.directOnly }, set: { v in edit { $0.directOnly = v } }))
                .font(.rowTitle).frame(minHeight: Metric.tap)
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Extra change time")
                ForEach([0, 10, 15, 20], id: \.self) { m in
                    SearchChoiceRow(title: m == 0 ? "Any" : "At least \(m) minutes", selected: f.minimumChange == m) { edit { $0.minimumChange = m } }
                    Hairline()
                }
            }
            if f != SearchFilter() {
                Button("Reset") { edited = SearchFilter() }.buttonStyle(.secondary)
            }
        }
    }
    private func edit(_ change: (inout SearchFilter) -> Void) {
        var copy = f
        change(&copy)
        edited = copy
    }
}
