import type { MenuItemConstructorOptions } from "electron";

type MenuText = Record<
  "edit" | "window" | "about" | "services" | "hide" | "hideOthers" | "unhide" | "quit" | "undo" | "redo" | "cut" | "copy" | "paste" | "pasteAndMatchStyle" | "delete" | "selectAll" | "minimize" | "zoom" | "close" | "front",
  string
>;

const TEXT: Record<"zh" | "zh-Hant" | "ja" | "en", MenuText> = {
  zh: {
    edit: "编辑", window: "窗口", about: "关于 FusionKit", services: "服务", hide: "隐藏 FusionKit", hideOthers: "隐藏其他", unhide: "全部显示", quit: "退出 FusionKit",
    undo: "撤销", redo: "重做", cut: "剪切", copy: "拷贝", paste: "粘贴", pasteAndMatchStyle: "粘贴并匹配样式", delete: "删除", selectAll: "全选",
    minimize: "最小化", zoom: "缩放", close: "关闭窗口", front: "前置全部窗口",
  },
  "zh-Hant": {
    edit: "編輯", window: "視窗", about: "關於 FusionKit", services: "服務", hide: "隱藏 FusionKit", hideOthers: "隱藏其他", unhide: "顯示全部", quit: "結束 FusionKit",
    undo: "還原", redo: "重做", cut: "剪下", copy: "拷貝", paste: "貼上", pasteAndMatchStyle: "貼上並符合樣式", delete: "刪除", selectAll: "全選",
    minimize: "縮到最小", zoom: "縮放", close: "關閉視窗", front: "將此程式所有視窗移至最前",
  },
  ja: {
    edit: "編集", window: "ウインドウ", about: "FusionKit について", services: "サービス", hide: "FusionKit を非表示", hideOthers: "ほかを非表示", unhide: "すべてを表示", quit: "FusionKit を終了",
    undo: "取り消す", redo: "やり直す", cut: "カット", copy: "コピー", paste: "ペースト", pasteAndMatchStyle: "ペーストしてスタイルを合わせる", delete: "削除", selectAll: "すべてを選択",
    minimize: "しまう", zoom: "拡大/縮小", close: "ウインドウを閉じる", front: "すべてを手前に移動",
  },
  en: {
    edit: "Edit", window: "Window", about: "About FusionKit", services: "Services", hide: "Hide FusionKit", hideOthers: "Hide Others", unhide: "Show All", quit: "Quit FusionKit",
    undo: "Undo", redo: "Redo", cut: "Cut", copy: "Copy", paste: "Paste", pasteAndMatchStyle: "Paste and Match Style", delete: "Delete", selectAll: "Select All",
    minimize: "Minimize", zoom: "Zoom", close: "Close Window", front: "Bring All to Front",
  },
};

function menuText(systemLanguage: string): MenuText {
  const language = systemLanguage.toLowerCase();
  if (language.startsWith("zh")) return TEXT[/hant|-(tw|hk|mo)\b/.test(language) ? "zh-Hant" : "zh"];
  return TEXT[language.startsWith("ja") ? "ja" : "en"];
}

/**
 * The menu of the built app, in the language of the system, as the rest of the menu bar is.
 *
 * On macOS the editing keys (⌘C, ⌘V, ⌘X, ⌘A, ⌘Z) and ⌘Q, ⌘W, ⌘H, ⌘M reach a page only through
 * the application menu, so an empty menu would switch them off, in every text field too.
 * Elsewhere those keys need no menu and the window shows none. Neither menu has reload or
 * developer tools.
 */
export function appMenuTemplate(platform: NodeJS.Platform, systemLanguage: string): MenuItemConstructorOptions[] {
  if (platform !== "darwin") return [];
  const text = menuText(systemLanguage);
  return [
    {
      label: "FusionKit",
      submenu: [
        { role: "about", label: text.about }, { type: "separator" },
        { role: "services", label: text.services }, { type: "separator" },
        { role: "hide", label: text.hide }, { role: "hideOthers", label: text.hideOthers }, { role: "unhide", label: text.unhide }, { type: "separator" },
        { role: "quit", label: text.quit },
      ],
    },
    {
      label: text.edit,
      submenu: [
        { role: "undo", label: text.undo }, { role: "redo", label: text.redo }, { type: "separator" },
        { role: "cut", label: text.cut }, { role: "copy", label: text.copy }, { role: "paste", label: text.paste },
        { role: "pasteAndMatchStyle", label: text.pasteAndMatchStyle }, { role: "delete", label: text.delete }, { role: "selectAll", label: text.selectAll },
      ],
    },
    {
      role: "window",
      label: text.window,
      submenu: [
        { role: "minimize", label: text.minimize }, { role: "zoom", label: text.zoom }, { role: "close", label: text.close }, { type: "separator" },
        { role: "front", label: text.front },
      ],
    },
  ];
}
