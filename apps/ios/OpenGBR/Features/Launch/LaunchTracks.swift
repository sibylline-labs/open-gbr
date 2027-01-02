import SwiftUI

/// Fine curved track lines across the foot of the launch screen. The lime one carries a dot.
struct LaunchTracks: View, Animatable {
    var progress: Double
    var animatableData: Double {
        get { progress }
        set { progress = newValue }
    }

    /// Start height, two control points and end height, as fractions of the screen.
    private static let lines: [(y0: CGFloat, c1: CGPoint, c2: CGPoint, y1: CGFloat)] = [
        (0.873, CGPoint(x: 0.45, y: 0.825), CGPoint(x: 0.55, y: 0.715), 0.682),
        (0.888, CGPoint(x: 0.42, y: 0.845), CGPoint(x: 0.62, y: 0.755), 0.731),
        (0.909, CGPoint(x: 0.35, y: 0.860), CGPoint(x: 0.65, y: 0.825), 0.828),
        (0.923, CGPoint(x: 0.35, y: 0.885), CGPoint(x: 0.65, y: 0.868), 0.873),
        (0.966, CGPoint(x: 0.25, y: 0.905), CGPoint(x: 0.55, y: 0.792), 0.778),
    ]

    var body: some View {
        Canvas { context, size in
            for (i, line) in Self.lines.enumerated() {
                let lime = i == Self.lines.count - 1
                func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * size.width, y: y * size.height) }
                var path = Path()
                path.move(to: at(0, line.y0))
                path.addCurve(to: at(1, line.y1), control1: at(line.c1.x, line.c1.y), control2: at(line.c2.x, line.c2.y))
                context.stroke(path.trimmedPath(from: 0, to: progress),
                               with: .color(lime ? .lime : .warmWhite.opacity(0.4)), lineWidth: lime ? 2 : 1)
                if lime, progress > 0.62, let dot = path.trimmedPath(from: 0, to: 0.62).currentPoint {
                    context.fill(Path(ellipseIn: CGRect(x: dot.x - 6, y: dot.y - 6, width: 12, height: 12)), with: .color(.lime))
                }
            }
        }
        .accessibilityHidden(true)
    }
}
