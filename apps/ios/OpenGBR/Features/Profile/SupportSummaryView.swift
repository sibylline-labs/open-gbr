import SwiftUI
import UIKit

/// P10.
struct SupportSummaryView: View {
    var reference: String?
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var chosen: String?
    @State private var includeNames = false
    @State private var copied: String?

    private var booking: Booking? {
        (chosen ?? reference).flatMap(store.booking) ?? store.currentBooking ?? store.pastBookings.first
    }

    var body: some View {
        Screen(title: "Support summary") {
            if let b = booking {
                if store.state.bookings.count > 1 {
                    VStack(alignment: .leading, spacing: 4) {
                        SectionHeader(title: "Trip")
                        Picker("Trip", selection: Binding(get: { b.reference }, set: { chosen = $0 })) {
                            ForEach(store.state.bookings) { Text("\($0.reference) · \(Fmt.shortDate($0.outbound.departure))").tag($0.reference) }
                        }
                        .pickerStyle(.menu).padding(.leading, -12).frame(minHeight: Metric.tap)
                    }
                }
                OfflineNotice()
                Toggle("Include passenger names", isOn: $includeNames).frame(minHeight: Metric.tap)
                let text = summary(b)
                Hairline()
                Text(text).font(.bodyText).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                Hairline()
                if let advice = guidance(b) { Text(advice).font(.support) }
                Button("Copy summary") { UIPasteboard.general.string = text; copied = text }.buttonStyle(.primary)
                if copied == text {
                    Label("Summary copied.", systemImage: "checkmark").font(.support)
                }
            } else {
                Notice(title: "No trip to summarise", message: "Book a journey first.",
                       action: "Find trains") { router.open(.home) }
            }
        }
        .motion(copied)
    }

    private func summary(_ b: Booking) -> String {
        var lines = ["OpenGBR support summary", "Reference: \(b.reference)"]
        for d in b.directions {
            guard let j = b.journey(d) else { continue }
            lines.append("\(d.rawValue): \(j.from.name) to \(j.to.name)")
            lines.append("\(Fmt.longDate(j.departure)), booked \(Fmt.time(j.departure)) to \(Fmt.time(j.arrival))")
            for leg in j.legs {
                lines.append("\(Fmt.time(leg.departure)) \(leg.service.operatorName): \(store.serviceState(leg.service.id).label)")
            }
        }
        let out = b.fareName(.outbound), back = b.fareName(.inbound)
        let fare = b.inbound != nil && back != out ? "\(out) outbound, \(back) return" : out
        lines.append("Fare: \(fare), \(b.travelClass.rawValue), \(Fmt.money(b.totalPence))")
        lines.append("Ticket status: \(b.ticketState.rawValue)")
        lines.append(includeNames ? "Passengers: " + b.party.map(\.name).joined(separator: ", ") : "Passengers: \(b.party.count)")
        return lines.joined(separator: "\n")
    }

    /// Only for disrupted trips.
    private func guidance(_ b: Booking) -> String? {
        let states = b.directions.compactMap(b.journey).flatMap(\.legs).map { store.serviceState($0.service.id) }
        if states.contains(.cancelled) { return "A train is cancelled. Ask about other trains or a refund. Neither is guaranteed." }
        if states.contains(where: { if case .late = $0 { true } else { false } }) {
            return "A train is late. Keep your ticket and note when you arrive. The operator decides delay claims."
        }
        return nil
    }
}
