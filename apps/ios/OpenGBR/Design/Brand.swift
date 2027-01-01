import SwiftUI

/// Rail symbol, traced from the supplied artwork (`Docs/logo-source.png`). Points use the artwork's pixel coordinates.
struct RailSymbol: Shape {
    static let aspect: CGFloat = 270 / 153
    func path(in r: CGRect) -> Path {
        func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: r.minX + (x - 84) / 270 * r.width, y: r.minY + (y - 533) / 153 * r.height)
        }
        var a = Path()
        a.move(to: p(84, 660))
        a.addLine(to: p(150, 563))
        a.addCurve(to: p(201, 533), control1: p(163, 543), control2: p(178, 533))
        a.addLine(to: p(328, 533))
        a.addLine(to: p(315, 552))
        a.addLine(to: p(254, 552))
        a.addCurve(to: p(219, 566), control1: p(238, 552), control2: p(228, 553))
        a.addLine(to: p(169, 637))
        a.addCurve(to: p(133, 660), control1: p(159, 651), control2: p(150, 660))
        a.closeSubpath()
        a.move(to: p(354, 559))
        a.addLine(to: p(288, 656))
        a.addCurve(to: p(237, 686), control1: p(275, 676), control2: p(260, 686))
        a.addLine(to: p(118, 686))
        a.addLine(to: p(131, 667))
        a.addLine(to: p(189, 667))
        a.addCurve(to: p(221, 658), control1: p(203, 667), control2: p(212, 666))
        a.addLine(to: p(274, 581))
        a.addCurve(to: p(312, 559), control1: p(284, 567), control2: p(296, 559))
        a.closeSubpath()
        return a
    }
}

/// Symbol and lettering in the artwork's proportions. `height` is the symbol's height.
struct Wordmark: View {
    var symbol = Color.accentInk
    var text = Color.accentInk
    var height: CGFloat = 26
    var body: some View {
        HStack(alignment: .top, spacing: height * 0.22) {
            RailSymbol().fill(symbol).frame(width: height * RailSymbol.aspect, height: height)
            Image("WordmarkText").resizable().scaledToFit().foregroundStyle(text)
                .frame(height: height * 0.987).padding(.top, height * 0.07)
        }
        .accessibilityElement(children: .ignore).accessibilityLabel("OpenGBR")
    }
}
