import SwiftUI

struct HistoryView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "History") {
            let past = store.tripsHistory
            if past.isEmpty {
                Notice(title: "No past journeys", message: "Finished trips appear here.", action: "Find trains") { router.open(.home) }
            } else {
                let now = store.state.now
                let year = past.filter { Demo.calendar.isDate($0.outbound.departure, equalTo: now, toGranularity: .year) }
                VStack(spacing: 12) {
                    summary("This year", year)
                    if year.count != past.count {
                        Hairline()
                        summary("All time", past)
                    }
                }
            }
            ForEach(months(past), id: \.title) { month in
                VStack(alignment: .leading, spacing: 0) {
                    SectionHeader(title: month.title)
                    ForEach(month.bookings) { TripsHistoryRow(booking: $0) }
                }
            }
        }
    }

    private func summary(_ title: String, _ all: [Booking]) -> some View {
        // Refunded and replaced bookings cost nothing, so they are listed but not counted.
        let paid = all.filter { ![.refunded, .replaced].contains($0.ticketState) }
        return ValueRow(label: "\(title) · \(paid.count) \(paid.count == 1 ? "trip" : "trips")",
                        value: Fmt.money(paid.reduce(0) { $0 + $1.totalPence }), prominent: true)
    }

    private func months(_ past: [Booking]) -> [(title: String, bookings: [Booking])] {
        let style = Date.FormatStyle(locale: Locale(identifier: "en_GB"), calendar: Demo.calendar, timeZone: Demo.calendar.timeZone)
            .month(.wide).year()
        var out: [(title: String, bookings: [Booking])] = []
        for b in past {
            let title = b.outbound.departure.formatted(style)
            if out.last?.title == title { out[out.count - 1].bookings.append(b) } else { out.append((title, [b])) }
        }
        return out
    }
}

extension AppStore {
    /// Past bookings, newest first.
    var tripsHistory: [Booking] { pastBookings.sorted { $0.outbound.departure > $1.outbound.departure } }
}

/// Where, when and how much. Opens the finished journey.
struct TripsHistoryRow: View {
    var booking: Booking
    @Environment(Router.self) private var router
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(spacing: 0) {
            Button { router.push(.afterTravel(booking.reference)) } label: {
                let layout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                    : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
                layout {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(booking.outbound.tripsRoute).font(.rowTitle)
                        Text("\(Fmt.weekday(booking.outbound.departure)) · \(Fmt.time(booking.outbound.departure))")
                            .font(.support).foregroundStyle(Color.secondaryInk)
                        if [.refunded, .replaced].contains(booking.ticketState) {
                            Text(booking.ticketState.rawValue).font(.support).foregroundStyle(Color.secondaryInk)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Text(Fmt.money(booking.totalPence)).font(.rowTitle).fixedSize()
                }
                .monospacedDigit().multilineTextAlignment(.leading)
                .frame(minHeight: Metric.tap).padding(.vertical, 12).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            Hairline()
        }
    }
}

/// Offered on a finished trip.
struct TripsAgainActions: View {
    var booking: Booking
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        let from = booking.outbound.from, to = booking.outbound.to
        VStack(spacing: 10) {
            Button("Book again") {
                store.prefill(from: from, to: to, party: booking.party)
                router.open(.home, .results)
                router.sheet = .dateTime
            }
            .buttonStyle(.secondary)
            if store.tripsIsSaved(from: from, to: to) {
                Label("Saved in your trips", systemImage: "star.fill").font(.rowTitle)
                    .foregroundStyle(Color.accentInk).frame(minHeight: Metric.tap)
            } else {
                Button("Save this trip") { store.state.savedRoutes.append(SavedRoute(from: from, to: to)) }
                    .buttonStyle(.secondary)
            }
        }
        .motion(store.state.savedRoutes)
    }
}
