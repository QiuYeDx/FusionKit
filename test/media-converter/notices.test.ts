import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MEDIA_TOOLS_SOURCES } from '../../scripts/media-tools/sources.mjs';

const read = (file: string) => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
const notices = read('public/licenses/media-tools.md');

/** An FFmpeg update must bring its notices along (docs/features/media-converter/records/i6/licenses.md). */
describe('media component notices', () => {
  it('lists every source of the macOS build with its version and licence', () => {
    for (const { name, version, license, url } of MEDIA_TOOLS_SOURCES) {
      expect(notices).toContain(`| ${name} | ${version} | ${license} | <${url}> |`);
    }
  });

  it('describes the Windows build that is shipped', () => {
    const { binaryDistribution } = JSON.parse(read('resources/subtitle-studio/transcription/licenses/FFmpeg-n8.1.2-windows-x64-btbn-source.json'));
    for (const value of [binaryDistribution.releaseTag, binaryDistribution.assetFileName, binaryDistribution.ffmpegCommit, binaryDistribution.sourceRepository]) {
      expect(notices).toContain(value);
    }
  });

  it('ships a licence text for every library of the Windows build', () => {
    const texts = read('public/licenses/media-tools-licenses.txt');
    const windows = notices.slice(notices.indexOf('| Component | Licence | Source | Revision |'), notices.indexOf('## Codec patents'));
    const names = [...windows.matchAll(/^\| ([^|]+) \| [^|]+ \| <[^>]+> \| `[^`]+` \|$/gm)].map(match => match[1]);
    expect(names.length).toBeGreaterThan(70);
    for (const name of names) expect(texts, name).toMatch(new RegExp(`^${name}(-mirror)? \\(`, 'm'));
  });
});
