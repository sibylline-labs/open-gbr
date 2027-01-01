import SwiftUI
import PassKit

struct ConfirmationView: View {
    var reference: String
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var celebrating = false
    /// Arrivals already celebrated. The booking time keeps a reused reference separate.
    private static var celebrated: Set<String> = []

    var body: some View {
        Screen(title: "Confirmation") {
            if let b = store.booking(reference) {
                content(b)
            } else {
                Notice(title: "Booking not found", message: "Go back to Home and check your tickets.", action: "Back to Home", onAction: home)
            }
        }
        .overlay { if celebrating { Confetti() } }
        .onAppear {
            guard let b = store.booking(reference), isNew(b) else { return }
            Self.celebrated.insert(key(b))
            celebrating = true
        }
    }

    private func key(_ b: Booking) -> String { "\(b.reference) \(b.bookedAt.timeIntervalSince1970)" }
    private func isNew(_ b: Booking) -> Bool { !Self.celebrated.contains(key(b)) }

    @ViewBuilder private func content(_ b: Booking) -> some View {
        let ready = b.ticketState == .ready
        HStack(spacing: 12) {
            DrawnTick()
            Text("You’re going to \(place(b.outbound.to))").font(.screenTitle).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        }
        if ready, let traveller = b.party.first {
            SpinningTicket(booking: b, traveller: traveller, arriving: isNew(b))
                .frame(maxWidth: 420).frame(maxWidth: .infinity)
            if b.tickets.count > 1 {
                HeadingButton(title: "View all \(b.tickets.count) tickets", alignment: .center) { router.ticket = b.tickets.first }
                    .frame(maxWidth: .infinity).padding(.vertical, -10)
            }
            if TicketsSpecimen.url != nil && store.matchesSpecimen(b) && !store.specimenExpired() {
                AddToWalletButton { router.sheet = .walletHandoff(b.reference) }
                    .frame(maxWidth: .infinity, minHeight: 50).fixedSize(horizontal: false, vertical: true)
            }
        } else {
            Notice(title: "Your ticket isn’t ready to show", message: "Check its status to see what to do next.",
                   action: "Check ticket status") { router.push(.ticketRecovery(b.reference)) }
        }
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { journeyButton(b); doneButton }
            VStack(spacing: 12) { journeyButton(b); doneButton }
        }
    }

    private func journeyButton(_ b: Booking) -> some View {
        Button("View journey") { router.popToRoot(); router.open(.trips, .bookedTrip(b.reference)) }.buttonStyle(.secondary)
    }
    private var doneButton: some View { Button("Done", action: home).buttonStyle(.primary) }

    /// The city, where the station name is longer than people would say.
    private func place(_ s: Station) -> String { s == Demo.bhm ? "Birmingham" : s == Demo.eus ? "London" : s.name }

    private func home() { router.popToRoot(); router.open(.home) }
}

/// A ticket that spins when dragged sideways and settles on the nearest face.
private struct SpinningTicket: View {
    var booking: Booking
    var traveller: Traveller
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    @State private var angle: Double
    @State private var tilt = 0.0
    @State private var grabbed = 0.0
    @State private var onScreen = OnScreenAngle()

    init(booking: Booking, traveller: Traveller, arriving: Bool) {
        self.booking = booking
        self.traveller = traveller
        _angle = State(initialValue: arriving ? -180 : 0)
    }

    private var still: Bool { system || off }
    private var showsBack: Bool { Int((angle / 180).rounded()) % 2 != 0 }

    var body: some View {
        let front = TicketCard(booking: booking, traveller: traveller)
        let back = TicketBack(booking: booking)
        front
            .modifier(Spin(angle: angle, tilt: tilt, onScreen: onScreen, back: back))
            .overlay { SidewaysPan(began: grab, moved: turn, ended: release) }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(showsBack ? back.spokenLabel : front.spokenLabel)
            .accessibilityAction(named: "Turn ticket over") {
                withAnimation(still ? nil : .spring(duration: 0.8)) { angle = ((angle / 180).rounded() + 1) * 180 }
            }
            .onAppear {
                guard angle == -180 else { return }
                withAnimation(still ? nil : .spring(duration: 1.5, bounce: 0.2).delay(0.25)) { angle = 0 }
            }
    }

    /// Picks the ticket up where it is drawn, which may be part way through a spin.
    private func grab() {
        guard !still else { return }
        angle = onScreen.angle
        grabbed = angle
    }
    private func turn(_ moved: CGPoint) {
        guard !still else { return }
        angle = grabbed + moved.x * 0.55
        tilt = min(10, max(-10, -moved.y * 0.08))
    }
    private func release(_ moved: CGPoint, _ velocity: CGPoint) {
        guard !still else {
            if abs(moved.x) > 50 { angle += moved.x > 0 ? 180 : -180 }
            return
        }
        let speed = min(1400, max(-1400, velocity.x * 0.55))
        let target = ((angle + speed * 0.3) / 180).rounded() * 180
        let distance = target - angle
        withAnimation(.interpolatingSpring(mass: 1, stiffness: 38, damping: 9.5, initialVelocity: abs(distance) > 0.5 ? speed / distance : 0)) { angle = target }
        withAnimation(.spring(duration: 0.6)) { tilt = 0 }
    }
}

/// The angle being drawn now. Not observed: it is written while drawing.
private final class OnScreenAngle { var angle = 0.0 }

/// Animatable, so the face changes at the moment the card is edge on.
private struct Spin<Back: View>: ViewModifier, Animatable {
    var angle: Double
    var tilt: Double
    var onScreen: OnScreenAngle
    var back: Back
    var animatableData: AnimatablePair<Double, Double> {
        get { AnimatablePair(angle, tilt) }
        set { angle = newValue.first; tilt = newValue.second }
    }
    func body(content: Content) -> some View {
        let _ = onScreen.angle = angle
        let backFacing = cos(angle * .pi / 180) < 0
        content.opacity(backFacing ? 0 : 1)
            .overlay { back.scaleEffect(x: -1).opacity(backFacing ? 1 : 0) }
            .rotation3DEffect(.degrees(angle), axis: (x: 0, y: 1, z: 0), perspective: 0.45)
            .rotation3DEffect(.degrees(tilt), axis: (x: 1, y: 0, z: 0), perspective: 0.45)
    }
}

private struct TicketBack: View {
    var booking: Booking
    private var details: [(label: String, value: String)] {
        let fare = booking.fare(.outbound)
        var rows = [("Reference", booking.reference), ("Ticket", (fare?.travelClass ?? booking.travelClass).label(booking.fareName))]
        if let fare { rows += [("Trains", fare.permitted), ("Refunds", fare.refund), ("Changes", fare.change)] }
        return rows
    }
    var spokenLabel: String {
        "Back of ticket. " + details.map { "\($0.label): \($0.value)" }.joined(separator: ". ") + ". TEST / UNACCREDITED ISSUER. Not valid for travel."
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            RailSymbol().fill(Color.lime).aspectRatio(RailSymbol.aspect, contentMode: .fit)
                .frame(maxWidth: 220).frame(maxWidth: .infinity, maxHeight: .infinity)
            ForEach(details, id: \.label) { row in
                VStack(alignment: .leading, spacing: 1) {
                    TicketCaption(row.label)
                    Text(row.value).font(.support).lineLimit(2).minimumScaleFactor(0.7)
                }
            }
            TicketDemoMark().frame(maxWidth: .infinity).padding(.top, 4)
        }
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .foregroundStyle(Color.warmWhite)
        .background(Color.panel, in: .rect(cornerRadius: Metric.panelRadius))
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    }
}

/// UIKit, because a SwiftUI drag cannot decline vertical movement and would block the scroll view.
private struct SidewaysPan: UIViewRepresentable {
    var began: () -> Void
    var moved: (CGPoint) -> Void
    var ended: (CGPoint, CGPoint) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        let pan = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.pan))
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        view.addGestureRecognizer(pan)
        return view
    }
    func updateUIView(_ view: UIView, context: Context) { context.coordinator.parent = self }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var parent: SidewaysPan
        init(_ parent: SidewaysPan) { self.parent = parent }

        @objc func pan(_ g: UIPanGestureRecognizer) {
            let moved = g.translation(in: g.view)
            switch g.state {
            case .began: parent.began(); parent.moved(moved)
            case .changed: parent.moved(moved)
            case .ended: parent.ended(moved, g.velocity(in: g.view))
            case .cancelled: parent.ended(.zero, .zero)
            default: break
            }
        }
        /// Leaves the screen edge to the swipe back.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { touch.location(in: nil).x > 30 }
        func gestureRecognizerShouldBegin(_ g: UIGestureRecognizer) -> Bool {
            guard let v = (g as? UIPanGestureRecognizer)?.velocity(in: g.view) else { return false }
            return abs(v.x) > abs(v.y)
        }
        /// Scrolling, and the iOS 26 swipe back from anywhere, wait until this drag has declined.
        func gestureRecognizer(_ g: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && !(other is UIScreenEdgePanGestureRecognizer)
        }
    }
}

private struct AddToWalletButton: UIViewRepresentable {
    var action: () -> Void
    func makeUIView(context: Context) -> PKAddPassButton {
        let button = PKAddPassButton(addPassButtonStyle: .blackOutline)
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return button
    }
    func updateUIView(_ button: PKAddPassButton, context: Context) {}
}
