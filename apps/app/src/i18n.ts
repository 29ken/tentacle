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
  "home.title": "Home layout",
  "home.classic": "Classic",
  "home.spotlight": "Spotlight",
  "home.hint": "How the home feed below Daily practice is arranged.",
  "studiolayout.title": "Studio layout",
  "studiolayout.classic": "Classic",
  "studiolayout.focus": "Focus",
  "studiolayout.dashboard": "Dashboard",
  "studiolayout.journal": "Journal",
  "studiolayout.hint":
    "How your practice room is arranged. Classic stacks the clock, tools and today's set; Focus shows one dial and one step, with the tools in a pull-up sheet; Dashboard is a panel of tiles with a week chart; Journal logs the session as it happens, with the tools on a dock.",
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
  "home.title": "Diseño de inicio",
  "home.classic": "Clásico",
  "home.spotlight": "Destacado",
  "home.hint": "Cómo se organiza el inicio debajo de Práctica diaria.",
  "studiolayout.title": "Diseño del estudio",
  "studiolayout.classic": "Clásico",
  "studiolayout.focus": "Concentración",
  "studiolayout.dashboard": "Panel",
  "studiolayout.journal": "Diario",
  "studiolayout.hint":
    "Cómo se organiza tu sala de práctica. Clásico apila el reloj, las herramientas y la rutina de hoy; Concentración muestra un solo dial y un paso, con las herramientas en una hoja desplegable; Panel es una cuadrícula de fichas con un gráfico semanal; Diario registra la sesión mientras ocurre, con las herramientas en una barra inferior.",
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
  "home.title": "Disposition de l'accueil",
  "home.classic": "Classique",
  "home.spotlight": "En vedette",
  "home.hint": "Comment le fil d'accueil sous Pratique quotidienne est organisé.",
  "studiolayout.title": "Disposition du studio",
  "studiolayout.classic": "Classique",
  "studiolayout.focus": "Concentration",
  "studiolayout.dashboard": "Tableau de bord",
  "studiolayout.journal": "Journal",
  "studiolayout.hint":
    "Comment votre salle de travail est organisée. Classique empile l'horloge, les outils et la séance du jour ; Concentration affiche un seul cadran et une seule étape, les outils dans un panneau coulissant ; Tableau de bord présente des tuiles avec un graphique de la semaine ; Journal consigne la séance au fil du temps, les outils sur une barre en bas.",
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
  "home.title": "Startseiten-Layout",
  "home.classic": "Klassisch",
  "home.spotlight": "Spotlight",
  "home.hint": "Wie der Startbereich unter „Tägliche Übung“ angeordnet ist.",
  "studiolayout.title": "Studio-Layout",
  "studiolayout.classic": "Klassisch",
  "studiolayout.focus": "Fokus",
  "studiolayout.dashboard": "Übersicht",
  "studiolayout.journal": "Protokoll",
  "studiolayout.hint":
    "Wie dein Überaum aufgebaut ist. Klassisch stapelt Uhr, Werkzeuge und das heutige Pensum; Fokus zeigt nur ein Zifferblatt und einen Schritt, die Werkzeuge liegen in einem Auszug; Übersicht ist ein Raster aus Kacheln mit Wochendiagramm; Protokoll schreibt die Session mit, die Werkzeuge sitzen auf einer Leiste unten.",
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
  "home.title": "Layout della home",
  "home.classic": "Classico",
  "home.spotlight": "In evidenza",
  "home.hint": "Come è organizzata la home sotto Pratica quotidiana.",
  "studiolayout.title": "Layout dello studio",
  "studiolayout.classic": "Classico",
  "studiolayout.focus": "Concentrazione",
  "studiolayout.dashboard": "Pannello",
  "studiolayout.journal": "Diario",
  "studiolayout.hint":
    "Come è organizzata la tua sala di studio. Classico impila orologio, strumenti e la sessione di oggi; Concentrazione mostra un solo quadrante e un passo, con gli strumenti in un pannello a scomparsa; Pannello è una griglia di riquadri con il grafico della settimana; Diario registra la sessione mentre accade, con gli strumenti su una barra in basso.",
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
  "home.title": "Макет главной",
  "home.classic": "Классический",
  "home.spotlight": "Акцент",
  "home.hint": "Как устроена главная лента под «Ежедневной практикой».",
  "studiolayout.title": "Вид студии",
  "studiolayout.classic": "Классический",
  "studiolayout.focus": "Фокус",
  "studiolayout.dashboard": "Панель",
  "studiolayout.journal": "Журнал",
  "studiolayout.hint":
    "Как устроена ваша репетиционная. «Классический» складывает часы, инструменты и сегодняшний набор; «Фокус» показывает один циферблат и один шаг, инструменты — в выдвижной панели; «Панель» — сетка плиток с графиком недели; «Журнал» ведёт запись занятия по ходу дела, инструменты — на нижней панели.",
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
  "home.title": "首页布局",
  "home.classic": "经典",
  "home.spotlight": "聚焦",
  "home.hint": "「每日练习」下方的首页内容如何排列。",
  "studiolayout.title": "练习室布局",
  "studiolayout.classic": "经典",
  "studiolayout.focus": "专注",
  "studiolayout.dashboard": "面板",
  "studiolayout.journal": "日志",
  "studiolayout.hint":
    "你的练习室如何排布。经典：依次排列计时、工具与今日练习；专注：只显示一个表盘和一个步骤，工具收进上拉面板；面板：由卡片组成的网格，含一周练习图表；日志：按时间记录本次练习，工具固定在底部工具条。",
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
  "home.title": "ホームのレイアウト",
  "home.classic": "クラシック",
  "home.spotlight": "スポットライト",
  "home.hint": "「デイリー練習」の下のホームの並び方。",
  "studiolayout.title": "スタジオのレイアウト",
  "studiolayout.classic": "クラシック",
  "studiolayout.focus": "フォーカス",
  "studiolayout.dashboard": "ダッシュボード",
  "studiolayout.journal": "ジャーナル",
  "studiolayout.hint":
    "練習室の並び方。クラシックは時計・ツール・今日のセットを積み重ねます。フォーカスはダイヤルと次の一歩だけを見せ、ツールは引き出しに収めます。ダッシュボードは週のグラフを含むタイル表示。ジャーナルは練習の経過をそのまま記録し、ツールは下のドックに置きます。",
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
  "home.title": "홈 레이아웃",
  "home.classic": "클래식",
  "home.spotlight": "스포트라이트",
  "home.hint": "'매일 연습' 아래 홈 피드의 배치 방식.",
  "studiolayout.title": "스튜디오 레이아웃",
  "studiolayout.classic": "클래식",
  "studiolayout.focus": "집중",
  "studiolayout.dashboard": "대시보드",
  "studiolayout.journal": "일지",
  "studiolayout.hint":
    "연습실을 어떻게 배치할지 고릅니다. 클래식은 시계와 도구, 오늘의 세트를 차례로 쌓습니다. 집중은 다이얼 하나와 다음 한 단계만 보여 주고 도구는 올려 여는 시트에 넣습니다. 대시보드는 주간 그래프가 있는 타일 격자입니다. 일지는 연습을 시간순으로 기록하고 도구는 아래 독에 둡니다.",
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
}

export const useLocale = create<LocaleState>((set) => ({
  locale: load(),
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

// ─── Lazy per-locale dictionaries ────────────────────────────────────────────
// Each non-English locale's exact-match table lives in its own module and is
// fetched only when that locale is active, so the main bundle ships no
// translations (English needs none). Vite code-splits each ./i18n-dict/<code>.ts
// into its own chunk from this dynamic import. Until the file lands, lookups fall
// through to English; the fetch's .then repaints once it arrives.
const dicts: Partial<Record<Locale, Record<string, string>>> = {};

function ensureDict(locale: Locale): void {
  if (locale === "en" || dicts[locale]) return;
  void import(`./i18n-dict/${locale}.ts`).then((m) => {
    dicts[locale] = m.default;
    if (useLocale.getState().locale === locale) translateNow(locale);
  });
}

// ─── Live DOM translator (everything outside the keyed Settings screen) ──────
// Look one rendered string up by its exact English text. English (and anything
// not in the dictionary — dynamic/user content) passes straight through.
function translateText(text: string, locale: Locale): string {
  if (locale === "en") return text;
  return dicts[locale]?.[text] ?? text;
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

/** Re-translate the whole document into `locale` (idempotent; safe to call often). */
function translateNow(locale: Locale): void {
  if (typeof document === "undefined" || !document.body) return;
  ensureDict(locale); // kick off the lazy per-locale fetch (no-op once loaded, or for en)
  walk(document.body, locale);
}

/**
 * Start the live translator: an initial pass plus a MutationObserver that catches
 * whatever React renders later. Call once, after first render.
 */
export function startI18n(): void {
  if (typeof document === "undefined" || observer) return;
  const now = () => useLocale.getState().locale;
  const opts: MutationObserverInit = {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  };
  translateNow(now());
  observer = new MutationObserver((muts) => {
    const l = now();
    for (const m of muts) {
      if (m.type === "characterData" && m.target.nodeType === Node.TEXT_NODE) {
        if (!skip((m.target as Text).parentElement)) doText(m.target as Text, l);
      } else if (m.type === "attributes" && m.target instanceof Element) {
        if (!skip(m.target)) doAttrs(m.target, l);
      } else {
        m.addedNodes.forEach((n) => walk(n, l));
      }
    }
  });
  observer.observe(document.body, opts);
  // Live grading re-renders the score every frame, and every render is a burst of
  // mutations this observer would re-walk — so pause it for the run and do one
  // catch-up pass when it ends. Karaoke signals start/end over a window event
  // rather than an import, so the two sections' PRs stay independently mergeable.
  window.addEventListener("tentacle:live-grading", (e) => {
    if (!observer) return;
    if ((e as CustomEvent).detail) observer.disconnect();
    else {
      observer.observe(document.body, opts); // re-observe while observing is a no-op
      translateNow(now());
    }
  });
}
