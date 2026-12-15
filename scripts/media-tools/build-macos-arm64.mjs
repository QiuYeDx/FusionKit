#!/usr/bin/env node
/**
 * Builds the media converter's ffmpeg and ffprobe for macOS on Apple silicon, from the pinned
 * sources, into build/media-tools-resources/media-tools (not tracked in Git), with a manifest the
 * application checks before it runs them (electron/main/media-converter/engine/media-tools.ts).
 *
 *   node scripts/media-tools/build-macos-arm64.mjs --download        fetches the sources first
 *   node scripts/media-tools/build-macos-arm64.mjs --sources <dir>   uses archives already there
 *
 * Needs the Xcode command line tools and, from Homebrew, cmake, meson, ninja and pkgconf.
 * LGPL only: no --enable-gpl, no --enable-version3, no --enable-nonfree. Every library is linked
 * statically; what remains are system libraries and frameworks, which the build checks.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { MEDIA_TOOLS_DEPLOYMENT_TARGET, MEDIA_TOOLS_LICENSE, MEDIA_TOOLS_SOURCES, MEDIA_TOOLS_VERSION } from "./sources.mjs";

const run = promisify(execFile);
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const PROJECT_ROOT = path.resolve(path.dirname(SCRIPT_PATH), "../..");
export const OUTPUT_ROOT = path.join(PROJECT_ROOT, "build/media-tools-resources/media-tools");
const LOGICAL_PREFIX = "/opt/fusionkit/media-tools";
const ARCH_FLAGS = ["-arch", "arm64", `-mmacosx-version-min=${MEDIA_TOOLS_DEPLOYMENT_TARGET}`];

export const FFMPEG_CONFIGURE_FLAGS = Object.freeze([
  `--prefix=${LOGICAL_PREFIX}`, "--arch=arm64", "--target-os=darwin", "--cc=clang", "--cxx=clang++",
  "--disable-autodetect", "--disable-doc", "--disable-debug", "--disable-ffplay", "--disable-network",
  "--disable-shared", "--enable-static", "--pkg-config-flags=--static",
  "--enable-videotoolbox", "--enable-audiotoolbox", "--enable-zlib", "--enable-bzlib", "--enable-iconv",
  "--enable-libsvtav1", "--enable-libdav1d", "--enable-libopus", "--enable-libmp3lame", "--enable-libzimg", "--enable-libsoxr",
  // The capability check and its tests use lavfi sources; nothing else of libavdevice is wanted.
  "--disable-devices", "--enable-indev=lavfi",
  `--extra-cflags=${ARCH_FLAGS.join(" ")}`, `--extra-ldflags=${ARCH_FLAGS.join(" ")}`, "--extra-libs=-lc++ -liconv",
]);

/** Anything else in `otool -L` would be missing on another Mac. */
const SYSTEM_LIBRARY = /^(?:\/usr\/lib\/|\/System\/Library\/Frameworks\/)/;

async function sha256(file) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function verifySource(entry, file) {
  const { size } = await stat(file);
  if (size !== entry.byteSize || await sha256(file) !== entry.sha256) throw new Error(`${entry.file} is not the pinned archive.`);
}

async function obtainSources(directory, download) {
  await mkdir(directory, { recursive: true });
  for (const entry of MEDIA_TOOLS_SOURCES) {
    const file = path.join(directory, entry.file);
    if (await stat(file).catch(() => null)) { await verifySource(entry, file); continue; }
    if (!download) throw new Error(`${entry.file} is missing in ${directory}. Pass --download to fetch it from ${entry.url}.`);
    console.log(`Downloading ${entry.url}`);
    const response = await fetch(entry.url);
    if (!response.ok || !response.body) throw new Error(`${entry.url} answered ${response.status}.`);
    const partial = `${file}.partial`;
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
    await verifySource(entry, partial);
    await rename(partial, file);
  }
}

/** Runs one build step; its output goes to a log that is shown only when the step fails. */
function step(context, name, command, args, cwd, extra = {}) {
  console.log(`  ${name}`);
  return new Promise((resolve, reject) => {
    const log = path.join(context.logs, `${name.replace(/\W+/g, "-")}.log`);
    const output = createWriteStream(log);
    const child = spawn(command, args, { cwd, env: { ...context.env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(output, { end: false });
    child.stderr.pipe(output, { end: false });
    child.once("error", reject);
    child.once("close", (code) => output.end(async () => {
      if (code === 0) return resolve();
      const tail = (await readFile(log, "utf8")).split("\n").slice(-40).join("\n");
      reject(new Error(`${name} failed (${code}).\n${tail}`));
    }));
  });
}

const cmakeFlags = (prefix) => [
  "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Release", `-DCMAKE_INSTALL_PREFIX=${prefix}`, "-DCMAKE_INSTALL_LIBDIR=lib", "-DCMAKE_OSX_ARCHITECTURES=arm64",
  `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MEDIA_TOOLS_DEPLOYMENT_TARGET}`, "-DBUILD_SHARED_LIBS=OFF", "-DCMAKE_POLICY_VERSION_MINIMUM=3.5",
];

async function cmakeLibrary(context, name, directory, options) {
  const build = path.join(context.work, `${name}-build`);
  await step(context, `${name} configure`, "cmake", ["-S", directory, "-B", build, ...cmakeFlags(context.prefix), ...options], context.work);
  await step(context, `${name} build`, "cmake", ["--build", build], context.work);
  await step(context, `${name} install`, "cmake", ["--install", build], context.work);
}

/** zimg ships only autotools input, so its few sources are compiled here: the files of its Makefile.am for ARM. */
async function buildZimg(context, directory) {
  const root = path.join(directory, "src/zimg");
  const files = (await readdir(root, { recursive: true })).filter((file) => file.endsWith(".cpp") && !/(?:^|\/)x86\//.test(file)).sort();
  const objects = path.join(context.work, "zimg-objects");
  await mkdir(objects);
  const ninja = [
    `cxxflags = -std=c++14 -O2 -DNDEBUG -DZIMG_ARM -fvisibility=hidden -I${path.join(directory, "src/zimg")} -I${path.join(directory, "src")} ${ARCH_FLAGS.join(" ")}`,
    "rule cxx", "  command = clang++ $cxxflags -c $in -o $out", "rule ar", "  command = rm -f $out && ar -rcs $out $in",
    ...files.map((file) => `build ${file.replaceAll("/", "_")}.o: cxx ${path.join(root, file)}`),
    `build libzimg.a: ar ${files.map((file) => `${file.replaceAll("/", "_")}.o`).join(" ")}`, "default libzimg.a", "",
  ];
  await writeFile(path.join(objects, "build.ninja"), ninja.join("\n"));
  await step(context, "zimg build", "ninja", [], objects);
  await copyFile(path.join(objects, "libzimg.a"), path.join(context.prefix, "lib/libzimg.a"));
  for (const header of ["zimg.h", "zimg++.hpp"]) await copyFile(path.join(root, "api", header), path.join(context.prefix, "include", header));
  await writeFile(path.join(context.prefix, "lib/pkgconfig/zimg.pc"),
    `Name: zimg\nDescription: Scaling, colorspace conversion, and dithering library\nVersion: 3.0.6\nLibs: -L${context.prefix}/lib -lzimg\nLibs.private: -lc++\nCflags: -I${context.prefix}/include\n`);
}

async function buildLibraries(context, sourceOf) {
  const { prefix } = context;
  await cmakeLibrary(context, "opus", sourceOf("Opus"), ["-DOPUS_BUILD_PROGRAMS=OFF", "-DOPUS_BUILD_TESTING=OFF"]);
  await cmakeLibrary(context, "svtav1", sourceOf("SVT-AV1"), ["-DBUILD_APPS=OFF", "-DBUILD_TESTING=OFF", "-DSVT_AV1_LTO=OFF"]);
  await cmakeLibrary(context, "soxr", sourceOf("soxr"), ["-DBUILD_TESTS=OFF", "-DBUILD_EXAMPLES=OFF", "-DWITH_OPENMP=OFF", "-DWITH_LSR_BINDINGS=OFF"]);
  const dav1d = path.join(context.work, "dav1d-build");
  await step(context, "dav1d configure", "meson", ["setup", dav1d, sourceOf("dav1d"), `--prefix=${prefix}`, "--libdir=lib", "--buildtype=release", "--default-library=static",
    "-Denable_tools=false", "-Denable_tests=false", `-Dc_args=${ARCH_FLAGS.join(" ")}`, `-Dc_link_args=${ARCH_FLAGS.join(" ")}`], context.work);
  await step(context, "dav1d build", "ninja", ["-C", dav1d, "install"], context.work);
  await step(context, "lame configure", "./configure", [`--prefix=${prefix}`, "--host=aarch64-apple-darwin", "--disable-shared", "--enable-static", "--disable-frontend", "--disable-decoder",
    "--disable-dependency-tracking"], sourceOf("LAME"), { CFLAGS: `-O2 -DNDEBUG ${ARCH_FLAGS.join(" ")}`, LDFLAGS: ARCH_FLAGS.join(" ") });
  await step(context, "lame build", "make", [`-j${os.cpus().length}`, "install"], sourceOf("LAME"));
  await buildZimg(context, sourceOf("zimg"));
}

async function buildFfmpeg(context, directory) {
  // The libraries' places come through the environment: ffmpeg prints its configure line, which must not name this computer's folders.
  const extra = {
    PKG_CONFIG_LIBDIR: path.join(context.prefix, "lib/pkgconfig"), CPATH: path.join(context.prefix, "include"), LIBRARY_PATH: path.join(context.prefix, "lib"),
  };
  await step(context, "ffmpeg configure", "./configure", FFMPEG_CONFIGURE_FLAGS, directory, extra);
  await step(context, "ffmpeg build", "make", [`-j${os.cpus().length}`, "ffmpeg", "ffprobe"], directory, extra);
}

async function inspectTool(file, tool) {
  const { stdout: version } = await run(file, ["-hide_banner", "-version"]);
  if (!version.startsWith(`${tool} version ${MEDIA_TOOLS_VERSION} `)) throw new Error(`${tool} reports another version.`);
  if (/--enable-(?:gpl|version3|nonfree)/.test(version)) throw new Error(`${tool} is not an LGPL-2.1 build.`);
  if (/\/(?:Users|private|tmp|var)\//.test(version)) throw new Error(`${tool} names a folder of this computer.`);
  const { stdout: linked } = await run("/usr/bin/otool", ["-L", file]);
  const foreign = linked.split("\n").slice(1).map((line) => line.trim().split(" ")[0]).filter((library) => library && !SYSTEM_LIBRARY.test(library));
  if (foreign.length) throw new Error(`${tool} needs libraries that other Macs lack: ${foreign.join(", ")}`);
}

export async function buildMediaTools({ sources, download = false, outputRoot = OUTPUT_ROOT, keepWork = false }) {
  if (process.platform !== "darwin" || process.arch !== "arm64") throw new Error("This build needs a Mac with Apple silicon.");
  await obtainSources(sources, download);
  // A short path without spaces: some of the build systems cannot quote one.
  const work = await mkdtemp("/private/tmp/fk-media-tools-");
  const prefix = path.join(work, "prefix");
  const logs = path.join(work, "logs");
  for (const directory of [logs, path.join(prefix, "lib/pkgconfig"), path.join(prefix, "include")]) await mkdir(directory, { recursive: true });
  const context = {
    work, prefix, logs,
    env: { PATH: "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin", HOME: work, TMPDIR: work, LANG: "C", LC_ALL: "C", MACOSX_DEPLOYMENT_TARGET: MEDIA_TOOLS_DEPLOYMENT_TARGET, ZERO_AR_DATE: "1" },
  };
  let finished = false;
  try {
    for (const entry of MEDIA_TOOLS_SOURCES) await run("/usr/bin/tar", ["-xf", path.join(sources, entry.file), "-C", work]);
    const sourceOf = (name) => path.join(work, MEDIA_TOOLS_SOURCES.find((entry) => entry.name === name).directory);
    await buildLibraries(context, sourceOf);
    await buildFfmpeg(context, sourceOf("FFmpeg"));

    const staged = path.join(work, "staged");
    await mkdir(path.join(staged, "licenses"), { recursive: true });
    const tools = {};
    for (const tool of ["ffmpeg", "ffprobe"]) {
      const file = path.join(staged, tool);
      await copyFile(path.join(sourceOf("FFmpeg"), tool), file);
      await run("/usr/bin/strip", ["-x", file]);
      await chmod(file, 0o755);
      // Apple silicon runs signed code only; stripping broke the linker's own signature.
      await run("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", "--identifier", `com.fusionkit.media-tools.${tool}`, file]);
      await inspectTool(file, tool);
      tools[tool] = { byteSize: (await stat(file)).size, sha256: await sha256(file) };
    }
    for (const entry of MEDIA_TOOLS_SOURCES) {
      for (const [key, suffix] of [["licenseFile", "LICENSE"], ["patentFile", "PATENTS"]]) {
        if (entry[key]) await copyFile(path.join(sourceOf(entry.name), entry[key]), path.join(staged, "licenses", `${entry.name}-${suffix}.txt`));
      }
    }
    await writeFile(path.join(staged, "manifest.json"), `${JSON.stringify({
      schemaVersion: 1, component: "fusionkit-media-tools", version: MEDIA_TOOLS_VERSION, platform: "darwin", arch: "arm64", deploymentTarget: MEDIA_TOOLS_DEPLOYMENT_TARGET,
      license: MEDIA_TOOLS_LICENSE, tools, configure: FFMPEG_CONFIGURE_FLAGS, buildScript: "scripts/media-tools/build-macos-arm64.mjs",
      sources: MEDIA_TOOLS_SOURCES.map(({ name, version, url, byteSize, sha256: digest, license }) => ({ name, version, url, byteSize, sha256: digest, license })),
    }, null, 2)}\n`);
    await mkdir(path.dirname(outputRoot), { recursive: true });
    await rm(outputRoot, { recursive: true, force: true });
    await run("/bin/cp", ["-Rp", staged, outputRoot]);
    finished = true;
    return { outputRoot, tools };
  } finally {
    if (finished && !keepWork) await rm(work, { recursive: true, force: true });
    else console.log(`Work folder: ${work}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { sources: { type: "string" }, download: { type: "boolean" }, "keep-work": { type: "boolean" } } });
  const sources = path.resolve(values.sources ?? path.join(PROJECT_ROOT, "build/media-tools-sources"));
  const { outputRoot, tools } = await buildMediaTools({ sources, download: values.download, keepWork: values["keep-work"] });
  console.log(`Built ${outputRoot}`);
  for (const [tool, { byteSize, sha256: digest }] of Object.entries(tools)) console.log(`  ${tool}  ${(byteSize / 1e6).toFixed(1)} MB  ${digest}`);
}
