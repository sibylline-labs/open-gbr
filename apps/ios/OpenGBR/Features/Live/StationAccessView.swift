import SwiftUI

/// L03.
struct StationAccessView: View {
    var station: Station

    // Access facts first, because they can stop someone travelling.
    private static let guidance: [String: [(String, String)]] = [
        "EUS": [
            ("Step-free access", "Main entrance to all platforms, by ramp"),
            ("Lifts", "Concourse to Underground"),
            ("Assistance", "Concourse help point, allow 20 minutes"),
            ("Toilets", "Concourse, including accessible"),
            ("Entrances", "Station forecourt and east side"),
            ("Changing trains", "Check the concourse board, allow 10 minutes"),
            ("Facilities", "Ticket machines, waiting area, food and drink, cycle parking"),
        ],
        "BHM": [
            ("Step-free access", "All platforms, by lift"),
            ("Lifts", "Lifts to all platforms"),
            ("Assistance", "Concourse assistance point"),
            ("Toilets", "Concourse, including accessible"),
            ("Entrances", "Stephenson Street, New Street and Hill Street"),
            ("Changing trains", "Via the concourse, allow 10 minutes"),
            ("Facilities", "Ticket machines, waiting lounge, food and drink"),
        ],
    ]

    var body: some View {
        Screen(title: "Station access") {
            Text(station.name).font(.sectionTitle).accessibilityAddTraits(.isHeader)
            if let facts = Self.guidance[station.code] {
                Text("Check with the station before you travel.").font(.support).foregroundStyle(Color.secondaryInk)
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(facts, id: \.0) { fact in
                        ValueRow(label: fact.0, value: fact.1).padding(.vertical, 12)
                        Hairline()
                    }
                }
            } else {
                Notice(kind: .warning, title: "No access information", message: "We don’t have access information for this station. Check with the station before you travel.")
            }
        }
    }
}
