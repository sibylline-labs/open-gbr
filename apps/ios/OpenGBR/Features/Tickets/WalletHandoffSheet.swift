import SwiftUI
import PassKit

/// The signed specimen, if this copy of the app includes one. Never modified, only read.
enum TicketsSpecimen {
    static let url = Bundle.main.url(forResource: "OpenGBR-EUS-BHM", withExtension: "pkpass")
    static func load() -> PKPass? {
        url.flatMap { try? Data(contentsOf: $0) }.flatMap { try? PKPass(data: $0) }
    }
}

/// W07. iOS does not say whether the pass was added, so neither do we.
struct WalletHandoffSheet: View {
    var reference: String
    @Environment(AppStore.self) private var store
    @State private var pass = TicketsSpecimen.load()
    @State private var controller: PKAddPassesViewController?
    @State private var adding = false
    @State private var failed = false
    @State private var inLibrary: Bool?
    @State private var showHelp = false

    var body: some View {
        SheetScreen(title: "Apple Wallet") {
            if TicketsSpecimen.url == nil {
                Notice(title: "No Wallet pass", message: "This copy of the app does not include a Wallet pass.")
            } else if let b = store.booking(reference), store.matchesSpecimen(b) {
                if store.specimenExpired() {
                    Notice(kind: .warning, title: "Pass expired",
                           message: "This pass can’t be added to Apple Wallet. Your ticket is still in the app.")
                } else if !PKPassLibrary.isPassLibraryAvailable() || !PKAddPassesViewController.canAddPasses() {
                    Notice(kind: .warning, title: "Apple Wallet isn’t available on this device",
                           message: "File help shows how to open it on an iPhone.")
                } else if let pass, !failed {
                    Text("Add your ticket to Apple Wallet.")
                    TicketsAddPassButton { present(pass) }.frame(maxWidth: .infinity, minHeight: 52).fixedSize(horizontal: false, vertical: true)
                    if let inLibrary {
                        Notice(title: inLibrary ? "Added to Apple Wallet" : "Not confirmed",
                               message: inLibrary ? "The pass is in your Wallet."
                                   : "This app can’t confirm the pass is in Wallet.")
                    }
                } else {
                    Notice(kind: .problem, title: "The pass couldn’t be opened",
                           message: "Share the file from File help instead.")
                }
                Button("File help") { showHelp = true }.buttonStyle(.secondary)
            } else {
                Notice(title: "No Wallet pass", message: "Apple Wallet isn’t available for this booking.")
            }
        }
        .motion(inLibrary).motion(failed)
        .sheet(isPresented: $adding, onDismiss: { inLibrary = pass.map { PKPassLibrary().containsPass($0) } }) {
            if let controller { TicketsAddPasses(controller: controller) { adding = false }.ignoresSafeArea() }
        }
        .sheet(isPresented: $showHelp) { FileHelpSheet().environment(store) }
    }

    private func present(_ pass: PKPass) {
        controller = PKAddPassesViewController(pass: pass)
        if controller == nil { failed = true } else { adding = true }
    }
}

private struct TicketsAddPassButton: UIViewRepresentable {
    var action: () -> Void
    func makeUIView(context: Context) -> PKAddPassButton {
        let button = PKAddPassButton(addPassButtonStyle: .blackOutline)
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return button
    }
    func updateUIView(_ button: PKAddPassButton, context: Context) {}
}

private struct TicketsAddPasses: UIViewControllerRepresentable {
    var controller: PKAddPassesViewController
    var done: () -> Void

    final class Coordinator: NSObject, PKAddPassesViewControllerDelegate {
        var done: () -> Void
        init(done: @escaping () -> Void) { self.done = done }
        func addPassesViewControllerDidFinish(_ controller: PKAddPassesViewController) { done() }
    }
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }
    func makeUIViewController(context: Context) -> PKAddPassesViewController {
        controller.delegate = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: PKAddPassesViewController, context: Context) {}
}
