const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  EmailPayloadEncryptionError,
  EmailPayloadEncryptionService,
  EnvironmentEmailEncryptionKeyProvider,
} = require('../dist/modules/email/encryption/email-encryption.js');

const keyV1 = Buffer.alloc(32, 7).toString('base64');
const keyV2 = Buffer.alloc(32, 9).toString('base64');
const context = {
  messageId: '7f2b9e9a-7c16-4a6c-8d42-3b5f4f7f2d10',
  recipientEmail: 'member@example.com',
  templateKey: 'identity.email-verification',
};

function provider(activeVersion = 'v1', keys = { v1: keyV1 }) {
  return EnvironmentEmailEncryptionKeyProvider.fromEnvironment({
    EMAIL_OUTBOX_ACTIVE_KEY_VERSION: activeVersion,
    EMAIL_OUTBOX_ENCRYPTION_KEYS: JSON.stringify(keys),
  });
}

describe('EmailPayloadEncryptionService', () => {
  it('encrypts and decrypts JSON payloads without persisting plaintext', () => {
    const service = new EmailPayloadEncryptionService(provider());
    const payload = { verificationUrl: 'https://example.com/verify?token=secret-token' };
    const encrypted = service.encrypt(payload, context);

    assert.equal(encrypted.encryptionKeyVersion, 'v1');
    assert.ok(Buffer.isBuffer(encrypted.ciphertext));
    assert.equal(encrypted.ciphertext.includes(Buffer.from('secret-token')), false);
    assert.deepEqual(service.decrypt(encrypted, context), payload);
    assert.deepEqual(
      service.decrypt({ ...encrypted, ciphertext: Uint8Array.from(encrypted.ciphertext) }, context),
      payload,
    );
  });

  it('uses a fresh nonce for each encryption', () => {
    const service = new EmailPayloadEncryptionService(provider());
    const first = service.encrypt({ value: 'same' }, context);
    const second = service.encrypt({ value: 'same' }, context);

    assert.notDeepEqual(first.ciphertext, second.ciphertext);
  });

  it('rejects ciphertext tampering and context substitution', () => {
    const service = new EmailPayloadEncryptionService(provider());
    const encrypted = service.encrypt({ value: 'protected' }, context);
    const tampered = Buffer.from(encrypted.ciphertext);
    tampered[tampered.length - 1] ^= 1;

    assert.throws(
      () => service.decrypt({ ...encrypted, ciphertext: tampered }, context),
      EmailPayloadEncryptionError,
    );
    assert.throws(
      () => service.decrypt(encrypted, { ...context, recipientEmail: 'attacker@example.com' }),
      EmailPayloadEncryptionError,
    );
  });

  it('decrypts old key versions while encrypting with the active version', () => {
    const oldService = new EmailPayloadEncryptionService(provider('v1', { v1: keyV1 }));
    const oldMessage = oldService.encrypt({ value: 'rotation' }, context);
    const rotatedService = new EmailPayloadEncryptionService(
      provider('v2', { v1: keyV1, v2: keyV2 }),
    );

    const newMessage = rotatedService.encrypt({ value: 'rotation' }, context);
    assert.equal(newMessage.encryptionKeyVersion, 'v2');
    assert.deepEqual(rotatedService.decrypt(oldMessage, context), { value: 'rotation' });
  });

  it('rejects an unavailable key version', () => {
    const service = new EmailPayloadEncryptionService(provider('v2', { v2: keyV2 }));
    const oldMessage = new EmailPayloadEncryptionService(provider()).encrypt(
      { value: 'old' },
      context,
    );

    assert.throws(() => service.decrypt(oldMessage, context), EmailPayloadEncryptionError);
  });

  it('rejects non-JSON, empty, and oversized payloads', () => {
    const service = new EmailPayloadEncryptionService(provider());
    assert.throws(() => service.encrypt(undefined, context), EmailPayloadEncryptionError);
    assert.throws(
      () => service.encrypt('x'.repeat(256 * 1024), context),
      EmailPayloadEncryptionError,
    );
    assert.throws(() => service.encrypt(1n, context), EmailPayloadEncryptionError);
  });

  it('requires canonical context values', () => {
    const service = new EmailPayloadEncryptionService(provider());
    assert.throws(
      () => service.encrypt({ value: 'x' }, { ...context, recipientEmail: 'Member@Example.com' }),
      EmailPayloadEncryptionError,
    );
  });
});

describe('EnvironmentEmailEncryptionKeyProvider', () => {
  it('rejects incomplete, malformed, weak, and missing-active-key configuration', () => {
    assert.throws(
      () => EnvironmentEmailEncryptionKeyProvider.fromEnvironment({}),
      /configuration is incomplete/,
    );
    assert.throws(
      () =>
        EnvironmentEmailEncryptionKeyProvider.fromEnvironment({
          EMAIL_OUTBOX_ACTIVE_KEY_VERSION: 'v1',
          EMAIL_OUTBOX_ENCRYPTION_KEYS: '{bad-json',
        }),
      /configuration is invalid/,
    );
    assert.throws(
      () =>
        EnvironmentEmailEncryptionKeyProvider.fromEnvironment({
          EMAIL_OUTBOX_ACTIVE_KEY_VERSION: 'v1',
          EMAIL_OUTBOX_ENCRYPTION_KEYS: JSON.stringify({
            v1: Buffer.alloc(16).toString('base64'),
          }),
        }),
      /configuration is invalid/,
    );
    assert.throws(
      () =>
        EnvironmentEmailEncryptionKeyProvider.fromEnvironment({
          EMAIL_OUTBOX_ACTIVE_KEY_VERSION: 'v2',
          EMAIL_OUTBOX_ENCRYPTION_KEYS: JSON.stringify({ v1: keyV1 }),
        }),
      /Active email outbox encryption key version is unavailable/,
    );
  });

  it('does not expose key material in configuration errors', () => {
    const secret = 'not-a-valid-key';
    assert.throws(
      () =>
        EnvironmentEmailEncryptionKeyProvider.fromEnvironment({
          EMAIL_OUTBOX_ACTIVE_KEY_VERSION: 'v1',
          EMAIL_OUTBOX_ENCRYPTION_KEYS: JSON.stringify({ v1: secret }),
        }),
      (error) => {
        assert.equal(error.message.includes(secret), false);
        return true;
      },
    );
  });
});
##[group]
