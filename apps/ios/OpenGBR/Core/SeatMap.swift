import Foundation

/// A seat the passenger picked, with what it costs.
struct SeatChoice: Codable, Hashable, Identifiable {
    var coach: String
    var number: Int
    var pence: Int
    var id: String { coach + String(number) }
}

/// The seats on one train. The same train always has the same seats taken.
struct SeatMap {
    struct Seat: Hashable, Identifiable {
        var coach: String
        var number: Int
        var row: Int
        /// 0 to 3 from left to right. The aisle is after column 1. First Class has no column 1.
        var column: Int
        var isTable: Bool
        var isReserved: Bool
        var pence: Int
        var isWindow: Bool { column == 0 || column == 3 }
        var id: String { coach + String(number) }
        var choice: SeatChoice { SeatChoice(coach: coach, number: number, pence: pence) }
    }
    struct Coach: Hashable, Identifiable {
        var letter: String
        var travelClass: TravelClass
        var isQuiet: Bool
        var rows: [[Seat]]
        var id: String { letter }
    }
    /// Front of the train first.
    let coaches: [Coach]

    init(serviceID: String) {
        coaches = ["K", "J", "F", "E", "D", "C", "B"].map { letter in
            let first = letter == "K" || letter == "J", columns = first ? [0, 2, 3] : [0, 1, 2, 3]
            let rows = (1...(first ? 9 : 15)).map { row in
                columns.enumerated().map { i, column in
                    let number = (row - 1) * columns.count + i + 1, table = [4, 5, 10, 11].contains(row)
                    return Seat(coach: letter, number: number, row: row, column: column, isTable: table,
                                isReserved: Self.hash(serviceID + letter + String(number)) % 100 < 46,
                                pence: (first ? 400 : 200) + (column == 0 || column == 3 ? 150 : 0) + (table ? 100 : 0))
                }
            }
            return Coach(letter: letter, travelClass: first ? .first : .standard, isQuiet: letter == "B" || letter == "J", rows: rows)
        }
    }
    /// FNV-1a. Swift's own hash changes on every launch.
    private static func hash(_ s: String) -> UInt64 {
        var h = s.utf8.reduce(14_695_981_039_346_656_037 as UInt64) { ($0 ^ UInt64($1)) &* 1_099_511_628_211 }
        h ^= h >> 32
        return h
    }
}
