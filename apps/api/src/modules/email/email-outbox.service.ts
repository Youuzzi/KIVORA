import { Injectable } from '@nestjs/common';
import { isEmail } from 'class-validator';
import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { EmailPayloadEncryptionService } from './encryption/email-encryption';

const EMAIL_TEMPLATE_KEYS = [
  'identity.email-verification',
  'identity.password-reset',
  'organization.invitation',
] as const;

export type EmailTemplateKey = (typeof EMAIL_TEMPLATE_KEYS)[number];

export interface EnqueueEmailInput {
  recipientEmail: string;
  templateKey: EmailTemplateKey;
  payload: unknown;
  maxAttempts?: number;
}

export class InvalidEmailOutboxRequestError extends Error {
  constructor() {
    super('Email outbox request is invalid.');
    this.name = 'InvalidEmailOutboxRequestError';
  }
}

@Injectable()
export class EmailOutboxService {
  constructor(private readonly encryption: EmailPayloadEncryptionService) {}

  async enqueueInTransaction(
    transaction: Prisma.TransactionClient,
    input: EnqueueEmailInput,
  ): Promise<{ messageId: string }> {
    if (
      typeof input.recipientEmail !== 'string' ||
      typeof input.templateKey !== 'string' ||
      !EMAIL_TEMPLATE_KEYS.includes(input.templateKey as EmailTemplateKey) ||
      (input.maxAttempts !== undefined &&
        (!Number.isInteger(input.maxAttempts) || input.maxAttempts < 1 || input.maxAttempts > 20))
    ) {
      throw new InvalidEmailOutboxRequestError();
    }

    const recipientEmail = input.recipientEmail.trim().toLowerCase();
    if (!isEmail(recipientEmail)) {
      throw new InvalidEmailOutboxRequestError();
    }

    const messageId = randomUUID();
    const encrypted = this.encryption.encrypt(input.payload, {
      messageId,
      recipientEmail,
      templateKey: input.templateKey,
    });

    await transaction.emailOutboxMessage.create({
      data: {
        id: messageId,
        recipientEmail,
        templateKey: input.templateKey,
        payloadCiphertext: new Uint8Array(encrypted.ciphertext),
        encryptionKeyVersion: encrypted.encryptionKeyVersion,
        maxAttempts: input.maxAttempts ?? 8,
      },
    });

    return { messageId };
  }
}
