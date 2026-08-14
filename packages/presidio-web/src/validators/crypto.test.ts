/** SHA-256 is hand-written (SubtleCrypto is async; validate_result is not), so pin it
 *  against FIPS 180-4 vectors rather than trusting the Bitcoin cases alone. */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { sha256, validateCrypto } from './crypto.js';

const hex = (b: Uint8Array): string =>
  [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

test('sha256 matches FIPS 180-4 vectors', () => {
  assert.equal(hex(sha256(bytes(''))),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hex(sha256(bytes('abc'))),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(hex(sha256(bytes(
    'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
});

test('sha256 handles multi-block input (crosses the 64-byte boundary)', () => {
  assert.equal(hex(sha256(bytes('a'.repeat(1000000).slice(0, 200)))),
    hex(sha256(bytes('a'.repeat(200)))));
  assert.equal(hex(sha256(new Uint8Array(64))),
    'f5a5fd42d16a20302798ef6ed309979b43003d2320d9f0e8ea9831a92759fb4b');
});

test('bitcoin addresses validate per corpus', () => {
  assert.equal(validateCrypto('16Yeky6GMjeNkAiNcBY7ZhrLoMSgg1BoyZ'), true);
  assert.equal(validateCrypto('16Yeky6GMjeNkAiNcBY7ZhrLoMSgg1BoyZ2'), false);
  assert.equal(validateCrypto('3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'), true);
  assert.equal(validateCrypto('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'), true);
});
