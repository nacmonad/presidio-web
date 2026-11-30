/**
 * IP addresses -- direct transcription of CPython 3.12's `ipaddress.ip_interface`.
 *
 * Upstream `IpRecognizer.invalidate_result` passes each regex match to
 * `ipaddress.ip_interface` and returns `True` on `ValueError`, so malformed candidates
 * are *invalidated* rather than left at their pattern score.
 *
 * Mirrors CPython's `_split_optional_netmask`, `_BaseV4`, `_BaseV6`, `IPv4Interface`
 * and `IPv6Interface` directly:
 *  - IPv4 octets are ASCII decimal `0..255` with no leading zeros (bpo-36384);
 *  - IPv4 masks may be a prefix length (`0..32`) or a dotted-quad netmask / hostmask;
 *  - IPv6 addresses are at most 45 characters (excluding `%scope` and `/prefix`),
 *    with at most one `::` compressing at least one zero group, optional trailing
 *    IPv4 dotted quad, and optional `%scope_id` (non-empty, no second `%`);
 *  - IPv6 masks are ASCII decimal prefix lengths `0..128` only.
 */

import type { ValidationResult } from '../types.js';

const HEXTET = /^[0-9A-Fa-f]{1,4}$/;
const ASCII_DIGITS = /^[0-9]+$/;

/** `_prefix_from_prefix_string`: ASCII digits only, `0 <= n <= max`. */
function isPrefixLength(text: string, max: number): boolean {
  if (!ASCII_DIGITS.test(text)) return false;
  const value = Number(text);
  return Number.isFinite(value) && value <= max;
}

/** `_BaseV4._parse_octet`: ASCII decimal `0..255`, no leading zeros (bpo-36384). */
function parseOctet(octet: string): number | null {
  if (octet.length === 0 || octet.length > 3) return null;
  if (!ASCII_DIGITS.test(octet)) return null;
  if (octet.length > 1 && octet[0] === '0') return null;
  const value = Number(octet);
  return value <= 255 ? value : null;
}

/** `_BaseV4._ip_int_from_string`: returns unsigned 32-bit integer or `null`. */
function parseIpv4(text: string): number | null {
  if (text === '') return null;
  const octets = text.split('.');
  if (octets.length !== 4) return null;
  let ip = 0;
  for (const part of octets) {
    const octet = parseOctet(part);
    if (octet === null) return null;
    ip = ip * 256 + octet;
  }
  return ip;
}

/** `_BaseV4._prefix_from_ip_string`: contiguous `1*0*` netmask or `0+1+` hostmask. */
function isIpv4MaskAddress(text: string): boolean {
  const mask = parseIpv4(text);
  if (mask === null) return false;
  const inv = (~mask) >>> 0;
  // Netmask: inverted bits are `0*1*`, i.e. `inv & (inv + 1) === 0`.
  if ((inv & (inv + 1)) === 0) return true;
  // Hostmask: bits themselves are `0*1*`, i.e. `mask & (mask + 1) === 0`.
  return (mask & (mask + 1)) === 0;
}

/** `IPv4Interface`: `addr` or `addr/mask` (prefix length or dotted-quad net/hostmask). */
function isIpv4Interface(addr: string, mask: string | undefined): boolean {
  if (parseIpv4(addr) === null) return false;
  if (mask === undefined) return true;
  return isPrefixLength(mask, 32) || isIpv4MaskAddress(mask);
}

/** `_BaseV6._split_scope_id`: splits optional `%scope_id` (non-empty, no second `%`). */
function splitScopeId(text: string): string | null {
  const pct = text.indexOf('%');
  if (pct === -1) return text;
  const scope = text.slice(pct + 1);
  if (scope === '' || scope.includes('%')) return null;
  return text.slice(0, pct);
}

/** `_BaseV6._ip_int_from_string`: exact structural validation of an IPv6 address. */
function isIpv6Address(text: string): boolean {
  if (text === '' || text.length > 45) return false;

  const parts = text.split(':');
  if (parts.length < 3) return false;

  // Trailing IPv4 dotted quad expands into two hextets before counting parts.
  const last = parts[parts.length - 1];
  if (last.includes('.')) {
    if (parseIpv4(last) === null) return false;
    parts.pop();
    parts.push('0', '0');
  }

  // At most 8 colons (9 parts), allowing for leading or trailing `::`.
  if (parts.length > 9) return false;

  // Locate a single interior empty part marking `::`.
  let skipIndex = -1;
  for (let i = 1; i < parts.length - 1; i++) {
    if (parts[i] === '') {
      if (skipIndex !== -1) return false;
      skipIndex = i;
    }
  }

  let partsHi: number;
  let partsLo: number;
  if (skipIndex !== -1) {
    partsHi = skipIndex;
    partsLo = parts.length - skipIndex - 1;
    if (parts[0] === '') {
      partsHi--;
      if (partsHi !== 0) return false; // leading `:` only permitted as `::`
    }
    if (parts[parts.length - 1] === '') {
      partsLo--;
      if (partsLo !== 0) return false; // trailing `:` only permitted as `::`
    }
    const partsSkipped = 8 - (partsHi + partsLo);
    if (partsSkipped < 1) return false; // `::` must compress at least one group
  } else {
    if (parts.length !== 8) return false;
    partsHi = 8;
    partsLo = 0;
  }

  for (let i = 0; i < partsHi; i++) {
    if (!HEXTET.test(parts[i])) return false;
  }
  for (let i = parts.length - partsLo; i < parts.length; i++) {
    if (!HEXTET.test(parts[i])) return false;
  }
  return true;
}

/** `IPv6Interface`: `addr[%scope]` or `addr[%scope]/prefixlen`. */
function isIpv6Interface(addr: string, mask: string | undefined): boolean {
  const bare = splitScopeId(addr);
  if (bare === null || !isIpv6Address(bare)) return false;
  if (mask === undefined) return true;
  return isPrefixLength(mask, 128);
}

/** Returns `true` for anything `ipaddress.ip_interface` rejects, `null` otherwise. */
export function invalidateIp(text: string): ValidationResult {
  const slash = text.indexOf('/');
  if (slash !== -1 && text.indexOf('/', slash + 1) !== -1) return true;
  const addr = slash === -1 ? text : text.slice(0, slash);
  const mask = slash === -1 ? undefined : text.slice(slash + 1);
  return isIpv4Interface(addr, mask) || isIpv6Interface(addr, mask) ? null : true;
}
