const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { TrustedClientNetworkResolver } = require('../dist/modules/identity/trusted-client-network.resolver.js');

describe('TrustedClientNetworkResolver', () => {
  it('normalizes IPv4 clients to a /24 network', () => {
    const resolver = new TrustedClientNetworkResolver();

    assert.equal(resolver.resolveClientNetwork('203.0.113.45'), '203.0.113.0/24');
  });

  it('normalizes IPv6 clients to a /64 network', () => {
    const resolver = new TrustedClientNetworkResolver();

    assert.equal(
      resolver.resolveClientNetwork('2001:db8:abcd:1234:5678:9abc:def0:1234'),
      '2001:db8:abcd:1234::/64',
    );
  });

  it('normalizes IPv4-mapped IPv6 addresses to their IPv4 network', () => {
    const resolver = new TrustedClientNetworkResolver();

    assert.equal(
      resolver.resolveClientNetwork('::ffff:203.0.113.45'),
      '203.0.113.0/24',
    );
  });

  it('rejects missing or malformed client addresses', () => {
    const resolver = new TrustedClientNetworkResolver();

    assert.throws(() => resolver.resolveClientNetwork(''));
    assert.throws(() => resolver.resolveClientNetwork('not-an-ip'));
    assert.throws(() => resolver.resolveClientNetwork(' 203.0.113.45'));
  });

  it('parses and canonicalizes explicit trusted proxy CIDRs', () => {
    assert.deepEqual(
      TrustedClientNetworkResolver.parseTrustedProxyCidrs(
        '10.0.0.1/24, 2001:db8:abcd::1/64, 10.0.0.0/24',
      ),
      ['10.0.0.0/24', '2001:db8:abcd::/64'],
    );
  });

  it('defaults to no trusted proxies and rejects unsafe or malformed CIDRs', () => {
    assert.deepEqual(TrustedClientNetworkResolver.parseTrustedProxyCidrs(undefined), []);
    assert.deepEqual(TrustedClientNetworkResolver.parseTrustedProxyCidrs('  '), []);

    for (const value of [
      '0.0.0.0/0',
      '::/0',
      '10.0.0.1',
      'not-a-cidr',
      '10.0.0.0/24,',
    ]) {
      assert.throws(
        () => TrustedClientNetworkResolver.parseTrustedProxyCidrs(value),
        /KIVORA_TRUSTED_PROXY_CIDRS|explicit CIDR|universal or invalid/,
      );
    }
  });
});
