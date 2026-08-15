import { describe, expect, it } from 'vitest';
import {
  TokenSpecError,
  capacity,
  compileAlphabet,
  crc32,
  crc32OfString,
  describeChar,
  encodeValue,
  foldModulo,
  foldModuloBigInt,
  foldToBigInt,
  isFoldable,
  positionOf,
} from '../src/index.js';
import {
  BASE16,
  BASE58,
  BASE62,
  CROCKFORD32,
  asciiArithmeticPosition,
  base58,
  base62,
  crockford,
  makeRng,
  naiveFloatFold,
  naiveRunningModulus,
  randomBody,
  shuffleAlphabet,
} from './support.js';

/** Independent reference fold, written differently from the implementation. */
function referenceFold(text: string, alphabetSource: string): bigint {
  const base = BigInt(alphabetSource.length);
  return [...text].reduce((acc, ch) => acc * base + BigInt(alphabetSource.indexOf(ch)), 0n);
}

/** The naive fold returns an integer valued double, so this comparison is exact. */
function naiveAsBigInt(body: string): bigint {
  return BigInt(naiveFloatFold(body, base62));
}

describe('double precision runs out at the ninth base62 character', () => {
  it('is exact for every body of eight characters', () => {
    const rng = makeRng(1);
    for (let i = 0; i < 400; i += 1) {
      const body = randomBody(rng, base62, 8);
      expect(naiveAsBigInt(body)).toBe(foldToBigInt(body, base62));
    }
  });

  it('places the boundary where the arithmetic says it is', () => {
    expect(62 ** 8).toBeLessThan(Number.MAX_SAFE_INTEGER);
    expect(62 ** 9).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
  });

  it('already loses values at nine characters, since 62 to the ninth clears 2 to the 53', () => {
    const rng = makeRng(2);
    let inexact = 0;
    for (let i = 0; i < 400; i += 1) {
      const body = randomBody(rng, base62, 9);
      if (naiveAsBigInt(body) !== foldToBigInt(body, base62)) inexact += 1;
    }
    expect(inexact).toBeGreaterThan(0);
    expect(inexact).toBeLessThan(400);
  });

  it('is wrong for almost every body of ten characters', () => {
    const rng = makeRng(3);
    let inexact = 0;
    for (let i = 0; i < 400; i += 1) {
      const body = randomBody(rng, base62, 10);
      if (naiveAsBigInt(body) !== foldToBigInt(body, base62)) inexact += 1;
    }
    expect(inexact).toBeGreaterThan(350);
  });

  it('is wrong for every body of twelve characters or more', () => {
    for (const length of [12, 16, 20, 30, 34]) {
      const rng = makeRng(400 + length);
      for (let i = 0; i < 100; i += 1) {
        const body = randomBody(rng, base62, length);
        expect(naiveAsBigInt(body)).not.toBe(foldToBigInt(body, base62));
      }
    }
  });

  it('produces a residue unrelated to the true one for a thirty character body', () => {
    const rng = makeRng(31);
    const modulus = 62 ** 6;
    let disagreements = 0;
    for (let i = 0; i < 200; i += 1) {
      const body = randomBody(rng, base62, 30);
      const naive = naiveFloatFold(body, base62) % modulus;
      const exact = foldModulo(body, base62, modulus);
      if (naive !== exact) disagreements += 1;
    }
    expect(disagreements).toBe(200);
  });

  it('stays perfectly deterministic while being wrong, which is why it survives', () => {
    const body = randomBody(makeRng(4), base62, 30);
    const first = naiveFloatFold(body, base62);
    const second = naiveFloatFold(body, base62);
    expect(first).toBe(second);
    expect(first).not.toBe(Number(foldToBigInt(body, base62)));
  });
});

describe('foldToBigInt', () => {
  it('matches an independently written reference fold', () => {
    const rng = makeRng(5);
    for (let i = 0; i < 100; i += 1) {
      const body = randomBody(rng, base62, 40);
      expect(foldToBigInt(body, base62)).toBe(referenceFold(body, BASE62));
    }
  });

  it('folds the empty string to zero', () => {
    expect(foldToBigInt('', base62)).toBe(0n);
  });

  it('treats leading zero characters as significant to length but not to value', () => {
    const alphabet = compileAlphabet(BASE16, { field: 'alphabet' });
    expect(foldToBigInt('00ff', alphabet)).toBe(255n);
    expect(foldToBigInt('ff', alphabet)).toBe(255n);
  });

  it('is exact well past the range where doubles round', () => {
    const body = 'z'.repeat(40);
    expect(foldToBigInt(body, base62)).toBe(referenceFold(body, BASE62));
    expect(foldToBigInt(body, base62)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
  });

  it('throws an internal invariant error when handed an unfoldable character', () => {
    expect(() => foldToBigInt('ab!', base62)).toThrow(/no position in the declared alphabet/);
  });
});

describe('foldModulo', () => {
  it('agrees with the exact fold taken modulo the same value', () => {
    const rng = makeRng(6);
    const modulus = 62 ** 6;
    for (let i = 0; i < 200; i += 1) {
      const body = randomBody(rng, base62, 34);
      expect(BigInt(foldModulo(body, base62, modulus))).toBe(
        foldToBigInt(body, base62) % BigInt(modulus),
      );
    }
  });

  it('stays exact for a modulus large enough to break the running modulus in doubles', () => {
    const modulus = 2 ** 50;
    const rng = makeRng(7);
    for (let i = 0; i < 100; i += 1) {
      const body = randomBody(rng, base62, 34);
      expect(BigInt(foldModulo(body, base62, modulus))).toBe(
        foldToBigInt(body, base62) % BigInt(modulus),
      );
    }
  });

  it('would be wrong at that modulus without the overflow guard', () => {
    const modulus = 2 ** 50;
    const rng = makeRng(8);
    let disagreements = 0;
    for (let i = 0; i < 100; i += 1) {
      const body = randomBody(rng, base62, 34);
      if (naiveRunningModulus(body, base62, modulus) !== foldModulo(body, base62, modulus)) {
        disagreements += 1;
      }
    }
    expect(disagreements).toBe(100);
  });

  it('handles a two character alphabet', () => {
    const binary = compileAlphabet('01', { field: 'alphabet' });
    expect(foldModulo('1011', binary, 1000)).toBe(11);
    expect(foldToBigInt('1011', binary)).toBe(11n);
  });

  it('exposes the BigInt path directly and agrees with the number path', () => {
    const rng = makeRng(9);
    for (let i = 0; i < 50; i += 1) {
      const body = randomBody(rng, base58, 25);
      expect(foldModuloBigInt(body, base58, 97n)).toBe(BigInt(foldModulo(body, base58, 97)));
    }
  });

  it('returns zero for an empty body', () => {
    expect(foldModulo('', base62, 997)).toBe(0);
  });
});

describe('encodeValue', () => {
  it('round trips through the exact fold', () => {
    const rng = makeRng(10);
    for (let i = 0; i < 200; i += 1) {
      const value = Math.floor(rng() * 62 ** 5);
      const encoded = encodeValue(value, base62, 6);
      expect(encoded).toHaveLength(6);
      expect(foldToBigInt(encoded, base62)).toBe(BigInt(value));
    }
  });

  it('left pads with the alphabet zero character rather than trimming', () => {
    expect(encodeValue(1, base62, 4)).toBe('0001');
    expect(encodeValue(0, crockford, 3)).toBe('000');
  });

  it('pads with whatever character actually sits at position zero', () => {
    const shifted = compileAlphabet(shuffleAlphabet(BASE62, 99), { field: 'alphabet' });
    const zeroChar = shifted.chars[0];
    expect(encodeValue(0, shifted, 3)).toBe(`${zeroChar}${zeroChar}${zeroChar}`);
  });

  it('refuses a value that does not fit rather than wrapping it', () => {
    expect(() => encodeValue(62 ** 2, base62, 2)).toThrow(/does not fit in 2 characters/);
  });

  it('refuses a negative value and explains where one comes from', () => {
    expect(() => encodeValue(-1, base62, 6)).toThrow(/signed 32 bit integer/);
  });

  it('accepts a bigint as well as a number', () => {
    expect(encodeValue(255n, compileAlphabet(BASE16, { field: 'alphabet' }), 4)).toBe('00ff');
  });
});

describe('capacity', () => {
  it('reports the exact number of values a field can hold', () => {
    expect(capacity(base62, 6)).toBe(56800235584n);
    expect(capacity(base62, 1)).toBe(62n);
  });

  it('stays exact past the point where a double would round', () => {
    expect(capacity(base62, 20)).toBe(62n ** 20n);
    expect(capacity(base62, 20)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
  });
});

describe('crc32', () => {
  it('matches the published check value', () => {
    expect(crc32OfString('123456789')).toBe(0xcbf43926);
  });

  it('is zero for empty input', () => {
    expect(crc32OfString('')).toBe(0);
  });

  it('returns an unsigned value when the high bit is set', () => {
    const value = crc32OfString('a');
    expect(value).toBe(0xe8b7be43);
    expect(value).toBeGreaterThan(2 ** 31);
  });

  it('never returns a negative value across a large sample', () => {
    const rng = makeRng(11);
    for (let i = 0; i < 500; i += 1) {
      const value = crc32OfString(randomBody(rng, base62, 20));
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(2 ** 32);
    }
  });

  it('sees at least a third of a random sample land above 2 to the 31', () => {
    const rng = makeRng(12);
    let high = 0;
    for (let i = 0; i < 300; i += 1) {
      if (crc32OfString(randomBody(rng, base62, 24)) >= 2 ** 31) high += 1;
    }
    expect(high).toBeGreaterThan(100);
  });

  it('accepts raw bytes', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('changes when a single byte changes', () => {
    expect(crc32OfString('abcdef')).not.toBe(crc32OfString('abcdeg'));
  });
});

describe('alphabet positions come from the declared string, not from character codes', () => {
  it('agrees with ASCII arithmetic for base62, which is how the bug hides', () => {
    for (const ch of BASE62) {
      expect(positionOf(base62, ch)).toBe(asciiArithmeticPosition(ch));
    }
  });

  it('disagrees for base58, where four characters are deleted from the middle', () => {
    let disagreements = 0;
    for (const ch of BASE58) {
      if (positionOf(base58, ch) !== asciiArithmeticPosition(ch)) disagreements += 1;
    }
    expect(disagreements).toBeGreaterThan(40);
  });

  it('disagrees for Crockford base32', () => {
    let disagreements = 0;
    for (const ch of CROCKFORD32) {
      if (positionOf(crockford, ch) !== asciiArithmeticPosition(ch)) disagreements += 1;
    }
    expect(disagreements).toBeGreaterThan(0);
  });

  it('produces a different fold under base58 than ASCII arithmetic would', () => {
    const rng = makeRng(13);
    let disagreements = 0;
    for (let i = 0; i < 100; i += 1) {
      const body = randomBody(rng, base58, 20);
      const arithmetic = [...body].reduce(
        (acc, ch) => acc * 58n + BigInt(asciiArithmeticPosition(ch)),
        0n,
      );
      if (foldToBigInt(body, base58) !== arithmetic) disagreements += 1;
    }
    expect(disagreements).toBe(100);
  });

  it('disagrees for a vendor scrambled alphabet', () => {
    const scrambled = compileAlphabet(shuffleAlphabet(BASE62, 4242), { field: 'alphabet' });
    let disagreements = 0;
    for (const ch of scrambled.source) {
      if (positionOf(scrambled, ch) !== asciiArithmeticPosition(ch)) disagreements += 1;
    }
    expect(disagreements).toBeGreaterThan(50);
  });

  it('reports null for a character with no declared position', () => {
    expect(positionOf(base62, '!')).toBeNull();
    expect(positionOf(base58, '0')).toBeNull();
  });

  it('answers isFoldable per code unit', () => {
    expect(isFoldable(base62, 'abc123')).toBe(true);
    expect(isFoldable(base62, 'abc-123')).toBe(false);
    expect(isFoldable(base58, '0abc')).toBe(false);
  });
});

describe('compileAlphabet refusals', () => {
  it('refuses a duplicated character and names both positions', () => {
    expect(() => compileAlphabet('abcda', { field: 'alphabet' })).toThrow(TokenSpecError);
    expect(() => compileAlphabet('abcda', { field: 'alphabet' })).toThrow(
      /index 0 and index 4/,
    );
  });

  it('refuses an alphabet of fewer than two characters', () => {
    expect(() => compileAlphabet('a', { field: 'alphabet' })).toThrow(/at least two/);
    expect(() => compileAlphabet('', { field: 'alphabet' })).toThrow(/at least two/);
  });

  it('refuses a non string alphabet', () => {
    expect(() => compileAlphabet(62, { field: 'alphabet' })).toThrow(/must be a string/);
    expect(() => compileAlphabet(null, { field: 'alphabet' })).toThrow(/must be a string/);
  });

  it('refuses a character outside the Basic Multilingual Plane', () => {
    expect(() => compileAlphabet('ab\u{1F600}', { field: 'alphabet' })).toThrow(
      /surrogate pair/,
    );
  });

  it('refuses a control character picked up by a copy and paste', () => {
    expect(() => compileAlphabet('abc\ndef', { field: 'alphabet' })).toThrow(
      /control character/,
    );
  });

  it('records the source and base', () => {
    expect(base62.base).toBe(62);
    expect(base62.source).toBe(BASE62);
    expect(base58.base).toBe(58);
    expect(crockford.base).toBe(32);
  });
});

describe('describeChar', () => {
  it('names a printable character with its code point', () => {
    expect(describeChar('!')).toBe('U+0021 ("!")');
  });

  it('names a control character rather than printing nothing', () => {
    expect(describeChar('\n')).toContain('control character');
    expect(describeChar('\n')).toContain('U+000A');
  });

  it('names a surrogate half by which half it is', () => {
    expect(describeChar('\u{1F600}'.charAt(0))).toContain('leading half');
    expect(describeChar('\u{1F600}'.charAt(1))).toContain('trailing half');
  });

  it('handles the empty string', () => {
    expect(describeChar('')).toBe('the empty string');
  });
});
