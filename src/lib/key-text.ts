const isMac = typeof navigator !== "undefined" && navigator.userAgent.includes("Mac");

/**
 * Shortcut text as the keyboard at hand writes it. Texts name keys the Windows way (`Ctrl+F`); on a Mac the
 * same shortcut is pressed with Command and is written `⌘F`. Not for the recorder's global shortcuts, which
 * really are Control on a Mac.
 */
export function keyText(text: string, mac: boolean = isMac): string {
  if (!mac) return text;
  return text
    .replace(/\bCtrl\+Y\b/g, "⇧⌘Z")
    .replace(/\bCtrl\b\+?/g, "⌘")
    .replace(/\bShift\+/g, "⇧")
    .replace(/\bAlt\+/g, "⌥")
    .replace(/\bDel(ete)?\b/g, "⌫");
}
