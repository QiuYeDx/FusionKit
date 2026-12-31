import { z } from 'zod';
import { acceleratorSchema, shortcutBindingSchema } from '../audio-recorder/contract';

export const CAPTION_KEYS = ['start', 'pause', 'stop', 'save', 'export', 'visible', 'lock'] as const;
export type CaptionAction = typeof CAPTION_KEYS[number];

// Keep the recorder's R/P/S combinations and the screen recorder's shifted variants free.
export const DEFAULT_CAPTION_KEYS = Object.freeze({
  start: 'Ctrl+Alt+Shift+C', pause: 'Ctrl+Alt+Shift+Space', stop: 'Ctrl+Alt+Shift+X',
  save: 'Ctrl+Alt+Shift+D', export: 'Ctrl+Alt+Shift+E', visible: 'Ctrl+Alt+Shift+H', lock: 'Ctrl+Alt+Shift+L',
} satisfies Record<CaptionAction, string>);

export const captionKeySettings = z.object({
  enabled: z.boolean(),
  bindings: z.record(z.enum(CAPTION_KEYS), acceleratorSchema.nullable()),
}).strict().refine(value => {
  const keys = Object.values(value.bindings).filter(Boolean);
  return new Set(keys).size === keys.length;
});
export type CaptionKeySettings = z.infer<typeof captionKeySettings>;
export const captionKeyState = z.object({
  enabled: z.boolean(),
  bindings: z.record(z.enum(CAPTION_KEYS), shortcutBindingSchema),
}).strict();
export type CaptionKeyState = z.infer<typeof captionKeyState>;

export const changeCaptionKey = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('enabled'), enabled: z.boolean() }).strict(),
  z.object({ kind: z.literal('bind'), action: z.enum(CAPTION_KEYS), accelerator: acceleratorSchema.nullable() }).strict(),
  z.object({ kind: z.literal('reset') }).strict(),
  z.object({ kind: z.literal('hold'), hold: z.boolean() }).strict(),
]);
export type CaptionKeyChange = z.infer<typeof changeCaptionKey>;
