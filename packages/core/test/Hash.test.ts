import * as crypto from 'node:crypto';
import { describe, expect, it } from 'vite-plus/test';
import * as Hash from '../src/internal/hash.ts';

const algorithms = [
  ['md5', Hash.md5],
  ['sha1', Hash.sha1],
  ['sha256', Hash.sha256],
  ['sha384', Hash.sha384],
  ['sha512', Hash.sha512],
] as const;

describe('hash', () => {
  // Every padding boundary of the 64- and 128-byte blocks.
  it.each(algorithms)('%s agrees with node:crypto at every length', (name, hash) => {
    Array.from({ length: 300 }, (_, length) =>
      Array.from({ length }, (__, index) => String.fromCodePoint(33 + ((index * 7 + length) % 90))),
    ).forEach((chars) => {
      const input = `${chars.join('')}é😀`;
      expect(hash(input)).toBe(crypto.createHash(name).update(input, 'utf8').digest('hex'));
    });
  });
});
