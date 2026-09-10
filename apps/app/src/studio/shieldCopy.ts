/**
 * What the shield's call-back notification SAYS, in every language the app ships.
 *
 * Its own table for the same reason notifications/copy.ts is one: an OS
 * notification is drawn by the phone from a title and a body handed to the
 * Capacitor plugin, so it never enters the document the live DOM translator
 * (i18n.ts) observes. A literal here would give a student whose whole app is
 * Russian an English lock screen at the one moment the app is trying to talk
 * them out of another app.
 *
 * Kept beside the shield rather than folded into notifications/copy.ts: that
 * module is the daily *reminder plan* — a set of ids rewritten whenever a
 * preference changes — and this is a line spoken by a session that is running
 * right now. The two have no shared lifecycle, only a shared reason to exist.
 *
 * Type-only import of `Locale`: this module is data, and must not pull the
 * locale store in behind it — the caller reads the active locale and passes it.
 */
import type { Locale } from "../i18n.ts";

export interface ShieldCopy {
  title: string;
  body: string;
}

const en: ShieldCopy = {
  title: "Your studio session is waiting",
  body: "The practice clock is paused. Come back when you're ready to play.",
};

const es: ShieldCopy = {
  title: "Tu sesión de estudio te espera",
  body: "El reloj está en pausa. Vuelve cuando estés listo para tocar.",
};

const fr: ShieldCopy = {
  title: "Votre séance en studio vous attend",
  body: "Le chronomètre est en pause. Revenez quand vous êtes prêt à jouer.",
};

const de: ShieldCopy = {
  title: "Deine Studio-Session wartet",
  body: "Die Uhr ist angehalten. Komm zurück, wenn du wieder spielen möchtest.",
};

const it: ShieldCopy = {
  title: "La tua sessione in studio ti aspetta",
  body: "Il conteggio è in pausa. Torna quando sei pronto a suonare.",
};

const ru: ShieldCopy = {
  title: "Ваше занятие в студии ждёт",
  body: "Отсчёт времени на паузе. Возвращайтесь, когда будете готовы играть.",
};

const zh: ShieldCopy = {
  title: "工作室的练习还在等您",
  body: "计时已暂停。准备好了就回来继续练习吧。",
};

const ja: ShieldCopy = {
  title: "スタジオのセッションが待っています",
  body: "タイマーは一時停止中です。準備ができたら戻ってきてください。",
};

const ko: ShieldCopy = {
  title: "스튜디오 세션이 기다리고 있습니다",
  body: "시계가 멈춰 있습니다. 준비되면 돌아와서 이어서 연습하세요.",
};

const TABLES: Record<Locale, ShieldCopy> = { en, es, fr, de, it, ru, zh, ja, ko };

/** The nudge's copy for a locale, falling back to English for anything unknown. */
export function shieldCopy(locale: Locale): ShieldCopy {
  return TABLES[locale] ?? en;
}
