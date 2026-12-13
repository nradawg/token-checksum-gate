import { TokenSpecError } from './errors.js';
import { checkToken } from './gate.js';
import { resolveSpec, type CompiledSpec, type TokenSpec } from './spec.js';

/**
 * One well formed token found inside a larger value.
 *
 * The token text is deliberately absent. A finding says where the string sits
 * so the caller can redact or slice it, and it can be logged as is.
 */
export interface ScanFinding {
  /** Keys and indexes from the scanned root down to the string that holds the token. */
  readonly path: readonly (string | number)[];
  /** Offsets of the token inside that string, end exclusive. */
  readonly start: number;
  readonly end: number;
  readonly specId: string;
}

/**
 * Walk any JSON shaped value and report every substring that passes a spec.
 *
 * This is the entry point for data an agent setup already holds: a provider
 * message array (Anthropic `tool_use` input and `tool_result` content, OpenAI
 * `tool_calls` whose `function.arguments` is a JSON string), a whole request
 * body, or one parsed line of a transcript export. No provider shape is hard
 * coded: every string at every depth is searched, so a new block type is
 * covered without a change here.
 *
 * A candidate must be bounded on the right by the end of the string or by a
 * character outside the spec's alphabet, and for a spec with no prefix on the
 * left as well. Without that, a 40 character identifier would be reported as
 * containing several overlapping 34 character tokens.
 */
export function scanValue(
  value: unknown,
  specs: readonly (TokenSpec | CompiledSpec)[],
): ScanFinding[] {
  if (specs.length === 0) {
    throw new TokenSpecError(
      'scanValue was called with an empty list of specs. Every scan would report nothing, which is indistinguishable from a clean result, so this is refused. Pass at least one spec.',
      { field: 'specs' },
    );
  }
  const compiled = specs.map((spec) => resolveSpec(spec));
  const findings: ScanFinding[] = [];
  const seen = new WeakSet<object>();

  const walk = (node: unknown, path: readonly (string | number)[]): void => {
    if (typeof node === 'string') {
      for (const spec of compiled) scanString(node, spec, path, findings);
      return;
    }
    if (typeof node !== 'object' || node === null || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      node.forEach((item, index) => walk(item, [...path, index]));
      return;
    }
    for (const [key, item] of Object.entries(node)) walk(item, [...path, key]);
  };

  walk(value, []);
  return findings;
}

/**
 * Scan a JSONL export, one JSON document per line. Each finding's path starts
 * with the 1 based line number. A line that is not valid JSON is scanned as
 * plain text instead of being skipped, because a truncated line is exactly
 * where a leaked token is likely to sit.
 */
export function scanJsonl(
  text: string,
  specs: readonly (TokenSpec | CompiledSpec)[],
): ScanFinding[] {
  const compiled = specs.map((spec) => resolveSpec(spec));
  if (compiled.length === 0) scanValue('', compiled);
  const findings: ScanFinding[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (line.trim().length === 0) return;
    let parsed: unknown = line;
    try {
      parsed = JSON.parse(line);
    } catch {
      // keep the raw line
    }
    for (const found of scanValue(parsed, compiled)) {
      findings.push({ ...found, path: [index + 1, ...found.path] });
    }
  });
  return findings;
}

function scanString(
  text: string,
  spec: CompiledSpec,
  path: readonly (string | number)[],
  out: ScanFinding[],
): void {
  const inAlphabet = (index: number): boolean =>
    index >= 0 && index < text.length && spec.alphabet.positions.has(text.charAt(index));
  const last = text.length - spec.totalLength;

  for (let start = 0; start <= last; start += 1) {
    if (spec.prefix.length > 0) {
      start = text.indexOf(spec.prefix, start);
      if (start === -1 || start > last) return;
    } else if (inAlphabet(start - 1)) {
      continue;
    }
    const end = start + spec.totalLength;
    if (inAlphabet(end)) continue;
    if (checkToken(text.slice(start, end), spec).ok) {
      out.push({ path, start, end, specId: spec.id });
    }
  }
}
