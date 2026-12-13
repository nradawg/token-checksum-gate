import { describe, expect, it } from 'vitest';
import { TokenSpecError, compileSpec, scanJsonl, scanValue, sealToken } from '../src/index.js';

const DIGITS = '0123456789';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const BASE62 = DIGITS + UPPER + UPPER.toLowerCase();

const prefixed = compileSpec({
  id: 'acme-api-key',
  prefix: ['acme', ''].join('_'),
  alphabet: BASE62,
  bodyLength: 34,
  checksum: { kind: 'mod', modulus: 56800235581, digits: 6 },
});
const bare = compileSpec({
  id: 'bare-key',
  alphabet: BASE62,
  bodyLength: 20,
  checksum: { kind: 'crc32', digits: 6 },
});

function payload(seed: number, length: number): string {
  let state = seed;
  let out = '';
  for (let i = 0; i < length; i += 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    out += BASE62.charAt(state % 62);
  }
  return out;
}

const tokenA = sealToken(prefixed, payload(1, 28));
const tokenB = sealToken(prefixed, payload(2, 28));
const bareToken = sealToken(bare, payload(3, 14));

function corrupt(token: string): string {
  const last = token.charAt(token.length - 1);
  return token.slice(0, -1) + (last === '0' ? '1' : '0');
}

describe('scanValue', () => {
  it('finds tokens in Anthropic tool_use input and tool_result content', () => {
    const messages = [
      { role: 'user', content: 'deploy it' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Calling the deploy tool.' },
          { type: 'tool_use', id: 'toolu_1', name: 'deploy', input: { env: { API_KEY: tokenA } } },
        ],
      },
      {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_1',
            content: [{ type: 'text', text: `export KEY="${tokenB}" # done` }],
          },
        ],
      },
    ];
    const findings = scanValue(messages, [prefixed]);
    expect(findings).toEqual([
      {
        path: [1, 'content', 1, 'input', 'env', 'API_KEY'],
        start: 0,
        end: tokenA.length,
        specId: 'acme-api-key',
      },
      {
        path: [2, 'content', 0, 'content', 0, 'text'],
        start: 12,
        end: 12 + tokenB.length,
        specId: 'acme-api-key',
      },
    ]);
  });

  it('finds a token inside OpenAI tool_calls arguments, which are a JSON string', () => {
    const args = JSON.stringify({ headers: { authorization: `Bearer ${tokenA}` } });
    const messages = [
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'http', arguments: args } }],
      },
      { role: 'tool', tool_call_id: 'call_1', content: 'ok' },
    ];
    const findings = scanValue(messages, [prefixed]);
    expect(findings).toHaveLength(1);
    const found = findings[0]!;
    expect(found.path).toEqual([0, 'tool_calls', 0, 'function', 'arguments']);
    expect(args.slice(found.start, found.end)).toBe(tokenA);
  });

  it('reports nothing for a checksum that does not agree with its payload', () => {
    expect(scanValue({ text: `key ${corrupt(tokenA)} here` }, [prefixed])).toEqual([]);
  });

  it('requires a right boundary, so a longer run is not a token', () => {
    expect(scanValue(`${tokenA}x`, [prefixed])).toEqual([]);
    expect(scanValue(`${tokenA}.`, [prefixed])).toHaveLength(1);
  });

  it('requires both boundaries for a spec with no prefix', () => {
    expect(scanValue(`id=${bareToken};`, [bare])).toEqual([
      { path: [], start: 3, end: 3 + bareToken.length, specId: 'bare-key' },
    ]);
    expect(scanValue(`x${bareToken}`, [bare])).toEqual([]);
    expect(scanValue(`${bareToken}x`, [bare])).toEqual([]);
  });

  it('finds two tokens in one string and runs several specs', () => {
    const findings = scanValue(`${tokenA} ${bareToken} ${tokenB}`, [prefixed, bare]);
    expect(findings.map((f) => f.specId).sort()).toEqual(['acme-api-key', 'acme-api-key', 'bare-key']);
  });

  it('never puts token text in a finding', () => {
    const dumped = JSON.stringify(scanValue({ a: tokenA, b: [bareToken] }, [prefixed, bare]));
    expect(dumped).not.toContain(tokenA);
    expect(dumped).not.toContain(bareToken);
    expect(dumped).not.toContain(payload(1, 28));
  });

  it('ignores non string leaves and survives a cycle', () => {
    const node: Record<string, unknown> = { n: 1, b: true, z: null, key: tokenA };
    node.self = node;
    expect(scanValue(node, [prefixed])).toHaveLength(1);
  });

  it('refuses an empty spec list', () => {
    expect(() => scanValue('x', [])).toThrow(TokenSpecError);
    expect(() => scanJsonl('x', [])).toThrow(TokenSpecError);
  });
});

describe('scanJsonl', () => {
  it('prefixes each path with the 1 based line number and scans broken lines as text', () => {
    const text = [
      JSON.stringify({ role: 'user', content: 'hello' }),
      '',
      JSON.stringify({ role: 'tool', content: tokenA }),
      `{"role":"tool","content":"${tokenB}`,
    ].join('\n');
    expect(scanJsonl(text, [prefixed])).toEqual([
      { path: [3, 'content'], start: 0, end: tokenA.length, specId: 'acme-api-key' },
      { path: [4], start: 26, end: 26 + tokenB.length, specId: 'acme-api-key' },
    ]);
  });
});
