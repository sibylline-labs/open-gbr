import SwiftUI

@main struct OpenGBRApp: App {
    #if DEBUG
    @State private var store = AppStore(api: RailAPI(base: ProcessInfo.processInfo.environment["OPENGBR_API_URL"].flatMap(URL.init(string:))
                                                         ?? URL(string: "http://localhost:8788")!))
    #else
    // The hosted API needs OAuth, so release builds use the sample trains.
    @State private var store = AppStore()
    #endif
    @State private var router = Router()
    var body: some Scene {
        WindowGroup { RootView().environment(store).environment(router) }
    }
}
