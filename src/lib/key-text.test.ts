import { describe, expect, it } from "vitest";
import { keyText } from "./key-text";

describe("shortcut text", () => {
  it("is written with the Mac keys on a Mac only", () => {
    const texts = ["查找与替换（Ctrl+F）", "Ctrl+Z / Ctrl+Y", "单击 / Ctrl / Shift", "Ctrl+Enter 保存 · Esc 取消 · Alt+↓ 下一段", "上一条（Shift+Enter）", "Delete", "Del", "Delete the selected subtitles"];
    expect(texts.map((text) => keyText(text, false))).toEqual(texts);
    expect(texts.map((text) => keyText(text, true))).toEqual(["查找与替换（⌘F）", "⌘Z / ⇧⌘Z", "单击 / ⌘ / Shift", "⌘Enter 保存 · Esc 取消 · ⌥↓ 下一段", "上一条（⇧Enter）", "⌫", "⌫", "Delete the selected subtitles"]);
  });
});
