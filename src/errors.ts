/**
 * Raised when a spec cannot be compiled, or when a caller asks this module to
 * mint a token that its own spec would reject.
 *
 * WHY this is a throw and not a verdict: a spec is authored by the operator of
 * the scan, so a broken spec is a bug in the configuration and every candidate
 * checked against it afterwards would produce a meaningless answer. A broken
 * candidate, by contrast, is the ordinary daily case and is exactly what the
 * gate exists to report, so candidates never throw. Keeping the two on
 * different channels is what stops a misconfigured scan from looking like a
 * clean one.
 */
export class TokenSpecError extends Error {
  /** Spec id when the spec got far enough through compilation to have one. */
  readonly specId: string | null;

  /** Dotted path of the offending field, for example `checksum.digits`. */
  readonly field: string;

  constructor(message: string, where: { specId?: string | null; field: string }) {
    super(message);
    this.name = 'TokenSpecError';
    this.specId = where.specId ?? null;
    this.field = where.field;
  }
}

/**
 * Human readable type description for error messages. `typeof null` is
 * `"object"`, which reads as a bizarre claim in an error message, so null and
 * arrays are named directly.
 */
export function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  const t = typeof value;
  if (t === 'undefined') return 'undefined';
  if (t === 'object') return 'an object';
  if (t === 'string') return `a string (${JSON.stringify(value)})`;
  return `a ${t} (${String(value)})`;
}
