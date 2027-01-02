import SwiftUI

/// A02 artwork: a train crossing a viaduct in open countryside.
/// The landscape stretches to any size. The viaduct and train keep their proportions, drawn in a
/// 390 × 390 design space pinned to the bottom, and run on past it on wide screens.
struct WelcomeIllustration: View, Animatable {
    /// 0 is the train a short way back up the line, 1 is at rest.
    var arrival: Double = 1
    var animatableData: Double {
        get { arrival }
        set { arrival = newValue }
    }

    var body: some View {
        Canvas { context, size in
            landscape(context, size)
            let s = min(size.width, size.height) / 390
            var front = context
            front.translateBy(x: (size.width - 390 * s) / 2, y: size.height - 390 * s)
            front.scaleBy(x: s, y: s)
            viaduct(front)
            var moving = front
            // Along the slope of the deck, so the wheels stay near the track.
            moving.translateBy(x: 24 * (1 - arrival), y: -6 * (1 - arrival))
            train(moving)
            foreground(context, size, s)
        }
        .accessibilityHidden(true)
    }

    // MARK: Landscape

    private func landscape(_ c: GraphicsContext, _ size: CGSize) {
        let w = size.width, h = size.height
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * w, y: y * h) }
        c.fill(Path(CGRect(origin: .zero, size: size)), with: .color(Color(hex: 0xC3E0D9)))
        let sun = min(w, h) * 0.045
        c.fill(circle(p(0.81, 0.26), sun), with: .color(Color(hex: 0xF8DE6B)))

        /// A ridge running edge to edge through three curves, filled to the bottom.
        func ridge(_ y0: CGFloat, _ curves: [(CGFloat, CGFloat, CGFloat, CGFloat)], _ color: UInt32) {
            var path = Path()
            path.move(to: p(0, y0))
            for k in curves { path.addQuadCurve(to: p(k.2, k.3), control: p(k.0, k.1)) }
            path.addLine(to: p(1, 1)); path.addLine(to: p(0, 1)); path.closeSubpath()
            c.fill(path, with: .color(Color(hex: color)))
        }
        ridge(0.42, [(0.18, 0.34, 0.40, 0.41), (0.60, 0.46, 0.76, 0.39), (0.90, 0.34, 1, 0.38)], 0x93BDB2)
        ridge(0.43, [(0.25, 0.37, 0.50, 0.45), (0.70, 0.50, 0.86, 0.43), (0.95, 0.40, 1, 0.42)], 0x78A487)
        ridge(0.47, [(0.20, 0.39, 0.46, 0.47), (0.70, 0.56, 1, 0.45)], 0xA9BF67)
        ridge(0.55, [(0.30, 0.46, 0.58, 0.55), (0.80, 0.62, 1, 0.53)], 0xC0CB6E)
        ridge(0.57, [(0.22, 0.56, 0.48, 0.60), (0.75, 0.66, 1, 0.61)], 0x8DAA52)
        ridge(0.65, [(0.30, 0.60, 0.55, 0.68), (0.80, 0.74, 1, 0.67)], 0x6D9248)

        // Field boundaries.
        for (a, ctrl, b) in [(p(0.30, 0.47), p(0.48, 0.52), p(0.52, 0.60)), (p(0.62, 0.55), p(0.80, 0.55), p(1, 0.57)),
                             (p(0.0, 0.53), p(0.20, 0.53), p(0.34, 0.58)), (p(0.72, 0.48), p(0.70, 0.53), p(0.80, 0.61))] {
            var path = Path(); path.move(to: a); path.addQuadCurve(to: b, control: ctrl)
            c.stroke(path, with: .color(Color(hex: 0x668A45)), lineWidth: max(1, h * 0.004))
        }

        let u = min(w, h) / 390
        /// Rounded tree clumps: x and y as fractions, radius in design points.
        func trees(_ list: [(CGFloat, CGFloat, CGFloat)], _ dark: UInt32, _ light: UInt32) {
            for t in list { clump(c, p(t.0, t.1), t.2 * u, dark, light) }
        }
        trees([(0.34, 0.455, 7), (0.38, 0.465, 9), (0.42, 0.472, 7), (0.66, 0.50, 6), (0.70, 0.495, 8), (0.93, 0.47, 7), (0.97, 0.465, 9)], 0x3F6B46, 0x517D4C)
        trees([(0.01, 0.43, 20), (0.08, 0.41, 24), (0.15, 0.45, 19), (0.21, 0.49, 14), (0.02, 0.51, 22), (0.11, 0.52, 18)], 0x2C5539, 0x3D6A42)
        trees([(0.50, 0.585, 9), (0.55, 0.595, 12), (0.60, 0.59, 9), (0.86, 0.565, 10), (0.91, 0.575, 14), (0.98, 0.56, 17)], 0x325D3C, 0x467346)
        trees([(0.01, 0.62, 26), (0.09, 0.65, 22), (0.17, 0.67, 17), (0.96, 0.66, 20), (1.0, 0.63, 24)], 0x4B7A3E, 0x659348)
    }

    // MARK: Viaduct and train (design space)

    /// Height of the track at a design x. Falls away towards the viewer on the left.
    private func deck(_ x: CGFloat) -> CGFloat { 256 + 100 * pow(max(0, (400 - x) / 420), 1.7) }

    private func line(_ offset: CGFloat, from: CGFloat = -600, to: CGFloat = 1000) -> [CGPoint] {
        stride(from: from, through: to, by: 8).map { CGPoint(x: $0, y: deck($0) + offset) }
    }

    private func viaduct(_ c: GraphicsContext) {
        var wall = Path()
        wall.addLines(line(0) + [CGPoint(x: 1000, y: 460), CGPoint(x: -600, y: 460)])
        wall.closeSubpath()
        c.fill(wall, with: .color(Color(hex: 0xD6BD8A)))

        // Arches shrink with distance.
        var x: CGFloat = 112, span: CGFloat = 54
        while x < 1000 {
            let top = deck(x + span / 2) + 18
            func arch(_ inset: CGFloat) -> Path {
                let r = span / 2 - inset
                var a = Path()
                a.move(to: CGPoint(x: x + inset, y: 460))
                a.addLine(to: CGPoint(x: x + inset, y: top + span / 2))
                a.addArc(center: CGPoint(x: x + span / 2, y: top + span / 2), radius: r,
                         startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false)
                a.addLine(to: CGPoint(x: x + span - inset, y: 460))
                a.closeSubpath()
                return a
            }
            c.stroke(arch(-3), with: .color(Color(hex: 0xEBD7A8)), lineWidth: 4)
            c.fill(arch(0), with: .color(Color(hex: 0x9C8259)))
            var through = c
            through.clip(to: arch(0))
            through.fill(arch(0).applying(.init(translationX: span * 0.22, y: 5)), with: .color(Color(hex: 0x6F8F55)))
            clump(through, CGPoint(x: x + span * 0.7, y: top + span * 1.5), span * 0.34, 0x3F6A40, 0x55804A)
            x += span + max(9, span * 0.3)
            span = max(26, span * 0.9)
        }

        // Cornice, parapet and track bed.
        c.stroke(poly(line(11)), with: .color(Color(hex: 0xB59A69)), lineWidth: 3)
        c.stroke(poly(line(5)), with: .color(Color(hex: 0xEFDDB0)), lineWidth: 9)
        var bed = Path()
        let near = stride(from: CGFloat(-600), through: 112, by: 8).map { CGPoint(x: $0, y: deck($0) + (112 - $0) * 0.35) }
        bed.addLines(line(-4, to: 112) + near.reversed())
        bed.closeSubpath()
        c.fill(bed, with: .color(Color(hex: 0x7D6C51)))
        for k in [CGFloat(0.06), 0.14, 0.24] {
            let rail = stride(from: CGFloat(-600), through: 120, by: 8).map { CGPoint(x: $0, y: deck($0) - 2 + max(0, 112 - $0) * k) }
            c.stroke(poly(rail), with: .color(Color(hex: 0x3B342A)), lineWidth: 2)
        }
        c.stroke(poly(line(-2)), with: .color(Color(hex: 0x6F6149)), lineWidth: 3)
    }

    private func train(_ c: GraphicsContext) {
        func bottom(_ x: CGFloat) -> CGFloat { deck(x) - 7 }
        func height(_ x: CGFloat) -> CGFloat { 20 + 46 * pow(max(0, (420 - x) / 325), 1.4) }
        /// A point at x, a fraction of the way down the carriage side.
        func at(_ x: CGFloat, _ f: CGFloat) -> CGPoint { CGPoint(x: x, y: bottom(x) - height(x) * (1 - f)) }
        func band(_ x0: CGFloat, _ x1: CGFloat, _ f0: CGFloat, _ f1: CGFloat) -> Path {
            let xs = Array(stride(from: x0, to: x1, by: 6)) + [x1]
            var p = Path(); p.addLines(xs.map { at($0, f0) } + xs.reversed().map { at($0, f1) }); p.closeSubpath()
            return p
        }
        let end: CGFloat = 1000, cab: CGFloat = 156

        // Wheels sit under the body.
        var x: CGFloat = 108
        while x < 430 {
            let r = height(x) * 0.09
            c.fill(circle(CGPoint(x: x, y: bottom(x)), r), with: .color(Color(hex: 0x1B2523)))
            x += r * 3.2
        }

        var body = Path()
        body.move(to: at(cab, 0))
        for x in stride(from: cab + 8, through: end, by: 8) { body.addLine(to: at(x, 0)) }
        for x in stride(from: end, through: 96, by: -8) { body.addLine(to: at(x, 1)) }
        body.addQuadCurve(to: CGPoint(x: 76, y: bottom(84) - 17), control: CGPoint(x: 74, y: bottom(84) - 2))
        body.addCurve(to: at(cab, 0), control1: CGPoint(x: 84, y: bottom(84) - 40), control2: CGPoint(x: 116, y: at(cab, 0).y - 1))
        body.closeSubpath()
        c.fill(body, with: .color(Color(hex: 0x1C473E)))

        var side = c
        side.clip(to: body)
        side.fill(band(70, end, 0, 0.1), with: .color(Color(hex: 0x11332D)))
        side.fill(band(70, end, 0.52, 0.71), with: .color(Color(hex: 0xF2EEDD)))
        side.fill(band(70, end, 0.9, 1.05), with: .color(Color(hex: 0x10282A)))
        var w: CGFloat = 164
        while w < 440 {
            let width = height(w) * 0.27
            side.fill(band(w, w + width, 0.18, 0.43), with: .color(Color(hex: 0x0B2226)))
            side.stroke(band(w, w + width, 0.18, 0.43), with: .color(Color(hex: 0x6E9A97)), lineWidth: 0.6)
            w += width * 1.3
        }
        for joint in [CGFloat(214), 272, 318, 356, 388] {
            var j = Path(); j.move(to: at(joint, 0)); j.addLine(to: at(joint, 1))
            side.stroke(j, with: .color(Color(hex: 0x0A201D)), lineWidth: 1.6)
        }

        // Yellow nose and windscreen.
        var nose = Path()
        nose.move(to: CGPoint(x: 60, y: at(96, 0.34).y + 8))
        nose.addQuadCurve(to: at(150, 0.62), control: CGPoint(x: 112, y: at(112, 0.30).y))
        nose.addQuadCurve(to: at(132, 1.1), control: CGPoint(x: 150, y: at(150, 0.9).y))
        nose.addLine(to: CGPoint(x: 60, y: bottom(60) + 10))
        nose.closeSubpath()
        side.fill(nose, with: .color(Color(hex: 0xF3C73A)))
        var screen = Path()
        screen.move(to: CGPoint(x: 96, y: at(104, 0.34).y))
        screen.addQuadCurve(to: CGPoint(x: 140, y: at(140, 0.06).y), control: CGPoint(x: 110, y: at(116, 0.02).y))
        screen.addLine(to: CGPoint(x: 134, y: at(134, 0.34).y))
        screen.closeSubpath()
        side.fill(screen, with: .color(Color(hex: 0x0B2226)))
        c.fill(circle(CGPoint(x: 91, y: bottom(91) - 14), 2.6), with: .color(Color(hex: 0xFFF6D5)))
    }

    // MARK: Foreground

    private func foreground(_ c: GraphicsContext, _ size: CGSize, _ s: CGFloat) {
        // Low shrubs along the foot, leaving the arches clear.
        var x: CGFloat = 0, i = 0
        let radii: [CGFloat] = [27, 18, 23, 15, 21]
        while x < size.width + 30 * s {
            let edge = abs(x / size.width - 0.5) * 2 // 0 in the middle, 1 at the sides
            let r = radii[i % radii.count] * s * (0.55 + 0.6 * edge * edge)
            clump(c, CGPoint(x: x, y: size.height - 22 * s + 14 * s * (1 - edge)), r, i.isMultiple(of: 2) ? 0x2F5A36 : 0x4A773C,
                  i.isMultiple(of: 2) ? 0x41703F : 0x6B9646)
            x += r * 1.15
            i += 1
        }
    }

    // MARK: Helpers

    private func circle(_ centre: CGPoint, _ r: CGFloat) -> Path {
        Path(ellipseIn: CGRect(x: centre.x - r, y: centre.y - r, width: r * 2, height: r * 2))
    }
    private func poly(_ points: [CGPoint]) -> Path { var p = Path(); p.addLines(points); return p }
    private func clump(_ c: GraphicsContext, _ p: CGPoint, _ r: CGFloat, _ dark: UInt32, _ light: UInt32) {
        for (dx, dy, k) in [(0.0, 0.0, 1.0), (-0.8, 0.35, 0.7), (0.8, 0.3, 0.72), (0.1, 0.8, 0.85)] {
            c.fill(circle(CGPoint(x: p.x + r * dx, y: p.y + r * dy), r * k), with: .color(Color(hex: dark)))
        }
        for (dx, dy, k) in [(-0.2, -0.3, 0.55), (-0.85, 0.2, 0.35), (0.55, 0.05, 0.4)] {
            c.fill(circle(CGPoint(x: p.x + r * dx, y: p.y + r * dy), r * k), with: .color(Color(hex: light)))
        }
    }
}
