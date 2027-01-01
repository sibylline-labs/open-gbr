import SwiftUI
import UIKit

extension Color {
    init(hex: UInt32) {
        self.init(.sRGB, red: Double(hex >> 16 & 255) / 255, green: Double(hex >> 8 & 255) / 255, blue: Double(hex & 255) / 255)
    }
    private init(light: UInt32, dark: UInt32) {
        self.init(uiColor: UIColor { UIColor(Color(hex: $0.userInterfaceStyle == .dark ? dark : light)) })
    }
    /// Fixed brand colours.
    static let pine = Color(hex: 0x0D302D), lime = Color(hex: 0xB3E457), warmWhite = Color(hex: 0xF6F4EE), brandInk = Color(hex: 0x112824)
    /// Adaptive roles. `panel` is always dark, so text on it is always `warmWhite`.
    static let page = Color(light: 0xF6F4EE, dark: 0x0A1917)
    static let surface = Color(light: 0xFFFFFF, dark: 0x132724)
    static let panel = Color(light: 0x0D302D, dark: 0x14403B)
    static let ink = Color(light: 0x112824, dark: 0xF6F4EE)
    static let secondaryInk = Color(light: 0x4F5F5B, dark: 0xB4C2BE)
    static let hairline = Color(light: 0xCDD2CB, dark: 0x2E4541)
    static let outline = Color(light: 0x7C8985, dark: 0x82938F)
    /// Links and selected controls on `page`.
    static let accentInk = Color(light: 0x0D302D, dark: 0xB3E457)
    static let avatar = Color(light: 0xCFD8B8, dark: 0x33504A)
    /// Problems only, and always with explanatory text.
    static let amber = Color(light: 0x8A5300, dark: 0xFFC35C)
    static let danger = Color(light: 0xB3261E, dark: 0xFF9A92)
    /// The same roles for use on `panel`.
    static let amberOnPanel = Color(hex: 0xFFC35C), dangerOnPanel = Color(hex: 0xFFB4AB)
}

/// Text styles that scale with the system setting.
extension Font {
    static let screenTitle = Font.system(.title, weight: .bold)          // about 30
    static let sectionTitle = Font.system(.title3, weight: .bold)        // about 20
    static let rowTitle = Font.system(.body, weight: .semibold)          // about 17
    static let bodyText = Font.system(.body)
    static let support = Font.system(.subheadline)                       // about 15
    static let timeText = Font.system(.title2, weight: .bold).monospacedDigit()
    static let platformText = Font.system(.largeTitle, weight: .bold).monospacedDigit()
}

enum Metric {
    static let gutter: CGFloat = 20, panelRadius: CGFloat = 18, buttonRadius: CGFloat = 12, tap: CGFloat = 48
    /// Keeps lines readable on iPad.
    static let maxContent: CGFloat = 640
}
