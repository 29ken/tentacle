/**
 * App language — a device-local UI preference (same guarded-localStorage + Zustand
 * pattern as useTheme).
 *
 * Two layers, one store:
 *  1. `useT()`/`t()` — a keyed dictionary the Settings screen renders with directly
 *     (flicker-free, since it never shows English first).
 *  2. A live DOM translator (`startI18n`) that localizes the rest of the app — whose
 *     ~66 files are all hardcoded English JSX — without touching every file: it
 *     swaps rendered text nodes / text attributes against an exact-match source
 *     dictionary (i18n-dict/<locale>.ts, lazy-loaded per active locale), and a
 *     MutationObserver keeps new renders in step.
 *     Exact-match is the safety net: usernames, piece titles, note names (A4, C♯),
 *     BPM/Hz readouts are never keys, so dynamic content passes through untouched.
 *
 * ponytail: DOM translation over wrapping every string in t() across every section
 * (a diff spanning the whole app + the one-section-per-branch rule). Known ceiling:
 * a sentence broken by {interpolation} renders as separate text nodes, so only its
 * whole-text fragments translate. Reach for full string-wrapping only if we need
 * plural/interpolation correctness everywhere.
 */
import { create } from "zustand";

/** localStorage may be unavailable (private mode, embedded webview) — degrade to in-memory. */
function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

/** Selectable languages, labelled in their own script (endonyms). */
export const LOCALES = [
  { code: "en", name: "English" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "de", name: "Deutsch" },
  { code: "it", name: "Italiano" },
  { code: "ru", name: "Русский" },
  { code: "zh", name: "中文" },
  { code: "ja", name: "日本語" },
  { code: "ko", name: "한국어" },
] as const;

export type Locale = (typeof LOCALES)[number]["code"];
const CODES: string[] = LOCALES.map((l) => l.code);
const KEY = "tentacle.locale";

/** English is the source-of-truth dictionary; its keys define the message id set. */
const en = {
  "language.title": "Language",
  "language.sub": "Choose the language Tentacle displays in.",
  "settings.appearance": "Appearance",
  "settings.practice": "Practice",
  "settings.notifications": "Notifications",
  "settings.privacy": "Privacy",
  "settings.help": "Help",
  "settings.account": "Account",
  "theme.system": "System",
  "theme.light": "Light",
  "theme.dark": "Dark",
  "theme.hint": "System follows your device's appearance; Light and Dark pin the theme.",
  "uistyle.title": "UI style",
  "uistyle.classic": "Classic",
  "uistyle.classic.sub": "The original Tentacle look.",
  "uistyle.hint":
    "Choose the app's whole look. Each identity is a complete second design — its own colors, home screen and collection — in light and dark.",
  "widgetstyle.title": "Home-screen widget",
  "widgetstyle.auto": "Match app",
  "widgetstyle.classic": "Original",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "The look of the Tentacle widgets on your Home Screen. Match app follows the UI style above; Original is the brass-on-cream widget; Deep is the octopus world's teal.",
  "studiolayout.title": "Studio layout",
  "studiolayout.hint":
    "Different rooms for different reasons to practise. Your time, streak and set are the same in all of them.",
  "colorblind.title": "Colorblind palette",
  "colorblind.sub":
    "Recolours the grade scale so in-tune notes read blue rather than green — clearer with red/green colour vision. The shape glyphs (✓ ~ ✕) show either way.",
  "textsize.title": "Text size",
  "textsize.sub": "Make everything bigger or smaller — handy for reading notation and grades.",
  "size.small": "Small",
  "size.default": "Default",
  "size.large": "Large",
  "size.larger": "Larger",
};

export type MsgKey = keyof typeof en;

const es: Record<MsgKey, string> = {
  "language.title": "Idioma",
  "language.sub": "Elige el idioma en el que se muestra Tentacle.",
  "settings.appearance": "Apariencia",
  "settings.practice": "Práctica",
  "settings.notifications": "Notificaciones",
  "settings.privacy": "Privacidad",
  "settings.help": "Ayuda",
  "settings.account": "Cuenta",
  "theme.system": "Sistema",
  "theme.light": "Claro",
  "theme.dark": "Oscuro",
  "theme.hint": "Sistema sigue la apariencia de tu dispositivo; Claro y Oscuro fijan el tema.",
  "uistyle.title": "Estilo de interfaz",
  "uistyle.classic": "Clásico",
  "uistyle.classic.sub": "El aspecto original de Tentacle.",
  "uistyle.hint":
    "Elige el aspecto completo de la aplicación. Cada identidad es un segundo diseño completo — con sus propios colores, inicio y colección — en claro y oscuro.",
  "widgetstyle.title": "Widget de la pantalla de inicio",
  "widgetstyle.auto": "Igual que la app",
  "widgetstyle.classic": "Original",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "El aspecto de los widgets de Tentacle en tu pantalla de inicio. «Igual que la app» sigue el estilo de arriba; «Original» es el widget en latón sobre crema; «Deep» usa el turquesa del mundo del pulpo.",
  "studiolayout.title": "Diseño del estudio",
  "studiolayout.hint":
    "Salas distintas para motivos distintos para practicar. Tu tiempo, tu racha y tu rutina son los mismos en todas.",
  "colorblind.title": "Paleta para daltónicos",
  "colorblind.sub":
    "Recolorea la escala de notas para que las notas afinadas se vean azules en vez de verdes — más claro con visión de color rojo/verde. Los símbolos (✓ ~ ✕) se muestran igualmente.",
  "textsize.title": "Tamaño del texto",
  "textsize.sub": "Haz todo más grande o más pequeño — útil para leer la notación y las notas.",
  "size.small": "Pequeño",
  "size.default": "Predeterminado",
  "size.large": "Grande",
  "size.larger": "Más grande",
};

const fr: Record<MsgKey, string> = {
  "language.title": "Langue",
  "language.sub": "Choisissez la langue d'affichage de Tentacle.",
  "settings.appearance": "Apparence",
  "settings.practice": "Pratique",
  "settings.notifications": "Notifications",
  "settings.privacy": "Confidentialité",
  "settings.help": "Aide",
  "settings.account": "Compte",
  "theme.system": "Système",
  "theme.light": "Clair",
  "theme.dark": "Sombre",
  "theme.hint": "Système suit l'apparence de votre appareil ; Clair et Sombre fixent le thème.",
  "uistyle.title": "Style d'interface",
  "uistyle.classic": "Classique",
  "uistyle.classic.sub": "L'apparence d'origine de Tentacle.",
  "uistyle.hint":
    "Choisissez l'apparence complète de l'application. Chaque identité est un second design complet — ses couleurs, son accueil et sa collection — en clair et en sombre.",
  "widgetstyle.title": "Widget de l'écran d'accueil",
  "widgetstyle.auto": "Comme l'app",
  "widgetstyle.classic": "Original",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "L'apparence des widgets Tentacle sur votre écran d'accueil. « Comme l'app » suit le style ci-dessus ; « Original » est le widget laiton sur crème ; « Deep » adopte le turquoise du monde de la pieuvre.",
  "studiolayout.title": "Disposition du studio",
  "studiolayout.hint":
    "Des salles différentes pour des raisons différentes de travailler. Votre temps, votre série et votre séance restent les mêmes.",
  "colorblind.title": "Palette daltonienne",
  "colorblind.sub":
    "Recolore l'échelle de justesse pour que les notes justes apparaissent en bleu plutôt qu'en vert — plus clair en cas de vision rouge/vert. Les symboles (✓ ~ ✕) restent affichés.",
  "textsize.title": "Taille du texte",
  "textsize.sub": "Agrandissez ou réduisez tout — pratique pour lire la partition et les résultats.",
  "size.small": "Petit",
  "size.default": "Par défaut",
  "size.large": "Grand",
  "size.larger": "Très grand",
};

const de: Record<MsgKey, string> = {
  "language.title": "Sprache",
  "language.sub": "Wählen Sie die Sprache, in der Tentacle angezeigt wird.",
  "settings.appearance": "Darstellung",
  "settings.practice": "Übung",
  "settings.notifications": "Benachrichtigungen",
  "settings.privacy": "Datenschutz",
  "settings.help": "Hilfe",
  "settings.account": "Konto",
  "theme.system": "System",
  "theme.light": "Hell",
  "theme.dark": "Dunkel",
  "theme.hint": "System folgt der Darstellung Ihres Geräts; Hell und Dunkel legen das Thema fest.",
  "uistyle.title": "Oberflächenstil",
  "uistyle.classic": "Klassisch",
  "uistyle.classic.sub": "Das ursprüngliche Tentacle-Design.",
  "uistyle.hint":
    "Wähle das gesamte Erscheinungsbild der App. Jede Identität ist ein komplettes zweites Design — mit eigenen Farben, Startseite und Sammlung — in Hell und Dunkel.",
  "widgetstyle.title": "Widget auf dem Home-Bildschirm",
  "widgetstyle.auto": "Wie die App",
  "widgetstyle.classic": "Original",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "Das Aussehen der Tentacle-Widgets auf deinem Home-Bildschirm. „Wie die App“ folgt dem Stil oben; „Original“ ist das Widget in Messing auf Creme; „Deep“ trägt das Türkis der Oktopus-Welt.",
  "studiolayout.title": "Studio-Layout",
  "studiolayout.hint":
    "Verschiedene Räume für verschiedene Gründe zu üben. Zeit, Serie und Pensum bleiben in allen gleich.",
  "colorblind.title": "Farbenblind-Palette",
  "colorblind.sub":
    "Färbt die Bewertungsskala um, sodass saubere Töne blau statt grün erscheinen — klarer bei Rot-Grün-Sehschwäche. Die Symbole (✓ ~ ✕) werden ohnehin angezeigt.",
  "textsize.title": "Textgröße",
  "textsize.sub": "Alles größer oder kleiner machen — praktisch zum Lesen von Noten und Bewertungen.",
  "size.small": "Klein",
  "size.default": "Standard",
  "size.large": "Groß",
  "size.larger": "Größer",
};

const it: Record<MsgKey, string> = {
  "language.title": "Lingua",
  "language.sub": "Scegli la lingua in cui viene visualizzato Tentacle.",
  "settings.appearance": "Aspetto",
  "settings.practice": "Pratica",
  "settings.notifications": "Notifiche",
  "settings.privacy": "Privacy",
  "settings.help": "Aiuto",
  "settings.account": "Account",
  "theme.system": "Sistema",
  "theme.light": "Chiaro",
  "theme.dark": "Scuro",
  "theme.hint": "Sistema segue l'aspetto del dispositivo; Chiaro e Scuro fissano il tema.",
  "uistyle.title": "Stile dell'interfaccia",
  "uistyle.classic": "Classico",
  "uistyle.classic.sub": "L'aspetto originale di Tentacle.",
  "uistyle.hint":
    "Scegli l'aspetto completo dell'app. Ogni identità è un secondo design completo — con colori, home e collezione propri — in chiaro e scuro.",
  "widgetstyle.title": "Widget della schermata Home",
  "widgetstyle.auto": "Come l'app",
  "widgetstyle.classic": "Originale",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "L'aspetto dei widget Tentacle sulla schermata Home. «Come l'app» segue lo stile qui sopra; «Originale» è il widget ottone su crema; «Deep» indossa il turchese del mondo del polpo.",
  "studiolayout.title": "Layout dello studio",
  "studiolayout.hint":
    "Stanze diverse per motivi diversi per esercitarsi. Tempo, serie e sessione restano gli stessi in tutte.",
  "colorblind.title": "Palette per daltonici",
  "colorblind.sub":
    "Ricolora la scala di valutazione così le note intonate appaiono blu anziché verdi — più chiaro con visione dei colori rosso/verde. I simboli (✓ ~ ✕) restano visibili.",
  "textsize.title": "Dimensione del testo",
  "textsize.sub": "Ingrandisci o rimpicciolisci tutto — utile per leggere la notazione e i voti.",
  "size.small": "Piccolo",
  "size.default": "Predefinito",
  "size.large": "Grande",
  "size.larger": "Più grande",
};

const ru: Record<MsgKey, string> = {
  "language.title": "Язык",
  "language.sub": "Выберите язык интерфейса Tentacle.",
  "settings.appearance": "Оформление",
  "settings.practice": "Практика",
  "settings.notifications": "Уведомления",
  "settings.privacy": "Конфиденциальность",
  "settings.help": "Помощь",
  "settings.account": "Аккаунт",
  "theme.system": "Системная",
  "theme.light": "Светлая",
  "theme.dark": "Тёмная",
  "theme.hint": "«Системная» следует оформлению устройства; «Светлая» и «Тёмная» фиксируют тему.",
  "uistyle.title": "Стиль интерфейса",
  "uistyle.classic": "Классика",
  "uistyle.classic.sub": "Исходный облик Tentacle.",
  "uistyle.hint":
    "Выберите общий облик приложения. Каждая тема — полноценный второй дизайн со своими цветами, главным экраном и коллекцией — в светлом и тёмном вариантах.",
  "widgetstyle.title": "Виджет на экране «Домой»",
  "widgetstyle.auto": "Как в приложении",
  "widgetstyle.classic": "Оригинальный",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "Облик виджетов Tentacle на экране «Домой». «Как в приложении» следует стилю выше; «Оригинальный» — латунь по кремовому; «Deep» — бирюза мира осьминога.",
  "studiolayout.title": "Вид студии",
  "studiolayout.hint":
    "Разные комнаты для разных причин заниматься. Время, серия и набор во всех одинаковые.",
  "colorblind.title": "Палитра для дальтоников",
  "colorblind.sub":
    "Перекрашивает шкалу оценки, чтобы чистые ноты были синими, а не зелёными — понятнее при красно-зелёном восприятии. Значки (✓ ~ ✕) видны в любом случае.",
  "textsize.title": "Размер текста",
  "textsize.sub": "Увеличьте или уменьшите всё — удобно для чтения нот и оценок.",
  "size.small": "Мелкий",
  "size.default": "Обычный",
  "size.large": "Крупный",
  "size.larger": "Очень крупный",
};

const zh: Record<MsgKey, string> = {
  "language.title": "语言",
  "language.sub": "选择 Tentacle 的显示语言。",
  "settings.appearance": "外观",
  "settings.practice": "练习",
  "settings.notifications": "通知",
  "settings.privacy": "隐私",
  "settings.help": "帮助",
  "settings.account": "账户",
  "theme.system": "跟随系统",
  "theme.light": "浅色",
  "theme.dark": "深色",
  "theme.hint": "「跟随系统」使用设备的外观；「浅色」和「深色」固定主题。",
  "uistyle.title": "界面风格",
  "uistyle.classic": "经典",
  "uistyle.classic.sub": "Tentacle 的原始外观。",
  "uistyle.hint":
    "选择应用的整体外观。每个主题都是一套完整的第二设计——拥有自己的配色、主页和收藏——支持浅色与深色。",
  "widgetstyle.title": "主屏幕小组件",
  "widgetstyle.auto": "跟随应用",
  "widgetstyle.classic": "原始",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "主屏幕上 Tentacle 小组件的外观。“跟随应用”沿用上方的界面风格；“原始”是奶油底黄铜色的小组件；“Deep”采用章鱼世界的青绿色。",
  "studiolayout.title": "练习室布局",
  "studiolayout.hint":
    "不同的练习室，对应不同的练习理由。你的时长、连续天数和练习内容在每个里都一样。",
  "colorblind.title": "色盲配色",
  "colorblind.sub":
    "重新为评分色阶配色，使音准的音符显示为蓝色而非绿色——对红绿色觉更清晰。形状符号（✓ ~ ✕）始终显示。",
  "textsize.title": "文字大小",
  "textsize.sub": "把所有内容放大或缩小——便于阅读乐谱和评分。",
  "size.small": "小",
  "size.default": "默认",
  "size.large": "大",
  "size.larger": "更大",
};

const ja: Record<MsgKey, string> = {
  "language.title": "言語",
  "language.sub": "Tentacle の表示言語を選択します。",
  "settings.appearance": "外観",
  "settings.practice": "練習",
  "settings.notifications": "通知",
  "settings.privacy": "プライバシー",
  "settings.help": "ヘルプ",
  "settings.account": "アカウント",
  "theme.system": "システム",
  "theme.light": "ライト",
  "theme.dark": "ダーク",
  "theme.hint": "「システム」はデバイスの外観に従い、「ライト」と「ダーク」はテーマを固定します。",
  "uistyle.title": "UIスタイル",
  "uistyle.classic": "クラシック",
  "uistyle.classic.sub": "Tentacle 本来のデザイン。",
  "uistyle.hint":
    "アプリ全体の見た目を選びます。各アイデンティティは独自の配色・ホーム画面・コレクションを備えた完全な第二のデザインで、ライトとダークの両方に対応します。",
  "widgetstyle.title": "ホーム画面のウィジェット",
  "widgetstyle.auto": "アプリに合わせる",
  "widgetstyle.classic": "オリジナル",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "ホーム画面に置く Tentacle ウィジェットの見た目です。「アプリに合わせる」は上のUIスタイルに従い、「オリジナル」はクリーム地に真鍮色、「Deep」はタコの世界のターコイズになります。",
  "studiolayout.title": "スタジオのレイアウト",
  "studiolayout.hint":
    "練習する理由に合わせて部屋を選べます。時間も連続日数もセットも、どの部屋でも同じです。",
  "colorblind.title": "色覚サポートの配色",
  "colorblind.sub":
    "採点スケールの配色を変更し、正確な音を緑ではなく青で表示します——赤緑の色覚でも見やすくなります。記号（✓ ~ ✕）は常に表示されます。",
  "textsize.title": "文字サイズ",
  "textsize.sub": "すべてを大きくまたは小さく——楽譜や評価を読むのに便利です。",
  "size.small": "小",
  "size.default": "標準",
  "size.large": "大",
  "size.larger": "特大",
};

const ko: Record<MsgKey, string> = {
  "language.title": "언어",
  "language.sub": "Tentacle의 표시 언어를 선택하세요.",
  "settings.appearance": "화면 표시",
  "settings.practice": "연습",
  "settings.notifications": "알림",
  "settings.privacy": "개인정보",
  "settings.help": "도움말",
  "settings.account": "계정",
  "theme.system": "시스템",
  "theme.light": "라이트",
  "theme.dark": "다크",
  "theme.hint": "'시스템'은 기기 화면 설정을 따르고, '라이트'와 '다크'는 테마를 고정합니다.",
  "uistyle.title": "UI 스타일",
  "uistyle.classic": "클래식",
  "uistyle.classic.sub": "Tentacle의 원래 모습.",
  "uistyle.hint":
    "앱의 전체적인 모습을 선택하세요. 각 아이덴티티는 고유한 색상, 홈 화면, 컬렉션을 갖춘 완전한 두 번째 디자인이며 라이트와 다크를 모두 지원합니다.",
  "widgetstyle.title": "홈 화면 위젯",
  "widgetstyle.auto": "앱과 동일",
  "widgetstyle.classic": "오리지널",
  "widgetstyle.deep": "Deep",
  "widgetstyle.hint":
    "홈 화면에 놓인 Tentacle 위젯의 모습입니다. '앱과 동일'은 위의 UI 스타일을 따르고, '오리지널'은 크림 바탕에 황동색 위젯, 'Deep'은 문어 세계의 청록색입니다.",
  "studiolayout.title": "스튜디오 레이아웃",
  "studiolayout.hint":
    "연습하는 이유에 맞춰 방을 고르세요. 시간과 연속 일수, 오늘의 세트는 어느 방에서나 같습니다.",
  "colorblind.title": "색맹 팔레트",
  "colorblind.sub":
    "채점 색상을 조정해 음정이 맞는 음표를 초록색 대신 파란색으로 표시합니다 — 적록 색각에서 더 뚜렷합니다. 기호(✓ ~ ✕)는 항상 표시됩니다.",
  "textsize.title": "글자 크기",
  "textsize.sub": "모든 것을 크거나 작게 — 악보와 점수를 읽기에 편리합니다.",
  "size.small": "작게",
  "size.default": "기본",
  "size.large": "크게",
  "size.larger": "더 크게",
};

const messages: Record<Locale, Record<MsgKey, string>> = { en, es, fr, de, it, ru, zh, ja, ko };

/** First-run default: the device language if we translate it, else English. */
function detect(): Locale {
  const nav = ((typeof navigator !== "undefined" && navigator.language) || "").slice(0, 2).toLowerCase();
  return CODES.includes(nav) ? (nav as Locale) : "en";
}

function load(): Locale {
  if (!canStore()) return detect();
  try {
    const v = localStorage.getItem(KEY);
    return v && CODES.includes(v) ? (v as Locale) : detect();
  } catch {
    return detect();
  }
}

function apply(l: Locale) {
  try {
    document.documentElement.lang = l;
  } catch {
    /* no document (tests) */
  }
}

interface LocaleState {
  locale: Locale;
  setLocale: (l: Locale) => void;
  /** Bumped when a lazily-fetched dictionary lands, so `useTf` re-renders a
   *  component whose label was formatted before its locale's table arrived. */
  dictVersion: number;
}

export const useLocale = create<LocaleState>((set) => ({
  locale: load(),
  dictVersion: 0,
  setLocale: (locale) => {
    if (canStore()) {
      try {
        localStorage.setItem(KEY, locale);
      } catch {
        /* stay in-memory */
      }
    }
    apply(locale);
    set({ locale });
    translateNow(locale); // repaint the rest of the app's DOM in the new language
  },
}));

/**
 * The APP's locale, as a tag for Intl.
 *
 * Every toLocale* call in the app used to pass `undefined`, which is the DEVICE
 * locale — and the standard case is a school iPad provisioned in English with a
 * student who picked their own language in Settings. So "Sep 4", "September
 * 2026" and "1,204" sat inside a Japanese or Russian screen, permanently.
 *
 * Read imperatively rather than through the hook so the plain modules that
 * format (timeago, share, growth, studioStats) can use it too; a component
 * re-renders on a locale change through useLocale in any case.
 */
export function appLocale(): Locale {
  return useLocale.getState().locale;
}

/** Set <html lang> from the persisted locale before first paint (called in main.tsx). */
export function initLocale(): void {
  apply(useLocale.getState().locale);
}

/** Translate a key in the active locale, falling back to English then the key itself. */
export function t(key: MsgKey): string {
  const l = useLocale.getState().locale;
  return messages[l][key] ?? messages.en[key] ?? key;
}

/** Reactive `t` for components — re-renders when the locale changes. */
export function useT(): (key: MsgKey) => string {
  const locale = useLocale((s) => s.locale);
  return (key) => messages[locale][key] ?? messages.en[key] ?? key;
}

// ─── Templates: the one thing the DOM translator cannot do ───────────────────
// The translator matches a rendered string by its exact English text, so a label
// built from a value — `Delete ${name}`, `${n} days practised in a row` — never
// matches anything and ships in English inside a translated app. Screen-reader
// users got sixty-odd of those. The fix is to look the TEMPLATE up, then fill it:
// the dictionaries carry "Delete {name}" → "{name} 삭제", and tf() substitutes.
//
// Convention: placeholders are `{name}` — a word in braces, no spaces, no format
// specifiers. The key is the exact English template. A translation must keep every
// placeholder the template has (i18nDict.test.ts checks), and may reorder them,
// which is the whole reason a template beats string concatenation for a label:
// "{n} days" puts the number first in English and last in Japanese.

/** Fill a `{name}` template. Exported for the test; the callers want tf/useTf. */
export function fill(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : m,
  );
}

/**
 * Translate a template in the active locale and fill its placeholders.
 * English (and a locale whose dictionary has not arrived, or has no entry) fills
 * the English template. The result is final text: the DOM translator will not
 * match it, which is correct — it is already in the right language.
 */
export function tf(template: string, params: Record<string, string | number>): string {
  const l = useLocale.getState().locale;
  return fill(translateText(template, l), params);
}

/**
 * Reactive `tf` for components: re-renders on a locale change AND when the
 * locale's dictionary finishes loading, since the first render after a language
 * switch can beat the fetch and would otherwise stay English until something
 * else re-rendered the component.
 */
export function useTf(): (template: string, params: Record<string, string | number>) => string {
  const locale = useLocale((s) => s.locale);
  useLocale((s) => s.dictVersion); // subscribe; the value itself is not needed
  return (template, params) => fill(translateText(template, locale), params);
}

// ─── Lazy per-locale dictionaries ────────────────────────────────────────────
// Each non-English locale's exact-match table lives in its own module and is
// fetched only when that locale is active, so the main bundle ships no
// translations (English needs none). Vite code-splits each ./i18n-dict/<code>.ts
// into its own chunk from this dynamic import. Until the file lands, lookups fall
// through to English; the fetch's .then repaints once it arrives.
const dicts: Partial<Record<Locale, Record<string, string>>> = {};

/**
 * Locales whose chunk could not be fetched, so it is not asked for again.
 *
 * The fetch fails for ordinary reasons — a deploy has rotated the chunk hashes
 * under a still-cached bundle, or the device is simply offline the first time
 * that language is used — and staying English is the right answer while it
 * lasts. Retrying on the spot is not: ensureDict runs from every locale change,
 * from startI18n, and from the end of every graded run, so an unlatched failure
 * re-fetches the same missing chunk once per run for the life of the session.
 * Unhandled, each one is also an unhandled rejection, which a configured crash
 * reporter files as a fresh crash report.
 *
 * It is a latch for the session's asking, not for the language: startI18n clears
 * it when the device comes back online, so the offline first launch — the common
 * half of this — is not left in English until the app is killed and reopened.
 */
const failed = new Set<Locale>();

/** Whether a locale's dictionary has been given up on (exported for the test). */
export function dictFailed(locale: Locale): boolean {
  return failed.has(locale);
}

function ensureDict(locale: Locale): void {
  if (locale === "en" || dicts[locale] || failed.has(locale)) return;
  void import(`./i18n-dict/${locale}.ts`)
    .then((m) => {
      dicts[locale] = m.default;
      if (useLocale.getState().locale === locale) translateNow(locale);
      useLocale.setState((st) => ({ dictVersion: st.dictVersion + 1 }));
    })
    .catch(() => failed.add(locale));
}

// ─── Live DOM translator (everything outside the keyed Settings screen) ──────
// Look one rendered string up by its exact English text. English (and anything
// not in the dictionary — dynamic/user content) passes straight through.
/**
 * One exact-match lookup, and the reason it is not a bare index.
 *
 * The dictionaries are plain object literals, so `dict[text]` reads
 * Object.prototype for a string of exactly "constructor", "toString",
 * "valueOf", "hasOwnProperty" or "__proto__" — all reachable as a chosen
 * display name, folder, piece title, class name or annotation. `?? text`
 * cannot catch it: a function is not nullish, so the node was rewritten to
 * "function Object() { [native code] }" and doText cached that.
 *
 * Split out from translateText so it can be tested without a DOM.
 */
export function lookup(dict: Record<string, string> | undefined, text: string): string {
  return dict && Object.hasOwn(dict, text) ? dict[text] : text;
}

function translateText(text: string, locale: Locale): string {
  if (locale === "en") return text;
  return lookup(dicts[locale], text);
}

// We only mutate existing text-node values and a few text-bearing attributes —
// never add/remove nodes, which would fight React's reconciler. Originals are
// cached so switching languages (and back to English) restores exactly. Writes
// are check-before-write, so the observer never loops on its own mutations.
const ATTRS = ["placeholder", "title", "aria-label", "alt"];
const origText = new WeakMap<Text, string>();
/** What THIS module last wrote into each node/attribute. See `sourceText`. */
const wroteText = new WeakMap<Text, string>();
const wroteAttr = new WeakMap<Element, Record<string, string>>();

/**
 * Which string to translate: the cached English original, or what the DOM holds now.
 *
 * The cache exists so a re-translate (locale change) works from the English source
 * rather than from an already-translated string. But it was preferred
 * unconditionally, and React mutates a text node in place when its content
 * changes — so once a node had been translated, every later pass re-applied the
 * translation of the ORIGINAL string and permanently reverted anything React had
 * put there since. Any live-updating text on a translated screen was frozen.
 *
 * So the cache is only trustworthy while the DOM still holds what we wrote into
 * it. If it holds anything else, someone else owns the text now and the current
 * value is the new source.
 */
export function sourceText(
  current: string,
  cached: string | undefined,
  lastWritten: string | undefined,
): string {
  return cached !== undefined && lastWritten === current ? cached : current;
}
const origAttr = new WeakMap<Element, Record<string, string>>();

/** Skip code, fields the user types into, opted-out subtrees, and SVG (sheet music). */
function skip(el: Element | null): boolean {
  for (let n = el; n; n = n.parentElement) {
    if (n instanceof SVGElement) return true;
    const tag = n.tagName.toUpperCase();
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "TEXTAREA" || tag === "NOSCRIPT") return true;
    if ((n as HTMLElement).isContentEditable) return true;
    if (n.getAttribute("translate") === "no" || n.classList.contains("notranslate")) return true;
  }
  return false;
}

function doText(node: Text, locale: Locale): void {
  const current = node.nodeValue ?? "";
  const raw = sourceText(current, origText.get(node), wroteText.get(node));
  const core = raw.replace(/\s+/g, " ").trim();
  if (!core || !/[A-Za-z]/.test(core)) return; // English source has ASCII letters; skip pure punctuation
  const tr = translateText(core, locale);
  if (tr === core) {
    if (node.nodeValue !== raw) node.nodeValue = raw; // English/unknown → keep/restore original
    origText.delete(node); // nothing translated here — no original worth holding
    wroteText.set(node, raw);
    return;
  }
  origText.set(node, raw);
  const next = raw.match(/^\s*/)![0] + tr + raw.match(/\s*$/)![0]; // preserve surrounding whitespace
  if (node.nodeValue !== next) node.nodeValue = next;
  wroteText.set(node, next);
}

function doAttrs(el: Element, locale: Locale): void {
  let store = origAttr.get(el);
  let wrote = wroteAttr.get(el);
  for (const a of ATTRS) {
    if (!el.hasAttribute(a)) continue;
    const current = el.getAttribute(a) ?? "";
    // Same rule as doText: the cached original only wins while the attribute
    // still holds what we wrote, so a React-updated aria-label/placeholder is
    // not reverted to a translation of the string it replaced.
    const raw = sourceText(current, store?.[a], wrote?.[a]);
    const core = raw.trim();
    if (!core) continue;
    const tr = translateText(core, locale);
    if (!wrote) wroteAttr.set(el, (wrote = {}));
    if (tr === core) {
      if (el.getAttribute(a) !== raw) el.setAttribute(a, raw);
      if (store) delete store[a];
      wrote[a] = raw;
      continue;
    }
    if (!store) origAttr.set(el, (store = {}));
    store[a] = raw;
    if (el.getAttribute(a) !== tr) el.setAttribute(a, tr);
    wrote[a] = tr;
  }
}

function walk(root: Node, locale: Locale): void {
  if (root.nodeType === Node.TEXT_NODE) {
    if (!skip((root as Text).parentElement)) doText(root as Text, locale);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE) return;
  const el = root as Element;
  if (skip(el)) return;
  doAttrs(el, locale);
  const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = tw.nextNode(); n; n = tw.nextNode()) texts.push(n as Text);
  for (const txt of texts) if (!skip(txt.parentElement)) doText(txt, locale);
  el.querySelectorAll<HTMLElement>("[placeholder],[title],[aria-label],[alt]").forEach((d) => {
    if (!skip(d)) doAttrs(d, locale);
  });
}

let observer: MutationObserver | null = null;
/** Held down for the length of a live grading run — see the listener in startI18n. */
let paused = false;
let started = false;

const WATCH: MutationObserverInit = {
  subtree: true,
  childList: true,
  characterData: true,
  attributes: true,
  attributeFilter: ATTRS,
};

function onMutations(muts: MutationRecord[]): void {
  const l = useLocale.getState().locale;
  for (const m of muts) {
    if (m.type === "characterData" && m.target.nodeType === Node.TEXT_NODE) {
      if (!skip((m.target as Text).parentElement)) doText(m.target as Text, l);
    } else if (m.type === "attributes" && m.target instanceof Element) {
      if (!skip(m.target)) doAttrs(m.target, l);
    } else {
      m.addedNodes.forEach((n) => walk(n, l));
    }
  }
}

/** Start watching for whatever React renders next. Idempotent. */
function watch(): void {
  if (paused || typeof document === "undefined" || !document.body) return;
  observer ??= new MutationObserver(onMutations);
  observer.observe(document.body, WATCH);
}

/** …and stop. The observer is dropped rather than kept disconnected, so nothing
 *  can put a stale one back to work behind the locale's back. */
function unwatch(): void {
  observer?.disconnect();
  observer = null;
}

/** Re-translate the whole document into `locale` (idempotent; safe to call often). */
function translateNow(locale: Locale): void {
  if (typeof document === "undefined" || !document.body) return;
  ensureDict(locale); // kick off the lazy per-locale fetch (no-op once loaded, or for en)
  walk(document.body, locale);
}

/**
 * Start the live translator: an initial pass plus a MutationObserver that catches
 * whatever React renders later. Call once, after first render.
 *
 * The observer is installed only while a translated language is active. English
 * is the source language, so every mutation it delivers ends in translateText
 * handing the string straight back — but the walk to get there is real work, and
 * it is done for the default configuration of every user: one TreeWalker over
 * each added subtree plus a querySelectorAll, per mutation record, for the life
 * of the app. Scrolling a board or a class stream is a burst of those. The same
 * cost is what the karaoke pause below exists to avoid.
 */
export function startI18n(): void {
  if (typeof document === "undefined" || started) return;
  started = true;
  const now = () => useLocale.getState().locale;
  translateNow(now());
  if (now() !== "en") watch();
  // …and it is installed the moment a language is chosen. setLocale runs its own
  // translateNow AFTER this fires, so switching TO English still gets the one
  // restoring pass (origText/wroteText put the source strings back) — with the
  // observer already gone, so there is nothing left running afterwards.
  useLocale.subscribe((s, prev) => {
    if (s.locale === prev.locale) return;
    if (s.locale === "en") unwatch();
    else watch();
  });
  // A device that was offline is not offline for ever, and the latch below is a
  // guard against asking again and again inside one session, not a verdict on the
  // language. When the connection comes back the next ask is let through, and if
  // the chunk is missing for the other reason — a deploy that rotated the hashes
  // under this bundle — it fails once more and re-latches, which is the most
  // anything short of a reload can do about that one.
  window.addEventListener("online", () => {
    failed.clear();
    ensureDict(now());
  });
  // Live grading re-renders the score every frame, and every render is a burst of
  // mutations this observer would re-walk — so pause it for the run and do one
  // catch-up pass when it ends. Karaoke signals start/end over a window event
  // rather than an import, so the two sections' PRs stay independently mergeable.
  window.addEventListener("tentacle:live-grading", (e) => {
    if ((e as CustomEvent).detail) {
      paused = true;
      observer?.disconnect();
    } else {
      paused = false;
      if (now() === "en") return;
      watch();
      translateNow(now());
    }
  });
}
