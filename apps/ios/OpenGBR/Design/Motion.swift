import SwiftUI

private struct MotionOffKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// The app's own Reduce motion switch, set in RootView. The iOS setting is read separately, so either one stops movement.
    var motionOff: Bool {
        get { self[MotionOffKey.self] }
        set { self[MotionOffKey.self] = newValue }
    }
}

/// Every duration in one place, for tuning.
extension Animation {
    static let change = Animation.easeOut(duration: 0.2)
    static let press = Animation.easeOut(duration: 0.15)
    static let enter = Animation.easeOut(duration: 0.25)
    static let draw = Animation.easeOut(duration: 0.4)
}

extension View {
    /// Animates whatever changes along with `value`.
    func motion(_ value: some Equatable) -> some View { modifier(MotionChange(value: value)) }
    /// A small dip while a button is held.
    func pressFeel(_ pressed: Bool) -> some View { modifier(PressFeel(pressed: pressed)) }
    /// Runs `animation` once when the view first appears; `content` gets false, then true.
    func entrance<V: View>(_ animation: Animation = .enter, @ViewBuilder _ content: @escaping (AnyView, Bool) -> V) -> some View {
        modifier(Entrance(animation: animation, effect: content))
    }
    /// Shakes, with an error tap, each time `attempts` goes up.
    func shake(_ attempts: Int) -> some View { modifier(Shake(attempts: attempts)) }
}

private struct MotionChange<V: Equatable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    var value: V
    func body(content: Content) -> some View { content.animation(system || off ? nil : .change, value: value) }
}

private struct PressFeel: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    var pressed: Bool
    func body(content: Content) -> some View {
        let still = system || off
        content.scaleEffect(pressed && !still ? 0.97 : 1).animation(still ? nil : .press, value: pressed)
    }
}

private struct Entrance<V: View>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    @State private var shown = false
    var animation: Animation
    var effect: (AnyView, Bool) -> V
    func body(content: Content) -> some View {
        effect(AnyView(content), shown || system || off)
            .onAppear { withAnimation(system || off ? nil : animation) { shown = true } }
    }
}

private struct Shake: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    var attempts: Int
    func body(content: Content) -> some View {
        content
            .keyframeAnimator(initialValue: 0.0, trigger: system || off ? 0 : attempts) { view, x in view.offset(x: x) } keyframes: { _ in
                LinearKeyframe(-6, duration: 0.05)
                LinearKeyframe(6, duration: 0.08)
                LinearKeyframe(-4, duration: 0.07)
                LinearKeyframe(0, duration: 0.05)
            }
            .sensoryFeedback(.error, trigger: attempts)
    }
}

/// The confirmation tick: the ring draws, then the check.
struct DrawnTick: View {
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    @State private var drawn = false
    var body: some View {
        let done = drawn || system || off
        ZStack {
            Circle().trim(from: 0, to: done ? 1 : 0).rotation(.degrees(-90))
                .stroke(Color.accentInk, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                .animation(.enter, value: done)
            Check().trim(from: 0, to: done ? 1 : 0)
                .stroke(Color.accentInk, style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
                .animation(.change.delay(0.2), value: done)
        }
        .frame(width: 48, height: 48).padding(2).accessibilityHidden(true)
        .onAppear { drawn = true }
        .sensoryFeedback(.success, trigger: drawn)
    }
    private struct Check: Shape {
        func path(in r: CGRect) -> Path {
            Path { p in
                p.move(to: CGPoint(x: r.width * 0.29, y: r.height * 0.52))
                p.addLine(to: CGPoint(x: r.width * 0.44, y: r.height * 0.67))
                p.addLine(to: CGPoint(x: r.width * 0.72, y: r.height * 0.36))
            }
        }
    }
}
