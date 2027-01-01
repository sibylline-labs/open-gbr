import SwiftUI

/// X06. Importing saves an itinerary to follow, never a ticket.
struct ImportPreviewView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var showSample = false

    private var leg: Leg? { Demo.journey("1116")?.legs.first }

    var body: some View {
        Screen(title: "Import a booking") {
            Text("See how an imported booking looks. No email, file or account is read.")
            if showSample, let leg {
                Text("Saved itinerary · not a ticket").font(.sectionTitle)
                ValueRow(label: "Journey", value: "\(leg.from.name) to \(leg.to.name)")
                ValueRow(label: "Date", value: Fmt.longDate(leg.departure))
                ValueRow(label: "Planned", value: "\(Fmt.time(leg.departure)) to \(Fmt.time(leg.arrival))")
                Notice(kind: .warning, title: "Not accepted for travel",
                       message: "An imported itinerary does not replace the ticket from your retailer.")
                if store.isTracking(leg.service.id) {
                    Text("Added to tracked journeys.").font(.rowTitle)
                    Button("View in Trips") { router.open(.trips) }.buttonStyle(.primary)
                } else {
                    Button("Track this train") { store.track(leg) }.buttonStyle(.primary)
                }
            } else {
                Button("See an example") { showSample = true }.buttonStyle(.primary)
            }
        }
    }
}
