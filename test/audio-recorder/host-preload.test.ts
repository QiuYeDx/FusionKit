import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RECORDER_HOST_CHANNELS } from '../../src/audio-recorder/channels';

describe('capture window preload', () => {
  const source = readFileSync(path.join(process.cwd(), 'electron/preload/audio-recorder-host.ts'), 'utf8');

  it('uses exactly the channel names of channels.ts and imports nothing of the application', () => {
    for (const [key, name] of Object.entries(RECORDER_HOST_CHANNELS)) {
      expect(source).toContain(`${key}: '${name}'`);
    }
    const imports = [...source.matchAll(/^import .* from '(.+)'/gm)].map(match => match[1]);
    expect(imports).toEqual(['electron']);
  });
});
