/** Unit tests for `invalidateIp` covering rules the corpus cannot reach.
 *
 *  `validation-diff` exercises the leading-zero, `.isdigit()`, single-`::`, zone,
 *  netmask and length-limit rules zero times: no corpus row reaches them, so breaking
 *  any one keeps the gate green. Expectations here come from running
 *  `ipaddress.ip_interface` on CPython 3.12.15.
 */

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { invalidateIp } from './ip.js';

test('leading zeros are legal in hextets but not octets', () => {
  // bpo-36384: octets are as strict as glibc's inet_pton.
  for (const s of ['01.2.3.4', '192.168.001.1', '1.2.3.04']) assert.equal(invalidateIp(s), true, s);
  assert.equal(invalidateIp('0001::'), null);
});

test('fullwidth and Arabic-Indic digits are rejected (ASCII digits only)', () => {
  for (const s of ['１.2.3.4', '١.2.3.4', '1.2.3.4/١', '2001:db8::/١']) {
    assert.equal(invalidateIp(s), true, s);
  }
});

test('only one :: may appear and bare endpoints need ::', () => {
  for (const s of ['1::2::3', '2001::25de::cade', '1:2:3:4:5:6:7:', ':1::2', ':::', ':1::', '::1:']) {
    assert.equal(invalidateIp(s), true, s);
  }
  assert.equal(invalidateIp('::'), null);
});

test(':: must compress at least one zero group', () => {
  for (const s of [
    '1:2:3:4:5:6:7::8',
    '1:2:3:4::5:6:7:8',
    '1:2:3:4:5:6:7:8::',
    '::1:2:3:4:5:6:7:8',
    '1:2:3:4:5:6::1.2.3.4',
    '1:2:3:4:5::6:1.2.3.4',
    '1:2:3:4:5:6::1.2.3.4%eth0/64',
  ]) {
    assert.equal(invalidateIp(s), true, s);
  }
  for (const s of [
    '1:2:3:4:5:6::7',
    '1:2:3:4:5:6:7::',
    '::1:2:3:4:5:6:7',
    '1:2:3:4:5::1.2.3.4',
    '::1:2:3:4:5:1.2.3.4',
    '1:2:3:4:5::1.2.3.4%eth0/64',
    '1:2:3:4:5:6:1.2.3.4',
  ]) {
    assert.equal(invalidateIp(s), null, s);
  }
});

test('an embedded dotted quad is only valid at the end of an IPv6 address', () => {
  for (const s of ['::ffff:1.2.3.04', '2001:db8::01.2.3.4', '1.2.3.4::', '1:2:1.2.3.4::']) {
    assert.equal(invalidateIp(s), true, s);
  }
  for (const s of ['::ffff:192.0.2.1', '::ffff:0:192.0.2.1%eth0/64', '::ffff:192.0.2.1%eth0/0']) {
    assert.equal(invalidateIp(s), null, s);
  }
});

test('a zone is accepted on any IPv6 address, once, with non-empty text', () => {
  assert.equal(invalidateIp('2001:db8::%eth0'), null);
  assert.equal(invalidateIp('2001:db8::%eth0/64'), null);
  assert.equal(invalidateIp('::1%x'), null);
  assert.equal(invalidateIp('fe80::1%x-1'), null);
  for (const s of ['2001:db8::%', '2001:db8::%a%', 'fe80::1%eth0/129', 'fe80::1/64%eth0']) {
    assert.equal(invalidateIp(s), true, s);
  }
});

test('prefixes and IPv4 dotted-quad netmasks/hostmasks match ipaddress', () => {
  for (const s of [
    '1.2.3.4/33',
    '2001:db8::/129',
    '1.2.3.4/+8',
    '1.2.3.4/ 8',
    '1.2.3.4/255.0.255.0',
    '2001:db8::/ffff::',
    '1.2.3.4/8/8',
  ]) {
    assert.equal(invalidateIp(s), true, s);
  }
  for (const s of [
    '10.0.0.0/8',
    '10.0.0.0/08',
    '1.2.3.4/255.255.255.0',
    '1.2.3.4/0.0.0.255',
    '1.2.3.4/0.0.0.0',
    '1.2.3.4/255.255.255.255',
  ]) {
    assert.equal(invalidateIp(s), null, s);
  }
});

test('an IPv6 address part may not exceed 45 characters', () => {
  assert.equal(invalidateIp(`${'1'.repeat(46)}::`), true);
  // 45-char address with zone and prefix is still valid (limit applies before % and /).
  assert.equal(invalidateIp('0000:0000:0000:0000:0000:0000:192.168.100.200%eth0/64'), null);
});
