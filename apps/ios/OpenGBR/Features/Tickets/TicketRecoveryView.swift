import SwiftUI

/// W04.
struct TicketRecoveryView: View {
    var reference: String?
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var query = ""
    @State private var found: String?
    @State private var missing = false
    @State private var rejected = 0

    private var booking: Booking? { (found ?? reference).flatMap(store.booking) }

    var body: some View {
        Screen(title: "Find a ticket") {
            OfflineNotice()
            if let b = booking {
                let j = b.journey(store.currentDirection(b)) ?? b.outbound
                VStack(alignment: .leading, spacing: 4) {
                    Text("\(j.from.name) to \(j.to.name)").font(.sectionTitle)
                    Text("\(Fmt.longDate(j.departure)) · \(b.reference)").font(.support)
                }
                status(b)
                // Collection already has help as its main button.
                if b.ticketState != .collection {
                    NavRow(icon: "questionmark.circle", title: "Get help") { router.push(.help) }
                    Hairline()
                }
            } else if let reference, found == nil {
                Notice(kind: .problem, title: "Booking not found", message: "Nothing saved under \(reference).")
            }
            lookup
        }
        .motion(missing).motion(booking)
    }

    @ViewBuilder private func status(_ b: Booking) -> some View {
        switch b.ticketState {
        case .ready:
            if let t = b.tickets.first(where: { $0.direction == store.currentDirection(b) }) {
                Button("Show ticket") { router.ticket = t }.buttonStyle(.primary)
            }
        case .pending:
            Notice(kind: .warning, title: "Ticket not issued yet", message: "Do not book again.")
            retry(b, "Check again")
        case .failedDownload:
            Notice(kind: .problem, title: "Download failed", message: "Your booking is saved.")
            retry(b, "Try download again")
        case .collection:
            Notice(title: "Collect at station",
                   message: "Use your reference at \(b.outbound.from.name).")
            Button("Get help") { router.push(.help) }.buttonStyle(.primary)
        case .expired:
            Notice(kind: .warning, title: "Ticket expired", message: "It can’t be used again.")
            Button("Plan a new journey") {
                store.prefill(from: b.outbound.from, to: b.outbound.to, party: b.party)
                router.open(.home)
            }.buttonStyle(.primary)
        case .replaced:
            Notice(kind: .warning, title: "Ticket replaced", message: "Do not use this one.")
            Button("View tickets") { router.open(.tickets) }.buttonStyle(.primary)
        case .refunded:
            Notice(kind: .warning, title: "Marked as refunded", message: "Do not use this ticket.")
            Button("View receipt") { router.push(.receipt(b.reference)) }.buttonStyle(.primary)
        }
    }

    @ViewBuilder private func retry(_ b: Booking, _ title: String) -> some View {
        if store.state.offline { Text("Reconnect to try again.").font(.support) }
        Button(title) { store.updateBooking(b.reference) { $0.ticketState = .ready } }
            .buttonStyle(.primary).disabled(store.state.offline)
    }

    private var lookup: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHeader(title: booking == nil ? "Booking reference" : "Find another booking")
            TextField(Demo.bookingReference, text: $query, prompt: Text(Demo.bookingReference).foregroundStyle(Color.secondaryInk))
                .textInputAutocapitalization(.characters).autocorrectionDisabled()
                .submitLabel(.search).onSubmit(find)
                .padding(.horizontal, 12).frame(minHeight: Metric.tap)
                .background(Color.surface, in: .rect(cornerRadius: Metric.buttonRadius))
                .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.outline))
                .shake(rejected)
                .accessibilityLabel("Booking reference")
            if booking == nil {
                Button("Find booking", action: find).buttonStyle(.primary).disabled(query.isEmpty)
            } else {
                Button("Find booking", action: find).buttonStyle(.secondary).disabled(query.isEmpty)
            }
            if missing { Notice(kind: .problem, title: "Not found", message: "Check the reference.") }
        }
    }

    private func find() {
        let ref = query.trimmingCharacters(in: .whitespaces).uppercased()
        guard !ref.isEmpty else { return }
        missing = store.booking(ref) == nil
        if missing { rejected += 1 } else { found = ref }
    }
}
