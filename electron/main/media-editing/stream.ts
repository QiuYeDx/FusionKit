import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { app, protocol } from 'electron';

/**
 * How the page plays a file without waiting for ffmpeg: it reads the file itself, piece by piece as the
 * player asks. Both calls must come before the app is ready, so they run when this module is loaded.
 */
const SCHEME = 'fusionkit-media';
// Absent in unit tests, which have no Electron around them.
protocol?.registerSchemesAsPrivileged?.([{ scheme: SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } }]);
// To play another sound track than the first one of a file.
app?.commandLine?.appendSwitch('enable-blink-features', 'AudioVideoTracks');

/** `host` is the tool that serves it. */
export const mediaUrl = (host: string, id: string) => `${SCHEME}://${host}/${id}/`;

const HEADERS = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', 'Accept-Ranges': 'bytes', 'Content-Type': 'application/octet-stream' };

/** `bytes=a-b`, `bytes=a-` or `bytes=-n`; null if it asks for nothing the file has. */
export function byteRange(header: string | null, size: number): { start: number; end: number; partial: boolean } | null {
  if (!header) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || !(match[1] || match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end && start < size ? { start, end, partial: true } : null;
}

/** A file, or bytes that are made as they are read. */
export type Media = string | { size: number; read(start: number, end: number): AsyncIterable<Uint8Array> };

async function send(media: Media, request: Request) {
  const size = typeof media === 'string' ? (await lstat(media)).size : media.size;
  const range = byteRange(request.headers.get('range'), size);
  if (!range) return new Response(null, { status: 416, headers: { ...HEADERS, 'Content-Range': 'bytes */' + size } });
  const { start, end, partial } = range;
  const stream = typeof media === 'string' ? createReadStream(media, { start, end, highWaterMark: 1024 * 1024 })
    : Readable.from(media.read(start, end), { objectMode: false, highWaterMark: 256 * 1024 });
  // The player drops a request each time it jumps; that is not an error.
  stream.on('error', () => undefined);
  return new Response(Readable.toWeb(stream) as unknown as ReadableStream, { status: partial ? 206 : 200,
    headers: { ...HEADERS, 'Content-Length': String(end - start + 1), ...partial ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {} } });
}

type Find = (id: string, rest: string[]) => Promise<Media>;
const tools = new Map<string, Find>();
/** `find` answers with what is behind a path, or throws if there is nothing the page may read. */
export function serveMedia(host: string, find: Find) {
  if (!tools.size) protocol.handle(SCHEME, async request => {
    try {
      const url = new URL(request.url);
      const tool = tools.get(url.hostname);
      if (request.method !== 'GET' || !tool) throw new Error('Unknown media');
      const [id, ...rest] = url.pathname.split('/').filter(Boolean);
      return await send(await tool(id, rest), request);
    } catch { return new Response(null, { status: 404, headers: HEADERS }); }
  });
  tools.set(host, find);
  return () => { if (tools.delete(host) && !tools.size) protocol.unhandle(SCHEME); };
}
