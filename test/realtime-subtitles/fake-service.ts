import { createHash } from 'node:crypto';
import http from 'node:http';
import type { Duplex } from 'node:stream';

/**
 * A stand-in for the speech and translation services on this computer: the same protocol, made-up results. The
 * WebSocket side is written out here, so that the client under test is not checked against itself.
 */
export interface Script {
  /** Refuse the handshake with this status. */
  refuse?: { status: number; code: string } | null;
  /** End the task with this code once this many frames came. */
  failAfter?: { frames: number; code: string } | null;
  /** Cut the connection once this many frames came; used once. */
  dropAfter?: number | null;
  /** What is said, one sentence for every `framesPerSentence` frames of sound. */
  speakers?: string[];
  /** Optional overlapping result times within a single ASR task. */
  overlapMs?: number;
  finalsOnly?: boolean;
  /** Reject the invitation-only request before receiving any sound. */
  refuseSpeakers?: boolean;
  sentences: string[];
  framesPerSentence: number;
  translate: (request: MtRequest) => { status?: number; body?: unknown; text?: string; delayMs?: number };
}
export interface MtRequest { model: string; messages: { role: string; content: string }[]; max_tokens: number; translation_options: Record<string, any> }
export interface TaskLog { start: any; authorization: string | undefined; frames: number; bytes: number; sizes: Set<number>; finished: boolean; closed: boolean; startedAt: number }

const DICTIONARY: Record<string, string> = {
  'みなさん、こんばんは。': '大家晚上好。', '今日はホロウナイトの続きをやっていきます。': '今天继续玩《空洞骑士》。', 'え、待って、これボス部屋じゃない？': '咦，等等，这不是 Boss 房吗？',
  'やばい、体力が残り二つしかない。': '糟了，只剩两格血了。', 'よし、勝った！': '好，赢了！',
};
export const SENTENCES = Object.keys(DICTIONARY);

export async function startFakeService(initial: Partial<Script> = {}) {
  const script: Script = {
    sentences: SENTENCES, framesPerSentence: 12,
    translate: request => ({ text: DICTIONARY[request.messages[0].content] ?? `【${request.messages[0].content}】`, delayMs: 60 }), ...initial,
  };
  const tasks: TaskLog[] = [], translations: MtRequest[] = [];
  const sockets = new Set<Duplex>();
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk)).on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString()) as MtRequest;
      translations.push(body);
      const { status = 200, text, body: answer, delayMs = 0 } = script.translate(body);
      setTimeout(() => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(answer ?? { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text } }], usage: { prompt_tokens: 70, completion_tokens: 12, total_tokens: 82 } }));
      }, delayMs);
    });
  });
  server.on('upgrade', (request, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket)).on('error', () => undefined);
    if (script.refuse) {
      const body = JSON.stringify({ code: script.refuse.code, message: 'refused' });
      socket.end(`HTTP/1.1 ${script.refuse.status} Refused\r\nContent-Type: application/json\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`);
      return;
    }
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    serve(socket, request.headers.authorization);
  });

  function serve(socket: Duplex, authorization: string | undefined) {
    let input = Buffer.alloc(0), id = '', log: TaskLog | null = null;
    const frame = (opcode: number, payload: Buffer) => {
      const head = payload.length < 126 ? Buffer.from([0x80 | opcode, payload.length]) : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 255]);
      if (!socket.destroyed) socket.write(Buffer.concat([head, payload]));
    };
    const event = (name: string, payload: unknown = {}, header: object = {}) => frame(1, Buffer.from(JSON.stringify({ header: { task_id: id, event: name, attributes: {}, ...header }, payload })));
    const result = (sentence: object, duration?: number) => event('result-generated', { output: { sentence, text: 'not this', output: { sentence } }, ...(duration === undefined ? {} : { usage: { duration, input_tokens: 0, output_tokens: 0 } }) });
    const say = () => {
      const count = log!.frames, part = script.framesPerSentence;
      const index = Math.floor((count - 1) / part), step = (count - 1) % part + 1, text = script.sentences[index];
      if (!text) { if (count % 20 === 0) result({ sentence_id: 0, begin_time: 0, end_time: null, text: '', sentence_end: false, heartbeat: true, words: [] }, Math.round(count / 10)); return; }
      const begin = Math.max(0, index * part * 100 - (script.overlapMs ?? 0));
      if (step === part) {
        const done = { ...(script.speakers?.[index] ? { speaker_id: script.speakers[index] } : {}), sentence_id: index + 1, begin_time: begin, end_time: count * 100, text, sentence_end: true, language: 'ja', words: [], stash: { sentence_id: index + 2, text: '', begin_time: count * 100, current_time: count * 100, words: [] } };
        result(done, Math.round(count / 10));
        // Packets do repeat.
        result(done, Math.round(count / 10));
        result({ ...done, sentence_end: false, end_time: null, text: text.slice(0, 3) });
      } else if (!script.finalsOnly && step % 3 === 0) result({ sentence_id: index + 1, begin_time: begin, end_time: null, text: text.slice(0, Math.ceil(text.length * step / part)), sentence_end: false, words: [] });
    };
    const read = (opcode: number, payload: Buffer) => {
      if (opcode === 8) { frame(8, payload.subarray(0, 2)); socket.end(); return; }
      if (opcode === 9) { frame(10, payload); return; }
      if (opcode === 1) {
        const message = JSON.parse(payload.toString());
        if (message.header.action === 'run-task') {
          id = message.header.task_id;
          log = { start: message, authorization, frames: 0, bytes: 0, sizes: new Set(), finished: false, closed: false, startedAt: Date.now() };
          const mine = log;
          tasks.push(log);
          socket.on('close', () => { mine.closed = true; });
          if (script.refuseSpeakers && message.payload.parameters.speaker_diarization_enabled) {
            event('task-failed', {}, { error_code: 'AccessDenied', error_message: 'Not invited' });
            return;
          }
          event('task-started');
        } else if (message.header.action === 'finish-task') {
          log!.finished = true;
          // The sentence that was open is settled now.
          const part = script.framesPerSentence, index = Math.floor(log!.frames / part), rest = log!.frames % part, text = script.sentences[index];
          if (text && rest >= 3) result({ sentence_id: index + 1, begin_time: index * part * 100, end_time: log!.frames * 100, text, sentence_end: true, words: [] }, Math.round(log!.frames / 10));
          event('task-finished', { output: {}, usage: { duration: Math.round(log!.frames / 10) } });
        }
        return;
      }
      if (opcode !== 2 || !log) return;
      log.frames++;
      log.bytes += payload.length;
      log.sizes.add(payload.length);
      if (script.failAfter && log.frames >= script.failAfter.frames) { event('task-failed', {}, { error_code: script.failAfter.code, error_message: 'made up' }); socket.end(); return; }
      if (script.dropAfter && log.frames >= script.dropAfter) { script.dropAfter = null; socket.destroy(); return; }
      say();
    };
    socket.on('data', (chunk: Buffer) => {
      input = Buffer.concat([input, chunk]);
      for (;;) {
        if (input.length < 2) return;
        let length = input[1] & 127, at = 2;
        if (!(input[1] & 128)) { socket.destroy(); return; }
        if (length === 126) { if (input.length < 4) return; length = input.readUInt16BE(2); at = 4; } else if (length === 127) { if (input.length < 10) return; length = Number(input.readBigUInt64BE(2)); at = 10; }
        if (input.length < at + 4 + length) return;
        const mask = input.subarray(at, at + 4), payload = Buffer.from(input.subarray(at + 4, at + 4 + length)).map((byte, index) => byte ^ mask[index & 3]) as Buffer;
        const opcode = input[0] & 15;
        input = input.subarray(at + 4 + length);
        read(opcode, Buffer.from(payload));
      }
    });
  }

  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return {
    address: `127.0.0.1:${port}`, script, tasks, translations,
    /** Frames of sound so far, over all tasks. */
    frames: () => tasks.reduce((sum, task) => sum + task.frames, 0),
    close: () => new Promise<void>(resolve => { for (const socket of sockets) socket.destroy(); server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
export type FakeService = Awaited<ReturnType<typeof startFakeService>>;
