import SwiftUI

struct TravellersSheet: View {
    @Environment(AppStore.self) private var store
    @State private var edited: [Traveller]?

    private var party: [Traveller] { edited ?? store.state.draft.party }
    private var adults: Int { party.filter { !$0.isChild }.count }
    private var children: Int { party.count - adults }
    private var changed: Bool { party != store.state.draft.party }

    var body: some View {
        SheetScreen(title: "Travellers", confirm: "Done", confirmDisabled: adults == 0, onConfirm: apply) {
            VStack(alignment: .leading, spacing: 20) {
                VStack(spacing: 0) {
                    counter("Adults", adults, child: false)
                    Hairline()
                    counter("Children", children, child: true)
                    Hairline()
                }
                if party.isEmpty {
                    Notice(kind: .problem, title: "No travellers", message: "Add at least one traveller.")
                } else if adults == 0 {
                    Notice(kind: .problem, title: "Add an adult", message: "Children need an adult to travel with them.")
                }
                if losesSeats {
                    Notice(kind: .warning, title: "Your chosen seats will be cleared", message: "Choose seats again for everyone travelling.")
                }
                ForEach(party) { t in row(t) }
                ForEach(warnings, id: \.self) { Notice(kind: .warning, title: "Check this Railcard", message: $0) }
                Text("Children pay half price. A Railcard takes a third off.")
                    .font(.support).foregroundStyle(Color.secondaryInk)
            }
            .motion(party)
        }
    }

    /// Seats only count when there is one for each person.
    private var losesSeats: Bool {
        guard let seats = store.state.checkout?.seatChoices, !seats.isEmpty else { return false }
        return seats.count != party.count
    }

    private var warnings: [String] {
        var w: [String] = []
        for t in party where !t.isChild {
            if store.hasExpiredRailcard(t) { w.append("\(t.name)’s Railcard expires before this journey. Renew it or choose No Railcard.") }
            if t.railcard == .twoTogether && adults < 2 { w.append("Two Together needs two named adults travelling together.") }
            if t.railcard == .family && children == 0 { w.append("Family & Friends needs at least one child travelling.") }
        }
        return Array(Set(w)).sorted()
    }

    private func counter(_ title: String, _ count: Int, child: Bool) -> some View {
        Stepper {
            Text("\(title): \(count)").font(.rowTitle).contentTransition(.numericText(value: Double(count))).motion(count)
        } onIncrement: {
            guard party.count < 9 else { return }
            let saved = store.state.travellers.first { s in s.isChild == child && !party.contains { $0.id == s.id } }
            var n = count + 1
            while party.contains(where: { $0.name == "\(child ? "Child" : "Adult") \(n)" }) { n += 1 }
            edited = party + [saved ?? Traveller(name: "\(child ? "Child" : "Adult") \(n)", isChild: child)]
        } onDecrement: {
            guard let i = party.lastIndex(where: { $0.isChild == child }) else { return }
            var p = party
            p.remove(at: i)
            edited = p
        }
        .frame(minHeight: Metric.tap).padding(.vertical, 6)
    }

    @ViewBuilder private func row(_ t: Traveller) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(t.name).font(.rowTitle)
            if t.isChild {
                Text("Child fare").font(.support).foregroundStyle(Color.secondaryInk)
            } else {
                Picker("Railcard for \(t.name)", selection: Binding(get: { t.railcard }, set: { assign($0, to: t.id) })) {
                    Text("No Railcard").tag(Railcard?.none)
                    ForEach(Railcard.allCases) { Text($0.rawValue).tag(Railcard?.some($0)) }
                }
                .pickerStyle(.menu).labelsHidden().padding(.leading, -12).frame(minHeight: Metric.tap)
                .accessibilityLabel("Railcard for \(t.name)")
            }
            Hairline()
        }
    }

    private func assign(_ card: Railcard?, to id: UUID) {
        var p = party
        guard let i = p.firstIndex(where: { $0.id == id }) else { return }
        let saved = store.state.travellers.first { $0.id == id }
        p[i].railcard = card
        p[i].railcardExpiry = saved?.railcard == card ? saved?.railcardExpiry : nil
        edited = p
    }

    private func apply() {
        guard changed, adults > 0 else { return }
        let clear = losesSeats
        store.setParty(party)
        if clear { store.state.checkout?.seatChoices = [] }
    }
}
