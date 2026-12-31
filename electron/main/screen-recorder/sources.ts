import { desktopCapturer, screen, type Display } from 'electron';
import type { ScreenSource } from '../../../src/screen-recorder/contract';
import { ScreenRecorderError } from './errors';

type Kind = ScreenSource['kind'];
const THUMBNAIL = { width: 320, height: 200 };

/** Test builds only, so that no test asks macOS for the permission or shows what is on the developer's screen. */
const SYNTHETIC: ScreenSource[] = [
  { id: 'screen:1:0', kind: 'screen', name: 'Test display', size: { width: 1280, height: 720 }, thumbnail: '', icon: '' },
  { id: 'window:2:0', kind: 'window', name: 'Test window', size: null, thumbnail: '', icon: '' },
];

/** The screens and windows that can be recorded. A recording starts only with one that was listed. */
export class ScreenSources {
  readonly #known = new Map<string, { source: ScreenSource; displayId: string }>();
  constructor(private readonly options: { synthetic: boolean; ownWindowId: () => string | null }) {}

  /** Without pictures the list is there sooner. */
  async list(kind: Kind, pictures = true): Promise<ScreenSource[]> {
    const found = this.options.synthetic
      ? SYNTHETIC.filter(source => source.kind === kind).map(source => ({ source, displayId: String(screen.getPrimaryDisplay().id) }))
      : await this.#read(kind, pictures);
    for (const [id, { source }] of this.#known) if (source.kind === kind) this.#known.delete(id);
    for (const entry of found) this.#known.set(entry.source.id, entry);
    return found.map(entry => entry.source);
  }

  async #read(kind: Kind, pictures: boolean) {
    const own = this.options.ownWindowId();
    const displays = new Map(screen.getAllDisplays().map(display => [String(display.id), display]));
    const sources = await desktopCapturer.getSources({ types: [kind], thumbnailSize: pictures ? THUMBNAIL : { width: 0, height: 0 }, fetchWindowIcons: pictures && kind === 'window' });
    return sources.filter(({ id, name }) => id !== own && (kind === 'screen' || name.trim())).map(({ id, name, thumbnail, appIcon, display_id: displayId }) => {
      const display = kind === 'screen' ? displays.get(displayId) : undefined;
      return { displayId, source: {
        id, kind, name: (display?.label || name).slice(0, 300),
        size: display ? { width: Math.round(display.bounds.width * display.scaleFactor), height: Math.round(display.bounds.height * display.scaleFactor) } : null,
        thumbnail: thumbnail.isEmpty() ? '' : 'data:image/jpeg;base64,' + thumbnail.toJPEG(72).toString('base64'),
        // Null or empty for a window without one.
        icon: !appIcon || appIcon.isEmpty() ? '' : appIcon.resize({ width: 32, height: 32 }).toDataURL(),
      } satisfies ScreenSource };
    });
  }

  get(id: string): ScreenSource {
    const entry = this.#known.get(id);
    if (!entry) throw new ScreenRecorderError('source_missing', 'The source is not in the list.');
    return entry.source;
  }

  display(id: string): Display {
    this.get(id);
    const { displayId } = this.#known.get(id)!;
    const displays = screen.getAllDisplays();
    const display = displays.find(entry => String(entry.id) === displayId) ?? (displays.length === 1 ? displays[0] : undefined);
    if (!display) throw new ScreenRecorderError('source_missing', 'The display is gone.');
    return display;
  }
}
