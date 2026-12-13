#!/usr/bin/env node
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scanJsonl, scanValue, type ScanFinding } from './scan.js';
import { compileSpec, type CompiledSpec } from './spec.js';

export interface CliIo {
  /** Read a file as text. The path "-" means standard input. */
  readonly read: (path: string) => string;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
}

const USAGE =
  'usage: token-checksum-gate --specs <specs.json> [--json] [file ...]\n' +
  '  Scans JSON or JSONL files (standard input when none is given) for well formed tokens.\n' +
  '  exit 0: none found   exit 1: at least one found   exit 2: usage, file or spec error';

/**
 * Run the scan. Returns the exit code instead of exiting so it can be tested.
 * Output names the file, path, offsets and spec. It never prints token text.
 */
export function runCli(args: readonly string[], io: CliIo): number {
  let specsPath: string | undefined;
  let json = false;
  const files: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--help' || arg === '-h') {
      io.out(USAGE);
      return 0;
    }
    if (arg === '--json') json = true;
    else if (arg === '--specs') specsPath = args[(i += 1)];
    else if (arg.startsWith('--')) {
      io.err(`unknown option ${arg}\n${USAGE}`);
      return 2;
    } else files.push(arg);
  }

  if (specsPath === undefined) {
    io.err(`--specs is required\n${USAGE}`);
    return 2;
  }
  if (files.length === 0) files.push('-');

  let specs: CompiledSpec[];
  try {
    const raw: unknown = JSON.parse(io.read(specsPath));
    specs = (Array.isArray(raw) ? raw : [raw]).map((spec) => compileSpec(spec));
    if (specs.length === 0) throw new Error('the specs file holds an empty array');
  } catch (error) {
    io.err(`cannot load specs from ${specsPath}: ${(error as Error).message}`);
    return 2;
  }

  const all: (ScanFinding & { file: string })[] = [];
  for (const file of files) {
    let text: string;
    try {
      text = io.read(file);
    } catch (error) {
      io.err(`cannot read ${file}: ${(error as Error).message}`);
      return 2;
    }
    let findings: ScanFinding[];
    try {
      findings = scanValue(JSON.parse(text) as unknown, specs);
    } catch {
      findings = scanJsonl(text, specs);
    }
    for (const found of findings) all.push({ file, ...found });
  }

  if (json) io.out(JSON.stringify(all));
  else {
    for (const f of all) {
      io.out(`${f.file}: ${JSON.stringify(f.path)} chars ${f.start}-${f.end}: ${f.specId}`);
    }
  }
  return all.length > 0 ? 1 : 0;
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(entry)).href;
  } catch {
    return false;
  }
}

if (isMain()) {
  process.exitCode = runCli(process.argv.slice(2), {
    read: (path) => readFileSync(path === '-' ? 0 : path, 'utf8'),
    out: (line) => console.log(line),
    err: (line) => console.error(line),
  });
}
