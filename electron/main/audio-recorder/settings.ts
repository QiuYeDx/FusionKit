import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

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
