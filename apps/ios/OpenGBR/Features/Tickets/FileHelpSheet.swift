import SwiftUI

/// W08.
struct FileHelpSheet: View {
    @Environment(AppStore.self) private var store
    private let steps = [
        "Share the file to your iPhone, or save it to Files.",
        "Open the .pkpass file there, then tap Add.",
        "Don’t rename or edit the file.",
    ]

    var body: some View {
        SheetScreen(title: "File help") {
            if store.specimenExpired() {
                Notice(kind: .warning, title: "Pass expired",
                       message: "The pass file is past its expiry date, so it can’t be used.")
            }
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array(steps.enumerated()), id: \.offset) { i, step in Text("\(i + 1). \(step)") }
            }
            if let url = TicketsSpecimen.url {
                ShareLink(item: url) { Label("Share the pass file", systemImage: "square.and.arrow.up") }
                    .buttonStyle(.primary)
            } else {
                Notice(kind: .problem, title: "File unavailable", message: "This copy of the app does not include the pass file.")
            }
        }
    }
}
