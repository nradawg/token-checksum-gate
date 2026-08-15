import { compileAlphabet, type CompiledAlphabet } from '../src/index.js';

/**
 * Every alphabet and prefix used in the suite is assembled here at runtime.
 * Nothing in this repository is written as a literal that looks like an issued
 * credential, because a repository full of credential shaped strings is a
 * repository that trains every scanner reading it to cry wolf.
 */

export const DIGITS = '0123456789';
export const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export const LOWER = UPPER.toLowerCase();

/** Digits, then uppercase, then lowercase: the one ordering ASCII arithmetic gets right. */
export const BASE62 = DIGITS + UPPER + LOWER;

/** Base58 removes 0, O, I and l from the middle of base62. */
export const BASE58 = [...BASE62].filter((c) => !'0OIl'.includes(c)).join('');

/** Crockford base32: digits then letters with I, L, O and U removed. */
export const CROCKFORD32 = DIGITS + 'ABCDEFGHJKMNPQRSTVWXYZ';

export const BASE16 = DIGITS + 'abcdef';

/** Prefixes are joined at runtime for the same reason the alphabets are. */
export const ACME_PREFIX = ['ac', 'me', '_'].join('');
export const DEMO_PREFIX = ['de', 'mo', '-'].join('');

export const base62 = compileAlphabet(BASE62, { field: 'alphabet' });
export const base58 = compileAlphabet(BASE58, { field: 'alphabet' });
export const crockford = compileAlphabet(CROCKFORD32, { field: 'alphabet' });

/** mulberry32: small, seeded, and stable across Node versions. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomBody(rng: () => number, alphabet: CompiledAlphabet, length: number): string {
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet.chars[Math.floor(rng() * alphabet.base)] ?? alphabet.chars[0] ?? '0';
  }
  return out;
}

/** Deterministic shuffle, so a "vendor scrambled the alphabet" case is reproducible. */
export function shuffleAlphabet(source: string, seed: number): string {
  const rng = makeRng(seed);
  const chars = [...source];
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const a = chars[i];
    const b = chars[j];
    if (a === undefined || b === undefined) continue;
    chars[i] = b;
    chars[j] = a;
  }
  return chars.join('');
}

/** Replace the character at `index` with a different one from the alphabet. */
export function mutateAt(text: string, index: number, alphabet: CompiledAlphabet): string {
  const current = text.charAt(index);
  const replacement = alphabet.chars.find((c) => c !== current) ?? current;
  return text.slice(0, index) + replacement + text.slice(index + 1);
}

/* ------------------------------------------------------------------ */
/* The wrong implementations, kept here so the suite can attack them.  */
/* ------------------------------------------------------------------ */

/**
 * The naive fold: exact through nine base62 characters, silently wrong after.
 */
export function naiveFloatFold(text: string, alphabet: CompiledAlphabet): number {
  let acc = 0;
  for (let i = 0; i < text.length; i += 1) {
    acc = acc * alphabet.base + (alphabet.positions.get(text.charAt(i)) ?? 0);
  }
  return acc;
}

/**
 * The naive running modulus, with no check on whether the intermediate fits in
 * a double's exact integer range.
 */
export function naiveRunningModulus(
  text: string,
  alphabet: CompiledAlphabet,
  modulus: number,
): number {
  let acc = 0;
  for (let i = 0; i < text.length; i += 1) {
    acc = (acc * alphabet.base + (alphabet.positions.get(text.charAt(i)) ?? 0)) % modulus;
  }
  return acc;
}

/**
 * The naive position lookup: correct for exactly one alphabet ordering, which
 * is why a suite written against base62 never notices it is wrong.
 */
export function asciiArithmeticPosition(ch: string): number {
  const code = ch.charCodeAt(0);
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 90) return code - 55;
  return code - 61;
}
