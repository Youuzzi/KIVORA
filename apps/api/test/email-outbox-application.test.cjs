const assert = require('node:assert/strict');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  EmailPayloadEncryptionService,
  EnvironmentEmailEncryptionKeyProvider,
} = require('../dist/modules/email/encryption/email-encryption.js');
const {
  EmailOutboxService,
  InvalidEmailOutboxRequestError,
} = require('../dist/modules/email/email-outbox.service.js');

const databaseUrl = process.env.DATABASE_URL;
const encryptionKey = Buffer.alloc(32, 17).toString('base64');

describe('Stage 2 transactional email outbox application service', { skip: !databaseUrl }, () => {
  const prisma = new PrismaClient();
  const encryption = new EmailPayloadEncryptionService(
    EnvironmentEmailEncryptionKeyProvider.fromEnvironment({
      EMAIL_OUTBOX_ACTIVE_KEY_VERSION: 'test-v1',
      EMAIL_OUTBOX_ENCRYPTION_KEYS: JSON.stringify({ 'test-v1': encryptionKey }),
    }),
  );
  const service = new EmailOutboxService(encryption);
  const createdIds = [];

  before(async () => prisma.$connect());
  after(async () => {
    await prisma.emailOutboxMessage.deleteMany({
      where: { id: { in: createdIds } },
    });
    await prisma.$disconnect();
  });

  const validInput = (overrides = {}) => ({
    recipientEmail: '  Member@Example.Test ',
    templateKey: 'identity.email-verification',
    payload: {
      verificationUrl: 'https://example.test/verify?token=one-time-secret',
      displayName: 'Member',
    },
    ...overrides,
  });

  it(
    'encrypts and persists a canonical, versioned outbox message in the caller transaction',
    async () => {
      const result = await prisma.$transaction((transaction) =>
        service.enqueueInTransaction(transaction, validInput()),
      );
      createdIds.push(result.messageId);
  
      const message = await prisma.emailOutboxMessage.findUniqueOrThrow({
        where: { id: result.messageId },
      });
      assert.equal(message.recipientEmail, 'member@example.test');
      assert.equal(message.templateKey, 'identity.email-verification');
      assert.equal(message.encryptionKeyVersion, 'test-v1');
      assert.equal(message.status, 'PENDING');
      assert.equal(message.attemptCount, 0);
      assert.ok(message.payloadCiphertext instanceof Uint8Array);
      assert.equal(
        Buffer.from(message.payloadCiphertext).includes(Buffer.from('one-time-secret')),
        false,
      );
  
      assert.deepEqual(
        encryption.decrypt(
          {
            ciphertext: message.payloadCiphertext,
            encryptionKeyVersion: message.encryptionKeyVersion,
          },
          {
            messageId: message.id,
            recipientEmail: message.recipientEmail,
            templateKey: message.templateKey,
          },
        ),
        validInput().payload,
      );
    },
  );

  it('rolls back the outbox insert when the caller transaction rolls back', async () => {
    let messageId;
    await assert.rejects(
      prisma.$transaction(async (transaction) => {
        const result = await service.enqueueInTransaction(transaction, validInput());
        messageId = result.messageId;
        throw new Error('force transaction rollback');
      }),
      /force transaction rollback/,
    );

    assert.ok(messageId);
    assert.equal(
      await prisma.emailOutboxMessage.findUnique({ where: { id: messageId } }),
      null,
    );
  });

  it('rejects unknown templates and invalid recipients before persistence', async () => {
    await assert.rejects(
      prisma.$transaction((transaction) =>
        service.enqueueInTransaction(
          transaction,
          validInput({ templateKey: 'identity.arbitrary-template' }),
        ),
      ),
      InvalidEmailOutboxRequestError,
    );
    await assert.rejects(
      prisma.$transaction((transaction) =>
        service.enqueueInTransaction(
          transaction,
          validInput({ recipientEmail: 'not-an-email' }),
        ),
      ),
      InvalidEmailOutboxRequestError,
    );
  });

  it('rejects invalid retry limits', async () => {
    for (const maxAttempts of [0, 21, 1.5, -1]) {
      await assert.rejects(
        prisma.$transaction((transaction) =>
          service.enqueueInTransaction(transaction, validInput({ maxAttempts })),
        ),
        InvalidEmailOutboxRequestError,
      );
    }
  });
});
