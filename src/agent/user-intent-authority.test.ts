import { describe, expect, it } from "vitest";
import type { AgentMessage } from "./types";
import { isPathWithin, latestUserMessage, latestUserMessageText, userMentionedDirectory, userMentionedPath, userNamedContainingFolder, userRequestedOverwrite } from "./user-intent-authority";

const user = (content: string): AgentMessage => ({ id: content, role: "user", content, timestamp: 1 });

describe("user intent authority", () => {
  it.each(["同名文件直接覆盖", "覆盖已有文件", "Overwrite existing files", "replace the old ones", "既存ファイルを上書きして"])("accepts explicit overwrite: %s", (text) => {
    expect(userRequestedOverwrite(text)).toBe(true);
  });
  it.each(["转成 LRC", "不要覆盖", "别覆盖原文件", "Do not overwrite anything", "don't replace files", "keep both copies"])("rejects missing or negated overwrite: %s", (text) => {
    expect(userRequestedOverwrite(text)).toBe(false);
  });
  it("matches whole typed directories across separators and CJK neighbours", () => {
    const messages = [user("输出到D:\\Subs\\out目录"), { ...user("C:/Secret"), role: "assistant" as const }];
    expect(userMentionedDirectory(messages, "D:/Subs/out")).toBe(true);
    expect(userMentionedDirectory(messages, "d:\\subs\\out\\")).toBe(true);
    expect(userMentionedDirectory(messages, "D:/Subs")).toBe(false);
    expect(userMentionedDirectory(messages, "D:/Subs/o")).toBe(false);
    expect(userMentionedDirectory(messages, "C:/Secret")).toBe(false);
    expect(userMentionedDirectory([user("save to /")], "/")).toBe(false);
  });
  it("accepts a typed path and what is inside it, across case, separators and CJK neighbours", () => {
    const messages = [user("把D:\\Videos\\第一季里的视频转写，再看 /Users/me/.config/..notes/v1..2 和 E:/Clips/...")];
    for (const target of ["D:/Videos/第一季", "d:\\videos\\第一季\\Disc 2\\a.mp4", "D:/Videos/第一季/.hidden/a..b.mp4", "D:/Videos/第一季/..a/b...mp4",
      "/Users/me/.config/..notes/v1..2/a.srt", "E:/Clips", "E:/Clips/a.mp4"]) expect(userMentionedPath(messages, target), target).toBe(true);
    expect(userMentionedPath(messages, "D:/Private/a.mp4")).toBe(false);
  });
  it.each(["D:/Videos/../Private/a.mp4", "D:\\Videos\\..\\Private\\a.mp4", "D:/Videos\\..//Private/a.mp4", "D:/Videos/sub/../../Private", "D:/Videos/..", "D:\\Videos\\..\\",
    "D:/Videos/./a.mp4", "D:/Videos/.", "D:/Videos/.. /Private", "D:/Videos/ ../Private", "D:/Videos/.../Private"])("refuses a target with a dot segment under a typed folder: %s", (target) => {
    const messages = [user("处理 D:/Videos 里的视频")];
    expect(userMentionedPath(messages, target)).toBe(false);
    expect(userMentionedDirectory(messages, target)).toBe(false);
  });
  it("grants nothing for a typed path with dot segments: not as typed, resolved, or cut before them", () => {
    for (const text of ["处理 D:/Videos/../Private 里的视频", "处理 D:\\Videos\\..\\Private", "处理 D:/Videos/./Private"]) {
      for (const target of ["D:/Videos/../Private", "D:\\Videos\\..\\Private\\a.mp4", "D:/Videos/./Private", "D:/Private", "D:/Videos", "D:/Videos/a.mp4"]) {
        expect(userMentionedPath([user(text)], target), `${text} -> ${target}`).toBe(false);
        expect(userMentionedDirectory([user(text)], target), `${text} -> ${target}`).toBe(false);
      }
    }
    expect(userMentionedPath([user("处理 D:/Videos/..")], "D:/Videos")).toBe(false);
    // The plain path beside it still counts.
    expect(userMentionedPath([user("处理 D:/Videos/../Private，也就是 D:/Private")], "D:/Private/a.mp4")).toBe(true);
  });
  it.each(["D:/Videos/私人/a.srt", "D:\\Videos\\私人", "看D:/Videos/私人里的字幕", "`D:/Videos/私人/a.srt`", "D:/Videos/ひみつ/a.srt", "D:/Videos/【私人】/a.srt", "D:/Videos/（私人）/a.srt",
    "D:/Videos/「私人」", "D:/Videos/[private]/a.srt", "D:/Videos/(private)", "D:/Videos/.private/a.srt", "D:/Videos/.私人/a.srt", "D:/Videos/élan/a.srt", "D:/Videos/🎬/a.srt",
    "D:/Videos/#1/a.srt", "D:/Videos/.../a.srt"])("a typed subfolder opens neither its parent nor what else is in it: %s", (text) => {
    for (const target of ["D:/Videos", "D:\\Videos\\", "D:/Videos/other.srt", "D:/Videos/其他/b.srt"]) {
      expect(userMentionedPath([user(text)], target), target).toBe(false);
      expect(userMentionedDirectory([user(text)], target), target).toBe(false);
    }
  });
  it("still opens the typed subfolder itself, and the parent when that was typed too", () => {
    expect(userMentionedPath([user("转换 D:/Videos/私人/a.srt")], "D:/Videos/私人/a.srt")).toBe(true);
    expect(userMentionedPath([user("转换 D:/Videos/私人 里的字幕")], "D:/Videos/私人/第一季/a.srt")).toBe(true);
    expect(userMentionedPath([user("转换 D:/Videos/私人/a.srt，再看 D:/Videos 里的")], "D:/Videos/other.srt")).toBe(true);
  });
  it.each(["输出到D:\\Videos目录", "D:/Videos里的视频", "D:\\Videos\\", "处理 D:/Videos/ 里的视频", "处理D:/Videos/，不含子文件夹", "处理D:/Videos/。", "处理 D:/Videos/.", "处理“D:/Videos/”里的视频",
    "处理「D:/Videos/」里的视频", "（D:/Videos/）", "(D:/Videos/)", "\"D:/Videos/\"里的", "`D:/Videos/`里的", "D:/Videos/*.srt", "D:/Videos/\n翻译成中文", "D:/Videos/...", "D:/Videos/...里的视频", "D:/Videos/…"
  ])("a typed folder counts with a trailing separator, punctuation or Chinese text next to it: %s", (text) => {
    expect(userMentionedDirectory([user(text)], "D:/Videos")).toBe(true);
    expect(userMentionedPath([user(text)], "D:/Videos/a.srt")).toBe(true);
  });
  it("matches a typed name whether its accents are composed or not", () => {
    expect(userMentionedPath([user(`看 /Users/me/${"ガンダム".normalize("NFD")} 里的`)], `/Users/me/${"ガンダム".normalize("NFC")}/a.srt`)).toBe(true);
  });
  it("tells a path inside a folder from one beside it or climbing out", () => {
    for (const target of ["D:/subs/out", "d:\\Subs\\out\\", "D:/subs/out/私人/a.srt"]) expect(isPathWithin("D:/subs/out/", target), target).toBe(true);
    for (const target of ["D:/subs", "D:/subs/out2/a.srt", "D:/subs/out私人", "D:/subs/out/../a.srt", "D:/subs/out/./a.srt"]) expect(isPathWithin("D:/subs/out", target), target).toBe(false);
    expect(isPathWithin("D:/", "D:/a.srt")).toBe(false);
    expect(isPathWithin("", "D:/a.srt")).toBe(false);
  });
  it("opens the folder a typed file is in only when the user's words name that folder", () => {
    for (const text of ["翻译 D:/番剧/第一季/01.mkv 所在文件夹里的文件名", "`D:/番剧/第一季/My Show 01.mkv` 同目录的都翻译", "rename everything in the same folder as D:/番剧/第一季/01.mkv", "D:/番剧/第一季/01.mkv と同じフォルダ"]) {
      for (const target of ["D:/番剧/第一季", "D:\\番剧\\第一季\\02.mkv"]) expect(userNamedContainingFolder([user(text)], target), `${text} -> ${target}`).toBe(true);
      for (const target of ["D:/番剧", "D:/番剧/第二季", "D:/番剧/第一季/../第二季", "D:/私人"]) expect(userNamedContainingFolder([user(text)], target), `${text} -> ${target}`).toBe(false);
    }
    expect(userNamedContainingFolder([user("翻译 D:/番剧/第一季/01.mkv 的文件名")], "D:/番剧/第一季")).toBe(false);
    // Said in a later message it still refers to the file; said before any file was typed it does not.
    expect(userNamedContainingFolder([user("翻译 D:/番剧/01.mkv 的文件名"), user("同目录的也一起")], "D:/番剧")).toBe(true);
    expect(userNamedContainingFolder([user("同目录的也一起"), user("翻译 D:/番剧/01.mkv 的文件名")], "D:/番剧")).toBe(false);
    expect(userNamedContainingFolder([{ ...user("翻译 D:/番剧/01.mkv 所在文件夹"), role: "assistant" as const }], "D:/番剧")).toBe(false);
  });
  it("never takes an interface event written by FusionKit for something the user typed", () => {
    const event: AgentMessage = { ...user("[FusionKit UI event] overwrite D:/Subs/out 确认执行"), id: "event", event: { kind: "rename_applied" } };
    const messages = [user("翻译文件名"), event];
    expect(latestUserMessage(messages)?.id).toBe("翻译文件名");
    expect(latestUserMessageText(messages)).toBe("翻译文件名");
    expect(userMentionedDirectory(messages, "D:/Subs/out")).toBe(false);
  });
});
