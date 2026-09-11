/**
 * What the library's native confirmations SAY, in every language the app ships.
 *
 * Same reason `notifications/copy.ts` exists: `window.confirm` is drawn by the OS
 * from a string handed across the bridge, so it never enters the document the live
 * DOM translator watches. Left as literals at the call sites, a student whose whole
 * app is Russian was asked "Delete “…”? This removes the scanned pages from this
 * device." in English — and these are the app's destructive confirmations, the one
 * place where not understanding the question costs you the thing.
 *
 * Entries are functions wherever a name or a count is spliced in, because an
 * exact-match dictionary has nothing to match once that happens. Where a language
 * would need several plural forms for a counted noun, the wording sidesteps the
 * count rather than growing a plural engine for a handful of sentences — the
 * English "2 items" becomes a phrase that reads correctly for any number.
 *
 * Type-only import of `Locale`: this module is data and pulls in no store. The
 * caller reads the active locale and passes it down.
 */
import type { Locale } from "../i18n.ts";

export interface LibraryDialogCopy {
  /** Bulk delete from the board. `what` is already-localised ("2 sheets and 1 folder"). */
  deleteSelection: (what: string, foldersToo: boolean) => string;
  /** Counted pieces of a bulk selection, joined by the locale's own "and". */
  countFolders: (n: number) => string;
  countDocs: (n: number) => string;
  join: (parts: string[]) => string;
  /** ⋯ menu on a folder — contents survive, they move up a level. */
  deleteFolder: (name: string) => string;
  /** Per-document deletes, by what is actually destroyed. */
  deleteScan: (title: string) => string;
  deleteImport: (title: string) => string;
  deleteGenerated: (title: string) => string;
  removeFromLibrary: (title: string) => string;
  /** Annotation size lock, and the two ways of arriving at it. */
  sizeChangeMovesMarks: string;
  /** Size change on a piece whose page turns the player set by hand. */
  sizeChangeResetsPageTurns: string;
  lockSizeToAnnotate: (size: string) => string;
  /** Opening a very large score full screen. */
  largeScoreFullscreen: string;
}

const en: LibraryDialogCopy = {
  countFolders: (n) => `${n} folder${n === 1 ? "" : "s"}`,
  countDocs: (n) => `${n} item${n === 1 ? "" : "s"}`,
  join: (p) => p.join(" and "),
  deleteSelection: (what, foldersToo) =>
    `Delete ${what}?${foldersToo ? " Everything inside the folders goes too." : ""} This can't be undone.`,
  deleteFolder: (name) => `Delete the folder “${name}”? Everything inside it moves up a level.`,
  deleteScan: (t) => `Delete “${t}”? This removes the scanned pages from this device.`,
  deleteImport: (t) => `Delete “${t}”? This removes your imported score.`,
  deleteGenerated: (t) => `Delete “${t}”? This removes the sheet you generated.`,
  removeFromLibrary: (t) =>
    `Remove “${t}” from your library? The file stays on the device that has it.`,
  sizeChangeResetsPageTurns:
    "Changing the note size will reset the page turns you set. Continue?",
  sizeChangeMovesMarks:
    "Changing size will move your markings with the music — they may shift slightly. Continue?",
  lockSizeToAnnotate: (size) =>
    `Marking up locks this piece at size ${size} — changing the note size later will move your markings with the music, and they may shift slightly. Continue?`,
  largeScoreFullscreen:
    "This is a large score — it can take a while to render, and you can't leave the reader until it finishes. Open full screen?",
};

const es: LibraryDialogCopy = {
  countFolders: (n) => `${n} carpeta${n === 1 ? "" : "s"}`,
  countDocs: (n) => `${n} elemento${n === 1 ? "" : "s"}`,
  join: (p) => p.join(" y "),
  deleteSelection: (what, foldersToo) =>
    `¿Eliminar ${what}?${foldersToo ? " También se eliminará todo lo que hay dentro de las carpetas." : ""} Esto no se puede deshacer.`,
  deleteFolder: (name) => `¿Eliminar la carpeta «${name}»? Todo lo que contiene subirá un nivel.`,
  deleteScan: (t) => `¿Eliminar «${t}»? Se borrarán las páginas escaneadas de este dispositivo.`,
  deleteImport: (t) => `¿Eliminar «${t}»? Se borrará la partitura que importaste.`,
  deleteGenerated: (t) => `¿Eliminar «${t}»? Se borrará la partitura que generaste.`,
  removeFromLibrary: (t) =>
    `¿Quitar «${t}» de tu biblioteca? El archivo permanecerá en el dispositivo que lo tiene.`,
  sizeChangeResetsPageTurns:
    "Cambiar el tamaño de las notas restablecerá los pasos de página que configuraste. ¿Continuar?",
  sizeChangeMovesMarks:
    "Cambiar el tamaño moverá tus anotaciones con la música — pueden desplazarse un poco. ¿Continuar?",
  lockSizeToAnnotate: (size) =>
    `Anotar fija esta pieza en el tamaño ${size} — si cambias el tamaño más adelante, tus anotaciones se moverán con la música y pueden desplazarse un poco. ¿Continuar?`,
  largeScoreFullscreen:
    "Es una partitura grande — puede tardar en dibujarse y no podrás salir del lector hasta que termine. ¿Abrir en pantalla completa?",
};

const fr: LibraryDialogCopy = {
  countFolders: (n) => `${n} dossier${n === 1 ? "" : "s"}`,
  countDocs: (n) => `${n} élément${n === 1 ? "" : "s"}`,
  join: (p) => p.join(" et "),
  deleteSelection: (what, foldersToo) =>
    `Supprimer ${what} ?${foldersToo ? " Tout ce qui se trouve dans les dossiers sera aussi supprimé." : ""} C'est irréversible.`,
  deleteFolder: (name) => `Supprimer le dossier « ${name} » ? Son contenu remontera d'un niveau.`,
  deleteScan: (t) => `Supprimer « ${t} » ? Les pages scannées seront retirées de cet appareil.`,
  deleteImport: (t) => `Supprimer « ${t} » ? La partition que tu as importée sera retirée.`,
  deleteGenerated: (t) => `Supprimer « ${t} » ? La partition que tu as générée sera retirée.`,
  removeFromLibrary: (t) =>
    `Retirer « ${t} » de ta bibliothèque ? Le fichier restera sur l'appareil qui le contient.`,
  sizeChangeResetsPageTurns:
    "Changer la taille des notes réinitialisera les tournes que tu as réglées. Continuer ?",
  sizeChangeMovesMarks:
    "Changer la taille déplacera tes annotations avec la musique — elles peuvent bouger légèrement. Continuer ?",
  lockSizeToAnnotate: (size) =>
    `Annoter fige ce morceau à la taille ${size} — changer la taille ensuite déplacera tes annotations avec la musique, et elles peuvent bouger légèrement. Continuer ?`,
  largeScoreFullscreen:
    "Cette partition est volumineuse — son rendu peut prendre un moment et tu ne pourras pas quitter le lecteur avant la fin. Ouvrir en plein écran ?",
};

const de: LibraryDialogCopy = {
  countFolders: (n) => `${n} Ordner`,
  countDocs: (n) => `${n} Element${n === 1 ? "" : "e"}`,
  join: (p) => p.join(" und "),
  deleteSelection: (what, foldersToo) =>
    `${what} löschen?${foldersToo ? " Alles in den Ordnern wird mitgelöscht." : ""} Das lässt sich nicht rückgängig machen.`,
  deleteFolder: (name) => `Ordner „${name}“ löschen? Der Inhalt rückt eine Ebene nach oben.`,
  deleteScan: (t) => `„${t}“ löschen? Die gescannten Seiten werden von diesem Gerät entfernt.`,
  deleteImport: (t) => `„${t}“ löschen? Deine importierten Noten werden entfernt.`,
  deleteGenerated: (t) => `„${t}“ löschen? Die von dir erzeugten Noten werden entfernt.`,
  removeFromLibrary: (t) =>
    `„${t}“ aus deiner Bibliothek entfernen? Die Datei bleibt auf dem Gerät, das sie hat.`,
  sizeChangeResetsPageTurns:
    "Eine andere Notengröße setzt die von dir gesetzten Seitenwenden zurück. Fortfahren?",
  sizeChangeMovesMarks:
    "Eine andere Größe verschiebt deine Notizen mit den Noten — sie können leicht verrutschen. Fortfahren?",
  lockSizeToAnnotate: (size) =>
    `Mit dem Annotieren wird dieses Stück auf Größe ${size} festgelegt — änderst du die Notengröße später, wandern deine Notizen mit und können leicht verrutschen. Fortfahren?`,
  largeScoreFullscreen:
    "Das sind umfangreiche Noten — das Rendern kann dauern, und du kannst den Reader bis dahin nicht verlassen. Im Vollbild öffnen?",
};

const it: LibraryDialogCopy = {
  countFolders: (n) => `${n} cartella${n === 1 ? "" : "e"}`,
  countDocs: (n) => `${n} element${n === 1 ? "o" : "i"}`,
  join: (p) => p.join(" e "),
  deleteSelection: (what, foldersToo) =>
    `Eliminare ${what}?${foldersToo ? " Verrà eliminato anche tutto ciò che è nelle cartelle." : ""} Non si può annullare.`,
  deleteFolder: (name) => `Eliminare la cartella «${name}»? Il contenuto salirà di un livello.`,
  deleteScan: (t) => `Eliminare «${t}»? Le pagine scansionate verranno rimosse da questo dispositivo.`,
  deleteImport: (t) => `Eliminare «${t}»? Verrà rimossa la partitura che hai importato.`,
  deleteGenerated: (t) => `Eliminare «${t}»? Verrà rimossa la partitura che hai generato.`,
  removeFromLibrary: (t) =>
    `Rimuovere «${t}» dalla tua libreria? Il file resterà sul dispositivo che lo contiene.`,
  sizeChangeResetsPageTurns:
    "Cambiare la dimensione delle note azzererà le voltate che hai impostato. Continuare?",
  sizeChangeMovesMarks:
    "Cambiare dimensione sposterà le tue annotazioni insieme alla musica — potrebbero spostarsi leggermente. Continuare?",
  lockSizeToAnnotate: (size) =>
    `Annotare blocca questo brano alla dimensione ${size} — cambiandola in seguito le tue annotazioni si sposteranno con la musica e potrebbero spostarsi leggermente. Continuare?`,
  largeScoreFullscreen:
    "È una partitura grande — il rendering può richiedere tempo e non potrai uscire dal lettore finché non finisce. Aprire a schermo intero?",
};

const ru: LibraryDialogCopy = {
  countFolders: (n) => `папок: ${n}`,
  countDocs: (n) => `объектов: ${n}`,
  join: (p) => p.join(", "),
  deleteSelection: (what, foldersToo) =>
    `Удалить (${what})?${foldersToo ? " Всё, что внутри папок, тоже будет удалено." : ""} Это нельзя отменить.`,
  deleteFolder: (name) => `Удалить папку «${name}»? Всё, что внутри, поднимется на уровень выше.`,
  deleteScan: (t) => `Удалить «${t}»? Отсканированные страницы будут удалены с этого устройства.`,
  deleteImport: (t) => `Удалить «${t}»? Импортированные ноты будут удалены.`,
  deleteGenerated: (t) => `Удалить «${t}»? Созданные тобой ноты будут удалены.`,
  removeFromLibrary: (t) =>
    `Убрать «${t}» из библиотеки? Файл останется на устройстве, где он есть.`,
  sizeChangeResetsPageTurns:
    "Изменение размера нот сбросит переходы страниц, которые ты настроил. Продолжить?",
  sizeChangeMovesMarks:
    "Изменение размера сдвинет твои пометки вместе с нотами — они могут немного сместиться. Продолжить?",
  lockSizeToAnnotate: (size) =>
    `Пометки закрепят эту пьесу на размере ${size} — если потом изменить размер нот, пометки сдвинутся вместе с ними и могут немного сместиться. Продолжить?`,
  largeScoreFullscreen:
    "Это большие ноты — отрисовка может занять время, и до её окончания выйти из ридера нельзя. Открыть во весь экран?",
};

const zh: LibraryDialogCopy = {
  countFolders: (n) => `${n} 个文件夹`,
  countDocs: (n) => `${n} 个项目`,
  join: (p) => p.join("和"),
  deleteSelection: (what, foldersToo) =>
    `删除${what}？${foldersToo ? "文件夹里的内容也会一并删除。" : ""}此操作无法撤销。`,
  deleteFolder: (name) => `删除文件夹“${name}”？里面的内容会移到上一层。`,
  deleteScan: (t) => `删除“${t}”？扫描的页面将从此设备移除。`,
  deleteImport: (t) => `删除“${t}”？你导入的乐谱将被移除。`,
  deleteGenerated: (t) => `删除“${t}”？你生成的乐谱将被移除。`,
  removeFromLibrary: (t) => `从曲库中移除“${t}”？文件仍会留在拥有它的设备上。`,
  sizeChangeResetsPageTurns:
    "改变音符大小会重置你设置的翻页点。要继续吗？",
  sizeChangeMovesMarks: "改变大小会让你的标记随乐谱移动 — 位置可能略有偏移。要继续吗？",
  lockSizeToAnnotate: (size) =>
    `标记会把这首曲子锁定在大小 ${size} — 之后改变音符大小时，你的标记会随乐谱移动，位置可能略有偏移。要继续吗？`,
  largeScoreFullscreen: "这是一份大乐谱 — 渲染需要一些时间，完成前无法离开阅读器。要全屏打开吗？",
};

const ja: LibraryDialogCopy = {
  countFolders: (n) => `フォルダ ${n} 件`,
  countDocs: (n) => `項目 ${n} 件`,
  join: (p) => p.join("と"),
  deleteSelection: (what, foldersToo) =>
    `${what}を削除しますか？${foldersToo ? "フォルダの中身もすべて削除されます。" : ""}元に戻せません。`,
  deleteFolder: (name) => `フォルダ「${name}」を削除しますか？中身は一つ上の階層に移動します。`,
  deleteScan: (t) => `「${t}」を削除しますか？スキャンしたページがこの端末から削除されます。`,
  deleteImport: (t) => `「${t}」を削除しますか？読み込んだ楽譜が削除されます。`,
  deleteGenerated: (t) => `「${t}」を削除しますか？作成した楽譜が削除されます。`,
  removeFromLibrary: (t) =>
    `「${t}」をライブラリから外しますか？ファイルは持っている端末に残ります。`,
  sizeChangeResetsPageTurns:
    "音符サイズを変えると、設定したページめくりがリセットされます。続けますか？",
  sizeChangeMovesMarks:
    "サイズを変えると書き込みが楽譜と一緒に動きます — 少しずれることがあります。続けますか？",
  lockSizeToAnnotate: (size) =>
    `書き込むとこの曲はサイズ ${size} に固定されます — あとで音符サイズを変えると書き込みが楽譜と一緒に動き、少しずれることがあります。続けますか？`,
  largeScoreFullscreen:
    "大きな楽譜です — 描画に時間がかかり、終わるまでリーダーから出られません。全画面で開きますか？",
};

const ko: LibraryDialogCopy = {
  countFolders: (n) => `폴더 ${n}개`,
  countDocs: (n) => `항목 ${n}개`,
  join: (p) => p.join(", "),
  deleteSelection: (what, foldersToo) =>
    `${what}을(를) 삭제할까요?${foldersToo ? " 폴더 안의 모든 항목도 함께 삭제됩니다." : ""} 되돌릴 수 없습니다.`,
  deleteFolder: (name) => `폴더 “${name}”을(를) 삭제할까요? 안에 있는 항목은 한 단계 위로 이동합니다.`,
  deleteScan: (t) => `“${t}”을(를) 삭제할까요? 스캔한 페이지가 이 기기에서 삭제됩니다.`,
  deleteImport: (t) => `“${t}”을(를) 삭제할까요? 가져온 악보가 삭제됩니다.`,
  deleteGenerated: (t) => `“${t}”을(를) 삭제할까요? 만든 악보가 삭제됩니다.`,
  removeFromLibrary: (t) =>
    `“${t}”을(를) 라이브러리에서 뺄까요? 파일은 가지고 있는 기기에 그대로 남습니다.`,
  sizeChangeResetsPageTurns:
    "음표 크기를 바꾸면 직접 설정한 페이지 넘김이 초기화됩니다. 계속할까요?",
  sizeChangeMovesMarks:
    "크기를 바꾸면 표시가 악보를 따라 움직입니다 — 조금 어긋날 수 있습니다. 계속할까요?",
  lockSizeToAnnotate: (size) =>
    `표시를 시작하면 이 곡은 크기 ${size}(으)로 고정됩니다 — 나중에 음표 크기를 바꾸면 표시가 악보를 따라 움직이며 조금 어긋날 수 있습니다. 계속할까요?`,
  largeScoreFullscreen:
    "큰 악보입니다 — 그리는 데 시간이 걸리고, 끝날 때까지 리더를 나갈 수 없습니다. 전체 화면으로 열까요?",
};

const TABLE: Record<Locale, LibraryDialogCopy> = { en, es, fr, de, it, ru, zh, ja, ko };

/** The library's confirmation copy for one locale, falling back to English. */
export function libraryDialogCopy(locale: Locale): LibraryDialogCopy {
  return TABLE[locale] ?? en;
}
