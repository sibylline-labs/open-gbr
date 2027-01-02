import SwiftUI

struct DateTimeSheet: View {
    @Environment(AppStore.self) private var store
    @State private var draft: SearchDraft?

    private var d: SearchDraft { draft ?? store.state.draft }
    private var outwardChanged: Bool {
        d.timeMode != store.state.draft.timeMode || (d.timeMode != .now && d.date != store.state.draft.date)
    }
    private var returnInvalid: Bool {
        d.tripType == .returnTrip && d.returnDate <= (d.timeMode == .now ? store.state.now : d.date)
    }

    var body: some View {
        SheetScreen(title: "Date and time", confirm: "Done", confirmDisabled: returnInvalid, onConfirm: apply) {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(TimeMode.allCases) { mode in
                        SearchChoiceRow(title: mode.rawValue, selected: d.timeMode == mode) { edit { $0.timeMode = mode } }
                        Hairline()
                    }
                }
                if d.timeMode != .now {
                    ViewThatFits(in: .horizontal) {
                        HStack { dayButtons }
                        VStack { dayButtons }
                    }
                    picker(d.timeMode == .arriveBy ? "Arrive by" : "Depart after", \.date)
                }
                if d.tripType == .returnTrip {
                    SectionHeader(title: "Return")
                    picker("Return after", \.returnDate)
                    if returnInvalid {
                        Notice(kind: .problem, title: "Check the return", message: "The return must be after the outbound journey.")
                    }
                }
                Text("Times are UK time.").font(.support).foregroundStyle(Color.secondaryInk)
                SearchFareWarning(changed: outwardChanged)
            }
            .motion(d.timeMode).motion(returnInvalid)
        }
        .environment(\.timeZone, Demo.calendar.timeZone)
        .environment(\.calendar, Demo.calendar)
        .environment(\.locale, Locale(identifier: "en_GB"))
    }

    @ViewBuilder private var dayButtons: some View {
        ForEach([0, 1], id: \.self) { offset in
            let day = Demo.calendar.date(byAdding: .day, value: offset, to: store.state.now)!
            let on = Demo.calendar.isDate(d.date, inSameDayAs: day)
            Button {
                let time = Demo.calendar.dateComponents([.hour, .minute], from: d.date)
                edit { $0.date = max(Demo.calendar.date(bySettingHour: time.hour!, minute: time.minute!, second: 0, of: day)!, store.state.now) }
            } label: {
                Label(Fmt.day(day, now: store.state.now), systemImage: on ? "checkmark" : "calendar")
                    .contentTransition(.symbolEffect(.replace)).motion(on)
            }
            .buttonStyle(.secondary).accessibilityAddTraits(on ? .isSelected : [])
        }
    }

    private func picker(_ title: String, _ key: WritableKeyPath<SearchDraft, Date>) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.rowTitle)
            DatePicker(title, selection: Binding(get: { d[keyPath: key] }, set: { v in edit { $0[keyPath: key] = v } }),
                       in: store.state.now...)
                .labelsHidden().frame(minHeight: Metric.tap)
        }
    }

    private func edit(_ change: (inout SearchDraft) -> Void) {
        var copy = d
        change(&copy)
        draft = copy
    }

    private func apply() {
        var new = d
        if new.timeMode == .now { new.date = store.state.now }
        if outwardChanged {
            store.state.checkout = nil
        } else if new.returnDate != store.state.draft.returnDate {
            store.state.checkout?.inbound = nil
            store.state.checkout?.inboundFare = nil
        }
        store.state.draft = new
    }
}
