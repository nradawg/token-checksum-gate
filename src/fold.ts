import { describeChar, type CompiledAlphabet } from './alphabet.js';

/**
 * Folding a token body into a number is the one place in this module where the
 * obvious implementation is silently, catastrophically wrong, so it gets its
 * own file and a long explanation.
 *
 * The obvious loop is:
 *
 *   let acc = 0;
 *   for (const ch of body) acc = acc * 62 + index(ch);
 *
 * A JavaScript number is a double, exact on integers only up to 2^53, which is
 * 9007199254740992. Base 62 crosses that at the tenth character: 62^9 is about
 * 1.35e16 and 2^53 is about 9.01e15, so 62^9 already exceeds it. Through nine
 * characters the loop is exact. From the tenth character on, every single
 * multiply rounds to the nearest representable double, and the rounding
 * compounds. A 30 character body produces a value with no arithmetic
 * relationship to the intended one, and the low order digits, which are the
 * only ones a modulus looks at, are pure noise.
 *
 * What makes this worth a file rather than a comment is that nothing about it
 * looks broken from the outside. The rounding is deterministic, so the function
 * is a perfectly stable pure function of its input. A golden test built from an
 * 8 character synthetic fixture stays green forever, because 8 characters never
 * leave the exact range. In production, where bodies are 20 to 40 characters,
 * the computed checksum disagrees with the embedded one for essentially every
 * genuine token, the gate rejects all of them, and the scan reports zero
 * findings. Zero findings reads as "clean" and not as "broken", which is how a
 * bug like this survives for months.
 *
 * There are two correct approaches and this module uses both:
 *
 *   1. BigInt, which is exact at any length, for the full value.
 *   2. A running modulus in ordinary numbers, which never lets the accumulator
 *      exceed `base * (modulus - 1) + (base - 1)`, for the residue.
 *
 * Approach 2 is faster but has its own overflow condition, which is checked
 * rather than assumed. See `foldModulo`.
 */

/**
 * Fold every UTF-16 code unit of `text` into an exact big endian integer in the
 * alphabet's radix. Exact at any length.
 */
export function foldToBigInt(text: string, alphabet: CompiledAlphabet): bigint {
  const base = BigInt(alphabet.base);
  let acc = 0n;
  for (let i = 0; i < text.length; i += 1) {
    acc = acc * base + BigInt(positionOrThrow(text, i, alphabet));
  }
  return acc;
}

/**
 * Fold `text` and return the result modulo `modulus`.
 *
 * The running modulus keeps the accumulator below `modulus`, so the largest
 * intermediate the loop ever holds is `base * (modulus - 1) + (base - 1)`. When
 * that fits in a double's exact integer range the loop is exact and fast. When
 * it does not, and it does not for any modulus much past 2^47 in base 62, the
 * running modulus has exactly the same rounding problem as the naive fold, just
 * postponed. Rather than document that as a caveat this function measures it
 * and switches to BigInt, so callers get an exact answer for every modulus the
 * spec compiler accepts.
 */
export function foldModulo(text: string, alphabet: CompiledAlphabet, modulus: number): number {
  const base = alphabet.base;

  // This product is itself computed in floating point and may be inexact when
  // it is enormous, but it only has to answer "is this bigger than 2^53", and
  // a value large enough to be inexact is unambiguously bigger than 2^53.
  const worstIntermediate = base * (modulus - 1) + (base - 1);
  if (worstIntermediate > Number.MAX_SAFE_INTEGER) {
    return Number(foldModuloBigInt(text, alphabet, BigInt(modulus)));
  }

  let acc = 0;
  for (let i = 0; i < text.length; i += 1) {
    acc = (acc * base + positionOrThrow(text, i, alphabet)) % modulus;
  }
  return acc;
}

/**
 * Exact residue via BigInt, reducing at every step so the accumulator stays
 * small. Folding the whole body first and reducing once is also correct but
 * allocates a BigInt proportional to the body length, which is wasted work on a
 * hot path that scans a lot of candidates.
 */
export function foldModuloBigInt(
  text: string,
  alphabet: CompiledAlphabet,
  modulus: bigint,
): bigint {
  const base = BigInt(alphabet.base);
  let acc = 0n;
  for (let i = 0; i < text.length; i += 1) {
    acc = (acc * base + BigInt(positionOrThrow(text, i, alphabet))) % modulus;
  }
  return acc;
}

/**
 * Encode a non negative value as exactly `digits` characters of `alphabet`, big
 * endian, left padded with the alphabet's zero character.
 *
 * Padding matters: a checksum occupies a fixed width slot in the token, so a
 * residue that happens to be small still has to fill it. Trimming the padding
 * would make the token length depend on the value, which the length check would
 * then reject at random.
 */
export function encodeValue(
  value: number | bigint,
  alphabet: CompiledAlphabet,
  digits: number,
): string {
  let remaining = typeof value === 'bigint' ? value : BigInt(value);
  if (remaining < 0n) {
    throw new RangeError(
      `Cannot encode the negative value ${remaining.toString()} into ${digits} alphabet characters. A checksum is an unsigned quantity, and a negative value here means an intermediate result was treated as a signed 32 bit integer somewhere upstream. Fix the producer rather than clamping the value, because clamping would make two different payloads encode to the same checksum.`,
    );
  }

  const base = BigInt(alphabet.base);
  const out: string[] = new Array<string>(digits).fill('');
  for (let i = digits - 1; i >= 0; i -= 1) {
    const digit = Number(remaining % base);
    const ch = alphabet.chars[digit];
    if (ch === undefined) {
      throw new RangeError(
        `Internal invariant broken: digit ${digit} has no character in an alphabet of ${alphabet.base} characters. This is a bug in token-checksum-gate, not in the spec or the candidate.`,
      );
    }
    out[i] = ch;
    remaining = remaining / base;
  }

  if (remaining !== 0n) {
    throw new RangeError(
      `The value does not fit in ${digits} characters of a ${alphabet.base} character alphabet, which holds values below ${(BigInt(alphabet.base) ** BigInt(digits)).toString()}. Silently truncating it would map many different payloads onto the same checksum and weaken the gate to the point of uselessness, so this is refused. Widen checksum.digits or lower the modulus.`,
    );
  }

  return out.join('');
}

/**
 * Largest value representable in `digits` characters of `alphabet`, plus one.
 * Returned as a bigint because base 62 in 6 digits already exceeds 2^32 and a
 * comparison done in doubles would be inexact for wider fields.
 */
export function capacity(alphabet: CompiledAlphabet, digits: number): bigint {
  return BigInt(alphabet.base) ** BigInt(digits);
}

function positionOrThrow(text: string, index: number, alphabet: CompiledAlphabet): number {
  const ch = text.charAt(index);
  const pos = alphabet.positions.get(ch);
  if (pos === undefined) {
    throw new RangeError(
      `The character ${describeChar(ch)} at index ${index} has no position in the declared alphabet, so it cannot be folded. Callers are expected to run the alphabet check before folding, which means reaching this point is a bug in token-checksum-gate rather than a problem with the candidate.`,
    );
  }
  return pos;
}

/* ------------------------------------------------------------------ */
/* CRC-32                                                              */
/* ------------------------------------------------------------------ */

/**
 * Reflected CRC-32 as used by IEEE 802.3, zlib, PNG and several published token
 * formats. Polynomial 0xEDB88320, initial value all ones, final inversion.
 */
const CRC32_TABLE: Int32Array = buildCrc32Table();

function buildCrc32Table(): Int32Array {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) === 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
}

/**
 * CRC-32 of a byte sequence, returned as an unsigned value in [0, 2^32).
 *
 * WHY the final `>>> 0` is not cosmetic: every bitwise operator in JavaScript
 * coerces to a signed 32 bit integer, so `crc ^ 0xffffffff` produces a negative
 * number whenever the true CRC has its high bit set. That is half of all
 * inputs. A negative value then fails `encodeValue`, or, in an implementation
 * that compares numbers directly instead of encoding, it never equals the
 * decoded checksum. The result is a gate that rejects almost exactly half of
 * all genuine tokens, which is far more confusing to diagnose than rejecting
 * all of them, because the sample of tokens that do pass looks arbitrary.
 */
export function crc32(bytes: Uint8Array): number {
  let crc = -1;
  for (let i = 0; i < bytes.length; i += 1) {
    const byte = bytes[i];
    if (byte === undefined) continue;
    const entry = CRC32_TABLE[(crc ^ byte) & 0xff];
    if (entry === undefined) {
      throw new RangeError(
        'Internal invariant broken: the CRC-32 table is missing an entry. This is a bug in token-checksum-gate.',
      );
    }
    crc = (crc >>> 8) ^ entry;
  }
  return (crc ^ -1) >>> 0;
}

const ENCODER = new TextEncoder();

/** CRC-32 over the UTF-8 encoding of a string. */
export function crc32OfString(text: string): number {
  return crc32(ENCODER.encode(text));
}
