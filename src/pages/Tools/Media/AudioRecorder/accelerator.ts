import { ACCELERATOR_PATTERN } from "@/audio-recorder/contract";

/** The part of a keyboard event the shortcut capture reads. */
export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/** Why a key press is not (yet) a shortcut: `modifier_only` just means "keep going". */
export type AcceleratorRejection = "modifier_only" | "no_modifier" | "windows_key" | "unsupported_key";
export type AcceleratorResult = { accelerator: string } | { rejected: AcceleratorRejection };

const NAMED_KEYS: Readonly<Record<string, string>> = {
  Space: "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert", Delete: "Delete",
};

const MODIFIER_CODES = /^(?:Control|Alt|Shift|Meta|OS)(?:Left|Right)$/;

/** The key of a press by its physical position, so the shortcut does not depend on the keyboard layout. */
function keyOf(code: string): string | null {
  const letter = /^Key([A-Z])$/.exec(code);
  if (letter) return letter[1];
  const digit = /^Digit(\d)$/.exec(code);
  if (digit) return digit[1];
  if (/^F(?:[1-9]|1\d|2[0-4])$/.test(code)) return code;
  return NAMED_KEYS[code] ?? null;
}

/** Turns a key press into the canonical accelerator (`Ctrl+Alt+R`) the main process accepts, or says why it is not one. */
export function acceleratorFromKeyPress(press: KeyPress): AcceleratorResult {
  if (MODIFIER_CODES.test(press.code)) return { rejected: "modifier_only" };
  if (press.metaKey) return { rejected: "windows_key" };
  const key = keyOf(press.code);
  if (!key) return { rejected: "unsupported_key" };
  if (!press.ctrlKey && !press.altKey && !press.shiftKey) return { rejected: "no_modifier" };
  const accelerator = [press.ctrlKey ? "Ctrl" : null, press.altKey ? "Alt" : null, press.shiftKey ? "Shift" : null, key].filter(Boolean).join("+");
  return ACCELERATOR_PATTERN.test(accelerator) ? { accelerator } : { rejected: "unsupported_key" };
}

const MAC_KEYS: Readonly<Record<string, string>> = { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Up: "↑", Down: "↓", Left: "←", Right: "→" };

/** `Ctrl+Alt+R` as the keys are written on screen: `Ctrl + Alt + R`, or `⌃⌥R` on macOS. */
export const formatAccelerator = (accelerator: string, mac = typeof window !== "undefined" && window.audioRecorder?.platform === "darwin"): string =>
  mac ? accelerator.split("+").map(key => MAC_KEYS[key] ?? key).join("") : accelerator.split("+").join(" + ");
