import { describe, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { sealToken } from '../src/index.js';

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const BASE62 = '0123456789' + UPPER + UPPER.toLowerCase();
const spec = {
  id: 'acme-api-key',
  prefix: ['acme', ''].join('_'),
  alphabet: BASE62,
  bodyLength: 34,
  checksum: { kind: 'crc32', digits: 6 },
};
const token = sealToken(spec, BASE62.slice(5, 33));

function run(args: string[], files: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  const code = runCli(args, {
    read: (path) => {
      const text = files[path];
      if (text === undefined) throw new Error('no such file');
      return text;
    },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  });
  return { code, out, err };
}

describe('runCli', () => {
  const specs = JSON.stringify([spec]);

  it('exits 0 and prints nothing when no token is found', () => {
    const result = run(['--specs', 's.json', 'a.json'], {
      's.json': specs,
      'a.json': JSON.stringify([{ role: 'user', content: 'hello' }]),
    });
    expect(result).toEqual({ code: 0, out: [], err: [] });
  });

  it('exits 1 and names file, path and spec without printing the token', () => {
    const result = run(['--specs', 's.json', 'a.json'], {
      's.json': JSON.stringify(spec),
      'a.json': JSON.stringify([{ role: 'tool', content: token }]),
    });
    expect(result.code).toBe(1);
    expect(result.out).toEqual([`a.json: [0,"content"] chars 0-${token.length}: acme-api-key`]);
    expect(result.out.join('\n')).not.toContain(token);
  });

  it('reads JSONL from standard input and emits JSON with --json', () => {
    const jsonl = `${JSON.stringify({ content: 'ok' })}\n${JSON.stringify({ content: token })}\n`;
    const result = run(['--specs', 's.json', '--json'], { 's.json': specs, '-': jsonl });
    expect(result.code).toBe(1);
    expect(JSON.parse(result.out[0]!)).toEqual([
      { file: '-', path: [2, 'content'], start: 0, end: token.length, specId: 'acme-api-key' },
    ]);
  });

  it('exits 2 on a missing --specs, an unknown option, a bad spec or a missing file', () => {
    expect(run(['a.json'], {}).code).toBe(2);
    expect(run(['--specs', 's.json', '--nope'], { 's.json': specs }).code).toBe(2);
    expect(run(['--specs', 's.json'], { 's.json': '[]', '-': '' }).code).toBe(2);
    expect(run(['--specs', 's.json'], { 's.json': '{"id":"x"}', '-': '' }).code).toBe(2);
    expect(run(['--specs', 's.json', 'gone.json'], { 's.json': specs }).code).toBe(2);
    expect(run(['--specs', 'gone.json'], {}).code).toBe(2);
  });

  it('prints usage and exits 0 for --help', () => {
    const result = run(['--help'], {});
    expect(result.code).toBe(0);
    expect(result.out[0]).toContain('usage:');
  });
});
