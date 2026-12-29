import { clipName } from "../audio-editor/timeline";

const bytes = new TextEncoder();
const devices = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;

/** Only a stem. The tool owns the extension, directory and collision suffix. */
function clean(text: string) {
  const stem = text.toWellFormed().replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ").trim().replace(/^[. ]+|[. ]+$/g, "");
  if (!stem) return "";
  const name = devices.test(stem.split(".")[0].trimEnd()) ? "_" + stem : stem;
  const points = Array.from(name).slice(0, 180);
  while (bytes.encode(points.join("")).length > 180) points.pop();
  return points.join("").replace(/[. ]+$/, "");
}

export function exportStem(source: string, tool: "audio" | "video", extension: string, name?: string) {
  const suffix = "." + extension.toLowerCase();
  const text = name?.trim() ?? "";
  const custom = clean(text.toLowerCase().endsWith(suffix) ? text.slice(0, -suffix.length) : text);
  if (custom) return custom;
  const dot = source.lastIndexOf(".");
  const stem = (dot > 0 ? source.slice(0, dot) : source) || "FusionKit";
  return clean(stem + (tool === "video" ? "-裁剪" : "-剪辑")) || "FusionKit";
}

/** Allow for collision numbering, the extension and the longest Unicode piece names. */
export function pieceSuffix(base: string, index: number, count: number, name: string) {
  const number = "-" + String(index + 1).padStart(Math.max(2, String(count).length), "0");
  const points = Array.from(clipName(name.toWellFormed()));
  while (points.length && bytes.encode(base + number + points.join("")).length > 220) points.pop();
  const text = points.join("").trimEnd();
  return number + (text ? " " + text : "");
}
