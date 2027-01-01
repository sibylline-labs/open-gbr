import Foundation
import Observation

enum AppTab: String, CaseIterable, Identifiable, Hashable, Codable {
    case home = "Home", live = "Live", trips = "Trips", tickets = "Tickets"
    var id: String { rawValue }
}

enum AppPhase { case launch, welcome, main }

/// Full screens pushed on the current tab's stack.
enum Route: Hashable {
    // Home
    case recentSearches
    // Booking
    case results, journeyDetails(Journey), fares(Journey), returnSelection, seatMap, review, checkout, confirmation(String)
    // Live
    case findStation, board(Station), serviceDetail(serviceID: String, at: Station), stationAccess(Station)
    // Trips
    case bookedTrip(String), trackedTrip(serviceID: String), alternatives(serviceID: String), journeyAlerts(serviceID: String)
    case afterTravel(String), history, connection(Journey), acceptance(original: String, alternative: Journey)
    // Tickets
    case ticketRecovery(String?), manageBooking(String), receipt(String)
    // Profile and alerts
    case alerts, alertDetail(UUID), profile, railcards, journeyDefaults, notifications, accessibility
    case languageTheme, help, account, supportSummary(String?), demoControls, terms
    // Optional extensions
    case fareCalendar, seasonComparison, journeyMap(serviceID: String), lockScreenPreview(serviceID: String), importPreview, otherWallets

    /// Checkout screens hide the tab bar.
    var hidesTabBar: Bool {
        switch self {
        case .seatMap, .review, .checkout, .confirmation: true
        default: false
        }
    }
}

/// Short edits shown over the current screen.
enum SheetRoute: Hashable, Identifiable {
    case stationPicker(StationField), dateTime, travellers, switchJourney
    case splitBreakdown(Fare), checkoutRecovery
    case walletHandoff(String), fileHelp
    var id: Self { self }
}
enum StationField: Hashable { case from, to }

@Observable final class Router {
    var phase: AppPhase = .launch
    var tab: AppTab = .home
    var paths: [AppTab: [Route]] = [:]
    var sheet: SheetRoute?
    /// Full-screen ticket viewer (W02).
    var ticket: TicketRef?

    var currentPath: [Route] { paths[tab] ?? [] }
    var tabBarHidden: Bool { currentPath.last?.hidesTabBar ?? false }

    func push(_ r: Route) { paths[tab, default: []].append(r) }
    func pop() { if !currentPath.isEmpty { paths[tab]?.removeLast() } }
    func popToRoot() { paths[tab] = [] }
    /// Selects a tab at its root, then optionally opens a screen on it.
    func open(_ t: AppTab, _ r: Route? = nil) {
        sheet = nil; ticket = nil
        tab = t
        paths[t] = r.map { [$0] } ?? []
    }
    /// Tapping the selected tab again returns it to its root.
    func select(_ t: AppTab) { if t == tab { popToRoot() } else { tab = t } }
    func reset() { phase = .launch; tab = .home; paths = [:]; sheet = nil; ticket = nil }
}
