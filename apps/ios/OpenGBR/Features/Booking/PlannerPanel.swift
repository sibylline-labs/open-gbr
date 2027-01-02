import SwiftUI

/// The pine journey-search panel (B01). Edits the shared draft, so any screen can embed it.
struct PlannerPanel: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    private var draft: SearchDraft { store.state.draft }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 4) { tripTypes }
                VStack(spacing: 4) { tripTypes }
            }
            .padding(.bottom, 8)

            HStack(spacing: 12) {
                VStack(spacing: 0) {
                    stationRow("From", draft.from, .from)
                    stationRow("To", draft.to, .to)
                }
                Button { store.swapStations() } label: {
                    Image(systemName: "arrow.up.arrow.down").font(.system(size: 20, weight: .semibold))
                        .frame(width: 52, height: 52).overlay(Circle().stroke(Color.warmWhite.opacity(0.8))).contentShape(.circle)
                }
                .buttonStyle(.plain).accessibilityLabel("Swap From and To")
            }
            rule
            row("calendar", when, .dateTime)
            rule
            if draft.tripType == .returnTrip {
                row("arrow.uturn.left", "Return \(Fmt.day(draft.returnDate, now: store.state.now)), \(Fmt.time(draft.returnDate))", .dateTime)
                rule
            }
            row("person", draft.partySummary, .travellers)
            rule

            if draft.party.contains(where: store.hasExpiredRailcard) {
                warning("A Railcard will have expired by this date. Check travellers.")
            }
            if let problem = store.draftProblem {
                warning(problem)
            } else if store.query(draft) == nil, case .unsupportedRoute = store.search() {
                warning(store.apiUnsupported ?? "We don’t sell tickets for this route yet.")
                Button("Plan London to Birmingham") { store.useBirminghamDemo() }.buttonStyle(PlannerPanelButtonStyle())
            }

            Button {
                store.recordSearch()
                router.push(.results)
            } label: {
                Label("Find trains", systemImage: "magnifyingglass")
            }
            .buttonStyle(.primary).disabled(store.draftProblem != nil).padding(.top, 8)
        }
        .padding(16)
        .foregroundStyle(Color.warmWhite)
        .background(Color.panel, in: .rect(cornerRadius: Metric.panelRadius))
    }

    private var when: String {
        switch draft.timeMode {
        case .now: "Today, leave now"
        case .departAfter, .arriveBy:
            "\(Fmt.day(draft.date, now: store.state.now)), \(draft.timeMode.rawValue.lowercased()) \(Fmt.time(draft.date))"
        }
    }

    private var tripTypes: some View {
        ForEach(TripType.allCases) { type in
            let on = draft.tripType == type
            Button { store.state.draft.tripType = type } label: {
                Text(type.rawValue).font(.rowTitle).fixedSize()
                    .foregroundStyle(on ? Color.brandInk : Color.warmWhite)
                    .frame(maxWidth: .infinity, minHeight: Metric.tap).padding(.horizontal, 6)
                    .background(on ? Color.warmWhite : .clear, in: .rect(cornerRadius: Metric.buttonRadius))
                    .contentShape(.rect)
            }
            .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
        }
    }

    private func stationRow(_ label: String, _ station: Station, _ field: StationField) -> some View {
        let first = field == .from
        return Button { router.sheet = .stationPicker(field) } label: {
            HStack(spacing: 12) {
                RouteNode(isFirst: first, isLast: !first, color: .lime, background: .panel)
                VStack(alignment: .leading, spacing: 2) {
                    Text(label).font(.support).opacity(0.85)
                    Text(station.name).font(.system(.title2, weight: .bold)).multilineTextAlignment(.leading).contentTransition(.opacity)
                }
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .bottom) { if first { rule } }
            }
            .fixedSize(horizontal: false, vertical: true).contentShape(.rect)
        }
        .buttonStyle(.plain).accessibilityElement(children: .combine)
    }

    private func row(_ icon: String, _ text: String, _ sheet: SheetRoute) -> some View {
        Button { router.sheet = sheet } label: {
            HStack(spacing: 16) {
                Image(systemName: icon).font(.system(.title2)).frame(minWidth: 28).dynamicTypeSize(...DynamicTypeSize.accessibility1).accessibilityHidden(true)
                Text(text).font(.rowTitle).multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                Chevron()
            }
            .frame(minHeight: Metric.tap).padding(.vertical, 4).contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    private var rule: some View { Hairline(color: .warmWhite.opacity(0.35)) }

    private func warning(_ text: String) -> some View {
        Label(text, systemImage: "exclamationmark.triangle").font(.support).foregroundStyle(Color.amberOnPanel).padding(.top, 8)
    }
}

/// Outlined button for use on the pine panel.
struct PlannerPanelButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.rowTitle).foregroundStyle(Color.warmWhite)
            .frame(maxWidth: .infinity, minHeight: 50).padding(.horizontal, 12)
            .background(Color.warmWhite.opacity(configuration.isPressed ? 0.15 : 0), in: .rect(cornerRadius: Metric.buttonRadius))
            .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.warmWhite.opacity(0.7)))
            .contentShape(.rect).pressFeel(configuration.isPressed)
    }
}
