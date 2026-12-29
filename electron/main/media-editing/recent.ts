import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { Recent } from '../../../src/media-editing/contract';
import { lookSchema, PLAIN } from '../../../src/media-editing/look';
import { savedLength } from '../../../src/media-editing/pace';
import { editSchema } from '../../../src/audio-editor/timeline';
import type { DraftStore } from './drafts';

/** How many edits are offered to go back to. */
const RECENT = 30;
/** A file on a drive that does not answer must not hold up the list; opening it will tell. */
const PATIENCE = 800;
const listed = z.object({ path: z.string().refine(value => path.isAbsolute(value)), edit: editSchema, look: lookSchema.default(PLAIN) });

function available(file: string) {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    stat(file).then(info => info.isFile(), () => false),
    new Promise<boolean>(resolve => { timer = setTimeout(resolve, PATIENCE, true); }),
  ]).finally(() => clearTimeout(timer));
}

/** The edits kept in a store, the one worked on last first. The page gets names, never paths. */
export async function recentEdits(drafts: DraftStore, current?: string, firstFrame?: string): Promise<Recent[]> {
  await drafts.pending;
  const names = (await readdir(drafts.root).catch(() => [])).filter(name => /^[a-f0-9]{64}\.json$/.test(name));
  const found = (await Promise.all(names.map(async name => {
    const info = await stat(path.join(drafts.root, name)).catch(() => null);
    return info?.isFile() ? { key: name.slice(0, 64), at: info.mtimeMs } : null;
  }))).filter(item => item !== null).sort((a, b) => b.at - a.at).slice(0, RECENT);
  return (await Promise.all(found.map(async ({ key, at }): Promise<Recent | null> => {
    try {
      const draft = listed.parse(JSON.parse(await readFile(drafts.draft(key), 'utf8')));
      return { key, at, name: path.basename(draft.path), folder: path.basename(path.dirname(draft.path)), frames: savedLength(draft.edit.parts, draft.look),
        current: key === current, missing: !await available(draft.path),
        picture: await drafts.picture(key) ?? (key === current ? firstFrame : undefined) };
    } catch { return null; }
  }))).filter(item => item !== null);
}
