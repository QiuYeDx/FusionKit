import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import {
  DEFAULT_BITRATE_KBPS, DEFAULT_SHORTCUTS, defaultFormatFor, SHORTCUT_ACTIONS, acceleratorSchema, preferencesRequestSchema,
  type PreferencesRequest, type ShortcutAction,
} from '../../../src/audio-recorder/contract';

/** Electron can throw when the OS music folder is missing, even if a custom output was saved.
 * Resolve a default without writing to disk. Only the finalizer creates the selected directory. */
export function defaultRecordingDirectory(music: () => string, home = homedir, fallback = { folder: 'Music', name: 'FusionKit 录音' }): string {
  let folder: string | undefined;
  try { folder = music(); } catch { /* A fresh profile can have no Music directory yet. */ }
  const base = folder && path.isAbsolute(folder) && !folder.includes('\0') ? folder : path.join(home(), fallback.folder);
  return path.join(base, fallback.name);
}

/**
 * The one thing the main process remembers for the recorder: the folder recordings go to. The
 * renderer never sees the path, only the folder's own name (`snapshot.outputDirectory`).
 */
export class OutputDirectorySetting {
  readonly #file: string;
  readonly #defaultDirectory: string;
  #chosen: string | null = null;

  constructor(options: { file: string; defaultDirectory: string }) {
    this.#file = options.file;
    this.#defaultDirectory = options.defaultDirectory;
  }

  async load(): Promise<void> {
    try {
      const parsed = JSON.parse(await readFile(this.#file, 'utf8')) as { outputDirectory?: unknown };
      const value = parsed.outputDirectory;
      this.#chosen = typeof value === 'string' && path.isAbsolute(value) && value.length <= 32_767 && !value.includes('\0') ? value : null;
    } catch {
      this.#chosen = null;
    }
  }

  get(): { path: string; isDefault: boolean } {
    return this.#chosen ? { path: this.#chosen, isDefault: false } : { path: this.#defaultDirectory, isDefault: true };
  }

  async set(directory: string): Promise<void> {
    if (!path.isAbsolute(directory) || directory.includes('\0')) throw new TypeError('The output folder must be an absolute path.');
    this.#chosen = path.resolve(directory);
    await this.#save();
  }

  async reset(): Promise<void> {
    this.#chosen = null;
    await this.#save();
  }

  async #save(): Promise<void> {
    await mkdir(path.dirname(this.#file), { recursive: true });
    const temporary = `${this.#file}.tmp`;
    await writeFile(temporary, JSON.stringify({ outputDirectory: this.#chosen }), 'utf8');
    await rename(temporary, this.#file);
  }
}

/** A small JSON file that holds one validated value; a missing or damaged file means the initial value. */
export class JsonSetting<T> {
  readonly #file: string;
  readonly #schema: z.ZodType<T>;
  readonly #initial: T;
  #value: T;

  constructor(options: { file: string; schema: z.ZodType<T>; initial: T }) {
    this.#file = options.file;
    this.#schema = options.schema;
    this.#initial = options.initial;
    this.#value = options.initial;
  }

  async load(): Promise<void> {
    try {
      const parsed = this.#schema.safeParse(JSON.parse(await readFile(this.#file, 'utf8')));
      this.#value = parsed.success ? parsed.data : this.#initial;
    } catch {
      this.#value = this.#initial;
    }
  }

  get(): T { return this.#value; }

  async set(value: T): Promise<void> {
    const parsed = this.#schema.parse(value);
    await mkdir(path.dirname(this.#file), { recursive: true });
    const temporary = `${this.#file}.tmp`;
    await writeFile(temporary, JSON.stringify(parsed), 'utf8');
    await rename(temporary, this.#file);
    this.#value = parsed;
  }
}

/** The global shortcuts the user chose: whether they are on, and the key of each action (null: none). */
export const shortcutSettingsSchema = z.object({
  enabled: z.boolean(),
  bindings: z.object({
    start: acceleratorSchema.nullable(),
    pause: acceleratorSchema.nullable(),
    // Came later: settings from before get the default key, unless another action has it.
    mark: acceleratorSchema.nullable().optional(),
    stop: acceleratorSchema.nullable(),
    discard: acceleratorSchema.nullable(),
  }).strict().transform(({ mark, ...others }) => ({ ...others,
    mark: mark !== undefined ? mark : Object.values(others).includes(DEFAULT_SHORTCUTS.mark) ? null : DEFAULT_SHORTCUTS.mark })),
}).strict();
export type ShortcutSettings = z.infer<typeof shortcutSettingsSchema>;

export const defaultShortcutSettings = (): ShortcutSettings => ({
  enabled: true,
  bindings: Object.fromEntries(SHORTCUT_ACTIONS.map(action => [action, DEFAULT_SHORTCUTS[action]])) as Record<ShortcutAction, string>,
});

export const createShortcutSettings = (file: string) =>
  new JsonSetting<ShortcutSettings>({ file, schema: shortcutSettingsSchema, initial: defaultShortcutSettings() });

/** What a recording started from a shortcut uses until the page says otherwise (it sends its own on every change). */
export const defaultPreferences = (platform: string = 'win32'): PreferencesRequest => ({
  start: { format: defaultFormatFor(platform), bitrateKbps: DEFAULT_BITRATE_KBPS, excludeOwnAudio: true, preventSleep: true, namePrefix: 'System recording' },
  notices: {
    started: 'Recording started', paused: 'Recording paused', resumed: 'Recording resumed', marked: 'Marker added', stopped: 'Recording stopped, saving…',
    discardArm: 'Press again to discard the recording', discarded: 'Recording discarded', failed: 'Could not start recording',
  },
});

export const createPreferenceSettings = (file: string, platform: string = 'win32') =>
  new JsonSetting<PreferencesRequest>({ file, schema: preferencesRequestSchema as unknown as z.ZodType<PreferencesRequest>, initial: defaultPreferences(platform) });
