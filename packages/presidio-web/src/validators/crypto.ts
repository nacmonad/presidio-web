/**
 * Bitcoin address validation.
 *
 * Needs primitives the platform will not give us synchronously: SubtleCrypto's SHA-256
 * is async, and `validate_result` is a synchronous hook called inside the match loop.
 * So SHA-256 is implemented here rather than awaited.
 *
 * This is also the one place `BigInt` is genuinely warranted -- base58 decoding really
 * does require arbitrary precision, unlike the IBAN mod-97 case where a running
 * remainder avoids it entirely.
 */

/** FIPS 180-4 SHA-256. Synchronous by necessity; see module docstring. */
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
  0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
  0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
  0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
  0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
  0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
  0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

export function sha256(data: Uint8Array): Uint8Array {
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
    0x5be0cd19,
  ]);

  const bitLength = data.length * 8;
  const padded = new Uint8Array((((data.length + 8) >> 6) + 1) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  new DataView(padded.buffer).setUint32(padded.length - 4, bitLength >>> 0, false);
  new DataView(padded.buffer).setUint32(padded.length - 8, Math.floor(bitLength / 2 ** 32), false);

  const w = new Uint32Array(64);
  const view = new DataView(padded.buffer);
  const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      hh = g; g = f; f = e;
      e = (d + temp1) >>> 0;
      d = c; c = b; b = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0; h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i], false);
  return out;
}

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Base58 decode, mirroring Presidio's leading-'1' handling. Throws on a bad char. */
function decodeBase58(address: string): Uint8Array {
  const originalLength = address.length;
  const trimmed = address.replace(/^1+/, '');

  let n = 0n;
  for (const ch of trimmed) {
    const index = B58.indexOf(ch);
    if (index === -1) throw new Error('invalid base58 character');
    n = n * 58n + BigInt(index);
  }

  const bitLength = n === 0n ? 0 : n.toString(2).length;
  const size = originalLength - trimmed.length + ((bitLength + 7) >> 3);
  const out = new Uint8Array(size);
  for (let i = size - 1; i >= 0; i--) {
    out[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  return out;
}

const BECH32_CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const BECH32M_CONST = 0x2bc830a3;

function bech32Polymod(values: number[]): number {
  const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function bech32HrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (const ch of hrp) out.push(ch.charCodeAt(0) >> 5);
  out.push(0);
  for (const ch of hrp) out.push(ch.charCodeAt(0) & 31);
  return out;
}

/** Returns 'bech32', 'bech32m' or null. */
function bech32Verify(hrp: string, data: number[]): string | null {
  const check = bech32Polymod([...bech32HrpExpand(hrp), ...data]);
  if (check === 1) return 'bech32';
  if (check === BECH32M_CONST) return 'bech32m';
  return null;
}

function validateBech32Address(address: string): boolean {
  const lower = address.toLowerCase();
  if (address !== lower && address !== address.toUpperCase()) return false;

  const pos = lower.lastIndexOf('1');
  if (pos < 1 || pos + 7 > lower.length || lower.length > 90) return false;

  const hrp = lower.slice(0, pos);
  const data: number[] = [];
  for (const ch of lower.slice(pos + 1)) {
    const index = BECH32_CHARSET.indexOf(ch);
    if (index === -1) return false;
    data.push(index);
  }

  const spec = bech32Verify(hrp, data);
  if (spec === null) return false;

  // Witness version 0 must be bech32; versions 1+ must be bech32m.
  const version = data[0];
  if (version === 0 && spec !== 'bech32') return false;
  if (version > 0 && spec !== 'bech32m') return false;
  return true;
}

/** P2PKH/P2SH via base58 + double SHA-256, or bech32/bech32m for bc1. */
export function validateCrypto(text: string): boolean {
  if (text.startsWith('1') || text.startsWith('3')) {
    try {
      const decoded = decodeBase58(text);
      if (decoded.length < 5) return false;
      const body = decoded.slice(0, -4);
      const checksum = sha256(sha256(body)).slice(0, 4);
      const actual = decoded.slice(-4);
      for (let i = 0; i < 4; i++) if (actual[i] !== checksum[i]) return false;
      return true;
    } catch {
      return false;
    }
  }
  if (text.startsWith('bc1')) return validateBech32Address(text);
  return false;
}
