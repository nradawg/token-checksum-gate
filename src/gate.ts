import { describeChar } from './alphabet.js';
import { TokenSpecError, describeType } from './errors.js';
import { crc32OfString, encodeValue, foldModulo } from './fold.js';
import { resolveSpec, type CompiledSpec, type TokenSpec } from './spec.js';

export type RejectReason =
  | 'not-a-string'
  | 'prefix-mismatch'
  | 'length-mismatch'
  | 'alphabet-violation'
  | 'checksum-mismatch';

export interface AcceptedVerdict {
  readonly ok: true;
  readonly specId: string;
  readonly prefix: string;
  readonly payload: string;
  readonly checksum: string;
}

export interface RejectedVerdict {
  readonly ok: false;
  readonly specId: string;
  readonly reason: RejectReason;
  /** Full sentences: what failed, why that matters, what to do about it. */
  readonly message: string;
  /** Index into the candidate where the problem sits, or null when it is not localised. */
  readonly at: number | null;
}

export type Verdict = AcceptedVerdict | RejectedVerdict;

export type MatchResult =
  | { readonly status: 'accepted'; readonly verdict: AcceptedVerdict }
  | { readonly status: 'rejected'; readonly verdicts: readonly RejectedVerdict[] }
  | {
      readonly status: 'ambiguous';
      readonly specIds: readonly string[];
      readonly message: string;
    };

/**
 * Check one candidate against one spec.
 *
 * Accepting means only that the string is shaped like a token of this format
 * and carries a checksum consistent with its own payload. It is not a claim
 * that the token was ever issued, is still valid, or grants anything. That
 * question can only be answered by the issuer, and answering it is exactly the
 * network contact this module exists to avoid.
 */
export function checkToken(candidate: unknown, spec: TokenSpec | CompiledSpec): Verdict {
  const compiled = resolveSpec(spec);

  if (typeof candidate !== 'string') {
    return {
      ok: false,
      specId: compiled.id,
      reason: 'not-a-string',
      at: null,
      message: `The candidate is ${describeType(candidate)} rather than a string, so there is nothing to measure against spec ${JSON.stringify(compiled.id)}. Values arriving from parsed JSON or a scanner's match objects are not type checked by the language, so this case is reported rather than coerced: coercing would turn an object into "[object Object]" and produce a confident verdict about a string nobody ever wrote. Pass the matched text itself.`,
    };
  }

  // The prefix is checked before the length so that an unrelated string gets an
  // answer about what it actually is rather than a complaint about being three
  // characters short of a format it was never in.
  if (compiled.prefix.length > 0 && !candidate.startsWith(compiled.prefix)) {
    return {
      ok: false,
      specId: compiled.id,
      reason: 'prefix-mismatch',
      at: 0,
      message: `Spec ${JSON.stringify(compiled.id)} requires every candidate to begin with the literal prefix ${JSON.stringify(compiled.prefix)}, and this candidate begins with ${JSON.stringify(candidate.slice(0, compiled.prefix.length))}. The prefix is what tells the two apart before any arithmetic happens, so a mismatch means this string belongs to a different format or to none. Check it against your other specs rather than relaxing this one.`,
    };
  }

  if (candidate.length !== compiled.totalLength) {
    return {
      ok: false,
      specId: compiled.id,
      reason: 'length-mismatch',
      at: null,
      message: `Spec ${JSON.stringify(compiled.id)} describes tokens of exactly ${compiled.totalLength} characters, being a ${compiled.prefix.length} character prefix plus a ${compiled.bodyLength} character body, and this candidate is ${candidate.length} characters long. The body is split into payload and checksum at a fixed offset, so a body of the wrong length has no defined split and no checksum can be verified at all. If the issuer changed the format, update bodyLength; otherwise treat this string as not being a token of this kind.`,
    };
  }

  const body = candidate.slice(compiled.prefix.length);

  for (let i = 0; i < body.length; i += 1) {
    const ch = body.charAt(i);
    if (!compiled.alphabet.positions.has(ch)) {
      return {
        ok: false,
        specId: compiled.id,
        reason: 'alphabet-violation',
        at: compiled.prefix.length + i,
        message: `Spec ${JSON.stringify(compiled.id)} declares a ${compiled.alphabet.base} character alphabet, and the body character at index ${i} of the body (index ${compiled.prefix.length + i} of the whole candidate) is ${describeChar(ch)}, which is not in it. Folding needs a digit value for every character, and a character with no declared position has none, so continuing would mean inventing a value and reporting a checksum verdict about a token this spec does not describe. Either the alphabet on the spec is incomplete or this string is not a token of this kind.`,
      };
    }
  }

  const { payload, checksum } = splitBody(compiled, body);

  if (compiled.checksum.kind === 'none') {
    return { ok: true, specId: compiled.id, prefix: compiled.prefix, payload, checksum };
  }

  const expected = deriveChecksum(compiled, payload);

  if (expected !== checksum) {
    const where =
      compiled.checksum.placement === 'suffix'
        ? `the last ${compiled.checksum.digits} character(s) of the body`
        : `the first ${compiled.checksum.digits} character(s) of the body`;
    const at =
      compiled.checksum.placement === 'suffix'
        ? compiled.totalLength - compiled.checksum.digits
        : compiled.prefix.length;
    return {
      ok: false,
      specId: compiled.id,
      reason: 'checksum-mismatch',
      at,
      message: `Spec ${JSON.stringify(compiled.id)} computes ${JSON.stringify(expected)} from this payload, and ${where} read ${JSON.stringify(checksum)}. The checksum is derived from the payload, so a disagreement means either the payload was altered after the token was issued, or the string only resembles this format by coincidence, which is the common case for random looking identifiers of the right length. Treat this candidate as not being a valid token of this kind, and do not send it anywhere to find out.`,
    };
  }

  return { ok: true, specId: compiled.id, prefix: compiled.prefix, payload, checksum };
}

/**
 * Check a candidate against several specs at once.
 *
 * WHY two acceptances are reported as ambiguous instead of resolved by order:
 * a scanner that returns the first match is claiming a fact it does not have.
 * Overlapping specs are common in practice, since a prefixless base62 format of
 * a given length is a superset of every other format of that shape, and quietly
 * picking the first one attributes a finding to the wrong vendor. Attribution
 * is usually the whole point of the finding, so this returns the tie and lets
 * the caller decide.
 */
export function matchToken(
  candidate: unknown,
  specs: readonly (TokenSpec | CompiledSpec)[],
): MatchResult {
  if (specs.length === 0) {
    throw new TokenSpecError(
      'matchToken was called with an empty list of specs. Every possible answer would be "no format matched", which is indistinguishable from a scan whose configuration failed to load, so this is refused rather than reported as a clean result. Pass at least one spec.',
      { field: 'specs' },
    );
  }

  const accepted: AcceptedVerdict[] = [];
  const rejected: RejectedVerdict[] = [];

  for (const spec of specs) {
    const verdict = checkToken(candidate, spec);
    if (verdict.ok) accepted.push(verdict);
    else rejected.push(verdict);
  }

  const first = accepted[0];
  if (first === undefined) return { status: 'rejected', verdicts: rejected };

  if (accepted.length > 1) {
    const ids = accepted.map((v) => v.specId);
    return {
      status: 'ambiguous',
      specIds: ids,
      message: `This candidate satisfies the length, alphabet and checksum rules of ${accepted.length} specs at once: ${ids.map((id) => JSON.stringify(id)).join(', ')}. Reporting the first one would attribute the finding to a vendor picked by list order rather than by evidence, and attribution is normally the reason the finding is being made. Narrow the overlapping specs, usually by giving them distinct prefixes, or decide between them with context this module cannot see, such as where the string was found.`,
    };
  }

  return { status: 'accepted', verdict: first };
}

/**
 * Assemble a structurally valid token from a payload by computing and inserting
 * the checksum the spec calls for.
 *
 * This exists so that test material and fixtures can be built at runtime from a
 * payload the caller chose, instead of being pasted into a file as a literal
 * that looks exactly like a leaked credential to every scanner that reads the
 * repository afterwards. What it produces is a string with the right shape, not
 * a credential: nothing here has ever been issued by anyone and nothing here
 * grants access to anything.
 */
export function sealToken(spec: TokenSpec | CompiledSpec, payload: string): string {
  const compiled = resolveSpec(spec);

  if (typeof payload !== 'string') {
    throw new TokenSpecError(
      `sealToken needs the payload as a string, and it received ${describeType(payload)}. The payload is folded character by character, so there is no defined fold for any other type.`,
      { specId: compiled.id, field: 'payload' },
    );
  }

  if (payload.length !== compiled.payloadLength) {
    throw new TokenSpecError(
      `Spec ${JSON.stringify(compiled.id)} expects a payload of exactly ${compiled.payloadLength} characters, being a body of ${compiled.bodyLength} less ${compiled.checksum.digits} checksum character(s), and this payload is ${payload.length}. Padding or truncating it here would produce a token that this same spec then rejects on length, so the mismatch is reported instead.`,
      { specId: compiled.id, field: 'payload' },
    );
  }

  for (let i = 0; i < payload.length; i += 1) {
    const ch = payload.charAt(i);
    if (!compiled.alphabet.positions.has(ch)) {
      throw new TokenSpecError(
        `The payload character ${describeChar(ch)} at index ${i} is not in the alphabet of spec ${JSON.stringify(compiled.id)}. A token built from it would fail its own alphabet check, so it is refused here rather than handed back as something valid.`,
        { specId: compiled.id, field: 'payload' },
      );
    }
  }

  if (compiled.checksum.kind === 'none') return compiled.prefix + payload;

  const checksum = deriveChecksum(compiled, payload);
  return compiled.checksum.placement === 'suffix'
    ? compiled.prefix + payload + checksum
    : compiled.prefix + checksum + payload;
}

/**
 * Compute the checksum characters a payload should carry under this spec.
 *
 * The payload is assumed to have been alphabet checked already, which is true
 * on both call paths: `checkToken` scans the whole body first, and `sealToken`
 * scans the payload before calling in.
 */
export function deriveChecksum(spec: TokenSpec | CompiledSpec, payload: string): string {
  const compiled = resolveSpec(spec);
  const rule = compiled.checksum;
  if (rule.kind === 'none') return '';

  const covered = rule.covers === 'prefixAndPayload' ? compiled.prefix + payload : payload;

  if (rule.kind === 'mod') {
    const residue = foldModulo(covered, compiled.alphabet, rule.modulus);
    return encodeValue(residue, rule.alphabet, rule.digits);
  }

  return encodeValue(crc32OfString(covered), rule.alphabet, rule.digits);
}

function splitBody(spec: CompiledSpec, body: string): { payload: string; checksum: string } {
  const digits = spec.checksum.digits;
  if (digits === 0) return { payload: body, checksum: '' };
  if (spec.checksum.kind !== 'none' && spec.checksum.placement === 'prefix') {
    return { payload: body.slice(digits), checksum: body.slice(0, digits) };
  }
  return { payload: body.slice(0, body.length - digits), checksum: body.slice(body.length - digits) };
}
