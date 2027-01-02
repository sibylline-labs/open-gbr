import SwiftUI
import UIKit

/// W06.
struct ReceiptView: View {
    var reference: String
    @Environment(AppStore.self) private var store
    @State private var copied = false

    var body: some View {
        Screen(title: "Receipt") {
            if let b = store.booking(reference) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(b.outbound.from.name) to \(b.outbound.to.name)").font(.sectionTitle)
                    Text("\(b.tripType.rawValue) · \(Fmt.longDate(b.outbound.departure))").font(.support)
                }
                ValueRow(label: "Booking reference", value: b.reference)
                ValueRow(label: "Booked", value: Fmt.longDate(b.bookedAt))
                if b.inbound != nil, b.fareName(.outbound) != b.fareName(.inbound) {
                    ForEach(b.directions, id: \.self) { d in
                        ValueRow(label: "\(d.rawValue) fare", value: fare(b, d))
                    }
                } else {
                    ValueRow(label: "Fare", value: fare(b, .outbound))
                }
                Hairline()
                if let lines = lines(b) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { ValueRow(label: $1.label, value: Fmt.money($1.pence)) }
                } else {
                    Text("No fare breakdown for this booking.").font(.support)
                }
                Hairline()
                ValueRow(label: "Total", value: Fmt.money(b.totalPence))
                if b.ticketState == .refunded {
                    Notice(kind: .warning, title: "Marked as refunded", message: "This booking shows as refunded.")
                }
                Button(copied ? "Reference copied" : "Copy reference") {
                    UIPasteboard.general.string = b.reference
                    copied = true
                }.buttonStyle(.primary)
            } else {
                Notice(kind: .problem, title: "Receipt not found", message: "Go back to Tickets.")
            }
        }
    }

    private func fare(_ b: Booking, _ d: Direction) -> String {
        (b.fare(d)?.travelClass ?? b.travelClass).label(b.fareName(d))
    }

    /// Per-passenger lines, only when they add up to the recorded total.
    private func lines(_ b: Booking) -> [(label: String, pence: Int)]? {
        var out: [(label: String, pence: Int)] = []
        for d in b.directions {
            guard let adult = b.fare(d)?.adultPence else { return nil }
            let name = b.tripType == .openReturn ? "Open return" : d.rawValue
            let times = b.tripType == .openReturn ? 2 : 1
            out += b.party.map { ("\($0.name), \(name.lowercased())", Pricing.price(adult, $0) * times) }
        }
        return out.reduce(0) { $0 + $1.pence } == b.totalPence ? out : nil
    }
}
