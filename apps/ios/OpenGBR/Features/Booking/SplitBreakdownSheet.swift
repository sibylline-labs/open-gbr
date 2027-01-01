import SwiftUI

struct SplitBreakdownSheet: View {
    @Environment(AppStore.self) private var store
    var fare: Fare

    private var party: [Traveller] { store.state.draft.party }
    private var sameTrain: Bool { !fare.split.contains { $0.boundary == .changeTrain } }

    var body: some View {
        SheetScreen(title: "Split tickets") {
            Text(sameTrain ? "You stay on the same train" : "You need to change trains").font(.sectionTitle)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(fare.split.enumerated()), id: \.element.id) { i, s in
                    if i == 0 { node(.stop, s.from.name, isFirst: true) }
                    node(.stop, "Ticket \(i + 1)", Fmt.money(price(i)), mark: false)
                    switch s.boundary {
                    case .stayOnTrain: node(.ticketBoundary, s.to.name, "Stay in your seat.")
                    case .changeSeat: node(.ticketBoundary, s.to.name, "Change seat, stay on the train.")
                    case .changeTrain: node(.change, s.to.name, "Change trains here.")
                    case nil: node(.stop, s.to.name, isLast: true)
                    }
                }
            }
            ValueRow(label: "Total", value: Fmt.money(Pricing.party(fare, party)))
            Text("Carry \(fare.split.count == 2 ? "both" : "all \(fare.split.count)") tickets. \(fare.change) \(fare.refund).").font(.support)
        }
    }

    /// Whole-party price of one segment. The last takes any rounding, so the parts add up to the total.
    private func price(_ i: Int) -> Int? {
        func raw(_ s: SplitSegment) -> Int { party.reduce(0) { $0 + Pricing.price(s.pence, $1) } }
        guard let total = Pricing.party(fare, party) else { return nil }
        return i < fare.split.count - 1 ? raw(fare.split[i]) : total - fare.split.dropLast().reduce(0) { $0 + raw($1) }
    }

    /// `mark: false` draws the line alone, between two stations.
    private func node(_ kind: StopMark, _ title: String, _ detail: String? = nil, isFirst: Bool = false, isLast: Bool = false, mark: Bool = true) -> some View {
        HStack(spacing: 12) {
            if mark {
                RouteNode(mark: kind, isFirst: isFirst, isLast: isLast)
            } else {
                Rectangle().fill(Color.accentInk).frame(width: 3).frame(width: 24).accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(mark ? .rowTitle : .bodyText)
                if let detail { Text(detail).font(.support) }
            }
            .padding(.vertical, 10)
            Spacer(minLength: 0)
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine)
    }
}
