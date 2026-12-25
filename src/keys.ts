/**
 * The letter of a keyboard event, for shortcuts such as Alt+N.
 *
 * On a Mac, Option+letter types a symbol (Option+O is "ø", Option+N starts "ñ"),
 * so `key` is not the letter. `code` still names the physical key. It is used
 * only when `key` is no plain letter, so other keyboard layouts keep working,
 * and never while someone types in a text field, where the symbol is wanted.
 * Ctrl+Alt is left out because Windows sends it for AltGr.
 */
export function letterOf(e: { key: string; code: string; altKey: boolean; ctrlKey: boolean; target: EventTarget | null }): string {
  const key = e.key.toLowerCase()
  if (!e.altKey || e.ctrlKey || /^[a-z]$/.test(key) || !/^Key[A-Z]$/.test(e.code)) return key
  if ((e.target as HTMLElement | null)?.closest?.('input,textarea,select,[contenteditable="true"]')) return key
  return e.code.slice(3).toLowerCase()
}
