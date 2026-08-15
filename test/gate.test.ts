import { describe, expect, it } from 'vitest';
import {
  TokenSpecError,
  checkToken,
  compileSpec,
  compileSpecs,
  deriveChecksum,
  encodeValue,
  foldModulo,
  isCompiledSpec,
  matchToken,
  sealToken,
  type TokenSpec,
} from '../src/index.js';
import {
  ACME_PREFIX,
  BASE16,
  BASE58,
  BASE62,
  CROCKFORD32,
  DEMO_PREFIX,
  asciiArithmeticPosition,
  base58,
  base62,
  makeRng,
  mutateAt,
  naiveFloatFold,
  randomBody,
  shuffleAlphabet,
} from './support.js';

/** Largest prime below 62^6. A power of 62 would make the checksum copy the last six characters. */
const MOD_62_6 = 56800235581;
/** Largest prime below 62^8, big enough to force the BigInt path in foldModulo. */
const MOD_62_8 = 218340105584893;

/** A realistic shape: a short prefix, a 34 character body, 6 checksum characters. */
const LONG_SPEC: TokenSpec = {
  id: 'acme-api-key',
  prefix: ACME_PREFIX,
  alphabet: BASE62,
  bodyLength: 34,
  checksum: { kind: 'mod', modulus: MOD_62_6, digits: 6 },
};

/** Deliberately short, the size a hand written golden fixture tends to be. */
const SHORT_SPEC: TokenSpec = {
  id: 'acme-short',
  prefix: '',
  alphabet: BASE62,
  bodyLength: 8,
  checksum: { kind: 'mod', modulus: 3833, digits: 2 },
};

const CRC_SPEC: TokenSpec = {
  id: 'acme-crc',
  prefix: DEMO_PREFIX,
  alphabet: BASE62,
  bodyLength: 36,
  checksum: { kind: 'crc32', digits: 6 },
};

const B58_SPEC: TokenSpec = {
  id: 'acme-base58',
  prefix: '',
  alphabet: BASE58,
  bodyLength: 30,
  checksum: { kind: 'mod', modulus: 11316491, digits: 4 },
};

function payloadFor(spec: TokenSpec, seed: number): string {
  const compiled = compileSpec(spec);
  return randomBody(makeRng(seed), compiled.alphabet, compiled.payloadLength);
}

describe('the eight character fixture that hides the bug', () => {
  it('passes under the naive fold, which is why a golden test never catches it', () => {
    const compiled = compileSpec(SHORT_SPEC);
    const payload = payloadFor(SHORT_SPEC, 21);
    const naive = encodeValue(
      naiveFloatFold(payload, base62) % 3833,
      base62,
      2,
    );
    expect(naive).toBe(deriveChecksum(compiled, payload));
  });

  it('accepts a token sealed under either implementation', () => {
    const compiled = compileSpec(SHORT_SPEC);
    const payload = payloadFor(SHORT_SPEC, 22);
    expect(checkToken(sealToken(compiled, payload), compiled).ok).toBe(true);
  });
});

describe('the production sized token the naive fold destroys', () => {
  it('disagrees with the naive fold for every sampled payload', () => {
    const compiled = compileSpec(LONG_SPEC);
    const rng = makeRng(23);
    for (let i = 0; i < 200; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      const naive = encodeValue(naiveFloatFold(payload, base62) % MOD_62_6, base62, 6);
      expect(naive).not.toBe(deriveChecksum(compiled, payload));
    }
  });

  it('rejects every token a naive implementation would have minted', () => {
    const compiled = compileSpec(LONG_SPEC);
    const rng = makeRng(24);
    for (let i = 0; i < 100; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      const naiveChecksum = encodeValue(naiveFloatFold(payload, base62) % MOD_62_6, base62, 6);
      const verdict = checkToken(ACME_PREFIX + payload + naiveChecksum, compiled);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.reason).toBe('checksum-mismatch');
    }
  });

  it('accepts every token this implementation mints', () => {
    const compiled = compileSpec(LONG_SPEC);
    const rng = makeRng(25);
    for (let i = 0; i < 200; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      const verdict = checkToken(sealToken(compiled, payload), compiled);
      expect(verdict.ok).toBe(true);
      if (verdict.ok) expect(verdict.payload).toBe(payload);
    }
  });

  it('would report an empty scan rather than an error under the naive fold', () => {
    // This is the shape of the production failure: a gate that rejects
    // everything looks exactly like a codebase with no secrets in it.
    const compiled = compileSpec(LONG_SPEC);
    const rng = makeRng(26);
    let accepted = 0;
    for (let i = 0; i < 100; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      const naiveChecksum = encodeValue(naiveFloatFold(payload, base62) % MOD_62_6, base62, 6);
      if (checkToken(ACME_PREFIX + payload + naiveChecksum, compiled).ok) accepted += 1;
    }
    expect(accepted).toBe(0);
  });
});

describe('alphabet ordering that is not ASCII ordering', () => {
  it('rejects tokens sealed with ASCII arithmetic positions under base58', () => {
    const compiled = compileSpec(B58_SPEC);
    const modulus = 11316491;
    const rng = makeRng(27);
    let rejected = 0;
    for (let i = 0; i < 100; i += 1) {
      const payload = randomBody(rng, base58, compiled.payloadLength);
      let acc = 0n;
      for (const ch of payload) acc = (acc * 58n + BigInt(asciiArithmeticPosition(ch))) % BigInt(modulus);
      const wrong = encodeValue(acc, base58, 4);
      if (!checkToken(payload + wrong, compiled).ok) rejected += 1;
    }
    expect(rejected).toBeGreaterThan(95);
  });

  it('accepts tokens sealed with declared positions under base58', () => {
    const compiled = compileSpec(B58_SPEC);
    const rng = makeRng(28);
    for (let i = 0; i < 100; i += 1) {
      const payload = randomBody(rng, base58, compiled.payloadLength);
      expect(checkToken(sealToken(compiled, payload), compiled).ok).toBe(true);
    }
  });

  it('works for a scrambled vendor alphabet where no arithmetic rule applies', () => {
    const scrambled = shuffleAlphabet(BASE62, 777);
    const spec: TokenSpec = {
      id: 'scrambled',
      alphabet: scrambled,
      bodyLength: 28,
      checksum: { kind: 'mod', modulus: 916132829, digits: 5 },
    };
    const compiled = compileSpec(spec);
    const rng = makeRng(29);
    for (let i = 0; i < 50; i += 1) {
      const payload = randomBody(rng, compiled.alphabet, compiled.payloadLength);
      expect(checkToken(sealToken(compiled, payload), compiled).ok).toBe(true);
    }
  });

  it('works for Crockford base32, whose letters skip I, L, O and U', () => {
    const spec: TokenSpec = {
      id: 'crockford',
      alphabet: CROCKFORD32,
      bodyLength: 26,
      checksum: { kind: 'mod', modulus: 1048573, digits: 4 },
    };
    const compiled = compileSpec(spec);
    const rng = makeRng(30);
    for (let i = 0; i < 50; i += 1) {
      const payload = randomBody(rng, compiled.alphabet, compiled.payloadLength);
      expect(checkToken(sealToken(compiled, payload), compiled).ok).toBe(true);
    }
  });
});

describe('a modulus that is a power of the radix', () => {
  it('really does reduce the checksum to a copy of the last characters', () => {
    // Demonstrating the reason for the refusal rather than asserting it twice.
    const rng = makeRng(60);
    for (let i = 0; i < 100; i += 1) {
      const body = randomBody(rng, base62, 30);
      const residue = foldModulo(body, base62, 62 ** 6);
      expect(encodeValue(residue, base62, 6)).toBe(body.slice(-6));
    }
  });

  it('is refused at compile time for a power of the alphabet size', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, checksum: { kind: 'mod', modulus: 62 ** 6, digits: 6 } }),
    ).toThrow(/blind to every character before them/);
  });

  it('is refused for a modulus whose prime factors merely all divide the radix', () => {
    // 62 is 2 times 31, so 4, 8, 31 and 1984 are all in the degenerate family
    // even though none of them is a power of 62.
    for (const modulus of [4, 8, 31, 1984]) {
      expect(() =>
        compileSpec({ ...LONG_SPEC, checksum: { kind: 'mod', modulus, digits: 6 } }),
      ).toThrow(/prime factor/);
    }
  });

  it('accepts a modulus that brings a prime the radix does not have', () => {
    for (const modulus of [MOD_62_6, 97, 194, 10000]) {
      expect(() =>
        compileSpec({ ...LONG_SPEC, checksum: { kind: 'mod', modulus, digits: 6 } }),
      ).not.toThrow();
    }
  });
});

describe('a modulus large enough to force the BigInt path', () => {
  const WIDE_SPEC: TokenSpec = {
    id: 'wide-check',
    prefix: ACME_PREFIX,
    alphabet: BASE62,
    bodyLength: 40,
    checksum: { kind: 'mod', modulus: MOD_62_8, digits: 8 },
  };

  it('sits above the point where a running modulus in doubles stays exact', () => {
    expect(62 * (MOD_62_8 - 1) + 61).toBeGreaterThan(Number.MAX_SAFE_INTEGER);
  });

  it('round trips every sampled token', () => {
    const compiled = compileSpec(WIDE_SPEC);
    const rng = makeRng(61);
    for (let i = 0; i < 100; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      expect(checkToken(sealToken(compiled, payload), compiled).ok).toBe(true);
    }
  });

  it('still rejects a single character change', () => {
    const compiled = compileSpec(WIDE_SPEC);
    const rng = makeRng(62);
    for (let i = 0; i < 100; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      const broken = ACME_PREFIX + mutateAt(payload, 7, base62) + deriveChecksum(compiled, payload);
      expect(checkToken(broken, compiled).ok).toBe(false);
    }
  });
});

describe('compileSpec', () => {
  it('derives the lengths a checker needs', () => {
    const compiled = compileSpec(LONG_SPEC);
    expect(compiled.bodyLength).toBe(34);
    expect(compiled.payloadLength).toBe(28);
    expect(compiled.totalLength).toBe(ACME_PREFIX.length + 34);
    expect(compiled.checksum.digits).toBe(6);
    expect(isCompiledSpec(compiled)).toBe(true);
    expect(isCompiledSpec(LONG_SPEC)).toBe(false);
  });

  it('defaults placement to suffix and coverage to payload', () => {
    const compiled = compileSpec(LONG_SPEC);
    if (compiled.checksum.kind === 'none') throw new Error('unreachable');
    expect(compiled.checksum.placement).toBe('suffix');
    expect(compiled.checksum.covers).toBe('payload');
  });

  it('refuses a spec that is not an object', () => {
    expect(() => compileSpec(null)).toThrow(TokenSpecError);
    expect(() => compileSpec([])).toThrow(/must be an object/);
  });

  it('refuses a missing or empty id', () => {
    expect(() => compileSpec({ ...LONG_SPEC, id: '' })).toThrow(/non empty string/);
    expect(() => compileSpec({ ...LONG_SPEC, id: 7 })).toThrow(/non empty string/);
  });

  it('refuses a non integer bodyLength', () => {
    expect(() => compileSpec({ ...LONG_SPEC, bodyLength: 34.5 })).toThrow(/positive integer/);
    expect(() => compileSpec({ ...LONG_SPEC, bodyLength: 0 })).toThrow(/positive integer/);
  });

  it('refuses a missing checksum rule rather than assuming there is none', () => {
    const { checksum: _dropped, ...rest } = LONG_SPEC;
    expect(() => compileSpec(rest)).toThrow(/must be an object/);
    expect(() => compileSpec(rest)).toThrow(/kind: "none"/);
  });

  it('refuses an unrecognised checksum kind instead of falling back', () => {
    expect(() => compileSpec({ ...LONG_SPEC, checksum: { kind: 'crc16', digits: 4 } })).toThrow(
      /supported kinds are/,
    );
  });

  it('refuses a checksum field too narrow for its modulus', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, checksum: { kind: 'mod', modulus: MOD_62_6, digits: 3 } }),
    ).toThrow(/Widen checksum.digits to at least 6/);
  });

  it('refuses a truncated CRC-32 field', () => {
    expect(() => compileSpec({ ...CRC_SPEC, checksum: { kind: 'crc32', digits: 4 } })).toThrow(
      /Widen checksum.digits to at least 6/,
    );
  });

  it('refuses a checksum that would leave no payload', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, bodyLength: 6, checksum: { kind: 'mod', modulus: MOD_62_6, digits: 6 } }),
    ).toThrow(/leaves a payload of 0 characters/);
  });

  it('refuses a modulus below two', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, checksum: { kind: 'mod', modulus: 1, digits: 6 } }),
    ).toThrow(/at least 2/);
  });

  it('refuses a modulus beyond exact integer range', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, checksum: { kind: 'mod', modulus: 2 ** 60, digits: 12 } }),
    ).toThrow(/safe integer/);
  });

  it('refuses an unrecognised placement', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, checksum: { ...LONG_SPEC.checksum, placement: 'middle' } }),
    ).toThrow(/"suffix" or "prefix"/);
  });

  it('refuses an unrecognised coverage', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, checksum: { ...LONG_SPEC.checksum, covers: 'everything' } }),
    ).toThrow(/"payload" or "prefixAndPayload"/);
  });

  it('refuses a checksum alphabet the body alphabet does not contain', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, alphabet: BASE16, bodyLength: 34, checksum: { kind: 'mod', modulus: 16 ** 4, digits: 4, alphabet: BASE62 } }),
    ).toThrow(/fails its own alphabet check/);
  });

  it('accepts a checksum alphabet that is a genuine subset', () => {
    const compiled = compileSpec({
      id: 'subset',
      alphabet: BASE62,
      bodyLength: 20,
      checksum: { kind: 'mod', modulus: 10 ** 4, digits: 4, alphabet: '0123456789' },
    });
    const payload = randomBody(makeRng(31), compiled.alphabet, compiled.payloadLength);
    const token = sealToken(compiled, payload);
    expect(checkToken(token, compiled).ok).toBe(true);
    expect(token.slice(-4)).toMatch(/^[0-9]{4}$/);
  });

  it('refuses a mod checksum covering a prefix whose characters are not in the alphabet', () => {
    expect(() =>
      compileSpec({ ...LONG_SPEC, checksum: { ...LONG_SPEC.checksum, covers: 'prefixAndPayload' } }),
    ).toThrow(/no defined fold for this prefix/);
  });

  it('allows a CRC-32 checksum to cover the same prefix, since it works on bytes', () => {
    const compiled = compileSpec({ ...CRC_SPEC, checksum: { kind: 'crc32', digits: 6, covers: 'prefixAndPayload' } });
    const payload = randomBody(makeRng(32), compiled.alphabet, compiled.payloadLength);
    expect(checkToken(sealToken(compiled, payload), compiled).ok).toBe(true);
  });

  it('refuses a control character in the prefix', () => {
    expect(() => compileSpec({ ...LONG_SPEC, prefix: 'ab\tcd' })).toThrow(/control character/);
  });

  it('refuses a non string prefix', () => {
    expect(() => compileSpec({ ...LONG_SPEC, prefix: 42 })).toThrow(/must be a string/);
  });

  it('carries the offending field on the error', () => {
    try {
      compileSpec({ ...LONG_SPEC, checksum: { kind: 'mod', modulus: MOD_62_6, digits: 3 } });
      throw new Error('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(TokenSpecError);
      if (error instanceof TokenSpecError) {
        expect(error.field).toBe('checksum.digits');
        expect(error.specId).toBe('acme-api-key');
      }
    }
  });
});

describe('compileSpecs', () => {
  it('compiles a list', () => {
    const compiled = compileSpecs([LONG_SPEC, CRC_SPEC]);
    expect(compiled.map((s) => s.id)).toEqual(['acme-api-key', 'acme-crc']);
  });

  it('refuses duplicate ids and names both positions', () => {
    expect(() => compileSpecs([LONG_SPEC, CRC_SPEC, { ...CRC_SPEC }])).toThrow(
      /index 1 and index 2/,
    );
  });
});

describe('checkToken rejections', () => {
  it('reports a non string candidate rather than coercing it', () => {
    const verdict = checkToken({ token: 'x' }, LONG_SPEC);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toBe('not-a-string');
      expect(verdict.message).toContain('[object Object]');
    }
  });

  it('reports a prefix mismatch before complaining about length', () => {
    const verdict = checkToken('nope', LONG_SPEC);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toBe('prefix-mismatch');
      expect(verdict.at).toBe(0);
    }
  });

  it('reports a length mismatch when the token is short', () => {
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, payloadFor(LONG_SPEC, 33));
    const verdict = checkToken(token.slice(0, -1), compiled);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.reason).toBe('length-mismatch');
  });

  it('reports a length mismatch when the token is long', () => {
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, payloadFor(LONG_SPEC, 34));
    const verdict = checkToken(`${token}A`, compiled);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toBe('length-mismatch');
      expect(verdict.message).toContain(String(compiled.totalLength));
    }
  });

  it('reports an alphabet violation at the exact index', () => {
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, payloadFor(LONG_SPEC, 35));
    const at = ACME_PREFIX.length + 5;
    const broken = `${token.slice(0, at)}!${token.slice(at + 1)}`;
    const verdict = checkToken(broken, compiled);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toBe('alphabet-violation');
      expect(verdict.at).toBe(at);
      expect(verdict.message).toContain('U+0021');
    }
  });

  it('reports a surrogate half rather than printing nothing', () => {
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, payloadFor(LONG_SPEC, 36));
    const at = ACME_PREFIX.length + 2;
    const broken = `${token.slice(0, at)}\u{1F600}${token.slice(at + 2)}`;
    expect(broken).toHaveLength(compiled.totalLength);
    const verdict = checkToken(broken, compiled);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toBe('alphabet-violation');
      expect(verdict.message).toContain('surrogate pair');
    }
  });

  it('rejects a single character change anywhere in the payload', () => {
    const compiled = compileSpec(LONG_SPEC);
    const payload = payloadFor(LONG_SPEC, 37);
    for (let i = 0; i < payload.length; i += 1) {
      const mutated = mutateAt(payload, i, base62);
      const token = ACME_PREFIX + mutated + deriveChecksum(compiled, payload);
      const verdict = checkToken(token, compiled);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.reason).toBe('checksum-mismatch');
    }
  });

  it('rejects a single character change in the checksum field', () => {
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, payloadFor(LONG_SPEC, 38));
    for (let i = token.length - 6; i < token.length; i += 1) {
      const broken = token.slice(0, i) + mutateAt(token, i, base62).charAt(i) + token.slice(i + 1);
      const verdict = checkToken(broken, compiled);
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.reason).toBe('checksum-mismatch');
    }
  });

  it('points at the checksum field when the checksum is wrong', () => {
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, payloadFor(LONG_SPEC, 39));
    const verdict = checkToken(mutateAt(token, token.length - 1, base62), compiled);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.at).toBe(compiled.totalLength - 6);
  });

  it('rejects two payload characters swapped, which a sum based check would miss', () => {
    const compiled = compileSpec(LONG_SPEC);
    const rng = makeRng(40);
    let rejected = 0;
    for (let i = 0; i < 100; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      const a = payload.charAt(0);
      const b = payload.charAt(1);
      if (a === b) continue;
      const swapped = b + a + payload.slice(2);
      const token = ACME_PREFIX + swapped + deriveChecksum(compiled, payload);
      if (!checkToken(token, compiled).ok) rejected += 1;
    }
    expect(rejected).toBeGreaterThan(90);
  });

  it('never quotes the payload in a rejection message', () => {
    const compiled = compileSpec(LONG_SPEC);
    const payload = payloadFor(LONG_SPEC, 41);
    const verdict = checkToken(ACME_PREFIX + payload + 'aaaaaa', compiled);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.message).not.toContain(payload);
      expect(verdict.message).not.toContain(payload.slice(0, 12));
    }
  });
});

describe('checksum placement and coverage', () => {
  it('round trips with the checksum at the front of the body', () => {
    const spec: TokenSpec = {
      id: 'front-check',
      prefix: ACME_PREFIX,
      alphabet: BASE62,
      bodyLength: 30,
      checksum: { kind: 'mod', modulus: MOD_62_6, digits: 6, placement: 'prefix' },
    };
    const compiled = compileSpec(spec);
    const payload = randomBody(makeRng(42), base62, compiled.payloadLength);
    const token = sealToken(compiled, payload);
    expect(token.slice(ACME_PREFIX.length, ACME_PREFIX.length + 6)).toBe(
      deriveChecksum(compiled, payload),
    );
    const verdict = checkToken(token, compiled);
    expect(verdict.ok).toBe(true);
    if (verdict.ok) expect(verdict.payload).toBe(payload);
  });

  it('points at the front of the body when a leading checksum is wrong', () => {
    const spec: TokenSpec = {
      id: 'front-check',
      prefix: ACME_PREFIX,
      alphabet: BASE62,
      bodyLength: 30,
      checksum: { kind: 'mod', modulus: MOD_62_6, digits: 6, placement: 'prefix' },
    };
    const compiled = compileSpec(spec);
    const token = sealToken(compiled, randomBody(makeRng(43), base62, compiled.payloadLength));
    const verdict = checkToken(mutateAt(token, ACME_PREFIX.length, base62), compiled);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.at).toBe(ACME_PREFIX.length);
  });

  it('produces a different checksum when the prefix is covered', () => {
    const payload = randomBody(makeRng(44), base62, 30);
    const covered = compileSpec({ ...CRC_SPEC, checksum: { kind: 'crc32', digits: 6, covers: 'prefixAndPayload' } });
    const plain = compileSpec(CRC_SPEC);
    expect(deriveChecksum(covered, payload)).not.toBe(deriveChecksum(plain, payload));
  });

  it('rejects a token sealed under the other coverage setting', () => {
    const payload = randomBody(makeRng(45), base62, 30);
    const covered = compileSpec({ ...CRC_SPEC, checksum: { kind: 'crc32', digits: 6, covers: 'prefixAndPayload' } });
    const plain = compileSpec(CRC_SPEC);
    expect(checkToken(sealToken(plain, payload), covered).ok).toBe(false);
    expect(checkToken(sealToken(covered, payload), plain).ok).toBe(false);
  });

  it('accepts a spec with no checksum but still gates length and alphabet', () => {
    const spec: TokenSpec = {
      id: 'shape-only',
      prefix: DEMO_PREFIX,
      alphabet: BASE62,
      bodyLength: 20,
      checksum: { kind: 'none' },
    };
    const compiled = compileSpec(spec);
    const body = randomBody(makeRng(46), base62, 20);
    const verdict = checkToken(DEMO_PREFIX + body, compiled);
    expect(verdict.ok).toBe(true);
    if (verdict.ok) {
      expect(verdict.payload).toBe(body);
      expect(verdict.checksum).toBe('');
    }
    expect(checkToken(`${DEMO_PREFIX + body}x`, compiled).ok).toBe(false);
    expect(checkToken(DEMO_PREFIX + body.slice(0, 19) + '!', compiled).ok).toBe(false);
  });
});

describe('CRC-32 backed specs', () => {
  it('round trips across a large sample', () => {
    const compiled = compileSpec(CRC_SPEC);
    const rng = makeRng(47);
    for (let i = 0; i < 200; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      expect(checkToken(sealToken(compiled, payload), compiled).ok).toBe(true);
    }
  });

  it('accepts payloads whose CRC has the high bit set', () => {
    const compiled = compileSpec(CRC_SPEC);
    const rng = makeRng(48);
    let highBitCases = 0;
    for (let i = 0; i < 300 && highBitCases < 20; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      const checksum = deriveChecksum(compiled, payload);
      const value = foldModulo(checksum, base62, 62 ** 6);
      if (value >= 2 ** 31) {
        highBitCases += 1;
        expect(checkToken(sealToken(compiled, payload), compiled).ok).toBe(true);
      }
    }
    expect(highBitCases).toBeGreaterThan(0);
  });

  it('rejects a mutated payload', () => {
    const compiled = compileSpec(CRC_SPEC);
    const rng = makeRng(49);
    for (let i = 0; i < 100; i += 1) {
      const payload = randomBody(rng, base62, compiled.payloadLength);
      const broken = DEMO_PREFIX + mutateAt(payload, 3, base62) + deriveChecksum(compiled, payload);
      expect(checkToken(broken, compiled).ok).toBe(false);
    }
  });
});

describe('matchToken', () => {
  it('returns the single spec that accepts', () => {
    const specs = compileSpecs([LONG_SPEC, CRC_SPEC]);
    const long = specs[0];
    if (long === undefined) throw new Error('unreachable');
    const token = sealToken(long, randomBody(makeRng(50), base62, long.payloadLength));
    const result = matchToken(token, specs);
    expect(result.status).toBe('accepted');
    if (result.status === 'accepted') expect(result.verdict.specId).toBe('acme-api-key');
  });

  it('returns every rejection reason when nothing matches', () => {
    const specs = compileSpecs([LONG_SPEC, CRC_SPEC]);
    const result = matchToken('not a token at all', specs);
    expect(result.status).toBe('rejected');
    if (result.status === 'rejected') {
      expect(result.verdicts).toHaveLength(2);
      expect(result.verdicts.map((v) => v.specId)).toEqual(['acme-api-key', 'acme-crc']);
    }
  });

  it('refuses to pick a winner when two specs both accept', () => {
    const a: TokenSpec = { id: 'vendor-a', alphabet: BASE62, bodyLength: 24, checksum: { kind: 'none' } };
    const b: TokenSpec = { id: 'vendor-b', alphabet: BASE62, bodyLength: 24, checksum: { kind: 'none' } };
    const result = matchToken(randomBody(makeRng(51), base62, 24), compileSpecs([a, b]));
    expect(result.status).toBe('ambiguous');
    if (result.status === 'ambiguous') {
      expect(result.specIds).toEqual(['vendor-a', 'vendor-b']);
      expect(result.message).toContain('list order');
    }
  });

  it('refuses an empty spec list rather than reporting a clean result', () => {
    expect(() => matchToken('anything', [])).toThrow(/empty list of specs/);
  });

  it('accepts raw specs as well as compiled ones', () => {
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, randomBody(makeRng(52), base62, compiled.payloadLength));
    expect(matchToken(token, [LONG_SPEC]).status).toBe('accepted');
  });
});

describe('sealToken', () => {
  it('refuses a payload of the wrong length', () => {
    expect(() => sealToken(LONG_SPEC, 'short')).toThrow(/exactly 28 characters/);
  });

  it('refuses a payload character outside the alphabet', () => {
    const payload = `!${payloadFor(LONG_SPEC, 53).slice(1)}`;
    expect(() => sealToken(LONG_SPEC, payload)).toThrow(/fail its own alphabet check/);
  });

  it('refuses a non string payload', () => {
    expect(() => sealToken(LONG_SPEC, 7 as unknown as string)).toThrow(/needs the payload as a string/);
  });

  it('produces a token of exactly the declared length', () => {
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, payloadFor(LONG_SPEC, 54));
    expect(token).toHaveLength(compiled.totalLength);
  });

  it('is stable across repeated calls', () => {
    const payload = payloadFor(LONG_SPEC, 55);
    expect(sealToken(LONG_SPEC, payload)).toBe(sealToken(LONG_SPEC, payload));
  });
});

describe('house rules the repository owner set', () => {
  it('emits no em dashes or en dashes in any message this module produces', () => {
    const messages: string[] = [];
    const compiled = compileSpec(LONG_SPEC);
    const token = sealToken(compiled, payloadFor(LONG_SPEC, 56));

    for (const candidate of [
      null,
      'nope',
      token.slice(0, -1),
      `${token.slice(0, 8)}!${token.slice(9)}`,
      mutateAt(token, token.length - 1, base62),
    ]) {
      const verdict = checkToken(candidate, compiled);
      if (!verdict.ok) messages.push(verdict.message);
    }

    const badSpecs: unknown[] = [
      null,
      { ...LONG_SPEC, id: '' },
      { ...LONG_SPEC, bodyLength: -1 },
      { ...LONG_SPEC, alphabet: 'aa' },
      { ...LONG_SPEC, checksum: { kind: 'nope' } },
      { ...LONG_SPEC, checksum: { kind: 'mod', modulus: MOD_62_6, digits: 2 } },
      { ...LONG_SPEC, checksum: { kind: 'crc32', digits: 2 } },
      { ...LONG_SPEC, checksum: { ...LONG_SPEC.checksum, placement: 'x' } },
      { ...LONG_SPEC, checksum: { ...LONG_SPEC.checksum, covers: 'x' } },
    ];
    for (const spec of badSpecs) {
      try {
        compileSpec(spec);
      } catch (error) {
        if (error instanceof Error) messages.push(error.message);
      }
    }

    expect(messages.length).toBeGreaterThan(10);
    for (const message of messages) {
      expect(message).not.toContain('—');
      expect(message).not.toContain('–');
    }
  });

  it('writes every rejection message as full sentences', () => {
    const compiled = compileSpec(LONG_SPEC);
    const verdict = checkToken('nope', compiled);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.message.split('. ').length).toBeGreaterThanOrEqual(3);
      expect(verdict.message.endsWith('.')).toBe(true);
    }
  });
});
