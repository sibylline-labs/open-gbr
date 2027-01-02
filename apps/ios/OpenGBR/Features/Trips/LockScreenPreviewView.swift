import SwiftUI

/// X05: drawn in the app. Nothing is added to the real Lock Screen.
struct LockScreenPreviewView: View {
    var serviceID: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var updates = true

    var body: some View {
        Screen(title: "Lock Screen updates") {
            if let o = store.tripsOriginal(serviceID) { content(o.journey) }
            else {
                Notice(title: "Journey not available", message: "We can’t find that train.", action: "Go to Trips") { router.open(.trips) }
            }
        }
    }

    @ViewBuilder private func content(_ j: Journey) -> some View {
        let leg = j.legs.first { $0.service.id == serviceID } ?? j.legs[0]
        let next = leg.callingPoints.dropFirst().first { s in s.time.map { (store.expected($0, serviceID) ?? $0) > store.state.now } ?? false }
        VStack(spacing: 8) {
            Text(Fmt.longDate(store.state.now)).font(.support)
            Text(Fmt.time(store.state.now)).font(.system(.largeTitle, weight: .bold)).monospacedDigit()
            Hairline(color: .warmWhite.opacity(0.3)).padding(.vertical, 8)
            if updates {
                VStack(alignment: .leading, spacing: 4) {
                    Text("OpenGBR · \(leg.to.name)").font(.support)
                    if store.live(serviceID).cancelled {
                        Text("Cancelled").font(.sectionTitle)
                    } else {
                        Text("Next stop: \(next?.station.name ?? leg.to.name)").font(.sectionTitle)
                        Text("Arrive \(store.tripsTime(leg.arrival, serviceID))").font(.rowTitle).monospacedDigit()
                        Text(store.tripsPlatformText(leg)).font(.support)
                    }
                    StatusLabel(state: store.serviceState(serviceID), onPanel: true)
                    Text(confidence).font(.support)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                Text("Updates stopped").font(.rowTitle)
            }
        }
        .padding(20).frame(maxWidth: .infinity)
        .foregroundStyle(Color.warmWhite)
        .background(Color.panel, in: .rect(cornerRadius: Metric.panelRadius))

        Toggle("Show updates", isOn: $updates).font(.rowTitle).frame(minHeight: Metric.tap)
        SectionHeader(title: "Timeline")
        TripsTimeline(journey: j)
    }

    private var confidence: String {
        if store.state.offline { return "Position uncertain. Last update \(Fmt.time(store.state.lastRefreshed))." }
        return store.live(serviceID).delayMinutes == nil ? "Position unknown. Timetable only." : "Position estimated from train times, not tracked."
    }
}
