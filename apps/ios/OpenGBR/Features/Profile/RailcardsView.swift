import SwiftUI

/// P03. A saved preference, not proof of entitlement.
struct RailcardsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var editing: ProfileRailcardDraft?
    @State private var page: Traveller.ID?

    var body: some View {
        let cards = store.state.travellers.filter { $0.railcard != nil }
        let current = cards.first { $0.id == page } ?? cards.first
        GeometryReader { screen in
            Screen(title: "Railcards") {
                if let current {
                    // Leaves room for the dots and buttons. The floor keeps short screens scrolling instead of squashing.
                    pages(cards, height: min(max(screen.size.height - 150, 420), 640))
                    if cards.count > 1 { dots(cards, current: current.id) }
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { edit(current); add.buttonStyle(.secondary) }
                        VStack(spacing: 12) { edit(current); add.buttonStyle(.secondary) }
                    }
                    .frame(maxWidth: 420).frame(maxWidth: .infinity)
                } else if !store.state.travellers.isEmpty {
                    Notice(title: "No Railcards saved", message: "Add one to see discounted prices.")
                    add.buttonStyle(.primary)
                }
            }
        }
        .motion(store.state.travellers)
        .sheet(item: $editing) { ProfileRailcardEditor(draft: $0).environment(store).environment(router) }
    }

    private func pages(_ cards: [Traveller], height: CGFloat) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: 0) {
                ForEach(cards) { t in
                    RailcardFace(traveller: t, expired: store.hasExpiredRailcard(t), today: store.state.now, minHeight: height)
                        .padding(.horizontal, Metric.gutter)
                        .containerRelativeFrame(.horizontal)
                }
            }
            .scrollTargetLayout()
        }
        .scrollTargetBehavior(.paging)
        .scrollPosition(id: $page)
        .scrollIndicators(.hidden)
        .padding(.horizontal, -Metric.gutter)
    }

    private func dots(_ cards: [Traveller], current: Traveller.ID) -> some View {
        HStack(spacing: 8) {
            ForEach(cards) { Circle().fill($0.id == current ? Color.accentInk : .hairline).frame(width: 8, height: 8) }
        }
        .frame(maxWidth: .infinity).motion(current)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Card \((cards.firstIndex { $0.id == current } ?? 0) + 1) of \(cards.count)")
    }

    private func edit(_ t: Traveller) -> some View {
        Button("Edit") { editing = ProfileRailcardDraft(traveller: t, date: store.state.now) }
            .buttonStyle(.secondary).accessibilityLabel("Edit \(t.name)’s Railcard")
    }

    private var add: some View {
        Button("Add Railcard") {
            let t = store.state.travellers.first { $0.railcard == nil && !$0.isChild } ?? store.state.travellers[0]
            editing = ProfileRailcardDraft(traveller: t, date: store.state.now)
        }
    }
}

/// The digital card. Always pine, so it looks the same in light and dark mode.
private struct RailcardFace: View {
    var traveller: Traveller
    var expired: Bool
    var today: Date
    var minHeight: CGFloat

    private var card: Railcard { traveller.railcard ?? .youth }
    private var accent: Color {
        switch card {
        case .youth, .network: .lime
        case .twoTogether, .disabled: .warmWhite
        case .senior, .family: Color(hex: 0xCFD8B8)
        }
    }
    private var initials: String { String(traveller.name.split(separator: " ").compactMap(\.first).prefix(2)) }
    /// Stable for a traveller, and lettered so it can't be mistaken for a payment card.
    private var number: String {
        let hash = traveller.id.uuidString.utf8.reduce(UInt32(5381)) { $0 &* 33 &+ UInt32($1) }
        return "OG-" + String(hash, radix: 36).uppercased()
    }
    private var validity: String {
        guard let e = traveller.railcardExpiry else { return "Expiry not set" }
        let date = e.formatted(Date.FormatStyle(locale: Locale(identifier: "en_GB"), calendar: Demo.calendar,
                                                timeZone: Demo.calendar.timeZone).day().month(.wide).year())
        if !expired { return "Valid until \(date)" }
        return e < Demo.calendar.startOfDay(for: today) ? "Expired \(date)" : "Expires \(date), before your travel date"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Wordmark(symbol: accent, text: .warmWhite, height: 24)
            VStack(alignment: .leading, spacing: 4) {
                Text(card.rawValue).font(.system(.largeTitle, weight: .bold)).foregroundStyle(accent)
                Text(traveller.isChild ? "Child fare" : "1/3 off most fares").font(.sectionTitle)
            }
            .padding(.top, 8)
            if expired {
                Label("Expired", systemImage: "exclamationmark.triangle.fill").font(.sectionTitle)
                    .foregroundStyle(Color.amberOnPanel)
            }
            Spacer(minLength: 8)
            VStack(spacing: 12) {
                Text(initials).font(.system(size: 48, weight: .bold)).foregroundStyle(Color.brandInk)
                    .frame(width: 128, height: 128).background(accent.opacity(expired ? 0.5 : 1), in: .circle)
                    .accessibilityHidden(true)
                Text(traveller.name).font(.screenTitle).multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            Spacer(minLength: 8)
            Hairline(color: .warmWhite.opacity(0.25))
            VStack(alignment: .leading, spacing: 4) {
                Text("Card number \(number)").font(.support).monospacedDigit()
                Text(validity).font(.rowTitle).foregroundStyle(expired ? Color.amberOnPanel : .warmWhite)
            }
        }
        .padding(24)
        .frame(maxWidth: 420, minHeight: minHeight, alignment: .topLeading)
        .foregroundStyle(Color.warmWhite)
        .background {
            ZStack {
                Color.pine
                RailcardMotif(card: card).stroke(accent.opacity(0.16), lineWidth: 14)
            }
            .clipShape(.rect(cornerRadius: 24))
            .accessibilityHidden(true)
        }
        .overlay {
            RoundedRectangle(cornerRadius: 24)
                .strokeBorder(expired ? Color.amberOnPanel : .warmWhite.opacity(0.18), lineWidth: expired ? 3 : 1)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

/// One line pattern per Railcard type, in the top right corner.
private struct RailcardMotif: Shape {
    var card: Railcard
    func path(in r: CGRect) -> Path {
        var p = Path()
        func ring(_ x: CGFloat, _ y: CGFloat, _ radius: CGFloat) {
            p.addEllipse(in: CGRect(x: r.maxX - x - radius, y: y - radius, width: radius * 2, height: radius * 2))
        }
        func line(_ a: CGPoint, _ b: CGPoint) { p.move(to: a); p.addLine(to: b) }
        switch card {
        case .youth:
            for i in 0..<4 { let d = CGFloat(i) * 42; line(CGPoint(x: r.maxX - 170 + d, y: r.minY), CGPoint(x: r.maxX + d, y: 170)) }
        case .twoTogether:
            ring(40, 60, 70); ring(120, 60, 70)
        case .senior:
            for i in 0..<5 { let y = 30 + CGFloat(i) * 32; line(CGPoint(x: r.maxX - 150 + CGFloat(i) * 18, y: y), CGPoint(x: r.maxX, y: y)) }
        case .family:
            ring(50, 70, 58); ring(150, 40, 34); ring(130, 135, 22)
        case .network:
            for i in 0..<4 {
                let d = 30 + CGFloat(i) * 46
                line(CGPoint(x: r.maxX - d, y: r.minY), CGPoint(x: r.maxX - d, y: 180))
                line(CGPoint(x: r.maxX - 180, y: d), CGPoint(x: r.maxX, y: d))
            }
        case .disabled:
            for i in 1...4 { ring(0, 0, CGFloat(i) * 44) }
        }
        return p
    }
}

private struct ProfileRailcardDraft: Identifiable {
    var id: UUID
    var card: Railcard
    var expiry: Date
    var saved: Bool
    init(traveller: Traveller, date: Date) {
        id = traveller.id
        card = traveller.railcard ?? .youth
        expiry = traveller.railcardExpiry ?? Demo.calendar.date(byAdding: .year, value: 1, to: date)!
        saved = traveller.railcard != nil
    }
}

private struct ProfileRailcardEditor: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State var draft: ProfileRailcardDraft

    var body: some View {
        SheetScreen(title: "Railcard", confirm: "Save", onConfirm: { apply(draft.card, draft.expiry) }) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Passenger").font(.rowTitle)
                Picker("Passenger", selection: $draft.id) {
                    ForEach(store.state.travellers) { Text($0.name).tag($0.id) }
                }
                .pickerStyle(.menu).padding(.leading, -12).frame(minHeight: Metric.tap)
                Text("Discount").font(.rowTitle)
                Picker("Discount", selection: $draft.card) {
                    ForEach(Railcard.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.menu).padding(.leading, -12).frame(minHeight: Metric.tap)
            }
            DatePicker("Expiry", selection: $draft.expiry, displayedComponents: .date)
                .environment(\.timeZone, Demo.calendar.timeZone).environment(\.calendar, Demo.calendar)
                .font(.rowTitle).frame(minHeight: Metric.tap)
            if draft.saved {
                Button("Remove Railcard") { apply(nil, nil); dismiss() }.buttonStyle(.secondary)
            }
        }
    }

    private func apply(_ card: Railcard?, _ expiry: Date?) {
        guard var t = store.state.travellers.first(where: { $0.id == draft.id }) else { return }
        t.railcard = card
        t.railcardExpiry = expiry
        store.profileSave(t)
    }
}

/// Keeps the next search and recent searches in step with traveller edits. Bookings are never touched.
extension AppStore {
    func profileSave(_ t: Traveller) {
        var s = state
        if let i = s.travellers.firstIndex(where: { $0.id == t.id }) { s.travellers[i] = t } else { s.travellers.append(t) }
        s.draft.party = s.draft.party.map { $0.id == t.id ? t : $0 }
        for i in s.recents.indices { s.recents[i].party = s.recents[i].party.map { $0.id == t.id ? t : $0 } }
        state = s
    }
}
