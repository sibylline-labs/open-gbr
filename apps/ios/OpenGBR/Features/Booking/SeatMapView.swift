import SwiftUI

/// The whole train from above, nose first. Saves one seat for each traveller on the first outbound train.
struct SeatMapView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        if let c = store.state.checkout {
            SeatPicker(checkout: c)
        } else {
            Screen(title: "Choose seats") {
                Notice(title: "No train chosen", message: "Choose a train and fare first.", action: "Back to Home") {
                    router.popToRoot(); router.open(.home)
                }
            }
        }
    }
}

// MARK: Wording shared with Fares, Review and Checkout

extension [SeatChoice] {
    /// "Coach C, seats 24, 25"
    var summary: String {
        "Coach \(first?.coach ?? ""), \(count == 1 ? "seat" : "seats") \(map { String($0.number) }.joined(separator: ", "))"
    }
    var pence: Int { reduce(0) { $0 + $1.pence } }
}

extension Checkout {
    /// Says which train the seats are on, when the trip has more than one.
    var seatScope: String? {
        if outbound.changes > 0 {
            return "Seats are for your first train, to \(outbound.legs[0].to.name). Seats on your other trains are allocated for you."
        }
        return tripType == .single ? nil : "Seats are for your outbound train. Seats on your return are allocated for you."
    }
}

extension SeatMap {
    /// The lowest price of a free seat in one class.
    func cheapest(_ c: TravelClass) -> Int? {
        coaches.filter { $0.travelClass == c }.flatMap { $0.rows.joined() }.filter { !$0.isReserved }.map(\.pence).min()
    }
}

private extension SeatMap.Coach {
    var free: Int { rows.joined().filter { !$0.isReserved }.count }
    var anchor: String { "coach-" + letter }
}

private extension SeatMap.Seat {
    var place: String { (isWindow ? "window" : "aisle") + (isTable ? ", table" : "") }
}

// MARK: Picker

private struct SeatPicker: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var system
    @Environment(\.motionOff) private var off
    private let checkout: Checkout
    @State private var map: SeatMap
    /// Oldest first, all in one coach.
    @State private var picks: [SeatMap.Seat]
    @State private var current: String

    init(checkout: Checkout) {
        self.checkout = checkout
        let map = SeatMap(serviceID: checkout.outbound.legs[0].service.id)
        let open = map.coaches.filter { $0.travelClass == checkout.fare.travelClass }
        let free = open.flatMap { $0.rows.joined() }.filter { !$0.isReserved }
        let saved = checkout.seatChoices.compactMap { s in free.first { $0.id == s.id } }
        let kept = saved.count == checkout.party.count ? saved : []
        _map = State(initialValue: map)
        _picks = State(initialValue: kept)
        _current = State(initialValue: kept.first?.coach ?? open.first { $0.free > 0 }?.letter ?? map.coaches[0].letter)
    }

    private var needed: Int { checkout.party.count }
    private var fareClass: TravelClass { checkout.fare.travelClass }

    var body: some View {
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                header(proxy)
                ScrollView {
                    train
                        .padding(.horizontal, Metric.gutter).padding(.vertical, 20)
                        .frame(maxWidth: 440).frame(maxWidth: .infinity)
                        .entrance { view, shown in view.offset(y: shown ? 0 : 24).opacity(shown ? 1 : 0) }
                }
                .coordinateSpace(.named("train"))
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if !picks.isEmpty { bar.transition(.move(edge: .bottom)) }
                }
            }
            .task {
                proxy.scrollTo("coach-" + current, anchor: .top)
                // Opens on the row chosen last time. Rows are lazy, so the coach has to be drawn before its row can be found.
                try? await Task.sleep(for: .milliseconds(50))
                if let seat = picks.first, let row = map.coaches.first(where: { $0.letter == seat.coach })?.rows.first(where: { $0.contains(seat) }) {
                    proxy.scrollTo(row[0].id, anchor: .center)
                }
            }
        }
        .background(Color.page).foregroundStyle(Color.ink)
        .navigationTitle("Choose seats").navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Skip") { save([]) }.accessibilityLabel("Skip, no seat preference")
            }
        }
        .sensoryFeedback(.selection, trigger: picks)
    }

    // MARK: Pinned header

    private func header(_ proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(needed == 1 ? "Choose your seat on the \(Fmt.time(checkout.outbound.departure))"
                 : "Choose \(needed) seats in one coach on the \(Fmt.time(checkout.outbound.departure))").font(.rowTitle)
            if let scope = checkout.seatScope { Text(scope).font(.support).foregroundStyle(Color.secondaryInk) }
            HStack(spacing: 4) {
                ForEach(map.coaches) { c in
                    let on = c.letter == current
                    Button {
                        withAnimation(system || off ? nil : .easeInOut(duration: 0.45)) { proxy.scrollTo(c.anchor, anchor: .top) }
                    } label: {
                        VStack(spacing: 0) {
                            Text(c.letter).font(.rowTitle)
                            Text(c.travelClass == .first ? "1st" : "Std").font(.system(.caption2, weight: .semibold))
                        }
                        .foregroundStyle(on ? Color.page : c.travelClass == fareClass ? .ink : .secondaryInk)
                        .frame(maxWidth: .infinity, minHeight: Metric.tap)
                        .background(on ? Color.accentInk : .clear, in: .rect(cornerRadius: 10))
                        .overlay(RoundedRectangle(cornerRadius: 10).stroke(on ? .clear : c.travelClass == fareClass ? Color.outline : .hairline))
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Coach \(c.letter), \(c.travelClass.rawValue)\(c.isQuiet ? ", quiet coach" : ""), \(c.free) seats free")
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge).motion(current)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 14) { legend }
                VStack(alignment: .leading, spacing: 4) { HStack(spacing: 14) { legendStart }; HStack(spacing: 14) { legendEnd } }
            }
            .accessibilityHidden(true)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, Metric.gutter).padding(.vertical, 8)
        .frame(maxWidth: Metric.maxContent, alignment: .leading).frame(maxWidth: .infinity)
        .overlay(alignment: .bottom) { Hairline() }
    }

    @ViewBuilder private var legend: some View { legendStart; legendEnd }
    @ViewBuilder private var legendStart: some View { key(.available, "Available"); key(.reserved, "Taken") }
    @ViewBuilder private var legendEnd: some View {
        key(.selected, "Yours"); key(.otherClass, fareClass == .first ? "Standard" : "First Class")
    }
    private func key(_ state: SeatIcon.Mode, _ text: String) -> some View {
        HStack(spacing: 5) {
            SeatIcon(mode: state, size: 20)
            Text(text).font(.system(.footnote)).fixedSize()
        }
    }

    // MARK: Train

    private var train: some View {
        // Coaches are laid out in full and their rows are lazy, so a jump always lands in the right place.
        VStack(spacing: 0) {
            TrainEnd().accessibilityElement(children: .ignore).accessibilityLabel("Front of the train")
            ForEach(Array(map.coaches.enumerated()), id: \.element.id) { i, coach in
                if i > 0 { Gangway() }
                CoachCar(coach: coach, fareClass: fareClass, picked: Set(picks.filter { $0.coach == coach.letter }.map(\.id)),
                         isFirst: i == 0, isLast: i == map.coaches.count - 1, onTap: tap)
                    .equatable()
                    .background {
                        GeometryReader { g in
                            let f = g.frame(in: .named("train"))
                            Color.clear.onChange(of: f.minY <= 100 && f.maxY > 100) { _, here in if here { current = coach.letter } }
                        }
                    }
                    .id(coach.anchor)
            }
            TrainEnd(rear: true).accessibilityHidden(true)
        }
    }

    private func tap(_ seat: SeatMap.Seat) {
        withAnimation(system || off ? nil : .spring(duration: 0.35, bounce: 0.4)) { picks = Self.toggled(picks, seat, limit: needed) }
    }

    /// A tap takes a seat back, starts again in another coach, or adds it and lets the oldest go once everyone has one.
    static func toggled(_ picks: [SeatMap.Seat], _ seat: SeatMap.Seat, limit: Int) -> [SeatMap.Seat] {
        if picks.contains(seat) { return picks.filter { $0 != seat } }
        let same = picks.filter { $0.coach == seat.coach }
        return Array((same + [seat]).suffix(limit))
    }

    // MARK: Bottom bar

    private var bar: some View {
        let choices = picks.map(\.choice), missing = needed - picks.count
        let even = Set(choices.map(\.pence)).count == 1
        return VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) { barText(choices, even); Spacer(minLength: 12); barTotal(choices) }
                VStack(alignment: .leading, spacing: 4) { barText(choices, even); barTotal(choices) }
            }
            .accessibilityElement(children: .combine)
            Button(missing > 0 ? "Choose \(missing) more \(missing == 1 ? "seat" : "seats")" : needed == 1 ? "Select seat" : "Confirm seats") { save(choices) }
                .buttonStyle(.primary).disabled(missing != 0)
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .padding(.horizontal, Metric.gutter).padding(.vertical, 12)
        .frame(maxWidth: Metric.maxContent).frame(maxWidth: .infinity)
        .background(Color.page).overlay(alignment: .top) { Hairline() }
    }

    private func barText(_ choices: [SeatChoice], _ even: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(choices.summary + (needed == 1 ? " · \(picks[0].place)" : "")).font(.rowTitle)
            if needed > 1, let last = picks.last {
                Text("Seat \(last.number) · \(last.place) · \(Fmt.money(last.pence))").font(.support)
            }
            Text(even ? "\(Fmt.money(choices[0].pence)) per passenger" : "\(choices.count) seats in total")
                .font(.support).foregroundStyle(Color.secondaryInk)
        }
    }

    private func barTotal(_ choices: [SeatChoice]) -> some View {
        Text(Fmt.money(choices.pence)).font(.timeText).contentTransition(.numericText()).fixedSize()
            .accessibilityLabel("Total \(Fmt.money(choices.pence))")
    }

    private func save(_ choices: [SeatChoice]) {
        store.state.checkout?.seatChoices = choices
        router.pop()
    }
}

// MARK: Drawing

/// One carriage: shell, doors, name and seats. Equatable so a tap redraws only the coach it changed.
private struct CoachCar: View, Equatable {
    var coach: SeatMap.Coach
    var fareClass: TravelClass
    var picked: Set<String>
    var isFirst: Bool
    var isLast: Bool
    var onTap: (SeatMap.Seat) -> Void

    static func == (a: Self, b: Self) -> Bool { a.coach.id == b.coach.id && a.fareClass == b.fareClass && a.picked == b.picked }

    private static let rowHeight: CGFloat = 52, tableHeight: CGFloat = 26, aisle: CGFloat = 32
    private var open: Bool { coach.travelClass == fareClass }
    /// The first row of a facing pair looks back over the table at the next one.
    private func facesBack(_ i: Int) -> Bool { coach.rows[i][0].isTable && (i == 0 || !coach.rows[i - 1][0].isTable) }

    var body: some View {
        let tables = coach.rows.indices.filter(facesBack).count
        let shell = UnevenRoundedRectangle(topLeadingRadius: isFirst ? 0 : 20, bottomLeadingRadius: isLast ? 0 : 20,
                                           bottomTrailingRadius: isLast ? 0 : 20, topTrailingRadius: isFirst ? 0 : 20)
        VStack(spacing: 0) {
            title.padding(.horizontal, 16).padding(.top, 14)
            doors
            LazyVStack(spacing: 0) {
                ForEach(Array(coach.rows.enumerated()), id: \.element[0].id) { i, row in
                    VStack(spacing: 0) {
                        seats(row, facesBack: facesBack(i))
                        if facesBack(i) { table(row) }
                    }
                }
            }
            .frame(height: CGFloat(coach.rows.count) * Self.rowHeight + CGFloat(tables) * Self.tableHeight, alignment: .top)
            doors
        }
        .background(Color.surface, in: shell)
        .overlay(shell.stroke(Color.outline, lineWidth: 2).allowsHitTesting(false))
    }

    private var title: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) { name; Spacer(minLength: 8); facts }
            VStack(alignment: .leading, spacing: 4) { name; facts }.frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }
    private var name: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text("Coach \(coach.letter)").font(.sectionTitle)
            Text(coach.travelClass.rawValue).font(.support).foregroundStyle(Color.secondaryInk)
        }
        .fixedSize()
    }
    @ViewBuilder private var facts: some View {
        HStack(spacing: 8) {
            if coach.isQuiet {
                Label("Quiet coach", systemImage: "speaker.slash").font(.system(.footnote, weight: .semibold))
                    .padding(.horizontal, 8).padding(.vertical, 3).overlay(Capsule().stroke(Color.outline))
            } else {
                Text("\(coach.free) free").font(.support).foregroundStyle(Color.secondaryInk)
            }
        }
        .fixedSize()
    }

    /// The vestibule, with a door on each side.
    private var doors: some View {
        HStack {
            door
            Spacer()
            door
        }
        .frame(height: 48).accessibilityHidden(true)
    }
    private var door: some View {
        VStack(spacing: 2) { Rectangle(); Rectangle() }.foregroundStyle(Color.accentInk).frame(width: 6, height: 32)
    }

    private func seats(_ row: [SeatMap.Seat], facesBack: Bool) -> some View {
        HStack(spacing: 0) {
            window
            cell(row, 0, facesBack)
            cell(row, 1, facesBack)
            Text("\(row[0].row)").font(.system(size: 12, weight: .medium)).monospacedDigit().foregroundStyle(Color.secondaryInk)
                .frame(width: Self.aisle).accessibilityHidden(true)
            cell(row, 2, facesBack)
            cell(row, 3, facesBack)
            window
        }
        .frame(height: Self.rowHeight)
    }

    private var window: some View {
        Capsule().fill(Color.outline.opacity(0.6)).frame(width: 3, height: 30).padding(.horizontal, 4).accessibilityHidden(true)
    }

    /// The whole cell is the tap area, wider than the seat drawn in it.
    @ViewBuilder private func cell(_ row: [SeatMap.Seat], _ column: Int, _ facesBack: Bool) -> some View {
        if let seat = row.first(where: { $0.column == column }) {
            let mine = picked.contains(seat.id)
            Button { onTap(seat) } label: {
                SeatIcon(mode: !open ? .otherClass : seat.isReserved ? .reserved : mine ? .selected : .available,
                         number: seat.number, facesBack: facesBack)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(.rect)
            }
            .buttonStyle(SeatPress()).disabled(!open || seat.isReserved)
            .accessibilityLabel("Seat \(seat.number), coach \(seat.coach), \(seat.place), \(Fmt.money(seat.pence)), "
                                + (!open ? "\(coach.travelClass.rawValue) only" : seat.isReserved ? "taken" : mine ? "chosen" : "available"))
            .accessibilityAddTraits(mine ? .isSelected : [])
        } else {
            Color.clear.accessibilityHidden(true)
        }
    }

    private func table(_ row: [SeatMap.Seat]) -> some View {
        HStack(spacing: 0) {
            HStack(spacing: 0) {
                top
                if row.count == 3 { Color.clear }
            }
            Color.clear.frame(width: Self.aisle)
            top
        }
        .padding(.horizontal, 11).frame(height: Self.tableHeight).accessibilityHidden(true)
    }
    private var top: some View {
        RoundedRectangle(cornerRadius: 5).fill(Color.avatar).overlay(RoundedRectangle(cornerRadius: 5).stroke(Color.outline))
            .padding(.horizontal, 8).padding(.vertical, 3).opacity(open ? 1 : 0.45)
    }
}

/// Leaves a disabled seat as drawn, because its own look already says why.
private struct SeatPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.pressFeel(configuration.isPressed) }
}

/// A seat from above. Fill, outline and symbol all change with its state, not only colour.
private struct SeatIcon: View {
    enum Mode { case available, reserved, selected, otherClass }
    var mode: Mode
    var number: Int?
    var facesBack = false
    var size: CGFloat = 44

    var body: some View {
        ZStack {
            SeatShape().fill(fill)
                .overlay(SeatShape().stroke(line, style: StrokeStyle(lineWidth: number == nil ? 1 : 1.5, dash: mode == .otherClass ? [3, 2] : [])))
                .rotationEffect(.degrees(facesBack ? 180 : 0))
            mark.offset(y: size * (facesBack ? 0.125 : -0.125))
        }
        .frame(width: size, height: size)
        .opacity(mode == .otherClass ? 0.5 : 1)
        .scaleEffect(mode == .selected && number != nil ? 1.1 : 1)
    }

    @ViewBuilder private var mark: some View {
        switch mode {
        case .selected: Image(systemName: "checkmark").font(.system(size: size * 0.38, weight: .black)).foregroundStyle(Color.brandInk)
        case .reserved: Image(systemName: "xmark").font(.system(size: size * 0.3, weight: .bold)).foregroundStyle(Color.secondaryInk)
        case .available, .otherClass:
            if let number { Text("\(number)").font(.system(size: 15, weight: .semibold)).monospacedDigit().foregroundStyle(Color.ink) }
        }
    }
    private var fill: Color {
        switch mode {
        case .available: .page
        case .reserved: .hairline
        case .selected: .lime
        case .otherClass: .clear
        }
    }
    private var line: Color {
        switch mode {
        case .available: .accentInk
        case .reserved: .clear
        case .selected: .brandInk
        case .otherClass: .outline
        }
    }
}

/// Cushion, two armrests and the backrest behind. Faces up the page.
private struct SeatShape: Shape {
    func path(in r: CGRect) -> Path {
        let s = r.width / 44
        func box(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat, _ radius: CGFloat, _ p: inout Path) {
            p.addRoundedRect(in: CGRect(x: r.minX + x * s, y: r.minY + y * s, width: w * s, height: h * s), cornerSize: CGSize(width: radius * s, height: radius * s))
        }
        return Path { p in
            box(7.5, 2, 29, 29, 8, &p)
            box(1.5, 11, 4, 20, 2, &p)
            box(38.5, 11, 4, 20, 2, &p)
            box(3, 33.5, 38, 9, 4.5, &p)
        }
    }
}

/// The driving cab, joined to the coach below it.
private struct TrainEnd: View {
    var rear = false
    var body: some View {
        ZStack {
            Group {
                Nose().fill(Color.panel)
                Nose().stroke(Color.outline, lineWidth: 2)
            }
            .rotationEffect(.degrees(rear ? 180 : 0))
            // Upside down it reads as a smile, so only the front has one.
            if !rear { Windscreen().fill(Color.warmWhite.opacity(0.9)).frame(width: 120, height: 26).offset(y: -14) }
            RailSymbol().fill(Color.lime).frame(width: 26 * RailSymbol.aspect, height: 26).offset(y: rear ? -34 : 34)
        }
        .frame(height: 132)
    }
    private struct Nose: Shape {
        func path(in r: CGRect) -> Path {
            Path { p in
                p.move(to: CGPoint(x: r.minX, y: r.maxY))
                p.addCurve(to: CGPoint(x: r.midX, y: r.minY), control1: CGPoint(x: r.minX, y: r.minY + r.height * 0.3), control2: CGPoint(x: r.minX + r.width * 0.24, y: r.minY))
                p.addCurve(to: CGPoint(x: r.maxX, y: r.maxY), control1: CGPoint(x: r.maxX - r.width * 0.24, y: r.minY), control2: CGPoint(x: r.maxX, y: r.minY + r.height * 0.3))
                p.closeSubpath()
            }
        }
    }
    private struct Windscreen: Shape {
        func path(in r: CGRect) -> Path {
            Path { p in
                p.move(to: CGPoint(x: r.minX, y: r.maxY))
                p.addQuadCurve(to: CGPoint(x: r.maxX, y: r.maxY), control: CGPoint(x: r.midX, y: r.minY - r.height * 0.7))
                p.addQuadCurve(to: CGPoint(x: r.minX, y: r.maxY), control: CGPoint(x: r.midX, y: r.maxY - r.height * 0.5))
            }
        }
    }
}

/// The walkway joining two coaches.
private struct Gangway: View {
    var body: some View {
        VStack(spacing: 3) {
            ForEach(0..<4, id: \.self) { _ in Rectangle().fill(Color.outline).frame(height: 2) }
        }
        .frame(width: 84, height: 24).background(Color.hairline).accessibilityHidden(true)
    }
}
