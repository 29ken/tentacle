/**
 * Tentacle home-screen widgets — the cute layer, on the springboard.
 *
 * Two widgets: Streak (Inky the octopus + day count + 7-day dots) and Daily
 * quests (level ring + today's three quests). Everything is drawn in code in
 * the app's identity (warm ink lines, round caps, one brass accent) — no
 * assets. Colors mirror styles.css and adapt to light/dark.
 *
 * Data arrives from the web app through the App Group: the gamification
 * engine publishes a JSON snapshot via the WidgetBridge Capacitor plugin
 * (see App/WidgetBridgePlugin.swift). The widget only ever *reads*; if the
 * snapshot's day is behind today, quests render as "new day" state and a
 * 2+ day gap zeroes the shown streak — same semantics as the in-app logic.
 */
import SwiftUI
import UIKit
import WidgetKit

let appGroupId = "group.com.tentacle.app"
let snapshotKey = "tentacle.widget.snapshot"

// MARK: - Theme (mirrors styles.css :root and skins/<id>.css)

let skinKey = "tentacle.widget.skin"

/// The identity the app is currently wearing. Published through the App Group
/// (see App/WidgetBridgePlugin.swift) so the widget matches the world the
/// player sees when they open the app, instead of always wearing Classic.
enum Skin: String {
    case classic, deep, hall, atelier, nocturne
}

/// The six tokens every view in this file draws with.
struct Palette {
    let accent: Color
    let onAccent: Color
    let ink: Color
    let muted: Color
    let surface: Color
    let faint: Color
}

/// One adaptive color that follows the system light/dark setting. Every skin
/// ships both halves, exactly as its stylesheet does, so the mode axis keeps
/// meaning whatever identity is on.
private func themeColor(_ light: UInt32, _ dark: UInt32) -> Color {
    Color(uiColor: UIColor { trait in
        let v = trait.userInterfaceStyle == .dark ? dark : light
        return UIColor(
            red: CGFloat((v >> 16) & 0xff) / 255,
            green: CGFloat((v >> 8) & 0xff) / 255,
            blue: CGFloat(v & 0xff) / 255,
            alpha: 1
        )
    })
}

/// Lifted verbatim from each skin's CSS — in order: --accent, --on-accent,
/// --md-on-surface, --md-on-surface-variant, --md-surface, --md-outline-variant.
/// Classic's values are the ones this widget has always used.
private func palette(for skin: Skin) -> Palette {
    switch skin {
    case .classic:
        return Palette(
            accent: themeColor(0x8f_6a22, 0xcd_a24a), onAccent: themeColor(0xf4_ecdb, 0x22_1a0e),
            ink: themeColor(0x24_1b12, 0xef_e6d8), muted: themeColor(0x6e_5f47, 0xa9_9c89),
            surface: themeColor(0xe8_dbc0, 0x10_0c0a), faint: themeColor(0xcd_bf9f, 0x46_3d31))
    case .deep:
        return Palette(
            accent: themeColor(0x0e_7f74, 0x3f_e0c8), onAccent: themeColor(0xea_faf7, 0x04_211c),
            ink: themeColor(0x12_262b, 0xdc_ebf2), muted: themeColor(0x47_646a, 0x8f_a9b8),
            surface: themeColor(0xff_ffff, 0x00_0000), faint: themeColor(0xce_cece, 0x33_3333))
    case .hall:
        return Palette(
            accent: themeColor(0x8a_5e1d, 0xe0_a84e), onAccent: themeColor(0xf7_efdf, 0x24_1703),
            ink: themeColor(0x24_1a12, 0xf2_e8dc), muted: themeColor(0x6d_5c4b, 0xb3_a293),
            surface: themeColor(0xec_e2d5, 0x0d_0a09), faint: themeColor(0xcd_bda6, 0x3a_2f28))
    case .atelier:
        return Palette(
            accent: themeColor(0xa1_611a, 0xd9_8e2b), onAccent: themeColor(0xfa_f1e2, 0x2a_1a04),
            ink: themeColor(0x2c_1d0e, 0xf5_e9d3), muted: themeColor(0x6f_5a3f, 0xb5_a184),
            surface: themeColor(0xf2_e7d2, 0x14_0d07), faint: themeColor(0xd3_c3a3, 0x3d_3122))
    case .nocturne:
        return Palette(
            accent: themeColor(0x3d_4f86, 0x9f_b6e8), onAccent: themeColor(0xee_f1f9, 0x0a_1226),
            ink: themeColor(0x1a_2032, 0xe6_ebf7), muted: themeColor(0x55_617e, 0x96_a3c0),
            surface: themeColor(0xe9_ecf4, 0x06_0911), faint: themeColor(0xc3_cbde, 0x23_2d47))
    }
}

/// Resolved per draw rather than threaded through the views: these six tokens
/// are referenced ~50 times across this file, so passing a palette into every
/// one of them would dwarf the recolour itself. After the first read
/// UserDefaults is an in-memory lookup, so this stays cheap.
private var activePalette: Palette {
    let raw = UserDefaults(suiteName: appGroupId)?.string(forKey: skinKey)
    return palette(for: Skin(rawValue: raw ?? "") ?? .classic)
}

/// Brand accent (--accent).
var accent: Color { activePalette.accent }
/// Contrast color drawn on top of `accent` (--on-accent).
var onAccent: Color { activePalette.onAccent }
/// Primary text / line ink (--md-on-surface).
var ink: Color { activePalette.ink }
/// Muted secondary text (--md-on-surface-variant).
var muted: Color { activePalette.muted }
/// Card / widget background (--md-surface).
var surface: Color { activePalette.surface }
/// Hairline outline for empty dots and checkboxes (--md-outline-variant).
var faint: Color { activePalette.faint }

// MARK: - Snapshot (mirrors state/widgetBridge.ts)

struct QuestLine: Codable {
    var title: String
    var done: Bool
}

struct WidgetData: Codable {
    var day: String = ""
    var streak: Int = 0
    var practicedToday: Bool = false
    var questsDone: Int = 0
    var questsTotal: Int = 3
    var quests: [QuestLine] = []
    var level: Int = 1
    var xpInto: Int = 0
    var xpToNext: Int = 100
    var weekDots: [Bool] = Array(repeating: false, count: 7)

    init() {}

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        day = (try? c.decode(String.self, forKey: .day)) ?? ""
        streak = (try? c.decode(Int.self, forKey: .streak)) ?? 0
        practicedToday = (try? c.decode(Bool.self, forKey: .practicedToday)) ?? false
        questsDone = (try? c.decode(Int.self, forKey: .questsDone)) ?? 0
        questsTotal = (try? c.decode(Int.self, forKey: .questsTotal)) ?? 3
        quests = (try? c.decode([QuestLine].self, forKey: .quests)) ?? []
        level = (try? c.decode(Int.self, forKey: .level)) ?? 1
        xpInto = (try? c.decode(Int.self, forKey: .xpInto)) ?? 0
        xpToNext = (try? c.decode(Int.self, forKey: .xpToNext)) ?? 100
        weekDots = (try? c.decode([Bool].self, forKey: .weekDots)) ?? Array(repeating: false, count: 7)
    }

    static func load() -> WidgetData? {
        guard let raw = UserDefaults(suiteName: appGroupId)?.string(forKey: snapshotKey),
              let data = raw.data(using: .utf8)
        else { return nil }
        return try? JSONDecoder().decode(WidgetData.self, from: data)
    }

    static var sample: WidgetData {
        var d = WidgetData()
        d.streak = 3
        d.practicedToday = true
        d.questsDone = 2
        d.questsTotal = 3
        d.quests = [
            QuestLine(title: "Tune in", done: true),
            QuestLine(title: "Three takes", done: true),
            QuestLine(title: "Hit 85", done: false),
        ]
        d.level = 2
        d.xpInto = 90
        d.xpToNext = 150
        d.weekDots = [false, true, false, true, true, false, true]
        return d
    }
}

// MARK: - Timeline

struct Entry: TimelineEntry {
    let date: Date
    let data: WidgetData
    /// Whole local days between the snapshot's day and now (0 = fresh).
    let staleDays: Int
}

struct Provider: TimelineProvider {
    func placeholder(in context: Context) -> Entry {
        Entry(date: Date(), data: .sample, staleDays: 0)
    }

    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
        completion(Entry(date: Date(), data: WidgetData.load() ?? .sample, staleDays: 0))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
        let now = Date()
        let data = WidgetData.load() ?? WidgetData()
        let entry = Entry(date: now, data: data, staleDays: Self.staleDays(snapshotDay: data.day, now: now))
        // Quests + streak roll over at local midnight; ask for a refresh just after.
        let nextMidnight = Calendar.current.startOfDay(for: now).addingTimeInterval(86_400 + 90)
        completion(Timeline(entries: [entry], policy: .after(nextMidnight)))
    }

    static func staleDays(snapshotDay: String, now: Date) -> Int {
        let fmt = DateFormatter()
        fmt.dateFormat = "yyyy-MM-dd"
        fmt.calendar = Calendar.current
        fmt.timeZone = TimeZone.current
        guard let parsed = fmt.date(from: snapshotDay) else { return 0 }
        let cal = Calendar.current
        let days = cal.dateComponents([.day], from: cal.startOfDay(for: parsed), to: cal.startOfDay(for: now)).day ?? 0
        return max(0, days)
    }
}

/// Entry adjusted for staleness — the widget's display truth.
struct DisplayState {
    let streak: Int
    let practicedToday: Bool
    let dots: [Bool]
    let questsDone: Int
    let questsTotal: Int
    let quests: [QuestLine]
    let level: Int
    let levelFrac: Double
    let isNewDay: Bool

    init(_ entry: Entry) {
        let stale = entry.staleDays
        isNewDay = stale > 0
        practicedToday = stale == 0 && entry.data.practicedToday
        // One missed midnight keeps the streak alive (practice today to keep
        // it); two or more means it's gone — mirrors streakDays() in the app.
        streak = stale >= 2 ? 0 : entry.data.streak
        var d = entry.data.weekDots
        if d.count != 7 { d = Array((d + Array(repeating: false, count: 7)).prefix(7)) }
        if stale > 0 { d = Array((d + Array(repeating: false, count: min(stale, 7))).suffix(7)) }
        dots = d
        questsDone = stale > 0 ? 0 : entry.data.questsDone
        questsTotal = entry.data.questsTotal
        quests = stale > 0 ? [] : entry.data.quests
        level = entry.data.level
        levelFrac = entry.data.xpToNext > 0
            ? min(1, Double(entry.data.xpInto) / Double(entry.data.xpToNext))
            : 0
    }
}

// MARK: - Drawing helpers (64-unit mascot space, scaled)

/// Inky the octopus — the same paths as the in-app SVG mascot
/// (quests/widgets.tsx): solid-ink head, four curling tentacles in the logo's
/// stroke style, brass cheeks, a smile when today's practice is done.
struct MascotView: View {
    var happy: Bool

    var body: some View {
        GeometryReader { geo in
            let s = min(geo.size.width, geo.size.height) / 64
            let ox = (geo.size.width - 64 * s) / 2
            let oy = (geo.size.height - 64 * s) / 2
            ZStack {
                head(s, ox, oy).fill(ink)
                tentacles(s, ox, oy).stroke(ink, style: StrokeStyle(lineWidth: 4.4 * s, lineCap: .round))
                Circle().fill(surface).frame(width: 7.4 * s, height: 7.4 * s).position(x: ox + 25.5 * s, y: oy + 24.5 * s)
                Circle().fill(surface).frame(width: 7.4 * s, height: 7.4 * s).position(x: ox + 38.5 * s, y: oy + 24.5 * s)
                Circle().fill(ink).frame(width: 3.4 * s, height: 3.4 * s).position(x: ox + 26.2 * s, y: oy + 25 * s)
                Circle().fill(ink).frame(width: 3.4 * s, height: 3.4 * s).position(x: ox + 39.2 * s, y: oy + 25 * s)
                Circle().fill(accent).frame(width: 4.2 * s, height: 4.2 * s).position(x: ox + 21 * s, y: oy + 29.5 * s)
                Circle().fill(accent).frame(width: 4.2 * s, height: 4.2 * s).position(x: ox + 43 * s, y: oy + 29.5 * s)
                if happy {
                    smile(s, ox, oy).stroke(surface, style: StrokeStyle(lineWidth: 2.2 * s, lineCap: .round))
                } else {
                    Circle().strokeBorder(surface, lineWidth: 1.8 * s)
                        .frame(width: 3.9 * s, height: 3.9 * s)
                        .position(x: ox + 32 * s, y: oy + 30.5 * s)
                }
            }
        }
        .aspectRatio(1, contentMode: .fit)
    }

    // M16 28 a16 16 0 0 1 32 0 v5 q0 4 -4 4 H20 q-4 0 -4 -4 z
    private func head(_ s: CGFloat, _ ox: CGFloat, _ oy: CGFloat) -> Path {
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: ox + x * s, y: oy + y * s) }
        var p = Path()
        p.move(to: pt(16, 28))
        p.addArc(center: pt(32, 28), radius: 16 * s,
                 startAngle: .degrees(180), endAngle: .degrees(360), clockwise: false)
        p.addLine(to: pt(48, 33))
        p.addQuadCurve(to: pt(44, 37), control: pt(48, 37))
        p.addLine(to: pt(20, 37))
        p.addQuadCurve(to: pt(16, 33), control: pt(16, 37))
        p.closeSubpath()
        return p
    }

    private func tentacles(_ s: CGFloat, _ ox: CGFloat, _ oy: CGFloat) -> Path {
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: ox + x * s, y: oy + y * s) }
        var p = Path()
        p.move(to: pt(21, 38))
        p.addQuadCurve(to: pt(16, 47), control: pt(20, 45))
        p.addQuadCurve(to: pt(10.5, 46.2), control: pt(13, 48.6))
        p.move(to: pt(29, 38.5))
        p.addQuadCurve(to: pt(25.5, 49.5), control: pt(28.5, 46.5))
        p.addQuadCurve(to: pt(20.3, 50.5), control: pt(23.1, 51.9))
        p.move(to: pt(35, 38.5))
        p.addQuadCurve(to: pt(38.5, 49.5), control: pt(35.5, 46.5))
        p.addQuadCurve(to: pt(43.7, 50.5), control: pt(40.9, 51.9))
        p.move(to: pt(43, 38))
        p.addQuadCurve(to: pt(48, 47), control: pt(44, 45))
        p.addQuadCurve(to: pt(53.5, 46.2), control: pt(51, 48.6))
        return p
    }

    // M28.5 30 q3.5 3.4 7 0
    private func smile(_ s: CGFloat, _ ox: CGFloat, _ oy: CGFloat) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: ox + 28.5 * s, y: oy + 30 * s))
        p.addQuadCurve(to: CGPoint(x: ox + 35.5 * s, y: oy + 30 * s),
                       control: CGPoint(x: ox + 32 * s, y: oy + 33.4 * s))
        return p
    }
}

struct WeekDotsView: View {
    var dots: [Bool]

    var body: some View {
        HStack(spacing: 5) {
            ForEach(dots.indices, id: \.self) { i in
                ZStack {
                    if dots[i] {
                        Circle().fill(accent)
                    } else {
                        Circle().strokeBorder(faint, lineWidth: 1.3)
                    }
                    if i == dots.count - 1 {
                        Circle().strokeBorder(accent, lineWidth: 1.3).padding(-3)
                    }
                }
                .frame(width: 7, height: 7)
            }
        }
    }
}

struct LevelRingView: View {
    var level: Int
    var frac: Double
    var size: CGFloat = 40

    var body: some View {
        ZStack {
            Circle().stroke(faint, lineWidth: size / 9)
            Circle()
                .trim(from: 0, to: max(0.02, frac))
                .stroke(accent, style: StrokeStyle(lineWidth: size / 9, lineCap: .round))
                .rotationEffect(.degrees(-90))
            VStack(spacing: -1) {
                Text("LV").font(.system(size: size / 5.4, weight: .semibold, design: .rounded))
                    .foregroundStyle(muted)
                Text("\(level)").font(.system(size: size / 2.6, weight: .bold, design: .rounded))
                    .foregroundStyle(ink)
            }
        }
        .frame(width: size, height: size)
    }
}

// MARK: - Streak widget

struct StreakWidgetView: View {
    var entry: Entry

    var body: some View {
        let d = DisplayState(entry)
        VStack(spacing: 7) {
            HStack(spacing: 10) {
                MascotView(happy: d.practicedToday).frame(width: 52, height: 52)
                VStack(alignment: .leading, spacing: -2) {
                    Text("\(d.streak)")
                        .font(.system(size: 32, weight: .bold, design: .rounded))
                        .foregroundStyle(ink)
                    Text(d.streak == 1 ? "day" : "days")
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundStyle(muted)
                }
                Spacer(minLength: 0)
            }
            WeekDotsView(dots: d.dots)
            Text(nudge(d))
                .font(.system(size: 10, weight: .medium, design: .rounded))
                .foregroundStyle(muted)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
        }
        .padding(2)
    }

    private func nudge(_ d: DisplayState) -> String {
        if d.practicedToday { return d.streak >= 2 ? "Streak safe — bravo!" : "Day one. See you tomorrow!" }
        if d.streak > 0 { return "Practice today to keep it!" }
        return "Play anything to start a streak"
    }
}

// MARK: - Quests widget

struct QuestRow: View {
    var quest: QuestLine

    var body: some View {
        HStack(spacing: 7) {
            ZStack {
                if quest.done {
                    Circle().fill(accent)
                    Image(systemName: "checkmark")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(onAccent)
                } else {
                    Circle().strokeBorder(faint, lineWidth: 1.4)
                }
            }
            .frame(width: 15, height: 15)
            Text(quest.title)
                .font(.system(size: 12, weight: .medium, design: .rounded))
                .strikethrough(quest.done, color: muted)
                .foregroundStyle(quest.done ? muted : ink)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }
}

struct QuestsWidgetView: View {
    var entry: Entry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        let d = DisplayState(entry)
        if family == .systemMedium {
            HStack(spacing: 14) {
                VStack(spacing: 6) {
                    MascotView(happy: d.practicedToday).frame(width: 46, height: 46)
                    Text(d.streak == 1 ? "1 day" : "\(d.streak) days")
                        .font(.system(size: 11, weight: .bold, design: .rounded))
                        .foregroundStyle(ink)
                    WeekDotsView(dots: d.dots)
                }
                Divider().overlay(faint)
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text("TODAY")
                            .font(.system(size: 10, weight: .bold, design: .rounded))
                            .tracking(1.2)
                            .foregroundStyle(muted)
                        Spacer()
                        Text("\(d.questsDone)/\(d.questsTotal)")
                            .font(.system(size: 12, weight: .bold, design: .rounded))
                            .foregroundStyle(d.questsDone >= d.questsTotal ? accent : ink)
                    }
                    if d.quests.isEmpty {
                        Spacer(minLength: 0)
                        Text(d.isNewDay ? "New quests are ready —\nopen Tentacle to see them!" : "Open Tentacle to start\ntoday's quests")
                            .font(.system(size: 12, weight: .medium, design: .rounded))
                            .foregroundStyle(muted)
                        Spacer(minLength: 0)
                    } else {
                        ForEach(d.quests.indices, id: \.self) { i in
                            QuestRow(quest: d.quests[i])
                        }
                    }
                }
                LevelRingView(level: d.level, frac: d.levelFrac, size: 44)
            }
        } else {
            VStack(spacing: 6) {
                HStack {
                    Text("TODAY")
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                        .tracking(1.2)
                        .foregroundStyle(muted)
                    Spacer()
                    LevelRingView(level: d.level, frac: d.levelFrac, size: 30)
                }
                Spacer(minLength: 0)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text("\(d.questsDone)/\(d.questsTotal)")
                        .font(.system(size: 30, weight: .bold, design: .rounded))
                        .foregroundStyle(ink)
                    Text("quests")
                        .font(.system(size: 12, weight: .semibold, design: .rounded))
                        .foregroundStyle(muted)
                }
                HStack(spacing: 4) {
                    ForEach(0..<max(1, d.questsTotal), id: \.self) { i in
                        Capsule()
                            .fill(i < d.questsDone ? accent : ink.opacity(0.12))
                            .frame(height: 5)
                    }
                }
                Spacer(minLength: 0)
                Text(d.questsDone >= d.questsTotal && d.questsTotal > 0
                    ? "All done — bravo!"
                    : d.isNewDay ? "New quests are ready!" : "Inky believes in you")
                    .font(.system(size: 10, weight: .medium, design: .rounded))
                    .foregroundStyle(muted)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            .padding(2)
        }
    }
}

// MARK: - Widget declarations

extension View {
    @ViewBuilder
    func widgetContainer() -> some View {
        if #available(iOSApplicationExtension 17.0, *) {
            containerBackground(for: .widget) { surface }
        } else {
            background(surface)
        }
    }
}

struct StreakWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TentacleStreakWidget", provider: Provider()) { entry in
            StreakWidgetView(entry: entry).widgetContainer()
        }
        .configurationDisplayName("Practice streak")
        .description("Inky keeps your streak warm.")
        .supportedFamilies([.systemSmall])
    }
}

struct QuestsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TentacleQuestsWidget", provider: Provider()) { entry in
            QuestsWidgetView(entry: entry).widgetContainer()
        }
        .configurationDisplayName("Daily quests")
        .description("Today's three quests and your level, at a glance.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

@main
struct TentacleWidgets: WidgetBundle {
    var body: some Widget {
        StreakWidget()
        QuestsWidget()
    }
}
