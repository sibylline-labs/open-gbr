import SwiftUI

struct SeasonComparisonView: View {
    @State private var days = 3
    @State private var quote: Double?

    /// One adult, flexible single each way, four weeks.
    private var singles: Int? {
        Demo.mainJourney.fares.first { $0.name == "Anytime Single" }?.adultPence.map { $0 * 2 * days * 4 }
    }

    var body: some View {
        Screen(title: "Season comparison") {
            Text("\(Demo.mainJourney.from.name) to \(Demo.mainJourney.to.name)").font(.sectionTitle)
            Stepper(value: $days, in: 1...7) {
                Text("\(days) \(days == 1 ? "day" : "days") a week").font(.rowTitle)
                    .contentTransition(.numericText(value: Double(days))).motion(days)
            }
            .frame(minHeight: Metric.tap)
            ValueRow(label: "Single tickets over 4 weeks", value: Fmt.money(singles))
            VStack(alignment: .leading, spacing: 4) {
                Text("Season price for 4 weeks, in pounds").font(.rowTitle)
                TextField("Enter a price you have been quoted", value: $quote, format: .number, prompt: Text("Enter a price you have been quoted").foregroundStyle(Color.secondaryInk))
                    .keyboardType(.decimalPad)
                    .padding(12).frame(minHeight: Metric.tap)
                    .overlay(RoundedRectangle(cornerRadius: Metric.buttonRadius).stroke(Color.outline))
            }
            if let singles, let quote, quote > 0, quote < 100_000 {
                let season = Int((quote * 100).rounded())
                Notice(title: season < singles ? "The season ticket costs less" : season > singles ? "Single tickets cost less" : "Both cost the same",
                       message: "Difference over 4 weeks: \(Fmt.money(abs(singles - season))).")
            } else {
                Text("Enter a season ticket price to compare it with single tickets.").font(.support)
            }
            Text("Assumes one adult, no Railcard, one flexible single each way on each day, no holidays and no booking fees.")
                .font(.support).foregroundStyle(Color.secondaryInk)
        }
    }
}
