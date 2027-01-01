import SwiftUI

/// H04. Changes which journey Home features, nothing else.
struct SwitchJourneySheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        SheetScreen(title: "Switch journey") {
            VStack(spacing: 0) {
                ForEach(store.upcomingBookings) { b in
                    let j = b.journey(store.currentDirection(b)) ?? b.outbound
                    let selected = b.reference == store.currentBooking?.reference
                    NavRow(icon: selected ? "checkmark.circle.fill" : "circle",
                           title: "\(Fmt.time(j.departure)) to \(j.to.name)",
                           detail: "\(Fmt.day(j.departure, now: store.state.now)), from \(j.from.name)") {
                        store.state.featured = b.reference
                        dismiss()
                    }
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    Hairline()
                }
            }
        }
    }
}
