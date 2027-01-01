import SwiftUI

/// P08.
struct HelpView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        let booking = store.currentBooking ?? store.pastBookings.first
        Screen(title: "Help and claims") {
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Booking and tickets")
                if let booking {
                    link("Manage booking \(booking.reference)") { router.push(.manageBooking(booking.reference)) }
                } else {
                    link("Open tickets") { router.open(.tickets) }
                }
                link("Recover a missing ticket") { router.push(.ticketRecovery(nil)) }
            }
            VStack(alignment: .leading, spacing: 0) {
                SectionHeader(title: "Station access")
                link(Demo.eus.name) { router.push(.stationAccess(Demo.eus)) }
                link(Demo.bhm.name) { router.push(.stationAccess(Demo.bhm)) }
            }
            VStack(alignment: .leading, spacing: 8) {
                SectionHeader(title: "Delays and refunds")
                Text("Delay claims and unused ticket refunds are separate.").font(.support)
                Button("Create a support summary") { router.push(.supportSummary(booking?.reference)) }.buttonStyle(.primary)
            }
        }
    }

    @ViewBuilder private func link(_ title: String, action: @escaping () -> Void) -> some View {
        NavRow(title: title, action: action)
        Hairline()
    }
}
