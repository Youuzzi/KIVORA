const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { Argon2idPasswordHasher } = require('../dist/modules/identity/argon2id-password-hasher.js');

describe('Stage 2 Argon2id password hashing', () => {
  const hasher = new Argon2idPasswordHasher();

  it('stores a versioned Argon2id hash with the reviewed cost parameters', async () => {
    const encodedHash = await hasher.hash('a-strong-password');

    assert.match(
      encodedHash,
      /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/,
    );
    assert.equal(encodedHash.length <= 255, true);
    assert.equal(await hasher.verify('a-strong-password', encodedHash), true);
    assert.equal(await hasher.verify('a-different-password', encodedHash), false);
  });

  it('generates a fresh cryptographic salt for every password hash', async () => {
    const first = await hasher.hash('a-strong-password');
    const second = await hasher.hash('a-strong-password');

    assert.notEqual(first, second);
    assert.equal(await hasher.verify('a-strong-password', first), true);
    assert.equal(await hasher.verify('a-strong-password', second), true);
  });

  it('rejects passwords outside the configured UTF-8 byte range', async () => {
    await assert.rejects(hasher.hash('short'));
    await assert.rejects(hasher.hash('a'.repeat(129)));
    await assert.rejects(hasher.hash('é'.repeat(65)));
  });

  it('rejects malformed hashes and encoded parameters outside the verification bounds', async () => {
    assert.equal(await hasher.verify('a-strong-password', 'not-an-argon2id-hash'), false);
    assert.equal(
      await hasher.verify(
        'a-strong-password',
        '$argon2id$v=19$m=999999,t=2,p=1$c2FsdA$ZGlnZXN0',
      ),
      false,
    );
    assert.equal(
      await hasher.verify(
        'a-strong-password',
        '$argon2id$v=19$m=19456,t=99,p=1$c2FsdA$ZGlnZXN0',
      ),
      false,
    );
  });
});
