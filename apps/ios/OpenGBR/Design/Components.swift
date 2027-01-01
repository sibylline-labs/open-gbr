import SwiftUI

// MARK: Screen container

/// Every pushed screen uses this: page colour, scrolling, gutters, native Back button and title.
struct Screen<Content: View>: View {
    var title: String
    @ViewBuilder var content: Content
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                content
            }
            .padding(.horizontal, Metric.gutter).padding(.vertical, 16)
            .frame(maxWidth: Metric.maxContent, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(Color.page)
        .foregroundStyle(Color.ink)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Every sheet uses this. Cancel leaves state untouched, so edit local copies and write them in `onConfirm`.
struct SheetScreen<Content: View>: View {
    @Environment(\.dismiss) private var dismiss
    var title: String
    var confirm: String?
    var confirmDisabled = false
    var onConfirm: () -> Void = {}
    @ViewBuilder var content: Content
    var body: some View {
        NavigationStack {
            Screen(title: title) { content }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(confirm == nil ? "Close" : "Cancel") { dismiss() } }
                    if let confirm {
                        ToolbarItem(placement: .confirmationAction) {
                            Button(confirm) { onConfirm(); dismiss() }.disabled(confirmDisabled)
                        }
                    }
                }
        }
        .tint(.accentInk)
    }
}

// MARK: Buttons

/// Lime, dark text. One per screen: the main action.
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.system(.title3, weight: .bold)).foregroundStyle(Color.brandInk)
            .frame(maxWidth: .infinity, minHeight: 52).padding(.horizontal, 12)
            .background(Color.lime.opacity(configuration.isPressed ? 0.8 : 1), in: .rect(cornerRadius: Metric.buttonRadius))
            .opacity(enabled ? 1 : 0.5).contentShape(.rect).pressFeel(configuration.isPressed)
    }
}
/// Outlined, on the page colour.
struct SecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.rowTitle).foregroundStyle(Color.ink)
            .frame(maxWidth: .infinity, minHeight: 50).padding(.horizontal, 12)
            .background(configuration.isPressed ? Color.hairline : .clear, in: .rect(cornerRadius: Metric.buttonRadius))
            .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.outline))
            .opacity(enabled ? 1 : 0.5).contentShape(.rect).pressFeel(configuration.isPressed)
    }
}
extension ButtonStyle where Self == PrimaryButtonStyle { static var primary: PrimaryButtonStyle { .init() } }
extension ButtonStyle where Self == SecondaryButtonStyle { static var secondary: SecondaryButtonStyle { .init() } }

// MARK: Labels and rows

struct DemoLabel: View {
    var text = "Demo · Not valid for travel"
    var body: some View {
        Text(text).font(.system(.footnote, weight: .semibold)).foregroundStyle(Color.ink)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .overlay(Capsule().stroke(Color.outline))
    }
}

/// Says where trains and fares came from. No feed means the sample ones.
struct FeedLabel: View {
    var feed: FeedStatus?
    var body: some View { DemoLabel(text: (feed ?? .sample).label(at: Date())) }
}

struct LoadingRow: View {
    var text = "Loading trains"
    var body: some View {
        HStack(spacing: 10) {
            ProgressView()
            Text(text).font(.support)
        }
        .frame(minHeight: Metric.tap).accessibilityElement(children: .combine)
    }
}

/// The API could not be reached and the sample timetable has nothing for this search.
struct UnreachableNotice: View {
    var retry: () async -> Void
    var body: some View {
        Notice(kind: .problem, title: "Couldn’t reach the timetable", message: "Check your connection, then try again.",
               action: "Try again") { Task { await retry() } }
    }
}

/// Status in words plus a dot. Colour is never the only signal.
struct StatusLabel: View {
    var state: ServiceState
    var onPanel = false
    private var color: Color {
        switch state {
        case .onTime: onPanel ? .lime : .accentInk
        case .late: onPanel ? .amberOnPanel : .amber
        case .cancelled: onPanel ? .dangerOnPanel : .danger
        case .unknown: onPanel ? .warmWhite : .secondaryInk
        }
    }
    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 8, height: 8).accessibilityHidden(true)
            Text(state.label).font(.system(.subheadline, weight: .semibold)).foregroundStyle(color).contentTransition(.opacity)
        }
        .motion(state)
    }
}

struct Hairline: View {
    var color = Color.hairline
    var body: some View { Rectangle().fill(color).frame(height: 1).accessibilityHidden(true) }
}

struct SectionHeader: View {
    var title: String
    var action: String?
    var onAction: () -> Void = {}
    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(title).font(.sectionTitle).accessibilityAddTraits(.isHeader)
            Spacer()
            if let action {
                HeadingButton(title: action, action: onAction).padding(.vertical, -11)
            }
        }
    }
}

/// Text button with a full-size tap area.
struct HeadingButton: View {
    var title: String
    var alignment = Alignment.trailing
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title).font(.rowTitle).foregroundStyle(Color.accentInk)
                .frame(minWidth: Metric.tap, minHeight: Metric.tap, alignment: alignment).contentShape(.rect)
        }
    }
}

/// Marks a row that opens something. Grows with text, up to a point.
struct Chevron: View {
    var body: some View {
        Image(systemName: "chevron.right").font(.system(.subheadline, weight: .semibold))
            .dynamicTypeSize(...DynamicTypeSize.accessibility1).accessibilityHidden(true)
    }
}

/// Flat tappable row: icon, title, detail, chevron. Follow each with a `Hairline`.
struct NavRow: View {
    var icon: String?
    var title: String
    var detail: String?
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 16) {
                if let icon { Image(systemName: icon).font(.system(.title3)).contentTransition(.symbolEffect(.replace)).frame(minWidth: 28).dynamicTypeSize(...DynamicTypeSize.accessibility1).accessibilityHidden(true) }
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.rowTitle)
                    if let detail { Text(detail).font(.support).foregroundStyle(Color.secondaryInk) }
                }
                Spacer(minLength: 8)
                Chevron()
            }
            .multilineTextAlignment(.leading).frame(minHeight: Metric.tap).padding(.vertical, 8).contentShape(.rect)
        }
        .buttonStyle(.plain).foregroundStyle(Color.ink)
    }
}

/// Label on the left, value on the right. Stacks at large text sizes.
struct ValueRow: View {
    var label: String
    var value: String
    /// For the one figure that matters most, such as a total.
    var prominent = false
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline) { l; Spacer(minLength: 16); v }
            VStack(alignment: .leading, spacing: 2) { l; v }
        }
        .frame(maxWidth: .infinity, alignment: .leading).accessibilityElement(children: .combine)
    }
    private var l: some View { Text(label).font(prominent ? .rowTitle : .support).foregroundStyle(prominent ? Color.ink : .secondaryInk) }
    private var v: some View { Text(value).font(prominent ? .timeText : .rowTitle).monospacedDigit().contentTransition(.numericText()).motion(value) }
}

/// Message box for empty, offline, warning and error states. Always says what to do next.
struct Notice: View {
    enum Kind { case info, warning, problem }
    var kind: Kind = .info
    var title: String
    var message: String
    var action: String?
    var onAction: () -> Void = {}
    private var color: Color { kind == .info ? .accentInk : kind == .warning ? .amber : .danger }
    private var icon: String { kind == .info ? "info.circle" : kind == .warning ? "exclamationmark.triangle" : "xmark.octagon" }
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(title, systemImage: icon).font(.rowTitle).foregroundStyle(color)
            Text(message).font(.support)
            if let action { Button(action, action: onAction).buttonStyle(.secondary).padding(.top, 4) }
        }
        .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.surface, in: .rect(cornerRadius: Metric.buttonRadius))
        .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(color.opacity(0.6)))
        .entrance { view, shown in view.opacity(shown ? 1 : 0) }
    }
}

/// Shows when the last update was, only while the feed is stale.
struct OfflineNotice: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        if store.state.offline {
            Notice(kind: .warning, title: "You’re offline", message: "Showing the last update from \(Fmt.time(store.state.lastRefreshed)). Scheduled times are still correct.")
        }
    }
}

// MARK: Route line

enum StopMark { case stop, change, ticketBoundary }

/// Vertical lime line with one node per row. Put one beside each stop, with no spacing between rows.
struct RouteNode: View {
    var mark: StopMark = .stop
    var isFirst = false
    var isLast = false
    var color = Color.accentInk
    var background = Color.page
    var body: some View {
        ZStack {
            VStack(spacing: 0) {
                Rectangle().fill(isFirst ? .clear : color)
                Rectangle().fill(isLast ? .clear : color)
            }
            .frame(width: 3)
            node
        }
        .frame(width: 24).accessibilityHidden(true)
    }
    @ViewBuilder private var node: some View {
        switch mark {
        case .stop: Circle().fill(background).overlay(Circle().stroke(color, lineWidth: 3)).frame(width: 13, height: 13)
        case .change: Circle().fill(background).overlay(Circle().stroke(color, lineWidth: 5)).frame(width: 20, height: 20)
        case .ticketBoundary:
            Image(systemName: "checkmark.circle.fill").font(.system(size: 18)).foregroundStyle(background, color)
        }
    }
}

/// From and To joined by a line, as on the Home panel.
struct RouteLink: View {
    var color = Color.lime
    var background = Color.panel
    var body: some View {
        VStack(spacing: 0) {
            RouteNode(isFirst: true, color: color, background: background)
            RouteNode(isLast: true, color: color, background: background)
        }
        .accessibilityHidden(true)
    }
}

/// Alerts and profile, at the top right of every tab.
struct TabActions: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    var body: some View {
        HStack(spacing: 8) {
            Button { router.push(.alerts) } label: {
                Image(systemName: store.unreadCount > 0 ? "bell.badge" : "bell").font(.system(size: 24))
                    .contentTransition(.symbolEffect(.replace)).motion(store.unreadCount)
                    .frame(width: Metric.tap, height: Metric.tap).contentShape(.rect)
            }
            .accessibilityLabel(store.unreadCount > 0 ? "Alerts, \(store.unreadCount) unread" : "Alerts")
            Button { router.push(.profile) } label: {
                Group {
                    if let initials = store.initials { Text(initials).font(.system(size: 17, weight: .bold)) }
                    else { Image(systemName: "person.fill").font(.system(size: 20)) }
                }
                .frame(width: Metric.tap, height: Metric.tap).background(Color.avatar, in: .circle)
            }
            .accessibilityLabel("Profile")
        }
        .buttonStyle(.plain)
    }
}
