# token-checksum-gate

Decide locally whether a candidate string is even shaped like a token of a given format, by checking it against its own declared structure: prefix, length, alphabet, and embedded checksum. Nothing here opens a socket. A string that fails the gate never needs to be sent anywhere to find out it was never a secret.

This is defensive tooling. Accepting a candidate means it is well formed under a spec you wrote, not that it was ever issued, is still live, or grants anything.

```ts
import { compileSpec, checkToken, sealToken } from 'token-checksum-gate';

const spec = compileSpec({
  id: 'acme-api-key',
  prefix: 'acme_',
  alphabet: '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz',
  bodyLength: 34,                                        // payload plus checksum
  checksum: { kind: 'mod', modulus: 56800235581, digits: 6 },
});

const verdict = checkToken(candidate, spec);

if (verdict.ok) {
  // shaped like a token of this format, and its checksum agrees with its payload
} else {
  console.log(verdict.reason);   // 'checksum-mismatch'
  console.log(verdict.message);  // a full sentence explaining what to do about it
}
```

`compileSpec` once and reuse it. Compiling per candidate rebuilds the alphabet table on every string in the scan, and, worse, turns a configuration error into something that surfaces per finding instead of at startup.

## The fold is the whole problem

Verifying an embedded checksum means folding the token body into an integer in the token's own alphabet. The obvious loop is four lines:

```ts
let acc = 0;
for (const ch of body) acc = acc * 62 + index(ch);
```

A JavaScript number is a double, exact on integers only through 2^53, which is 9007199254740992. Base 62 crosses that between the eighth and ninth character: 62^8 is 218340105584896 and 62^9 is about 1.35e16. So the loop is exact for eight characters, starts losing values at nine, and is essentially always wrong from twelve on. Measured over 400 random bodies per length:

| body length | folds that disagree with the exact value |
| ----------- | --------------------------------------- |
| 8           | 0 / 400                                 |
| 9           | 75 / 400                                |
| 10          | 384 / 400                               |
| 12 and up   | 400 / 400                               |

What makes this dangerous is not the wrongness, it is the shape of the wrongness. The rounding is deterministic, so the broken function is a perfectly stable pure function of its input. A golden test built from an eight character synthetic fixture passes forever, because eight characters never leave the exact range. Real tokens have bodies of twenty to forty characters. In production the computed checksum disagrees with the embedded one for essentially every genuine token, the gate rejects all of them, and the scan reports zero findings.

Zero findings reads as clean. It does not read as broken. That is how this survives a code review, a test suite, and several months.

Both fixes are here, and the choice between them is made by measurement rather than by assumption:

- **`foldToBigInt`** accumulates in `BigInt`, which is exact at any length. This is what decodes a checksum field back into a number.
- **`foldModulo`** keeps a running modulus in ordinary numbers, which is much faster because the accumulator never grows.

The running modulus has its own overflow condition, and it is the sort that gets waved away in a comment. The largest intermediate the loop ever holds is `base * (modulus - 1) + (base - 1)`. For a six character base 62 checksum that is about 3.5e12 and entirely safe. For an eight character one, where the modulus runs to 2.18e14, it is about 1.35e16 and not safe at all. So `foldModulo` computes that bound and switches to `BigInt` when it fails, instead of documenting a limit nobody will read. Over 100 random 34 character bodies with a modulus of 2^50, the unguarded running modulus disagrees with the exact answer 100 times out of 100.

## The index lookup breaks the same way, quietly

The second half of the fold is turning a character into its digit value. The tempting version is arithmetic on the character code:

```ts
if (c <= '9') return c.charCodeAt(0) - 48;
if (c <= 'Z') return c.charCodeAt(0) - 55;
return c.charCodeAt(0) - 61;
```

That is a hard coded claim that the alphabet is digits, then uppercase, then lowercase, contiguous, in ASCII order. It is correct for exactly one alphabet, and that alphabet is the one everybody writes their tests against.

- Bitcoin style base58 deletes `0`, `O`, `I` and `l` from the middle, so every character after each deletion is off by a growing amount. Over 100 random base58 bodies, the arithmetic fold and the correct fold disagree 100 times out of 100.
- Crockford base32 runs digits then letters with `I`, `L`, `O` and `U` removed.
- URL safe base64 ends with `-` and `_`, whose codes sit nowhere near positions 62 and 63.
- A vendor is free to publish a scrambled alphabet, and nothing in the character codes reveals that.

Arithmetic returns a number for every character, so nothing throws and the fold stays deterministic. `compileAlphabet` builds an explicit two way table from the declared string and that table is the only source of a position anywhere in this module.

## A modulus that is a power of the alphabet size is not a checksum

This one surfaced while writing the tests, and it is refused at compile time rather than documented.

A six character base 62 checksum field holds 62^6 values, so 62^6 is the natural looking modulus to reach for. It is also useless. In base 62, reducing modulo 62^6 keeps exactly the last six digits, so the checksum comes out as a verbatim copy of the last six characters of the payload and detects no change anywhere before them. The gate looks like it is verifying something and is not.

Powers are not the only offenders. Any modulus whose prime factors all divide the alphabet size eventually divides some power of it, so `4`, `8`, `31` and `1984` are all degenerate in base 62. `compileSpec` strips the greatest common divisor with the radix until it stops shrinking, which removes precisely the shared prime factors, and refuses the spec if nothing is left. Full factorisation would be far too slow for a modulus near 2^53 and is not needed.

The fix a caller wants is a modulus carrying a prime the radix does not have, usually the largest prime below the field capacity, or `kind: 'crc32'`, which mixes the whole payload by construction.

## CRC-32 and the sign bit

Every bitwise operator in JavaScript coerces to a signed 32 bit integer, so the final `crc ^ 0xffffffff` of a CRC-32 comes out negative whenever the true value has its high bit set. That is half of all inputs. The `>>> 0` at the end of `crc32` is not cosmetic.

Without it the gate rejects almost exactly half of all genuine tokens, which is meaningfully harder to diagnose than rejecting all of them, because the sample that does pass looks arbitrary rather than empty.

## What it refuses to guess about

Spec problems throw `TokenSpecError`. Candidate problems return a verdict. The split is deliberate: a spec is authored by whoever runs the scan, so a broken spec is a configuration bug that should stop everything at startup, while a broken candidate is the ordinary case the gate exists to report.

`compileSpec` refuses, among others:

- an alphabet with a duplicated character, because a character's position is its digit value and a duplicate makes two folds equally defensible
- an alphabet containing a character outside the Basic Multilingual Plane, because candidates are indexed per UTF-16 code unit and an astral character would occupy two positions that match no character anyone typed
- an unrecognised `checksum.kind`, because falling back to `none` on a typo turns a verified gate into a length check with nothing in the output saying so
- a checksum field too narrow for its modulus, or a CRC-32 truncated to fit, because wrapping maps different payloads onto the same characters
- a checksum wide enough to leave no payload, since a checksum over an empty payload is a constant
- a `checksum.alphabet` that is not a subset of the body alphabet, which would make every token the spec describes fail the spec's own alphabet check
- `covers: 'prefixAndPayload'` on a `mod` checksum whose prefix contains a character with no alphabet position, for example the underscore in an `acme_` style prefix

`matchToken` runs several specs at once and refuses to break a tie. Two specs accepting the same string returns `status: 'ambiguous'` with both ids, rather than the first match. Overlapping specs are common, since a prefixless base62 format of a given length is a superset of every other format of that shape, and returning list order as though it were evidence attributes the finding to the wrong vendor. Attribution is normally the reason the finding is being made.

## Scanning what an agent setup already holds

`scanValue` walks any JSON shaped value and reports every substring that passes a spec. It takes provider message arrays as they are: Anthropic `tool_use` input and `tool_result` content, OpenAI `tool_calls` whose `function.arguments` is a JSON string, a whole request body. No block type is hard coded, every string at every depth is searched.

```ts
import { scanValue, scanJsonl } from 'token-checksum-gate';

const findings = scanValue(messages, [spec]);
// [{ path: [1, 'content', 1, 'input', 'env', 'API_KEY'], start: 0, end: 39, specId: 'acme-api-key' }]

scanJsonl(exportText, [spec]);   // same, path starts with the 1 based line number
```

A finding carries the path and offsets, never the token text, so it can be logged. A candidate must end at the end of the string or at a character outside the spec's alphabet. A spec with no prefix needs the same boundary on the left. Object keys are not searched.

The same scan runs from the command line, for CI:

```bash
npx token-checksum-gate --specs specs.json transcript.jsonl request.json
cat export.jsonl | npx token-checksum-gate --specs specs.json --json
```

`specs.json` holds one spec object or an array of them. Exit code 0 means no well formed token was found, 1 means at least one was, 2 means a usage, file or spec error. A file that parses as one JSON document is scanned as a value, anything else line by line as JSONL.

## Known limitations

**Accepting is a statement about shape, not about validity.** A string that passes carries a checksum consistent with its own payload. Anyone who knows the format can produce one, and this module will happily do it for you through `sealToken`. Whether a token was ever issued or is still live is a question only the issuer can answer, and answering it is the network contact this module exists to avoid.

**Rejecting is not proof a string is harmless.** A gate rejects tokens for formats it has no spec for, tokens that were truncated in transit, and anything whose vendor changed the format without telling you. Use this to cut obvious noise ahead of an expensive check, not as the last word on whether a leak happened.

**Rejection messages quote the expected and actual checksum characters.** They never quote the payload, and there is a test asserting that. The checksum is derivable from the spec by anyone who has the spec, so this leaks nothing that was not already public, but it does mean a scanner's logs contain the checksum of the string that failed. An alphabet violation message also quotes the single offending character, which by construction is not part of the token's alphabet.

**Candidates are indexed by UTF-16 code unit, not by code point.** This is what lets alphabet membership be a map lookup. A candidate containing an emoji is reported as an alphabet violation naming a surrogate half, which is accurate but reads oddly if you were not expecting it. No published token format uses astral characters.

**A `mod` checksum detects far less than a CRC-32.** With a modulus of *m*, a random corruption slips through with probability about 1/*m*. At 62^6 that is roughly one in 5.7e10, which is fine, but a `mod` checksum over a two character field is a real gate in name only. Nothing stops you from configuring one.

**`sealToken` produces structurally valid strings, not credentials.** It exists so fixtures can be assembled at runtime instead of pasted into a repository as literals that look exactly like leaked keys to every scanner that reads it afterwards. Nothing it returns has been issued by anyone.

**Almost no parsing.** `checkToken` checks a candidate you already have. `scanValue` only does a bounded substring search inside strings. Handling the many ways a token gets wrapped, split or escaped in source is still somebody else's job.

## Test

```bash
npm install
npm test   # 136 tests
```

The suite keeps the wrong implementations in `test/support.ts` and attacks the right ones with them: the float fold, the unguarded running modulus, and the ASCII arithmetic position lookup. Several tests assert that a token minted by a naive implementation is rejected, and that the eight character fixture passes under both, which is the point.

No fixture in this repository is written as a credential shaped literal. Alphabets and prefixes are assembled at runtime and bodies come from a seeded generator.

## License

MIT
