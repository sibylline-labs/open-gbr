import SwiftUI

/// One burst from the left edge. Removes itself when it has finished.
struct Confetti: View {
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    @State private var pieces = (0..<90).map { _ in Piece() }
    @State private var start = Date()
    @State private var finished = false
    private static let life = 3.2

    var body: some View {
        ZStack {
            if !finished && !system && !off {
                TimelineView(.animation) { timeline in
                    Canvas { context, size in
                        let now = timeline.date.timeIntervalSince(start)
                        for piece in pieces { piece.draw(in: context, size: size, time: now - piece.delay, life: Self.life - piece.delay) }
                    }
                }
            }
        }
        .ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
        .task {
            start = Date()
            try? await Task.sleep(for: .seconds(Self.life))
            finished = true
        }
    }

    private struct Piece {
        var delay = Double.random(in: 0...0.2)
        /// How far right it can drift, and its launch speed upwards, as shares of the screen.
        var reach = Double.random(in: 0.08...1.05)
        var lift = Double.random(in: 0.7...1.9)
        var startY = Double.random(in: 0.5...0.6)
        var angle = Double.random(in: 0...(2 * .pi))
        var spin = Double.random(in: -7...7)
        var flutter = Double.random(in: 5...12)
        var width = Double.random(in: 6...11)
        var height = Double.random(in: 5...15)
        var round = Int.random(in: 0..<5) == 0
        var color = [Color.lime, .lime, .lime, .pine, .pine, .pine, .warmWhite, .warmWhite, .amberOnPanel].randomElement()!

        func draw(in context: GraphicsContext, size: CGSize, time t: Double, life: Double) {
            guard t > 0, t < life else { return }
            // Exact path under gravity with linear drag, so a dropped frame never changes it.
            let drag = 2.0, fall = 0.48
            let slowed = 1 - exp(-drag * t)
            let x = reach * slowed
            let y = startY + fall * t - (lift + fall) / drag * slowed
            var c = context
            c.opacity = min(1, (life - t) / 0.6)
            c.translateBy(x: x * size.width - width, y: y * size.height)
            c.rotate(by: .radians(angle + spin * t))
            c.scaleBy(x: 1, y: cos(flutter * t + angle))
            let box = CGRect(x: -width / 2, y: -height / 2, width: width, height: round ? width : height)
            c.fill(round ? Path(ellipseIn: box) : Path(box), with: .color(color))
        }
    }
}
