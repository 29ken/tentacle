/**
 * Whether the lesson-recording notice needs a line saying it is in English.
 *
 * The notice and the consent sentence under it are legal text about recording a
 * second person and naming who receives the audio, and the dictionaries hold
 * them as the English source on purpose (see the NEEDS HUMAN LEGAL REVIEW block
 * in i18n-dict): a mistranslation would misstate what is being agreed to, so
 * the screen stays English in every locale until reviewed copy exists. That
 * leaves a non-English reader ticking a box under text in a language they did
 * not choose, with nothing to say why. The one translatable line above it says
 * so — ordinary UI copy, not legal text, so it needs no review. Once every
 * locale carries reviewed copy this becomes `false` for good and the line goes.
 */
export function needsEnglishOnlyNote(locale: string): boolean {
  return locale !== "en";
}
