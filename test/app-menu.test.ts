import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";
import { appMenuTemplate } from "../electron/main/app-menu";

const items = (menu: MenuItemConstructorOptions[]) => menu.flatMap((item) => (item.submenu ?? []) as MenuItemConstructorOptions[]);

describe("application menu of the built app", () => {
  it("keeps the macOS keys that only a menu provides, without reload or developer tools", () => {
    const roles = items(appMenuTemplate("darwin", "zh-Hans-CN")).map((item) => item.role).filter(Boolean);
    for (const role of ["undo", "redo", "cut", "copy", "paste", "selectAll", "quit", "hide", "minimize", "close"]) expect(roles).toContain(role);
    for (const role of ["reload", "forceReload", "toggleDevTools"]) expect(roles).not.toContain(role);
  });

  it("follows the system language and gives other systems no menu", () => {
    const edit = (language: string) => appMenuTemplate("darwin", language)[1].label;
    expect(["zh-Hans-CN", "zh-Hant-TW", "zh-TW", "ja-JP", "en-US", "fr-FR"].map(edit)).toEqual(["编辑", "編輯", "編輯", "編集", "Edit", "Edit"]);
    expect(appMenuTemplate("win32", "zh-CN")).toEqual([]);
  });
});
