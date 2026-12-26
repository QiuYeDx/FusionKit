// Read-only evidence for Q-04. Never launch the app, the media tools or a test.
// From the project root: node scripts/media-tools/audit-windows.mjs [--resources <win-unpacked/resources>]
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { WINDOWS_FFMPEG_CANDIDATE as candidate } from '../local-subtitle/runtime/audit-ffmpeg-windows-x64.mjs';
import { RESOURCE_CONTRIBUTIONS, loadContributionVerifiers } from '../packaging/subtitle-studio-contract.mjs';

const { values: { resources } } = parseArgs({ options: { resources: { type: 'string' } } });
if (resources === '') throw new Error('Expected a non-empty resources directory.');
const reports = [];
for (const [id, contribution] of Object.entries(RESOURCE_CONTRIBUTIONS)) {
  const runtimeRoot = resources ? path.resolve(resources, contribution.to) : path.resolve(contribution.from);
  const { verifyRuntimeBundle } = await loadContributionVerifiers(id);
  const report = await verifyRuntimeBundle({ runtimeRoot, platform: 'win32', arch: 'x64', scope: 'media', launch: false });
  if (!report.ready || report.launchResults.length) throw new Error(`Could not verify ${id} without launching tools.`);
  for (const [tool, pin] of Object.entries(candidate.artifacts)) {
    const item = report.artifactSummary.find(entry => entry.kind === tool);
    if (item?.sha256 !== pin.sha256 || item.byteSize !== pin.byteSize) throw new Error(`Review updated ${id} ${tool} and its sources.`);
    const bytes = await readFile(path.join(runtimeRoot, item.relativePath));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    if (sha256 !== pin.sha256) throw new Error(`${id} ${tool} changed during inspection.`);
    // These are positive observations on the pinned files. Absence of a marker
    // in a different build cannot establish the absence of an external library.
    const version = bytes.indexOf('fftw-');
    const markers = {
      chromaprint: bytes.indexOf('--enable-chromaprint'),
      fftw: version,
      wisdom: bytes.indexOf('fftw_wisdom'),
      codelet: bytes.indexOf('fftw_codelet_n1_2'),
    };
    const fftw = version < 0 ? null : bytes.toString('ascii', version, version + 32).match(/^fftw-\d+\.\d+\.\d+/)?.[0];
    if (!fftw || Object.values(markers).some(offset => offset < 0)) throw new Error(`Recheck FFTW evidence for ${id} ${tool}.`);
    reports.push({ id, tool, sha256, fftw, offsets: markers });
  }
}
console.log(JSON.stringify({
  input: resources ? 'packaged' : 'staged',
  release: candidate.releaseTag,
  ffmpegCommit: candidate.ffmpegCommit,
  recipeCommit: candidate.providerCommit,
  reports,
  distribution: 'requires_review',
  record: 'docs/features/media-converter/records/i6/licenses.md',
}, null, 2));
