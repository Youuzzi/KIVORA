const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');

const databaseUrl = process.env.DATABASE_URL;

describe(
  'Stage 2 transactional email outbox persistence',
  { skip: !databaseUrl },
  () => {
    const prisma = new PrismaClient();

    before(async () => prisma.$connect());
    after(async () => prisma.$disconnect());

    function messageData(overrides = {}) {
      return {
        recipientEmail: `outbox-${randomUUID()}@example.test`,
        templateKey: 'identity.email_verification',
        // Ciphertext-shaped fixture only; production must use authenticated encryption.
        payloadCiphertext: Buffer.alloc(48, 7),
        encryptionKeyVersion: 'kms-v1',
        ...overrides,
      };
    }

    it(
      'persists encrypted payload bytes without a plaintext payload column',
      async () => {
        const message = await prisma.emailOutboxMessage.create({
          data: messageData(),
        });
        assert.ok(Buffer.isBuffer(message.payloadCiphertext));
        assert.equal(message.status, 'PENDING');
        assert.equal(message.attemptCount, 0);
        await prisma.emailOutboxMessage.delete({ where: { id: message.id } });
      },
    );

    it(
      'rejects non-canonical recipients, invalid template keys, and undersized ciphertext',
      async () => {
        await assert.rejects(
          prisma.emailOutboxMessage.create({
            data: messageData({ recipientEmail: 'Mixed@example.test' }),
          }),
          /email_outbox_recipient_canonical_check/i,
        );
        await assert.rejects(
          prisma.emailOutboxMessage.create({
            data: messageData({ templateKey: '../token' }),
          }),
          /email_outbox_template_key_check/i,
        );
        await assert.rejects(
          prisma.emailOutboxMessage.create({
            data: messageData({ payloadCiphertext: Buffer.alloc(12) }),
          }),
          /email_outbox_ciphertext_check/i,
        );
      },
    );

    it('requires a lease token and timestamp while processing', async () => {
      await assert.rejects(
        prisma.emailOutboxMessage.create({
          data: messageData({ status: 'PROCESSING' }),
        }),
        /email_outbox_lease_check/i,
      );
    });

    it('enforces the claim, retry, and sent state transitions', async () => {
      const message = await prisma.emailOutboxMessage.create({
        data: messageData(),
      });
      const lockToken = randomUUID();
      await prisma.emailOutboxMessage.update({
        where: { id: message.id },
        data: {
          status: 'PROCESSING',
          lockedAt: new Date(),
          lockToken,
          attemptCount: 1,
        },
      });
      await prisma.emailOutboxMessage.update({
        where: { id: message.id },
        data: {
          status: 'PENDING',
          lockedAt: null,
          lockToken: null,
          availableAt: new Date(Date.now() + 1000),
        },
      });
      const retryLock = randomUUID();
      await prisma.emailOutboxMessage.update({
        where: { id: message.id },
        data: {
          status: 'PROCESSING',
          lockedAt: new Date(),
          lockToken: retryLock,
          attemptCount: 2,
        },
      });
      await prisma.emailOutboxMessage.update({
        where: { id: message.id },
        data: {
          status: 'SENT',
          lockedAt: null,
          lockToken: null,
          sentAt: new Date(),
          providerMessageId: 'provider-message-123',
        },
      });
      await assert.rejects(
        prisma.emailOutboxMessage.update({
          where: { id: message.id },
          data: { lastErrorCode: 'late_failure' },
        }),
        /email_outbox_terminal_state/i,
      );
      await prisma.emailOutboxMessage.delete({ where: { id: message.id } });
    });

    it('keeps message content immutable and attempts monotonic', async () => {
      const message = await prisma.emailOutboxMessage.create({
        data: messageData(),
      });
      await assert.rejects(
        prisma.emailOutboxMessage.update({
          where: { id: message.id },
          data: { payloadCiphertext: Buffer.alloc(48, 8) },
        }),
        /email_outbox_immutable_claims/i,
      );
      await assert.rejects(
        prisma.emailOutboxMessage.update({
          where: { id: message.id },
          data: { attemptCount: 2 },
        }),
        /email_outbox_attempt_monotonic/i,
      );
      await prisma.emailOutboxMessage.delete({ where: { id: message.id } });
    });

    it('moves exhausted messages to a terminal dead state', async () => {
      const message = await prisma.emailOutboxMessage.create({
        data: messageData({ maxAttempts: 1 }),
      });
      await prisma.emailOutboxMessage.update({
        where: { id: message.id },
        data: {
          status: 'PROCESSING',
          lockedAt: new Date(),
          lockToken: randomUUID(),
          attemptCount: 1,
        },
      });
      await prisma.emailOutboxMessage.update({
        where: { id: message.id },
        data: {
          status: 'DEAD',
          lockedAt: null,
          lockToken: null,
          lastErrorCode: 'provider_unavailable',
        },
      });
      await assert.rejects(
        prisma.emailOutboxMessage.update({
          where: { id: message.id },
          data: {
            status: 'PENDING',
            attemptCount: 0,
            lastErrorCode: null,
          },
        }),
        /email_outbox_terminal_state/i,
      );
      await prisma.emailOutboxMessage.delete({ where: { id: message.id } });
    });
  },
);
