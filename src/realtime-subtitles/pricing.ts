/**
 * What the services cost (design §1): the CNY price list of Alibaba Cloud Model Studio's China site.
 * An estimate; the account's bill decides. Change `PRICES_CHECKED` together with a price.
 */
export const PRICES_CHECKED = '2026-12-30';
export const REGIONS = ['beijing', 'singapore'] as const;
export type Region = (typeof REGIONS)[number];
export const MT_MODELS = ['qwen-mt-flash', 'qwen-mt-lite', 'qwen-mt-plus'] as const;
export type MtModel = (typeof MT_MODELS)[number];
export const ASR_MODEL = 'qwen-audio-4-asr-streaming';

/** Per million tokens. */
export interface TokenPrice { input: number; output: number }
export const PRICES: Readonly<Record<Region, { asrPerSecond: number; mt: Readonly<Record<MtModel, TokenPrice>> }>> = Object.freeze({
  beijing: { asrPerSecond: 0.00025, mt: { 'qwen-mt-flash': { input: 0.7, output: 1.95 }, 'qwen-mt-lite': { input: 0.6, output: 1.6 }, 'qwen-mt-plus': { input: 1.8, output: 5.4 } } },
  singapore: { asrPerSecond: 0.000365, mt: { 'qwen-mt-flash': { input: 1.174, output: 3.596 }, 'qwen-mt-lite': { input: 0.881, output: 2.642 }, 'qwen-mt-plus': { input: 18.055, output: 54.09 } } },
});

export const tokenCost = (price: TokenPrice, input: number, output: number): number => (input * price.input + output * price.output) / 1e6;

/** An hour of continuous talk is about this much to translate: 900 sentences of some 25 characters, each with its instructions. */
export const TYPICAL_HOUR = Object.freeze({ input: 75_000, output: 20_000 });
/** The estimate shown before a session. */
export function hourlyCost(region: Region, model: MtModel | null, streams: 1 | 2 = 1): number {
  const { asrPerSecond, mt } = PRICES[region];
  return streams * (asrPerSecond * 3600 + (model ? tokenCost(mt[model], TYPICAL_HOUR.input, TYPICAL_HOUR.output) : 0));
}

/** Generous on purpose: money is reserved with it before a request is sent. */
export const estimateTokens = (text: string): number => Math.ceil([...text].reduce((sum, character) => sum + (character.charCodeAt(0) < 0x80 ? 0.5 : 1.5), 0));
