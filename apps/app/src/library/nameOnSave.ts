/**
 * Name a sheet on its way into the Library.
 *
 * Every route in — a picked file, a share, an IMSLP download, a catalogue save, a
 * generated fundamentals sheet, a copy composed in the reader — asks here first, so the
 * piece is named at the moment it is added rather than landing in the grid as
 * "IMSLP123456-PMLP54321-Violin_I" and waiting for someone to find ⋯ Rename.
 *
 * It is the SAME `window.prompt` the ⋯ menu's Rename and "Name your folder" already use:
 * one naming affordance across the section, and — unlike a React dialog — it works from
 * `state/useSharedImport`, which runs outside the component tree on a share-sheet launch
 * and has nowhere to mount one.
 *
 * DISMISSING NEVER CANCELS THE SAVE. By the time some of these ask, the work is already
 * done and exists nowhere else — an IMSLP download that took a minute, a scan of a page
 * that is no longer under the camera — so Cancel means "the default is fine", the one
 * reading of it that cannot lose a file. A blank name means the same: a document must
 * have a name, and `useImports.rename` / `useDocTitles.retitle` both read blank as
 * "clear it", which here would leave the piece nameless.
 */
import { appLocale } from "../i18n.ts";
import { libraryDialogCopy } from "./dialogCopy.ts";

/** What a sheet is called when there is nothing to call it. */
export const UNTITLED = "Untitled sheet";


/** A trailing `.pdf` / `.musicxml` / `.mxl` — short, unspaced, and carrying at least one
 *  letter, because "Trio No.1" ends in a dotted NUMBER and that is part of its name. */
const EXTENSION = /\.[A-Za-z0-9]{1,8}$/;

function withoutExtension(filename: string): string {
  const found = EXTENSION.exec(filename);
  return found && /[A-Za-z]/.test(found[0]) ? filename.slice(0, found.index) : filename;
}

/**
 * A file's name, cleaned up into something worth presetting: no extension, no IMSLP
 * catalogue prefix (`IMSLP123456-PMLP54321-`), underscores back to spaces.
 *
 * FILENAMES ONLY. A title that is already a title goes to `askSheetName` untouched —
 * "Piano Trio, Op.8" has no extension to take off, only an opus number to lose.
 */
export function defaultSheetName(filename: string): string {
  const cleaned = withoutExtension(filename ?? "")
    .replace(/^IMSLP\d+-PMLP\d+-/i, "") // IMSLP's own filing prefix
    .replace(/_+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || UNTITLED;
}

/**
 * Ask what to call this sheet, preset to `defaultTitle`. Always returns a usable name —
 * the typed one, else the default (see the module note: this never reports a cancel,
 * because no caller may take one as a reason to throw the file away).
 */
export function askSheetName(defaultTitle: string): string {
  const preset = (defaultTitle ?? "").trim() || UNTITLED;
  let typed: string | null = null;
  try {
    typed =
      typeof window === "undefined"
        ? null
        : window.prompt(libraryDialogCopy(appLocale()).nameSheet, preset);
  } catch {
    return preset; // no prompt on this host (a headless run) — the default stands
  }
  return typed == null ? preset : typed.trim() || preset;
}
