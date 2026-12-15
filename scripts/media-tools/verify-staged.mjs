import { createHash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { MEDIA_TOOLS_LICENSE, MEDIA_TOOLS_SOURCES, MEDIA_TOOLS_VERSION } from "./sources.mjs";

/** Where the build puts the tools, and where the installed application finds them. */
export const MEDIA_TOOLS_RESOURCE = Object.freeze({ from: "build/media-tools-resources/media-tools", to: "media-tools" });

function invalid(message, code = "runtime_invalid") {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Checks what a macOS package is about to take: exactly the two tools of the manifest, built from
 * the pinned sources as LGPL-2.1, with every licence beside them. Nothing is started.
 */
export async function verifyStagedMediaTools({ projectRoot }) {
  const root = path.join(projectRoot, ...MEDIA_TOOLS_RESOURCE.from.split("/"));
  let manifest;
  try { manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8")); }
  catch { throw invalid("The macOS media tools are not built: run node scripts/media-tools/build-macos-arm64.mjs --download.", "runtime_missing"); }
  if (manifest.schemaVersion !== 1 || manifest.version !== MEDIA_TOOLS_VERSION || manifest.platform !== "darwin" || manifest.arch !== "arm64" || manifest.license !== MEDIA_TOOLS_LICENSE
    || !Array.isArray(manifest.configure) || manifest.configure.some((flag) => /--enable-(?:gpl|version3|nonfree)/.test(flag))) throw invalid("The macOS media tools manifest is not the pinned build.");
  const sources = MEDIA_TOOLS_SOURCES.map(({ name, version, sha256 }) => `${name} ${version} ${sha256}`);
  if (JSON.stringify(manifest.sources?.map(({ name, version, sha256 }) => `${name} ${version} ${sha256}`)) !== JSON.stringify(sources)) throw invalid("The macOS media tools were built from other sources.");
  const entries = (await readdir(root)).filter((name) => name !== ".DS_Store").sort();
  if (JSON.stringify(entries) !== JSON.stringify(["ffmpeg", "ffprobe", "licenses", "manifest.json"])) throw invalid("The macOS media tools folder holds other files.");
  for (const tool of ["ffmpeg", "ffprobe"]) {
    const file = path.join(root, tool);
    const stats = await lstat(file);
    const digest = createHash("sha256").update(await readFile(file)).digest("hex");
    if (!stats.isFile() || (stats.mode & 0o111) === 0 || stats.size !== manifest.tools?.[tool]?.byteSize || digest !== manifest.tools[tool].sha256) throw invalid(`The staged ${tool} is not the one that was built.`);
  }
  const licenses = new Set(await readdir(path.join(root, "licenses")));
  for (const { name, patentFile } of MEDIA_TOOLS_SOURCES) {
    for (const file of [`${name}-LICENSE.txt`, ...(patentFile ? [`${name}-PATENTS.txt`] : [])]) if (!licenses.has(file)) throw invalid(`${file} is missing.`);
  }
  return { ready: true, ...MEDIA_TOOLS_RESOURCE, version: manifest.version, tools: manifest.tools };
}
