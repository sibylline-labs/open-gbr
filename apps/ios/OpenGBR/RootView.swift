import SwiftUI

struct RootView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    @Environment(\.scenePhase) private var scenePhase

    /// The launch screen is always pine, so it needs a light status bar.
    private var colorScheme: ColorScheme? {
        if router.phase == .launch { return .dark }
        return switch store.state.prefs.theme { case "Light": .light; case "Dark": .dark; default: nil }
    }

    var body: some View {
        @Bindable var router = router
        Group {
            switch router.phase {
            case .launch: LaunchView()
            case .welcome: NavigationStack { WelcomeView() }
            case .main: MainView()
            }
        }
        .animation(systemReduceMotion || store.state.prefs.reduceMotion ? nil : .easeInOut(duration: 0.5), value: router.phase)
        .environment(\.motionOff, store.state.prefs.reduceMotion)
        // Keeps the app on real time while it is open.
        .task(id: scenePhase) {
            while scenePhase == .active, !Task.isCancelled {
                store.tick()
                try? await Task.sleep(for: .seconds(20))
            }
        }
        .onChange(of: router.phase) { store.tick() }
        .tint(.accentInk)
        .preferredColorScheme(colorScheme)
        .modifier(LargerText(on: store.state.prefs.largerText))
        // Presented screens do not reliably inherit these objects, and a missing one crashes.
        .sheet(item: $router.sheet) { SheetDestination(sheet: $0).environment(store).environment(router).environment(\.motionOff, store.state.prefs.reduceMotion) }
        .fullScreenCover(item: $router.ticket) { TicketViewer(ticket: $0).environment(store).environment(router).environment(\.motionOff, store.state.prefs.reduceMotion) }
    }
}

/// Raises small system sizes only. Never shrinks what the passenger already chose.
private struct LargerText: ViewModifier {
    @Environment(\.dynamicTypeSize) private var size
    var on: Bool
    func body(content: Content) -> some View { content.dynamicTypeSize(on ? max(size, .accessibility1) : size) }
}

/// Four tabs, each with its own stack that survives switching.
private struct MainView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var systemReduceMotion
    var body: some View {
        // A stacked bar, not safeAreaInset: navigation stacks do not pass that inset on, so the bar would cover content.
        VStack(spacing: 0) {
            ZStack {
                ForEach(AppTab.allCases) { tab in
                    NavigationStack(path: Binding(get: { router.paths[tab] ?? [] }, set: { router.paths[tab] = $0 })) {
                        root(tab).navigationDestination(for: Route.self) { RouteDestination(route: $0) }
                    }
                    // Scoped to the fade, so a screen pushed at the same moment keeps its own animation.
                    .animation(systemReduceMotion || store.state.prefs.reduceMotion ? nil : .press) { $0.opacity(router.tab == tab ? 1 : 0) }
                    .allowsHitTesting(router.tab == tab)
                    .accessibilityHidden(router.tab != tab)
                }
            }
            if !router.tabBarHidden { TabBar() }
        }
        .modifier(AlertBanner())
        .onChange(of: router.tab) { store.state.lastTab = router.tab }
        .background(Color.page)
    }
    @ViewBuilder private func root(_ tab: AppTab) -> some View {
        switch tab {
        case .home: HomeView()
        case .live: LiveView()
        case .trips: TripsView()
        case .tickets: TicketsView()
        }
    }
}

/// Slides a newly arrived alert over any tab. Alerts already there at launch never change the list, so never show.
private struct AlertBanner: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var alert: AppAlert?

    func body(content: Content) -> some View {
        content
            .overlay(alignment: .top) {
                // The stack stays put, so the banner has a container to animate in and out of.
                VStack {
                    if let alert { banner(alert).id(alert.id).transition(.move(edge: .top).combined(with: .opacity)) }
                }
                .motion(alert?.id)
            }
            .onChange(of: store.state.alerts) { old, new in
                if let a = new.first(where: { a in !old.contains { $0.id == a.id } }) {
                    // A routine update never replaces an urgent one; it is still in Alerts.
                    if alert.map(isUrgent) != true || isUrgent(a) { alert = a }
                    AccessibilityNotification.Announcement("\(a.kind.rawValue). \(a.title) \(a.impact)").post()
                } else if let id = alert?.id, new.first(where: { $0.id == id })?.read != false {
                    alert = nil
                }
            }
            .task(id: alert?.id) {
                guard let alert, !isUrgent(alert), (try? await Task.sleep(for: .seconds(5))) != nil else { return }
                self.alert = nil
            }
    }

    /// Changes where to go or whether you can go, so it stays until opened or dismissed.
    private func isUrgent(_ a: AppAlert) -> Bool {
        [.platformChanged, .cancellation, .connectionRisk].contains(a.kind)
    }

    private func banner(_ a: AppAlert) -> some View {
        HStack(alignment: .top, spacing: 0) {
            Button {
                alert = nil
                router.push(.alertDetail(a.id))
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Label(a.kind.rawValue, systemImage: "bell.badge").font(.support).foregroundStyle(Color.secondaryInk)
                    Text(a.title).font(.rowTitle)
                    Text(a.impact).font(.support)
                }
                .multilineTextAlignment(.leading)
                .padding([.leading, .vertical], 16).frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .accessibilityHint("Opens the update")
            Button { alert = nil } label: {
                Image(systemName: "xmark").font(.rowTitle).frame(width: Metric.tap, height: Metric.tap).contentShape(.rect)
            }
            .accessibilityLabel("Dismiss")
        }
        .buttonStyle(.plain).foregroundStyle(Color.ink)
        .frame(maxWidth: Metric.maxContent)
        .background(Color.surface, in: .rect(cornerRadius: Metric.buttonRadius))
        .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.outline))
        .highPriorityGesture(DragGesture(minimumDistance: 10).onEnded { if $0.translation.height < 0 { alert = nil } })
        .accessibilityAction(.escape) { alert = nil }
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.horizontal, Metric.gutter).padding(.top, 4)
    }
}

private struct TabBar: View {
    @Environment(Router.self) private var router
    private func icon(_ t: AppTab, _ on: Bool) -> String {
        switch t {
        case .home: on ? "house.fill" : "house"
        case .live: "dot.radiowaves.left.and.right"
        case .trips: "point.bottomleft.forward.to.point.topright.scurvepath"
        case .tickets: on ? "ticket.fill" : "ticket"
        }
    }
    var body: some View {
        HStack(spacing: 0) {
            ForEach(AppTab.allCases) { t in
                let on = router.tab == t
                Button { router.select(t) } label: {
                    VStack(spacing: 4) {
                        Image(systemName: icon(t, on)).font(.system(size: 22, weight: on ? .bold : .regular)).frame(height: 26)
                        Text(t.rawValue).font(.system(.footnote, weight: on ? .bold : .medium)).lineLimit(1).minimumScaleFactor(0.7)
                    }
                    .foregroundStyle(on ? Color.accentInk : Color.ink)
                    .frame(maxWidth: .infinity, minHeight: 56).contentShape(.rect)
                }
                .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityShowsLargeContentViewer { Label(t.rawValue, systemImage: icon(t, on)) }
            }
        }
        .accessibilityElement(children: .contain).accessibilityAddTraits(.isTabBar)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .padding(.top, 4)
        .background(Color.page.ignoresSafeArea(edges: .bottom))
        .overlay(alignment: .top) { Hairline() }
    }
}

struct RouteDestination: View {
    var route: Route
    var body: some View {
        switch route {
        case .recentSearches: RecentSearchesView()
        case .results: ResultsView()
        case .journeyDetails(let j): JourneyDetailsView(journey: j)
        case .fares(let j): FaresView(journey: j)
        case .returnSelection: ReturnSelectionView()
        case .seatMap: SeatMapView()
        case .review: ReviewView()
        case .checkout: CheckoutView()
        case .confirmation(let r): ConfirmationView(reference: r)
        case .findStation: FindStationView()
        case .board(let s): BoardView(station: s)
        case .serviceDetail(let id, let s): ServiceDetailView(serviceID: id, station: s)
        case .stationAccess(let s): StationAccessView(station: s)
        case .bookedTrip(let r): BookedTripView(reference: r)
        case .trackedTrip(let id): TrackedTripView(serviceID: id)
        case .alternatives(let id): AlternativesView(serviceID: id)
        case .journeyAlerts(let id): JourneyAlertsView(serviceID: id)
        case .afterTravel(let r): AfterTravelView(reference: r)
        case .history: HistoryView()
        case .connection(let j): ConnectionView(journey: j)
        case .acceptance(let o, let a): AcceptanceView(original: o, alternative: a)
        case .ticketRecovery(let r): TicketRecoveryView(reference: r)
        case .manageBooking(let r): ManageBookingView(reference: r)
        case .receipt(let r): ReceiptView(reference: r)
        case .alerts: AlertsView()
        case .alertDetail(let id): AlertDetailView(id: id)
        case .profile: ProfileView()
        case .railcards: RailcardsView()
        case .journeyDefaults: JourneyDefaultsView()
        case .notifications: NotificationsView()
        case .accessibility: AccessibilityView()
        case .languageTheme: LanguageThemeView()
        case .help: HelpView()
        case .account: AccountView()
        case .supportSummary(let r): SupportSummaryView(reference: r)
        case .demoControls: DemoControlsView()
        case .terms: TermsView()
        case .fareCalendar: FareCalendarView()
        case .seasonComparison: SeasonComparisonView()
        case .journeyMap(let id): JourneyMapView(serviceID: id)
        case .lockScreenPreview(let id): LockScreenPreviewView(serviceID: id)
        case .importPreview: ImportPreviewView()
        case .otherWallets: OtherWalletsView()
        }
    }
}

private struct SheetDestination: View {
    var sheet: SheetRoute
    var body: some View {
        switch sheet {
        case .stationPicker(let f): StationPickerSheet(field: f)
        case .dateTime: DateTimeSheet()
        case .travellers: TravellersSheet()
        case .switchJourney: SwitchJourneySheet()
        case .splitBreakdown(let f): SplitBreakdownSheet(fare: f)
        case .checkoutRecovery: CheckoutRecoverySheet()
        case .walletHandoff(let r): WalletHandoffSheet(reference: r)
        case .fileHelp: FileHelpSheet()
        }
    }
}
