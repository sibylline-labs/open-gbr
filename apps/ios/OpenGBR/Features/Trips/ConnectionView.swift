import SwiftUI

struct ConnectionView: View {
    var journey: Journey
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Screen(title: "Connection") {
            OfflineNotice()
            if journey.changes == 0 {
                Notice(title: "No change needed", message: "This is a direct train.")
            }
            ForEach(Array(journey.legs.indices.dropLast()), id: \.self) { i in change(i) }
            if let leg = journey.legs.first(where: { store.live($0.service.id).cancelled })
                ?? store.tripsRisk(journey).map({ journey.legs[$0] }) {
                Button("Find alternatives") { router.push(.alternatives(serviceID: leg.service.id)) }.buttonStyle(.primary)
            }
        }
        .motion(store.state.live).motion(store.tripsRisk(journey))
    }

    @ViewBuilder private func change(_ i: Int) -> some View {
        let a = journey.legs[i], b = journey.legs[i + 1]
        let minutes = store.transferMinutes(journey, after: i)
        let buffer = store.state.prefs.transferBuffer
        let gone = [a, b].first { store.live($0.service.id).cancelled }
        let atRisk = minutes.map { $0 < buffer } ?? false
        VStack(alignment: .leading, spacing: 6) {
            Text("Change at \(a.to.name)").font(.rowTitle)
            if gone == nil {
                Text(minutes.map { "\(max($0, 0)) min" } ?? "Time not known").font(.platformText).contentTransition(.numericText())
                if minutes != nil, !atRisk { Text("You asked for \(buffer) min.") }
            }
        }
        .accessibilityElement(children: .combine)
        if let gone {
            Notice(kind: .problem, title: "The \(Fmt.time(gone.departure)) has been cancelled.", message: "You cannot make this change as planned.")
        } else if atRisk {
            Notice(kind: .warning, title: "Connection at risk", message: "You asked for \(buffer) minutes to change.")
        } else if minutes == nil {
            Notice(kind: .warning, title: "Times are uncertain", message: "A live time is missing. Check the station boards.")
        }
        VStack(alignment: .leading, spacing: 12) {
            ValueRow(label: "Arrive", value: store.tripsTime(a.arrival, a.service.id))
            if !store.live(a.service.id).cancelled, let p = a.service.stop(a.to.code)?.platform {
                ValueRow(label: "Arrival platform", value: p)
            }
            Hairline()
            ValueRow(label: "Leave", value: store.tripsTime(b.departure, b.service.id))
            if !store.live(b.service.id).cancelled, let p = store.tripsPlatform(b) {
                ValueRow(label: "Onward platform", value: p)
            }
            ValueRow(label: "Towards", value: b.service.destination.name)
        }
    }
}
