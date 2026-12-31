import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import { getNetworkAgents } from '../network';

/**
 * A small WebSocket client (RFC 6455) on Node's own HTTP request, so that it connects the way every other
 * request of FusionKit does: through the proxy of the settings, with certificates checked (design §2). It
 * negotiates no extension and speaks to one server that is known.
 */

/** The server answered the handshake with something else than a WebSocket. */
export class HandshakeError extends Error {
  constructor(readonly status: number, readonly code: string) { super(`The server refused the connection (${status}).`); this.name = 'HandshakeError'; }
}
export interface WebSocketConnection {
  send(data: string | Uint8Array): void;
  ping(): void;
  /** Bytes the system has not taken yet. */
  readonly buffered: number;
  readonly open: boolean;
  /** Says goodbye and closes; the server gets a moment to answer. */
  close(): void;
  /** Closes at once. */
  destroy(): void;
}
export interface WebSocketHandlers {
  onText(text: string): void;
  /** Anything at all arrived: the connection lives. */
  onActivity?(): void;
  /** Once, however it ended. `code` is the server's, 1006 when there was none. */
  onClose(code: number): void;
}
export interface ConnectOptions { url: string; headers?: Record<string, string>; timeoutMs: number; signal?: AbortSignal; agents?: { http: http.Agent; https: https.Agent } }

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 4 * 1024 * 1024;
const GOODBYE_MS = 2000;
const OPCODE = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;

/** Every frame of a client is masked. */
export function encodeFrame(opcode: number, payload: Uint8Array, mask = randomBytes(4)): Buffer {
  const { length } = payload;
  const extra = length < 126 ? 0 : length < 65536 ? 2 : 8;
  const frame = Buffer.allocUnsafe(2 + extra + 4 + length);
  frame[0] = 0x80 | opcode;
  frame[1] = 0x80 | (extra === 0 ? length : extra === 2 ? 126 : 127);
  if (extra === 2) frame.writeUInt16BE(length, 2);
  else if (extra === 8) frame.writeBigUInt64BE(BigInt(length), 2);
  frame.set(mask, 2 + extra);
  const start = 6 + extra;
  for (let i = 0; i < length; i++) frame[start + i] = payload[i] ^ mask[i & 3];
  return frame;
}

export function connectWebSocket(options: ConnectOptions, handlers: WebSocketHandlers): Promise<WebSocketConnection> {
  const url = new URL(options.url);
  const secure = url.protocol === 'wss:';
  const agents = options.agents ?? getNetworkAgents();
  const key = randomBytes(16).toString('base64');
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const request = (secure ? https : http).request({
      host: url.hostname, port: url.port || (secure ? 443 : 80), path: url.pathname + url.search, method: 'GET', agent: secure ? agents.https : agents.http,
      headers: { ...options.headers, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': key },
    });
    const abort = () => request.destroy(options.signal?.reason instanceof Error ? options.signal.reason : new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => request.destroy(Object.assign(new Error('The connection took too long.'), { code: 'ETIMEDOUT' })), options.timeoutMs);
    const settle = () => { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); };
    options.signal?.addEventListener('abort', abort, { once: true });
    request.on('error', error => { settle(); reject(error); });
    request.on('response', response => {
      // Not a WebSocket: the answer says why, in a small JSON body.
      const chunks: Buffer[] = [];
      let size = 0;
      const finish = () => {
        settle();
        let code = '';
        try { const value = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { code?: unknown; error?: { code?: unknown } }; code = String(value.code ?? value.error?.code ?? ''); } catch { /* No reason given. */ }
        reject(new HandshakeError(response.statusCode ?? 0, code.slice(0, 120)));
        response.destroy();
      };
      response.on('data', (chunk: Buffer) => { size += chunk.length; if (size <= 16_384) chunks.push(chunk); else finish(); });
      response.on('end', finish);
      response.on('error', finish);
    });
    request.on('upgrade', (response, socket, head) => {
      settle();
      const expected = createHash('sha1').update(key + GUID).digest('base64');
      if (response.headers['sec-websocket-accept'] !== expected) { socket.destroy(); reject(new HandshakeError(response.statusCode ?? 101, 'bad_accept')); return; }
      resolve(new Connection(socket, head, handlers));
    });
    request.end();
  });
}

class Connection implements WebSocketConnection {
  readonly #socket: Duplex;
  readonly #handlers: WebSocketHandlers;
  #input: Buffer;
  #parts: Buffer[] = [];
  #partsSize = 0;
  #partsText = false;
  #closed = false;
  #closing = false;
  #code = 1006;

  constructor(socket: Duplex, head: Buffer, handlers: WebSocketHandlers) {
    this.#socket = socket;
    this.#handlers = handlers;
    this.#input = head;
    // The pool's idle timeout is no longer this socket's.
    (socket as Duplex & { setTimeout?: (ms: number) => void; setNoDelay?: (on: boolean) => void }).setTimeout?.(0);
    (socket as Duplex & { setNoDelay?: (on: boolean) => void }).setNoDelay?.(true);
    socket.on('data', (chunk: Buffer) => { this.#input = this.#input.length ? Buffer.concat([this.#input, chunk]) : chunk; this.#handlers.onActivity?.(); this.#read(); });
    socket.on('error', () => this.#end());
    socket.on('end', () => this.#end());
    socket.on('close', () => this.#end());
    // Handlers get to know the connection first.
    if (head.length) queueMicrotask(() => this.#read());
  }

  get buffered() { return this.#socket.writableLength; }
  get open() { return !this.#closed && !this.#closing; }
  send(data: string | Uint8Array) {
    if (!this.open) return;
    if (typeof data === 'string') this.#write(OPCODE.text, Buffer.from(data, 'utf8'));
    else this.#write(OPCODE.binary, data);
  }
  ping() { if (this.open) this.#write(OPCODE.ping, Buffer.alloc(0)); }
  close() {
    if (!this.open) return;
    this.#closing = true;
    this.#write(OPCODE.close, Buffer.from([0x03, 0xe8]));
    setTimeout(() => this.#end(), GOODBYE_MS).unref();
  }
  destroy() { this.#end(); }

  #write(opcode: number, payload: Uint8Array) { if (!this.#closed && !this.#socket.destroyed) this.#socket.write(encodeFrame(opcode, payload)); }
  #end() {
    if (this.#closed) return;
    this.#closed = true;
    this.#socket.destroy();
    this.#input = Buffer.alloc(0);
    this.#parts = [];
    this.#handlers.onClose(this.#code);
  }

  #read() {
    while (!this.#closed) {
      const input = this.#input;
      if (input.length < 2) return;
      const final = (input[0] & 0x80) !== 0, opcode = input[0] & 0x0f, masked = (input[1] & 0x80) !== 0;
      let length = input[1] & 0x7f, start = 2;
      if (length === 126) { if (input.length < 4) return; length = input.readUInt16BE(2); start = 4; }
      else if (length === 127) {
        if (input.length < 10) return;
        const long = input.readBigUInt64BE(2);
        if (long > BigInt(MAX_MESSAGE)) { this.#end(); return; }
        length = Number(long); start = 10;
      }
      // No extension was agreed on, and a server never masks.
      if ((input[0] & 0x70) !== 0 || masked || length > MAX_MESSAGE || opcode >= 8 && (!final || length > 125)) { this.#end(); return; }
      if (input.length < start + length) return;
      const payload = input.subarray(start, start + length);
      this.#input = input.subarray(start + length);
      if (opcode === OPCODE.ping) this.#write(OPCODE.pong, payload);
      else if (opcode === OPCODE.close) {
        if (payload.length >= 2) this.#code = payload.readUInt16BE(0);
        if (!this.#closing) { this.#closing = true; this.#write(OPCODE.close, payload.subarray(0, 2)); }
        this.#end();
      } else if (opcode === OPCODE.text || opcode === OPCODE.binary || opcode === OPCODE.continuation) {
        if ((opcode === OPCODE.continuation) !== (this.#parts.length > 0)) { this.#end(); return; }
        if (opcode !== OPCODE.continuation) this.#partsText = opcode === OPCODE.text;
        this.#parts.push(Buffer.from(payload));
        this.#partsSize += length;
        if (this.#partsSize > MAX_MESSAGE) { this.#end(); return; }
        if (!final) continue;
        const message = Buffer.concat(this.#parts);
        this.#parts = [];
        this.#partsSize = 0;
        if (this.#partsText) this.#handlers.onText(message.toString('utf8'));
      } else if (opcode !== OPCODE.pong) { this.#end(); return; }
    }
  }
}
