import SwiftUI

/// X07.
struct OtherWalletsView: View {
    var body: some View {
        Screen(title: "Other wallets") {
            ValueRow(label: "Apple Wallet", value: TicketsSpecimen.url == nil ? "Not available" : "Selected tickets")
            Hairline()
            ValueRow(label: "Google Wallet", value: "Not available")
            Hairline()
            ValueRow(label: "Other wallets", value: "Not available")
            Hairline()
            Text("A saved pass or itinerary is not the same as an accepted ticket.")
        }
    }
}
