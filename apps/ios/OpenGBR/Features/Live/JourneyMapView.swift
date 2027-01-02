import SwiftUI

/// X04. A drawn diagram with a text timeline. No map and no location.
struct JourneyMapView: View {
    var serviceID: String
    @Environment(AppStore.self) private var store

    var body: some View {
        Screen(title: "Journey map") {
            if let service = store.service(serviceID) {
                content(service)
            } else {
                Notice(kind: .problem, title: "Train not found", message: "Go back and choose another train.")
            }
        }
        .motion(store.live(serviceID))
    }

    @ViewBuilder private func content(_ service: Service) -> some View {
        Text("This diagram is not to scale and does not show where the train is now.").font(.support)
        OfflineNotice()
        ValueRow(label: "Position confidence", value: "Position not known")
        next(service)
        LiveUpdated()
        diagram(service.stops.count)
            .accessibilityLabel("Route diagram: " + service.stops.map(\.station.name).joined(separator: ", then "))
            .accessibilityAddTraits(.isImage)
        VStack(alignment: .leading, spacing: 0) {
            SectionHeader(title: "Stops in order")
            ForEach(Array(service.stops.enumerated()), id: \.element.id) { i, stop in
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(i + 1). \(stop.station.name)").font(.rowTitle)
                    if let t = stop.time { LiveTimes(planned: t, serviceID: serviceID) }
                }
                .padding(.vertical, 10).accessibilityElement(children: .combine)
                Hairline()
            }
        }
        if store.isTracking(serviceID) {
            Button("Stop tracking") { store.stopTracking(serviceID) }.buttonStyle(.secondary)
        }
    }

    /// Next stop after the origin, judged from timetable and estimate, never from location.
    @ViewBuilder private func next(_ service: Service) -> some View {
        let leg = Leg(service: service, from: service.origin, to: service.destination)
        if store.live(serviceID).cancelled {
            StatusLabel(state: .cancelled)
        } else if let found = store.nextStop(leg),
                  let stop = found.station == service.origin ? service.stops.dropFirst().first : found,
                  let planned = stop.arrival {
            ValueRow(label: "Next stop", value: stop.station.name)
            ValueRow(label: "Expected arrival", value: store.expected(planned, serviceID).map(Fmt.time) ?? "No estimate, due \(Fmt.time(planned))")
        } else {
            ValueRow(label: "Next stop", value: "Journey finished")
        }
    }

    private func diagram(_ count: Int) -> some View {
        Canvas { context, size in
            for (i, p) in DiagramLine.points(count, size).enumerated() {
                let circle = Path(ellipseIn: CGRect(x: p.x - 16, y: p.y - 16, width: 32, height: 32))
                context.fill(circle, with: .color(.page))
                context.stroke(circle, with: .color(.accentInk), lineWidth: 3)
                context.draw(Text("\(i + 1)").font(.system(size: 15, weight: .bold)).foregroundColor(.ink), at: p)
            }
        }
        // Wiped top down in step with the line, so each marker shows as the line reaches it.
        .entrance(.draw) { view, shown in view.mask(alignment: .top) { Rectangle().scaleEffect(y: shown ? 1 : 0, anchor: .top) } }
        .background {
            Color.clear.entrance(.draw) { view, shown in
                view.overlay {
                    DiagramLine(count: count).trim(from: 0, to: shown ? 1 : 0)
                        .stroke(Color.accentInk, style: StrokeStyle(lineWidth: 4, lineJoin: .round))
                }
            }
        }
        // Holds only shapes and stop numbers; the names are in the text list below.
        .frame(height: CGFloat(count) * 64)
    }
}

private struct DiagramLine: Shape {
    var count: Int
    static func points(_ count: Int, _ size: CGSize) -> [CGPoint] {
        (0..<count).map { i in
            CGPoint(x: size.width * (i.isMultiple(of: 2) ? 0.25 : 0.75), y: 24 + (size.height - 48) * CGFloat(i) / CGFloat(max(count - 1, 1)))
        }
    }
    func path(in rect: CGRect) -> Path { Path { $0.addLines(Self.points(count, rect.size)) } }
}
