const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { loadRuntimeEnvironment } = require('../dist/config/environment.js');

describe('loadRuntimeEnvironment', () => {
  it('applies safe local defaults', () => {
    assert.deepEqual(loadRuntimeEnvironment({}), {
      apiPort: 4000,
      corsOrigins: ['http://localhost:3000'],
      trustedProxyCidrs: [],
    });
  });

  it('parses a valid port and comma-separated origins', () => {
    assert.deepEqual(
      loadRuntimeEnvironment({
        API_PORT: '8080',
        CORS_ORIGINS: 'https://admin.example.com, https://preview.example.com',
      }),
      {
        apiPort: 8080,
        corsOrigins: ['https://admin.example.com', 'https://preview.example.com'],
        trustedProxyCidrs: [],
      },
    );
  });

  it('parses explicit trusted proxy CIDRs and canonicalizes their networks', () => {
    assert.deepEqual(
      loadRuntimeEnvironment({
        KIVORA_TRUSTED_PROXY_CIDRS: '10.0.0.1/24, 2001:db8:abcd::1/64',
      }).trustedProxyCidrs,
      ['10.0.0.0/24', '2001:db8:abcd::/64'],
    );
  });

  it('rejects universal, malformed, and empty trusted proxy entries', () => {
    for (const KIVORA_TRUSTED_PROXY_CIDRS of [
      '0.0.0.0/0',
      '::/0',
      '10.0.0.1',
      '10.0.0.0/24,',
    ]) {
      assert.throws(
        () => loadRuntimeEnvironment({ KIVORA_TRUSTED_PROXY_CIDRS }),
        /KIVORA_TRUSTED_PROXY_CIDRS|explicit CIDR|universal or invalid/,
      );
    }
  });

  it('rejects non-integer and out-of-range ports', () => {
    for (const API_PORT of ['0', '65536', '4.5', 'not-a-port']) {
      assert.throws(
        () => loadRuntimeEnvironment({ API_PORT }),
        /API_PORT must be an integer between 1 and 65535/,
      );
    }
  });

  it('rejects empty origin lists', () => {
    assert.throws(
      () => loadRuntimeEnvironment({ CORS_ORIGINS: ' , ' }),
      /CORS_ORIGINS must contain at least one HTTP or HTTPS origin/,
    );
  });

  it('rejects malformed, non-HTTP, and non-origin URLs', () => {
    for (const CORS_ORIGINS of [
      'not-a-url',
      'ftp://admin.example.com',
      'https://admin.example.com/path',
      'https://user:secret@example.com',
    ]) {
      assert.throws(() => loadRuntimeEnvironment({ CORS_ORIGINS }), /CORS_ORIGINS/);
    }
  });
});
