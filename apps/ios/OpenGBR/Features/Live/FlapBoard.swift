import SwiftUI

private enum Flap {
    /// Wide enough for "Birmingham New Street", the place most trains run to.
    static let columns = 21, statusColumn = 6
    /// Row height in cell widths: two lines of flaps and the gap between them.
    static let rowHeight: CGFloat = 3.3, lineStep: CGFloat = 1.75, cardHeight: CGFloat = 1.55
    static let step = 0.07, reel = Array("ABCDEFGHIJKLMNOPRSTUVWY0123456789")
    static let board = FlapBoard.background, card = Color(hex: 0x212121), lettering = Color(hex: 0xFF9D1E)
}

/// A station board drawn as an old split-flap sign. Rows keep their place, so a changed train flicks over where it is.
struct FlapBoard: View {
    /// The station screen is this colour all over, so the sign fills it.
    static let background = Color(hex: 0x0B0B0B)
    struct Train: Identifiable {
        var service: Service
        var time: Date
        var place: String
        var id: String { service.id }
    }
    var trains: [Train]
    var station: Station
    var arrivals: Bool
    var open: (Service) -> Void

    var body: some View {
        VStack(spacing: 14) {
            header
            ForEach(Array(trains.enumerated()), id: \.offset) { i, train in
                FlapRow(train: train, station: station, arrivals: arrivals, index: i) { open(train.service) }
            }
        }
    }

    private var header: some View {
        Canvas { ctx, size in
            let p = size.width / CGFloat(Flap.columns)
            func label(_ s: String, _ x: CGFloat, _ anchor: UnitPoint) {
                ctx.draw(Text(s).font(.system(size: p * 0.85, weight: .semibold)).foregroundStyle(Color.warmWhite),
                         at: CGPoint(x: x, y: size.height / 2), anchor: anchor)
            }
            label("Time", 0, .leading)
            label("Expected", p * CGFloat(Flap.statusColumn), .leading)
            label("Platform", size.width, .trailing)
        }
        .aspectRatio(CGFloat(Flap.columns) / 1.1, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

private struct FlapRow: View {
    var train: FlapBoard.Train
    var station: Station
    var arrivals: Bool
    var index: Int
    var action: () -> Void
    @Environment(AppStore.self) private var store

    var body: some View {
        let id = train.service.id
        let live = store.live(id), state = store.serviceState(id)
        let origin = station == train.service.origin
        let platform = live.cancelled ? nil : origin ? live.platform : train.service.stop(station.code)?.platform
        let status = switch state {
        case .onTime: "On time"
        case .late: store.expected(train.time, id).map { "Exp " + Fmt.time($0) } ?? "Delayed"
        case .cancelled: "Cancelled"
        case .unknown: "No estimate"
        }
        var notes: [String] = []
        if origin, let platform {
            if !live.platformConfirmed { notes.append("Platform \(platform), not confirmed") }
            else if let old = live.previousPlatform, old != platform { notes.append("Platform changed from \(old)") }
        }
        if train.service.isReplacementBus { notes.append("Replacement bus") }
        let spoken = ["\(Fmt.time(train.time)) \(arrivals ? "from" : "to") \(train.place)", state.label]
            + (status.hasPrefix("Exp ") ? ["Expected " + status.dropFirst(4)] : [])
            + (platform.map { ["Platform \($0)"] } ?? []) + notes

        return Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                FlapText(cells: cells(status, platform ?? ""), index: index)
                ForEach(notes, id: \.self) { Text($0).font(.support).foregroundStyle(Color.warmWhite) }
            }
            .frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
        .accessibilityLabel(spoken.joined(separator: ", "))
        .accessibilityAction(.default, action)
    }

    /// Time, status and platform on the first line, the place on the second.
    private func cells(_ status: String, _ platform: String) -> [Character] {
        func pad(_ s: String, _ n: Int) -> String { String(s.prefix(n)).padding(toLength: n, withPad: " ", startingAt: 0) }
        let end = String(platform.suffix(2))
        let first = pad(pad(Fmt.time(train.time), Flap.statusColumn) + status, Flap.columns - 2) + String(repeating: " ", count: 2 - end.count) + end
        var place = train.place.replacingOccurrences(of: "International", with: "Intl")
        // "London Liverpool Street" and "London St Pancras Intl" would lose their last letters.
        if place.count > Flap.columns { place = place.replacingOccurrences(of: "London ", with: "") }
        return Array((first + pad(place, Flap.columns)).uppercased())
    }
}

/// Two lines of flaps. Only the characters that changed turn over, a few letters at a time, then the drawing stops.
private struct FlapText: View {
    var cells: [Character]
    var index: Int
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    @State private var from = [Character](repeating: " ", count: Flap.columns * 2)
    @State private var start: Date?

    var body: some View {
        let still = system || off
        TimelineView(.animation(minimumInterval: 1 / 30, paused: start == nil)) { time in
            Canvas { ctx, size in
                let old = still ? cells : from
                let elapsed = start.map { time.date.timeIntervalSince($0) } ?? 0
                draw(ctx, size.width / CGFloat(Flap.columns), old, still ? 0 : elapsed)
            }
        }
        .aspectRatio(CGFloat(Flap.columns) / Flap.rowHeight, contentMode: .fit)
        .task(id: cells) {
            guard from != cells else { return }
            if !still {
                start = .now
                try? await Task.sleep(for: .seconds(delay(Flap.columns - 1) + 7 * Flap.step + 0.05))
                // A newer change has taken over and restarts the clock itself.
                if Task.isCancelled { return }
            }
            from = cells
            start = nil
        }
    }

    private func delay(_ column: Int) -> Double { Double(min(index, 8)) * 0.06 + Double(column) * 0.012 }

    /// The two letters a flap is between, and how far it has fallen (0 to 1).
    private func turn(_ i: Int, _ old: Character, _ elapsed: Double) -> (Character, Character, Double) {
        let new = cells[i], flips = 3 + (i * 7 + index * 5) % 5
        let t = (elapsed - delay(i % Flap.columns)) / Flap.step
        if old == new || t >= Double(flips) { return (new, new, 0) }
        if t <= 0 { return (old, old, 0) }
        let k = Int(t)
        func reel(_ k: Int) -> Character { Flap.reel[(i * 11 + index * 3 + k * 7) % Flap.reel.count] }
        return (k == 0 ? old : reel(k - 1), k == flips - 1 ? new : reel(k), t - Double(k))
    }

    private func draw(_ ctx: GraphicsContext, _ p: CGFloat, _ old: [Character], _ elapsed: Double) {
        var glyphs: [Character: GraphicsContext.ResolvedText] = [:]
        let w = p * 0.9, h = p * Flap.cardHeight, shape = Path(roundedRect: CGRect(x: 0, y: 0, width: w, height: h), cornerRadius: p * 0.12)
        let top = CGRect(x: 0, y: 0, width: w, height: h / 2), bottom = top.offsetBy(dx: 0, dy: h / 2)

        func card(_ c: Character, _ cell: GraphicsContext, clip: CGRect? = nil, fallen: Double = 1) {
            var g = cell
            // Squashing towards the hinge is what makes the half card look like it is falling.
            g.translateBy(x: 0, y: h / 2); g.scaleBy(x: 1, y: max(fallen, 0.01)); g.translateBy(x: 0, y: -h / 2)
            if let clip { g.clip(to: Path(clip)) }
            g.fill(shape, with: .color(Flap.card))
            guard c != " " else { return }
            let text = glyphs[c] ?? g.resolve(Text(String(c)).font(.system(size: p * 1.25, weight: .semibold).width(.condensed)).foregroundStyle(Flap.lettering))
            glyphs[c] = text
            g.draw(text, at: CGPoint(x: w / 2, y: h / 2))
        }

        for i in cells.indices {
            var cell = ctx
            cell.translateBy(x: CGFloat(i % Flap.columns) * p + (p - w) / 2, y: CGFloat(i / Flap.columns) * p * Flap.lineStep)
            let (a, b, q) = turn(i, old[i], elapsed)
            if a == b { card(b, cell) } else {
                card(b, cell, clip: top)
                card(a, cell, clip: bottom)
                if q < 0.5 { card(a, cell, clip: top, fallen: 1 - 2 * q) } else { card(b, cell, clip: bottom, fallen: 2 * q - 1) }
            }
            cell.fill(Path(CGRect(x: 0, y: h / 2 - 0.3, width: w, height: 0.6)), with: .color(Flap.board))
        }
    }
}
