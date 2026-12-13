export { TokenSpecError, describeType } from './errors.js';

export {
  compileAlphabet,
  describeChar,
  isFoldable,
  positionOf,
  type CompiledAlphabet,
} from './alphabet.js';

export {
  capacity,
  crc32,
  crc32OfString,
  encodeValue,
  foldModulo,
  foldModuloBigInt,
  foldToBigInt,
} from './fold.js';

export {
  compileSpec,
  compileSpecs,
  isCompiledSpec,
  resolveSpec,
  type ChecksumCoverage,
  type ChecksumPlacement,
  type ChecksumRule,
  type CompiledChecksum,
  type CompiledSpec,
  type TokenSpec,
} from './spec.js';

export {
  checkToken,
  deriveChecksum,
  matchToken,
  sealToken,
  type AcceptedVerdict,
  type MatchResult,
  type RejectReason,
  type RejectedVerdict,
  type Verdict,
} from './gate.js';

export { scanJsonl, scanValue, type ScanFinding } from './scan.js';
