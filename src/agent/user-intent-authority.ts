import type { AgentMessage } from "./types";

// ---------------------------------------------------------------------------
// User-intent authority — model arguments that widen filesystem effects must be
// backed by what the user actually wrote, never by tool results or file contents.
// ---------------------------------------------------------------------------

const OVERWRITE_RE = /覆盖|覆蓋|替换|替換|上書き|置き換え|\boverwrit(?:e|ing)\b|\breplac(?:e|ing)\b/i;
const NEGATED_OVERWRITE_RE = /(?:不要|不用|无需|無需|别|別|不|勿|禁止|避免|しない|しないで|don['’]?t|do not|never|no|without|avoid)\s*(?:直接|同名)?\s*(?:覆盖|覆蓋|替换|替換|上書き|置き換え|overwrit|replac)/i;

/** True only when the latest user message explicitly asks to overwrite existing files. */
export function userRequestedOverwrite(latestUserText: string): boolean {
  return OVERWRITE_RE.test(latestUserText) && !NEGATED_OVERWRITE_RE.test(latestUserText);
}

/** One spelling per path (separators, case, composed characters), also usable on a whole message. */
export function normalizePathText(value: string): string {
  return value.normalize("NFC").trim().replace(/^["'`]+|["'`]+$/g, "").replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * A segment of only dots (and the spaces Windows may drop around them), in normalized text. Main resolves
 * it, so "D:/Videos/../Private" lies outside the "D:/Videos" its text starts with.
 */
const DOT_SEGMENT_RE = /(?:^|\/)\s*\.[.\s]*(?:\/|$)/;

/**
 * What may follow "folder/" when the path ends there: the end of the text, white space, punctuation that
 * closes or continues a sentence, a wildcard or an ellipsis. Anything else names something inside the
 * folder, in any script ("D:/Videos/私人"), so the folder itself was not typed.
 */
const PATH_STOP = "[\\s\"'`”’」』)\\]}>）】》〉〕|*,;:，；：。．、！？?→…]";
const PATH_END = `(?:$|${PATH_STOP}|\\.(?:$|${PATH_STOP})|\\.{3,}(?![^\\s/]*/))`;
/** ASCII path characters must not continue a match to the left; CJK text may stand right next to a path. */
const PATH_START = "(?<![\\w.\\-/])";

/** The path as a pattern for normalized text, or null for what can never be authorized. */
function pathPattern(normalized: string): string | null {
  if (normalized.length < 3 || !/[/:]/.test(normalized) || DOT_SEGMENT_RE.test(normalized)) return null;
  return normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when a user message in this session contains the directory as a whole path. A path with a "." or ".."
 * segment is never accepted, even when the user typed it so, and typing one grants nothing: neither where it
 * leads nor the folder before the dots. Typing a subfolder does not grant the folders above it.
 */
export function userMentionedDirectory(messages: readonly AgentMessage[], directory: string): boolean {
  const pattern = pathPattern(normalizePathText(directory));
  if (!pattern) return false;
  const whole = new RegExp(`${PATH_START}${pattern}(?![\\w\\-]|\\.\\w|/(?!${PATH_END}))`);
  return messages.some((message) => isTypedUserMessage(message) && whole.test(normalizePathText(message.content)));
}

/** True when the path or a folder above it is accepted. */
function selfOrAncestor(target: string, accepts: (path: string) => boolean): boolean {
  let current = normalizePathText(target);
  // Checked before walking up: a parent of the text is not a parent of where the dots lead.
  if (DOT_SEGMENT_RE.test(current)) return false;
  while (current.length >= 3 && /[/:]/.test(current)) {
    if (accepts(current)) return true;
    const separator = current.lastIndexOf("/");
    if (separator <= 0) return false;
    current = current.slice(0, separator);
  }
  return false;
}

/** True when the user typed this path, or a directory that contains it, in a message of this session. */
export function userMentionedPath(messages: readonly AgentMessage[], target: string): boolean {
  return selfOrAncestor(target, (path) => userMentionedDirectory(messages, path));
}

/** True when the target is this folder or lies inside it, both compared as text; dot segments never match. */
export function isPathWithin(folder: string, target: string): boolean {
  const parent = normalizePathText(folder);
  return selfOrAncestor(target, (path) => path === parent);
}

const CONTAINING_FOLDER_RE = /所在的?(?:文件夹|目录|資料夾|目錄)|同一?个?(?:文件夹|目录|資料夾|目錄)|[这這][个個](?:文件夹|目录|資料夾|目錄)|同じ(?:フォルダ|ディレクトリ)|(?:ある|入っている|この|親)フォルダ|\b(?:same|containing|parent|enclosing|its|this) (?:folder|directory)\b/i;

/**
 * True when the user typed a file and, in that message or a later one, asked for the folder it is in ("所在文件夹",
 * "同目录"): the words name that folder, so it and its contents count. A name with spaces needs quoting in
 * backticks, as dropped files are; otherwise it cannot be told from the sentence around it.
 */
export function userNamedContainingFolder(messages: readonly AgentMessage[], target: string): boolean {
  const typed = messages.filter(isTypedUserMessage);
  const asked = typed.map((message) => CONTAINING_FOLDER_RE.test(message.content)).lastIndexOf(true);
  const texts = typed.slice(0, asked + 1).map((message) => normalizePathText(message.content));
  return selfOrAncestor(target, (path) => {
    const pattern = pathPattern(path);
    if (!pattern) return false;
    const fileInside = new RegExp(`${PATH_START}${pattern}/(?:[^/\\s\`]+\\.[a-z0-9]{1,8}(?![\\w/\\-])|[^/\\n\`]+\\.[a-z0-9]{1,8}(?=\`))`);
    return texts.some((text) => fileInside.test(text));
  });
}

/** A message the user typed; interface events written by FusionKit share the user role but are not. */
export function isTypedUserMessage(message: AgentMessage): boolean {
  return message.role === "user" && !message.event;
}

export function latestUserMessage(messages: readonly AgentMessage[]): AgentMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (isTypedUserMessage(messages[index])) return messages[index];
  }
  return undefined;
}

export function latestUserMessageText(messages: readonly AgentMessage[]): string {
  return latestUserMessage(messages)?.content ?? "";
}
