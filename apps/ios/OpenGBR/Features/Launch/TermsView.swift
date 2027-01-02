import SwiftUI

/// A06. Reached from Welcome and from Profile; Back returns to whichever it was.
struct TermsView: View {
    var body: some View {
        Screen(title: "Terms and privacy") {
            section("Tickets and travel", "This version of OpenGBR uses sample data. Tickets are not valid for travel.")
            section("Your privacy", "Your choices stay on this device. The app never asks for payment details, Railcard numbers or your location, and has no analytics.")
            section("Apple Wallet", "Apple Wallet asks before adding a pass.")
        }
    }

    private func section(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.sectionTitle).accessibilityAddTraits(.isHeader)
            Text(text)
            Hairline().padding(.top, 8)
        }
    }
}
