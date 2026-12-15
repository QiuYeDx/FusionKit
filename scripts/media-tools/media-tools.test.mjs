import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { FFMPEG_CONFIGURE_FLAGS } from "./build-macos-arm64.mjs";
import { MEDIA_TOOLS_LICENSE, MEDIA_TOOLS_SOURCES, MEDIA_TOOLS_VERSION } from "./sources.mjs";
import { FFMPEG_SOURCE_RELEASE } from "../subtitle-studio/transcription/runtime/ffmpeg-source-release.mjs";
import { MEDIA_TOOLS_RESOURCE, verifyStagedMediaTools } from "./verify-staged.mjs";

test("the build is LGPL-2.1, static, without a network, from pinned https sources", () => {
  for (const flag of ["--enable-gpl", "--enable-version3", "--enable-nonfree", "--enable-network", "--enable-shared"]) assert.ok(!FFMPEG_CONFIGURE_FLAGS.includes(flag), flag);
  for (const flag of ["--disable-autodetect", "--disable-network", "--enable-videotoolbox", "--enable-libsvtav1"]) assert.ok(FFMPEG_CONFIGURE_FLAGS.includes(flag), flag);
  for (const { url, sha256, byteSize } of MEDIA_TOOLS_SOURCES) { assert.match(url, /^https:\/\//); assert.match(sha256, /^[0-9a-f]{64}$/); assert.ok(byteSize > 0); }
  // The same archive whose signature the transcription runtime verifies.
  const ffmpeg = MEDIA_TOOLS_SOURCES.find(({ name }) => name === "FFmpeg");
  assert.deepEqual([ffmpeg.sha256, ffmpeg.byteSize, ffmpeg.version], [FFMPEG_SOURCE_RELEASE.archiveSha256, FFMPEG_SOURCE_RELEASE.archiveByteSize, FFMPEG_SOURCE_RELEASE.version]);
});

test("the package check takes the built tools and refuses anything else", async (t) => {
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "media-tools-"));
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  const root = path.join(projectRoot, MEDIA_TOOLS_RESOURCE.from);
  const check = () => verifyStagedMediaTools({ projectRoot });
  await assert.rejects(check, { code: "runtime_missing" });
  const manifest = {
    schemaVersion: 1, version: MEDIA_TOOLS_VERSION, platform: "darwin", arch: "arm64", license: MEDIA_TOOLS_LICENSE, configure: FFMPEG_CONFIGURE_FLAGS, tools: {},
    sources: MEDIA_TOOLS_SOURCES.map(({ name, version, sha256 }) => ({ name, version, sha256 })),
  };
  const stage = (change = () => {}) => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(path.join(root, "licenses"), { recursive: true });
    const value = structuredClone(manifest);
    for (const tool of ["ffmpeg", "ffprobe"]) {
      fs.writeFileSync(path.join(root, tool), tool, { mode: 0o755 });
      value.tools[tool] = { byteSize: tool.length, sha256: createHash("sha256").update(tool).digest("hex") };
    }
    for (const { name, patentFile } of MEDIA_TOOLS_SOURCES) for (const kind of patentFile ? ["LICENSE", "PATENTS"] : ["LICENSE"]) fs.writeFileSync(path.join(root, "licenses", `${name}-${kind}.txt`), "x");
    change(value);
    fs.writeFileSync(path.join(root, "manifest.json"), JSON.stringify(value));
  };
  stage();
  assert.equal((await check()).ready, true);
  for (const change of [
    () => fs.writeFileSync(path.join(root, "ffmpeg"), "other!"),
    () => fs.chmodSync(path.join(root, "ffprobe"), 0o644),
    () => fs.writeFileSync(path.join(root, "extra.dylib"), "x"),
    () => fs.rmSync(path.join(root, "licenses/LAME-LICENSE.txt")),
    () => fs.rmSync(path.join(root, "licenses/SVT-AV1-PATENTS.txt")),
    (value) => { value.sources[1].sha256 = "0".repeat(64); },
    (value) => { value.configure.push("--enable-gpl"); },
    (value) => { value.arch = "x64"; },
  ]) { stage(change); await assert.rejects(check, { code: "runtime_invalid" }, String(change)); }
});
