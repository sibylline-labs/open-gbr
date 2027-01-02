import SwiftUI
import CoreImage.CIFilterBuiltins

/// The ticket as the passenger sees it. One card per traveller and direction.
struct TicketCard: View {
    var booking: Booking
    var traveller: Traveller
    var direction: Direction = .outbound
    var expired = false

    private var journey: Journey { booking.journey(direction) ?? booking.outbound }
    private var seat: String { booking.party.firstIndex { $0.id == traveller.id }.map(booking.ticketsSeat) ?? booking.seat }
    private var passengerType: String { traveller.isChild ? "1 Child" : "1 Adult" }

    /// Everything on the card, as one sentence list for VoiceOver.
    var spokenLabel: String {
        let j = journey
        return """
        \(expired ? "Expired ticket" : "Ticket") for \(traveller.name), \(passengerType). \
        \(j.from.name) to \(j.to.name), \(Fmt.longDate(j.departure)). \
        Departs \(Fmt.time(j.departure)), arrives \(Fmt.time(j.arrival)). \
        Coach \(booking.coach), seat \(seat). Reference \(booking.reference). TEST / UNACCREDITED ISSUER. Not valid for travel.
        """
    }

    var body: some View {
        let j = journey
        VStack(spacing: 14) {
            HStack(alignment: .top) {
                Wordmark(symbol: .lime, text: .warmWhite, height: 24).padding(.top, 4)
                TicketField(label: "Date", value: "\(Fmt.shortDate(j.departure)) \(String(Demo.calendar.component(.year, from: j.departure)))", alignment: .trailing)
            }
            VStack(spacing: 0) {
                HStack(spacing: 12) {
                    TicketCaption(j.from.name)
                    Spacer(minLength: 0)
                    TicketCaption(j.to.name)
                }
                HStack {
                    Text(j.from.code)
                    Spacer(minLength: 8)
                    Image(systemName: "tram.fill").font(.system(size: 30))
                    Spacer(minLength: 8)
                    Text(j.to.code)
                }
                .font(.system(size: 56, weight: .light)).lineLimit(1).minimumScaleFactor(0.6)
            }
            divider
            HStack(alignment: .top, spacing: 12) {
                TicketField(label: "Departs", value: Fmt.time(j.departure))
                TicketField(label: "Arrives", value: Fmt.time(j.arrival))
                TicketField(label: "Day", value: String(Fmt.longDate(j.departure).prefix { $0 != " " }), alignment: .trailing)
            }
            HStack(alignment: .top, spacing: 12) {
                TicketField(label: "Passenger", value: traveller.name, detail: passengerType)
                TicketField(label: "Coach", value: booking.coach)
                TicketField(label: "Seat", value: seat, alignment: .trailing)
            }
            TicketDemoMark()
            code
        }
        .padding(20)
        .foregroundStyle(Color.warmWhite)
        .background(Color.panel, in: .rect(cornerRadius: Metric.panelRadius))
        .compositingGroup() // Lets the notches cut through to whatever is behind the card.
        .saturation(expired ? 0.15 : 1)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spokenLabel)
    }

    private var divider: some View {
        Line().stroke(Color.warmWhite.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
            .frame(height: 18)
            .overlay(alignment: .leading) { notch.offset(x: -29) }
            .overlay(alignment: .trailing) { notch.offset(x: 29) }
    }
    private var notch: some View { Circle().frame(width: 18, height: 18).blendMode(.destinationOut) }

    private var code: some View {
        VStack(spacing: 4) {
            TicketQR(text: "OPENGBR DEMO. TEST / UNACCREDITED ISSUER. NOT VALID FOR TRAVEL. \(booking.reference) \(journey.from.code)-\(journey.to.code)")
                .frame(width: 116, height: 116)
                .blur(radius: expired ? 5 : 0).opacity(expired ? 0.45 : 1)
            Text(booking.reference).font(.system(.footnote, design: .monospaced, weight: .medium)).foregroundStyle(.black)
        }
        .padding(10)
        .background(.white, in: .rect(cornerRadius: 8))
        .overlay {
            if expired {
                Text("EXPIRED").font(.system(size: 34, weight: .heavy)).kerning(2).fixedSize()
                    .padding(.horizontal, 14).padding(.vertical, 6)
                    .background(Color.pine, in: .rect(cornerRadius: 6))
                    .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.warmWhite, lineWidth: 3))
                    .rotationEffect(.degrees(-14))
            }
        }
    }

    private struct Line: Shape {
        func path(in r: CGRect) -> Path {
            Path { $0.move(to: CGPoint(x: r.minX, y: r.midY)); $0.addLine(to: CGPoint(x: r.maxX, y: r.midY)) }
        }
    }
}

/// Small lime capitals above a value on a ticket.
struct TicketCaption: View {
    var text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Text(text.uppercased()).font(.system(.caption, weight: .semibold)).foregroundStyle(Color.lime)
            .lineLimit(1).minimumScaleFactor(0.7)
    }
}

struct TicketField: View {
    var label: String
    var value: String
    var detail: String?
    var alignment = HorizontalAlignment.leading
    var body: some View {
        VStack(alignment: alignment, spacing: 1) {
            TicketCaption(label)
            Text(value).font(.system(.title3)).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
            if let detail { Text(detail).font(.support) }
        }
        .frame(maxWidth: .infinity, alignment: Alignment(horizontal: alignment, vertical: .top))
    }
}

/// Stays on every face of the ticket.
struct TicketDemoMark: View {
    var body: some View {
        VStack(spacing: 1) {
            Text("TEST / UNACCREDITED ISSUER").font(.rowTitle)
            Text("Not valid for travel").font(.support)
        }
        .multilineTextAlignment(.center).lineLimit(2).minimumScaleFactor(0.8)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, 12).padding(.vertical, 5)
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.warmWhite.opacity(0.6)))
    }
}

/// Its own view, so the image is made again only when the text changes.
private struct TicketQR: View {
    private static let context = CIContext()
    var text: String
    var body: some View {
        if let image { Image(decorative: image, scale: 1).interpolation(.none).resizable().scaledToFit() }
    }
    private var image: CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        return filter.outputImage.flatMap { Self.context.createCGImage($0, from: $0.extent) }
    }
}
