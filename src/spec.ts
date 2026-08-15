import { compileAlphabet, describeChar, type CompiledAlphabet } from './alphabet.js';
import { TokenSpecError, describeType } from './errors.js';
import { capacity } from './fold.js';

/** Where the checksum characters sit inside the body. */
export type ChecksumPlacement = 'suffix' | 'prefix';

/** What the checksum is computed over. */
export type ChecksumCoverage = 'payload' | 'prefixAndPayload';

/**
 * How a token declares its own integrity check.
 *
 * `none` is a first class option rather than an omission. A format that has no
 * embedded checksum still benefits from a length and alphabet gate, and saying
 * so explicitly is different from forgetting to configure one.
 */
export type ChecksumRule =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'mod';
      /** Residue class. The fold is taken modulo this. */
      readonly modulus: number;
      /** Width of the checksum field in characters. */
      readonly digits: number;
      readonly placement?: ChecksumPlacement;
      readonly covers?: ChecksumCoverage;
      /** Alphabet for the checksum field when it differs from the body. */
      readonly alphabet?: string;
    }
  | {
      readonly kind: 'crc32';
      readonly digits: number;
      readonly placement?: ChecksumPlacement;
      readonly covers?: ChecksumCoverage;
      readonly alphabet?: string;
    };

/** A token format, as declared by whoever issues the tokens. */
export interface TokenSpec {
  /** Stable name used in verdicts and error messages. */
  readonly id: string;
  /** Literal characters every candidate must start with. May be empty. */
  readonly prefix?: string;
  /** Legal characters of the body, in the order that defines their values. */
  readonly alphabet: string;
  /** Length of everything after the prefix, checksum characters included. */
  readonly bodyLength: number;
  readonly checksum: ChecksumRule;
}

export type CompiledChecksum =
  | { readonly kind: 'none'; readonly digits: 0 }
  | {
      readonly kind: 'mod';
      readonly digits: number;
      readonly modulus: number;
      readonly placement: ChecksumPlacement;
      readonly covers: ChecksumCoverage;
      readonly alphabet: CompiledAlphabet;
    }
  | {
      readonly kind: 'crc32';
      readonly digits: number;
      readonly placement: ChecksumPlacement;
      readonly covers: ChecksumCoverage;
      readonly alphabet: CompiledAlphabet;
    };

/** A spec that has been validated and had its lookup tables built. */
export interface CompiledSpec {
  readonly compiled: true;
  readonly id: string;
  readonly prefix: string;
  readonly alphabet: CompiledAlphabet;
  readonly bodyLength: number;
  readonly payloadLength: number;
  readonly totalLength: number;
  readonly checksum: CompiledChecksum;
}

const KNOWN_KINDS = ['none', 'mod', 'crc32'] as const;
const CRC32_RANGE = 4294967296n; // 2^32

export function isCompiledSpec(value: unknown): value is CompiledSpec {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { compiled?: unknown }).compiled === true
  );
}

/**
 * Validate a spec and build its lookup tables.
 *
 * Compilation is deliberately separate from checking. Building the alphabet
 * table on every candidate would be wasted work in a scan over thousands of
 * strings, and, more importantly, a spec problem should surface once at startup
 * rather than once per candidate buried in a stream of verdicts.
 */
export function compileSpec(spec: unknown): CompiledSpec {
  if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) {
    throw new TokenSpecError(
      `A token spec must be an object describing the format, and this is ${describeType(spec)}. Nothing about a candidate can be judged without a declared length, alphabet and checksum rule, so there is no useful default to fall back to.`,
      { field: 'spec' },
    );
  }

  const raw = spec as Partial<TokenSpec> & Record<string, unknown>;

  if (typeof raw.id !== 'string' || raw.id.length === 0) {
    throw new TokenSpecError(
      `The spec id must be a non empty string, and it is ${describeType(raw.id)}. Verdicts name the spec that produced them, and a scan usually runs many specs at once, so an unnamed spec produces findings nobody can trace back to a format. Use the vendor name for the format, for example "acme-api-key".`,
      { field: 'id' },
    );
  }
  const specId = raw.id;

  const prefix = compilePrefix(raw.prefix, specId);
  const alphabet = compileAlphabet(raw.alphabet, { specId, field: 'alphabet' });
  const bodyLength = compileBodyLength(raw.bodyLength, specId);
  const checksum = compileChecksum(raw.checksum, specId, alphabet, prefix, bodyLength);

  return {
    compiled: true,
    id: specId,
    prefix,
    alphabet,
    bodyLength,
    payloadLength: bodyLength - checksum.digits,
    totalLength: prefix.length + bodyLength,
    checksum,
  };
}

/**
 * Compile a list of specs, refusing duplicate ids.
 *
 * WHY duplicates are refused: `matchToken` reports the id of the spec that
 * accepted a candidate, and two specs sharing an id make that report a lie in
 * the one case where it matters most, which is when a string matches one format
 * but not the other one with the same name.
 */
export function compileSpecs(specs: readonly unknown[]): CompiledSpec[] {
  const out: CompiledSpec[] = [];
  const seen = new Map<string, number>();

  for (let i = 0; i < specs.length; i += 1) {
    const compiled = compileSpec(specs[i]);
    const first = seen.get(compiled.id);
    if (first !== undefined) {
      throw new TokenSpecError(
        `Two specs in this list share the id ${JSON.stringify(compiled.id)}, at index ${first} and index ${i}. Every verdict names the spec that produced it, so duplicate ids make a result impossible to trace back to a format, and a candidate accepted by both would report as a single unambiguous match when it is nothing of the kind. Give each format a distinct id.`,
        { specId: compiled.id, field: 'id' },
      );
    }
    seen.set(compiled.id, i);
    out.push(compiled);
  }

  return out;
}

/** Accept either a raw spec or an already compiled one. */
export function resolveSpec(spec: TokenSpec | CompiledSpec | unknown): CompiledSpec {
  return isCompiledSpec(spec) ? spec : compileSpec(spec);
}

function compilePrefix(value: unknown, specId: string): string {
  if (value === undefined) return '';
  if (typeof value !== 'string') {
    throw new TokenSpecError(
      `The prefix of spec ${JSON.stringify(specId)} must be a string, and it is ${describeType(value)}. The prefix is compared literally against the start of every candidate, so anything other than a string has no defined comparison. Omit the field entirely for a format with no prefix.`,
      { specId, field: 'prefix' },
    );
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      throw new TokenSpecError(
        `The prefix of spec ${JSON.stringify(specId)} contains ${describeChar(value.charAt(i))} at index ${i}, which is a control character. A control character in a prefix is invisible in an editor and almost always a newline picked up when the value was pasted, and it would make every genuine candidate fail the prefix check for a reason nobody can see. Remove it.`,
        { specId, field: 'prefix' },
      );
    }
  }
  return value;
}

function compileBodyLength(value: unknown, specId: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new TokenSpecError(
      `The bodyLength of spec ${JSON.stringify(specId)} must be a positive integer counting the characters after the prefix, and it is ${describeType(value)}. The body is split into a payload and a checksum at a fixed offset, so without an exact length there is no defined place to make that split. Count the characters of a real token and subtract the prefix.`,
      { specId, field: 'bodyLength' },
    );
  }
  return value;
}

function compileChecksum(
  value: unknown,
  specId: string,
  bodyAlphabet: CompiledAlphabet,
  prefix: string,
  bodyLength: number,
): CompiledChecksum {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TokenSpecError(
      `The checksum rule of spec ${JSON.stringify(specId)} must be an object, and it is ${describeType(value)}. A missing rule is not treated as "no checksum", because a format that genuinely has none should say so and a format whose rule was dropped by a config merge should not quietly become a length check. Set { kind: "none" } if the format really has no embedded check.`,
      { specId, field: 'checksum' },
    );
  }

  const rule = value as Record<string, unknown>;
  const kind = rule['kind'];

  if (typeof kind !== 'string' || !(KNOWN_KINDS as readonly string[]).includes(kind)) {
    throw new TokenSpecError(
      `The checksum kind of spec ${JSON.stringify(specId)} is ${describeType(kind)}, and the supported kinds are ${KNOWN_KINDS.map((k) => JSON.stringify(k)).join(', ')}. An unrecognised kind is refused rather than ignored, because falling back to "none" on a typo would turn a checksum verified gate into a length check without anything in the output saying so. Correct the spelling or add the rule this format needs.`,
      { specId, field: 'checksum.kind' },
    );
  }

  if (kind === 'none') return { kind: 'none', digits: 0 };

  const digits = compileDigits(rule['digits'], specId);
  const placement = compilePlacement(rule['placement'], specId);
  const covers = compileCoverage(rule['covers'], specId);
  const checkAlphabet =
    rule['alphabet'] === undefined
      ? bodyAlphabet
      : compileAlphabet(rule['alphabet'], { specId, field: 'checksum.alphabet' });

  if (digits >= bodyLength) {
    throw new TokenSpecError(
      `Spec ${JSON.stringify(specId)} declares a body of ${bodyLength} characters with ${digits} of them reserved for the checksum, which leaves a payload of ${bodyLength - digits} characters. A checksum computed over an empty payload is the same constant for every token, so the gate would accept any string with the right prefix, length and alphabet while appearing to verify something. Increase bodyLength or narrow checksum.digits.`,
      { specId, field: 'checksum.digits' },
    );
  }

  // The characters this spec would emit have to survive this spec's own
  // alphabet check. A separate checksum alphabet that is not a subset of the
  // body alphabet makes the format self contradictory: every token it mints is
  // rejected by the same spec that minted it.
  for (let i = 0; i < checkAlphabet.source.length; i += 1) {
    const ch = checkAlphabet.source.charAt(i);
    if (!bodyAlphabet.positions.has(ch)) {
      throw new TokenSpecError(
        `The checksum alphabet of spec ${JSON.stringify(specId)} contains ${describeChar(ch)}, which is not in the body alphabet. The checksum characters live inside the body and are checked against the body alphabet like everything else, so a checksum character the body forbids means every token this spec describes fails its own alphabet check. Either add the character to the alphabet or drop checksum.alphabet so the body alphabet is used for both.`,
        { specId, field: 'checksum.alphabet' },
      );
    }
  }

  if (covers === 'prefixAndPayload' && kind === 'mod') {
    // A mod checksum folds its covered text in the body alphabet, so covering
    // the prefix requires every prefix character to have a position. Separators
    // such as the underscore in a `xx_` style prefix usually do not, and the
    // failure without this check would be a RangeError thrown from deep inside
    // the fold on the first real candidate rather than at configuration time.
    for (let i = 0; i < prefix.length; i += 1) {
      const ch = prefix.charAt(i);
      if (!bodyAlphabet.positions.has(ch)) {
        throw new TokenSpecError(
          `Spec ${JSON.stringify(specId)} sets checksum.covers to "prefixAndPayload", but the prefix character ${describeChar(ch)} at index ${i} is not in the alphabet. A mod checksum folds the covered text using alphabet positions, and a character with no position has no digit value, so there is no defined fold for this prefix. Either add the character to the alphabet, or set checksum.covers to "payload", or use kind "crc32", which works on raw bytes and does not need alphabet positions.`,
          { specId, field: 'checksum.covers' },
        );
      }
    }
  }

  const room = capacity(checkAlphabet, digits);

  if (kind === 'mod') {
    const modulus = rule['modulus'];
    if (
      typeof modulus !== 'number' ||
      !Number.isInteger(modulus) ||
      modulus < 2 ||
      !Number.isSafeInteger(modulus)
    ) {
      throw new TokenSpecError(
        `The checksum modulus of spec ${JSON.stringify(specId)} must be a safe integer of at least 2, and it is ${describeType(modulus)}. A modulus of 1 makes every residue zero, so the checksum carries no information, and a value beyond Number.MAX_SAFE_INTEGER cannot be compared exactly against a fold. Use the modulus the format documents, commonly a power of the alphabet size such as 62 to the 6th.`,
        { specId, field: 'checksum.modulus' },
      );
    }

    // A modulus whose prime factors all divide the radix is the trap that makes
    // this whole rule worth writing. Taking a base 62 fold modulo 62 to the 6th
    // does not mix anything: in base 62 that modulus keeps exactly the last six
    // digits, so the "checksum" ends up a verbatim copy of the last six
    // characters of the payload and detects no change anywhere before them. It
    // is also the most natural looking number to reach for, because a six
    // character base 62 field holds 62 to the 6th values. Powers of the radix
    // are not the only offenders: any modulus whose prime factors all divide
    // the radix eventually divides some power of it, so leading characters drop
    // out of the result entirely.
    if (dividesSomePowerOf(modulus, bodyAlphabet.base)) {
      throw new TokenSpecError(
        `Spec ${JSON.stringify(specId)} takes the fold modulo ${modulus}, and every prime factor of ${modulus} also divides the alphabet size ${bodyAlphabet.base}. That makes the modulus divide a power of the radix, so the residue depends only on the last few characters of the payload and is blind to every character before them: the checksum would copy part of the token rather than verify it. Pick a modulus with at least one prime factor that ${bodyAlphabet.base} does not have, for example the largest prime below ${room.toString()}, which is the most a ${digits} character field can hold. A CRC-32 checksum is the other option, since it mixes the whole payload by construction.`,
        { specId, field: 'checksum.modulus' },
      );
    }

    if (room < BigInt(modulus)) {
      throw new TokenSpecError(
        `Spec ${JSON.stringify(specId)} takes the fold modulo ${modulus} but gives the checksum only ${digits} character(s) of a ${checkAlphabet.base} character alphabet, which holds ${room.toString()} distinct values. Residues at or above that limit could not be written down, so encoding would have to wrap, and wrapping maps different payloads onto the same checksum characters and quietly weakens the gate. Widen checksum.digits to at least ${minimumDigits(checkAlphabet.base, BigInt(modulus))} or lower the modulus.`,
        { specId, field: 'checksum.digits' },
      );
    }

    return { kind: 'mod', digits, modulus, placement, covers, alphabet: checkAlphabet };
  }

  if (room < CRC32_RANGE) {
    throw new TokenSpecError(
      `Spec ${JSON.stringify(specId)} uses a CRC-32 checksum, whose values run up to ${(CRC32_RANGE - 1n).toString()}, but gives it only ${digits} character(s) of a ${checkAlphabet.base} character alphabet, which holds ${room.toString()} distinct values. Truncating a CRC to fit is refused because the discarded high bits are the ones that catch multi character corruption, and the resulting gate would look like a CRC check while behaving like a much weaker one. Widen checksum.digits to at least ${minimumDigits(checkAlphabet.base, CRC32_RANGE)}.`,
      { specId, field: 'checksum.digits' },
    );
  }

  return { kind: 'crc32', digits, placement, covers, alphabet: checkAlphabet };
}

function compileDigits(value: unknown, specId: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new TokenSpecError(
      `The checksum digits of spec ${JSON.stringify(specId)} must be a positive integer counting the characters the checksum occupies, and it is ${describeType(value)}. That count is what splits the body into a payload and a check field, so a missing or fractional value leaves the split undefined. Count the check characters in a documented example token.`,
      { specId, field: 'checksum.digits' },
    );
  }
  return value;
}

function compilePlacement(value: unknown, specId: string): ChecksumPlacement {
  if (value === undefined) return 'suffix';
  if (value !== 'suffix' && value !== 'prefix') {
    throw new TokenSpecError(
      `The checksum placement of spec ${JSON.stringify(specId)} must be "suffix" or "prefix", and it is ${describeType(value)}. Placement decides which end of the body holds the check characters, and guessing wrong swaps the payload and the checksum, which makes every genuine token fail while the code still looks like it is verifying something. Omit the field to get "suffix", which is what most formats use.`,
      { specId, field: 'checksum.placement' },
    );
  }
  return value;
}

function compileCoverage(value: unknown, specId: string): ChecksumCoverage {
  if (value === undefined) return 'payload';
  if (value !== 'payload' && value !== 'prefixAndPayload') {
    throw new TokenSpecError(
      `The checksum coverage of spec ${JSON.stringify(specId)} must be "payload" or "prefixAndPayload", and it is ${describeType(value)}. Coverage decides whether the literal prefix is folded into the check, and the two choices give completely different checksums for the same token, so there is no safe default to guess when the value is unrecognised. Omit the field to get "payload".`,
      { specId, field: 'checksum.covers' },
    );
  }
  return value;
}

/**
 * True when `modulus` divides some power of `base`, which is exactly the
 * condition under which a fold taken modulo it forgets its leading characters.
 *
 * Full factorisation is not needed and would be far too slow for a modulus near
 * 2 to the 53. Stripping the greatest common divisor with the base until it
 * stops shrinking removes precisely the prime factors shared with the base, so
 * a remainder of 1 means every prime factor was shared.
 */
function dividesSomePowerOf(modulus: number, base: number): boolean {
  let remaining = modulus;
  let common = gcd(remaining, base);
  while (common > 1) {
    remaining = remaining / common;
    common = gcd(remaining, base);
  }
  return remaining === 1;
}

function gcd(a: number, b: number): number {
  let x = a;
  let y = b;
  while (y !== 0) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x;
}

function minimumDigits(base: number, target: bigint): number {
  let digits = 1;
  let room = BigInt(base);
  while (room < target) {
    room *= BigInt(base);
    digits += 1;
  }
  return digits;
}
