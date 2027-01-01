import SwiftUI

struct AlternativesView: View {
    var serviceID: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Alternatives") {
            if let o = store.tripsOriginal(serviceID) { content(o.booking, o.journey) }
            else {
                Notice(title: "Journey not available", message: "We can’t find that train.", action: "Go to Trips") { router.open(.trips) }
            }
        }
        .motion(store.state.live)
    }

    @ViewBuilder private func content(_ booking: Booking?, _ original: Journey) -> some View {
        let ids = Set(original.legs.map(\.service.id))
        // Sample ids start "OG". API ids are a train UID, a letter then digits, so no sample train is offered for one.
        let sample = original.legs.allSatisfy { $0.service.id.hasPrefix("OG") }
        let others = (sample ? Demo.journeys : [])
            .filter { j in j.from == original.from && j.to == original.to && store.bookingBlock(j) == nil
                && !j.legs.contains { ids.contains($0.service.id) } }
            .sorted { arrival($0) < arrival($1) }

        OfflineNotice()
        impact(original)

        VStack(alignment: .leading, spacing: 4) {
            Text(original.tripsRoute).font(.rowTitle)
            Text("\(Fmt.day(original.departure, now: store.state.now)) · \(original.tripsTimes)")
                .font(.support).monospacedDigit()
        }

        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Next departures")
            if others.isEmpty {
                Notice(title: sample ? "No other trains" : "Can’t show other trains", message: "Ask station staff about your next train.")
            }
            ForEach(others) { j in
                Button { router.push(.acceptance(original: serviceID, alternative: j)) } label: {
                    HStack(spacing: 12) {
                        summary(j, against: original, booked: booking != nil)
                        Spacer(minLength: 8)
                        Chevron()
                    }
                    .multilineTextAlignment(.leading).padding(.vertical, 12).contentShape(.rect)
                }
                .buttonStyle(.plain)
                Hairline()
            }
        }
        .motion(others.map(\.id))
        if let booking {
            Button("Get booking help") { router.push(.supportSummary(booking.reference)) }.buttonStyle(.secondary)
        }
    }

    private func arrival(_ j: Journey) -> Date { store.expected(j.arrival, j.legs[j.legs.count - 1].service.id) ?? j.arrival }

    @ViewBuilder private func impact(_ j: Journey) -> some View {
        let last = j.legs[j.legs.count - 1]
        if let gone = j.legs.first(where: { store.live($0.service.id).cancelled }) {
            Notice(kind: .problem, title: "The \(Fmt.time(gone.departure)) has been cancelled.",
                   message: "You will not arrive at \(Fmt.time(j.arrival)) as planned.")
        } else if let i = store.tripsRisk(j), let m = store.transferMinutes(j, after: i) {
            Notice(kind: .warning, title: "You have \(max(m, 0)) minutes to change. You asked for \(store.state.prefs.transferBuffer).",
                   message: "You may miss the train at \(j.legs[i].to.name) and arrive later than \(Fmt.time(j.arrival)).")
        } else if let e = store.expected(last.arrival, last.service.id), e > last.arrival {
            Notice(kind: .warning, title: "Your train is late",
                   message: "Expected to arrive at \(Fmt.time(e)). Originally \(Fmt.time(last.arrival)).")
        }
    }

    private func summary(_ j: Journey, against original: Journey, booked: Bool) -> some View {
        let diff = Int(arrival(j).timeIntervalSince(original.arrival) / 60)
        let compared = diff == 0 ? "same arrival as planned" : "\(Fmt.duration(abs(diff))) \(diff > 0 ? "later" : "earlier") than planned"
        return VStack(alignment: .leading, spacing: 4) {
            Text("Arrive \(Fmt.time(arrival(j)))").font(.timeText)
            Text(compared.prefix(1).uppercased() + compared.dropFirst()).font(.support)
            Text("Leaves \(store.tripsTime(j.departure, j.legs[0].service.id).replacingOccurrences(of: "Expected", with: "expected"))")
                .font(.support).monospacedDigit()
            if j.changes > 0 {
                Text("\(j.changesText) at \(j.legs.dropLast().map(\.to.name).joined(separator: ", "))").font(.support)
            }
            if !booked {
                Text(j.fares.compactMap(\.adultPence).min().map { "From \(Fmt.money($0)) per adult" } ?? "Price unavailable")
                    .font(.support)
            }
        }
    }
}
