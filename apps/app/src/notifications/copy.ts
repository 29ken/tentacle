/**
 * What the three local reminders SAY, in every language the app ships.
 *
 * These strings need their own table because they are the one part of the app the
 * live DOM translator (`i18n.ts`) can never reach: an OS notification is drawn by the
 * phone from a title and a body handed to the Capacitor plugin, so it never enters the
 * document there is a MutationObserver on. Left as literals in `schedule.ts`, a student
 * whose whole app is Russian got an English lock screen every evening — and the
 * dictionaries' translation of "Time to practice 🎻" sat there unable to ever fire.
 *
 * The counted lines are functions rather than strings with a placeholder for the same
 * reason the dictionaries cannot help: an exact-match lookup has nothing to match once a
 * number is spliced in. Where a language's plural rules would need three forms for a
 * counted noun, the wording is chosen to sidestep them rather than to grow a plural
 * engine for six sentences.
 *
 * Type-only import of `Locale`: this module is data, and `schedule.ts` is deliberately
 * free of stores and platform APIs. Nothing here is allowed to pull the locale store in
 * behind it — the caller reads the active locale and passes it down.
 */
import type { Locale } from "../i18n.ts";

export interface ReminderCopy {
  practiceTitle: string;
  practiceBody: string;
  streakTitle: (days: number) => string;
  streakBody: (days: number) => string;
  stringsTitle: string;
  stringsBody: (months: number) => string;
}

const en: ReminderCopy = {
  practiceTitle: "Time to practice 🎻",
  practiceBody: "A few minutes on your instrument keeps you sharp — tap to pick a piece.",
  streakTitle: (d) => `Keep your ${d}-day streak alive`,
  streakBody: (d) =>
    `You haven't practiced yet today — a few minutes keeps your ${d}-day streak going. 🔥`,
  stringsTitle: "Time for fresh strings 🎻",
  stringsBody: (m) =>
    `Your strings will be about ${m} months old — worn strings go dull and drift out of tune. Changed them already? Update the date in Settings.`,
};

const es: ReminderCopy = {
  practiceTitle: "Hora de practicar 🎻",
  practiceBody:
    "Unos minutos con tu instrumento te mantienen en forma: toca para elegir una pieza.",
  streakTitle: (d) => `Mantén viva tu racha de ${d} días`,
  streakBody: (d) =>
    `Aún no has practicado hoy: unos minutos mantienen tu racha de ${d} días. 🔥`,
  stringsTitle: "Hora de cambiar las cuerdas 🎻",
  stringsBody: (m) =>
    `Tus cuerdas tendrán unos ${m} meses — las cuerdas gastadas pierden brillo y se desafinan. ¿Ya las cambiaste? Actualiza la fecha en Ajustes.`,
};

const fr: ReminderCopy = {
  practiceTitle: "C'est l'heure de s'entraîner 🎻",
  practiceBody:
    "Quelques minutes avec ton instrument suffisent à garder la main — appuie pour choisir un morceau.",
  streakTitle: (d) => `Garde ta série de ${d} jours`,
  streakBody: (d) =>
    `Tu n'as pas encore joué aujourd'hui — quelques minutes suffisent à prolonger ta série de ${d} jours. 🔥`,
  stringsTitle: "C'est l'heure de changer les cordes 🎻",
  stringsBody: (m) =>
    `Tes cordes auront environ ${m} mois — des cordes usées sonnent terne et se désaccordent. Déjà changées ? Mets la date à jour dans les Réglages.`,
};

const de: ReminderCopy = {
  practiceTitle: "Zeit zum Üben 🎻",
  practiceBody:
    "Ein paar Minuten am Instrument halten dich in Form — tippe, um ein Stück zu wählen.",
  streakTitle: (d) => `Halte deine ${d}-Tage-Serie am Leben`,
  streakBody: (d) =>
    `Du hast heute noch nicht geübt — ein paar Minuten halten deine ${d}-Tage-Serie am Laufen. 🔥`,
  stringsTitle: "Zeit für neue Saiten 🎻",
  stringsBody: (m) =>
    `Deine Saiten sind dann etwa ${m} Monate alt — abgespielte Saiten klingen stumpf und verstimmen sich. Schon gewechselt? Aktualisiere das Datum in den Einstellungen.`,
};

const it: ReminderCopy = {
  practiceTitle: "È ora di esercitarsi 🎻",
  practiceBody:
    "Bastano pochi minuti con lo strumento per restare in forma: tocca per scegliere un brano.",
  streakTitle: (d) => `Non perdere la tua serie di ${d} giorni`,
  streakBody: (d) =>
    `Oggi non ti sei ancora esercitato — pochi minuti bastano a mantenere la serie di ${d} giorni. 🔥`,
  stringsTitle: "È ora di cambiare le corde 🎻",
  stringsBody: (m) =>
    `Le tue corde avranno circa ${m} mesi — le corde consumate perdono brillantezza e si scordano. Già cambiate? Aggiorna la data nelle Impostazioni.`,
};

const ru: ReminderCopy = {
  practiceTitle: "Время заниматься 🎻",
  practiceBody:
    "Несколько минут с инструментом — и форма сохранится. Нажмите, чтобы выбрать пьесу.",
  // "дн." rather than an inflected "дней": Russian needs three plural forms for a
  // counted noun and a streak can land on any of them.
  streakTitle: (d) => `Сохраните серию — ${d} дн. подряд`,
  streakBody: (d) =>
    `Сегодня вы ещё не занимались — несколько минут сохранят серию (${d} дн. подряд). 🔥`,
  stringsTitle: "Пора менять струны 🎻",
  stringsBody: (m) =>
    `Вашим струнам будет около ${m} мес. — изношенные струны звучат тускло и не держат строй. Уже поменяли? Обновите дату в настройках.`,
};

const zh: ReminderCopy = {
  practiceTitle: "该练习啦 🎻",
  practiceBody: "拿起琴练几分钟就能保持状态 — 点击挑一首曲子。",
  streakTitle: (d) => `保持你的 ${d} 天连续记录`,
  streakBody: (d) => `今天还没练习哦 — 练几分钟就能延续 ${d} 天的连续记录。🔥`,
  stringsTitle: "该换琴弦啦 🎻",
  stringsBody: (m) =>
    `你的琴弦大约已用 ${m} 个月 — 旧弦音色发闷，也容易跑音。已经换过了？请在设置里更新日期。`,
};

const ja: ReminderCopy = {
  practiceTitle: "練習の時間です 🎻",
  practiceBody: "数分でも楽器に触れれば感覚は保てます。タップして曲を選びましょう。",
  streakTitle: (d) => `${d}日連続の記録を守りましょう`,
  streakBody: (d) => `今日はまだ練習していません。数分の練習で${d}日連続の記録が続きます。🔥`,
  stringsTitle: "弦の交換時期です 🎻",
  stringsBody: (m) =>
    `弦を張ってから約${m}か月になります。古い弦は音がくすみ、音程も狂いやすくなります。もう交換しましたか？設定で日付を更新してください。`,
};

const ko: ReminderCopy = {
  practiceTitle: "연습할 시간이에요 🎻",
  practiceBody: "몇 분만 악기를 잡아도 감각이 유지돼요. 눌러서 곡을 골라 보세요.",
  streakTitle: (d) => `${d}일 연속 기록을 이어가세요`,
  streakBody: (d) => `오늘은 아직 연습하지 않았어요. 몇 분이면 ${d}일 연속 기록을 지킬 수 있어요. 🔥`,
  stringsTitle: "현을 갈 때가 됐어요 🎻",
  stringsBody: (m) =>
    `현을 쓴 지 약 ${m}개월이 됩니다. 낡은 현은 소리가 탁해지고 음정도 흔들려요. 이미 교체했다면 설정에서 날짜를 업데이트하세요.`,
};

const TABLES: Record<Locale, ReminderCopy> = { en, es, fr, de, it, ru, zh, ja, ko };

/** The reminder copy for a locale, falling back to English for anything unknown —
 *  an English notification is a bad day, a crashed scheduler is a silent one. */
export function reminderCopy(locale: Locale): ReminderCopy {
  return TABLES[locale] ?? en;
}
