/**
 * The user's names and terms, one per line: `原文=译文`, or the word alone when only its spelling matters.
 * The words help the speech model, the pairs go to the translation of the sentences they appear in.
 */
export interface GlossaryTerm { source: string; target: string | null }
export type GlossaryIssue = { line: number; code: 'too_long' | 'conflict'; text: string };
export interface Glossary { terms: GlossaryTerm[]; issues: GlossaryIssue[] }

export const GLOSSARY_MAX_LINES = 500;
export const GLOSSARY_MAX_CHARACTERS = 20_000;

/** The service's rule for a hotword: 15 characters when any is not ASCII, else 7 words. */
export function isHotword(text: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /^[\x00-\x7f]*$/.test(text) ? text.split(' ').filter(Boolean).length <= 7 : [...text].length <= 15;
}

export function parseGlossary(text: string): Glossary {
  const terms = new Map<string, GlossaryTerm>(), issues: GlossaryIssue[] = [];
  text.split(/\r?\n/).slice(0, GLOSSARY_MAX_LINES).forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const cut = line.search(/[=＝\t]/);
    const source = (cut < 0 ? line : line.slice(0, cut)).trim().replace(/\s+/g, ' ').slice(0, 200);
    const target = cut < 0 ? null : line.slice(cut + 1).trim().replace(/\s+/g, ' ').slice(0, 200) || null;
    if (!source) return;
    const known = terms.get(source);
    if (known?.target && target && known.target !== target) { issues.push({ line: index + 1, code: 'conflict', text: source }); return; }
    if (!known && !isHotword(source)) issues.push({ line: index + 1, code: 'too_long', text: source });
    terms.set(source, { source, target: target ?? known?.target ?? null });
  });
  return { terms: [...terms.values()], issues };
}

/** The service recommends 4 to begin with. */
export const HOTWORD_WEIGHT = 4;
export const hotwordsOf = (terms: readonly GlossaryTerm[]): Record<string, number> =>
  Object.fromEntries(terms.filter(term => isHotword(term.source)).map(term => [term.source, HOTWORD_WEIGHT]));

const fold = (text: string) => text.normalize('NFKC').toLowerCase();
/** The pairs whose word is in the sentence, the longer ones first. */
export function matchTerms(terms: readonly GlossaryTerm[], sentence: string, limit = 20): { source: string; target: string }[] {
  const text = fold(sentence);
  return terms.filter((term): term is { source: string; target: string } => term.target !== null && text.includes(fold(term.source)))
    .sort((a, b) => b.source.length - a.source.length).slice(0, limit);
}

/** What a term of the translation materials needs to become lines here; a structural part of `TermEntry`. */
export interface LibraryTerm { source: string; target: string; aliases: readonly string[]; strength: string }
/** Adds terms of the translation materials that are not in the list yet. The lines are a copy: later changes to the materials do not reach a session. */
export function addLibraryTerms(text: string, terms: readonly LibraryTerm[]): { text: string; added: number } {
  const known = new Set(parseGlossary(text).terms.map(term => term.source));
  const lines: string[] = [];
  let size = text.length;
  const room = GLOSSARY_MAX_LINES - text.split(/\r?\n/).length;
  for (const term of terms) for (const word of [term.source, ...term.aliases]) {
    const source = word.trim().replace(/\s+/g, ' '), target = (term.strength === 'keep_source' ? source : term.target).trim().replace(/\s+/g, ' ');
    if (!source || !target || /^#|[=＝]/.test(source) || known.has(source)) continue;
    const line = `${source}=${target}`;
    if (lines.length >= room || (size += line.length + 1) > GLOSSARY_MAX_CHARACTERS) return { text: join(text, lines), added: lines.length };
    known.add(source);
    lines.push(line);
  }
  return { text: join(text, lines), added: lines.length };
}
const join = (text: string, lines: string[]) => [text.trimEnd(), ...lines].filter(Boolean).join('\n');
