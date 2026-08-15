import { TokenSpecError, describeType } from './errors.js';

/**
 * A declared alphabet, compiled into an explicit two way table.
 *
 * WHY a table and not arithmetic: the tempting way to turn a character into a
 * position is arithmetic on its code, something like
 *
 *   if (c <= '9') return c.charCodeAt(0) - 48;
 *   if (c <= 'Z') return c.charCodeAt(0) - 55;
 *   return c.charCodeAt(0) - 61;
 *
 * That is a hard coded claim that the alphabet is digits, then uppercase, then
 * lowercase, contiguous, in ASCII order. Almost no real token alphabet is.
 * Bitcoin style base58 deletes `0`, `O`, `I` and `l` from the middle, so every
 * character after each deletion is off by a growing amount. Crockford base32
 * runs digits then a subset of letters with `I`, `L`, `O` and `U` removed. The
 * URL safe base64 alphabet ends with `-` and `_`, whose codes (0x2D and 0x5F)
 * sit nowhere near positions 62 and 63. A vendor is also free to publish a
 * deliberately shuffled alphabet, and nothing in the character codes reveals
 * that.
 *
 * The failure mode is the dangerous kind: arithmetic returns a number for every
 * character, so nothing throws, the fold stays perfectly deterministic, and a
 * golden test written against the same wrong function passes forever. The only
 * safe source of a position is the declared alphabet string itself, so that is
 * the only source this module uses.
 */
export interface CompiledAlphabet {
  /** The alphabet exactly as declared. Ordering is significant. */
  readonly source: string;
  /** Position to character. */
  readonly chars: readonly string[];
  /** Character to position, built from `source` and nothing else. */
  readonly positions: ReadonlyMap<string, number>;
  /** Radix used when folding, equal to `chars.length`. */
  readonly base: number;
}

/**
 * Render a character for an error message. Quoting alone is not enough: a
 * control character or a stray surrogate half prints as nothing at all, and a
 * message that says a character "is not in the alphabet" while showing an empty
 * pair of quotes is worse than no message.
 */
export function describeChar(ch: string): string {
  if (ch.length === 0) return 'the empty string';
  const code = ch.charCodeAt(0);
  const point = `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
  if (code >= 0xd800 && code <= 0xdbff) {
    return `${point} (the leading half of a surrogate pair, which is not a character on its own)`;
  }
  if (code >= 0xdc00 && code <= 0xdfff) {
    return `${point} (the trailing half of a surrogate pair, which is not a character on its own)`;
  }
  if (code < 0x20 || code === 0x7f) return `${point} (a control character)`;
  return `${point} (${JSON.stringify(ch)})`;
}

/**
 * Compile a declared alphabet, refusing anything whose character positions
 * would be ambiguous or unrepresentable.
 */
export function compileAlphabet(
  source: unknown,
  where: { specId?: string | null; field: string },
): CompiledAlphabet {
  if (typeof source !== 'string') {
    throw new TokenSpecError(
      `The ${where.field} must be a string listing every legal character in order, and it is ${describeType(source)}. The position of a character is its index in that string, so without the string there is no way to fold a token body into a number at all. Provide the alphabet the token format documents, for example "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ" for base62.`,
      where,
    );
  }

  if (source.length < 2) {
    throw new TokenSpecError(
      `The ${where.field} lists ${source.length} character(s), and an alphabet needs at least two. A single character alphabet has radix one, which carries no information: every body of a given length folds to zero, so the checksum would be constant and the gate would accept every string of the right shape. Declare the full set of characters the format allows.`,
      where,
    );
  }

  const chars: string[] = [];
  const positions = new Map<string, number>();

  for (let i = 0; i < source.length; i += 1) {
    const ch = source.charAt(i);
    const code = source.charCodeAt(i);

    // Surrogate halves are refused rather than silently accepted because this
    // module indexes candidates by UTF-16 code unit. An astral character such
    // as an emoji occupies two units, so it would enter the table as two
    // meaningless half characters and a candidate containing it would fold
    // against positions that correspond to no character anyone typed.
    if (code >= 0xd800 && code <= 0xdfff) {
      throw new TokenSpecError(
        `The ${where.field} contains ${describeChar(ch)} at index ${i}, which is half of a surrogate pair rather than a whole character. This module indexes candidates one UTF-16 code unit at a time, so a character outside the Basic Multilingual Plane would occupy two alphabet positions and fold against values that match no character in the token. Restrict the alphabet to characters in the Basic Multilingual Plane, which every published token format uses.`,
        where,
      );
    }

    if (code < 0x20 || code === 0x7f) {
      throw new TokenSpecError(
        `The ${where.field} contains ${describeChar(ch)} at index ${i}, which is a control character. Control characters are invisible in editors and reach an alphabet only by accident, usually a stray newline or tab picked up when the alphabet was copied out of documentation, and leaving one in silently shifts the position of every character after it. Remove it and re-check the alphabet against the format documentation.`,
        where,
      );
    }

    const seen = positions.get(ch);
    if (seen !== undefined) {
      throw new TokenSpecError(
        `The ${where.field} contains ${describeChar(ch)} at both index ${seen} and index ${i}. A character has to map to exactly one position, because that position is the digit value used when folding the body into a number, and a duplicate means two different folds are equally defensible for the same token. This module will not pick one. Remove the duplicate, and note that a repeated character usually means the alphabet was assembled from overlapping ranges such as a hex alphabet appended to a decimal one.`,
        where,
      );
    }

    positions.set(ch, i);
    chars.push(ch);
  }

  return { source, chars, positions, base: chars.length };
}

/** Position of `ch` in the alphabet, or null when it is not declared. */
export function positionOf(alphabet: CompiledAlphabet, ch: string): number | null {
  const found = alphabet.positions.get(ch);
  return found === undefined ? null : found;
}

/** True when every UTF-16 code unit of `text` has a declared position. */
export function isFoldable(alphabet: CompiledAlphabet, text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (!alphabet.positions.has(text.charAt(i))) return false;
  }
  return true;
}
