const assert = require('node:assert/strict');
const { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } = require('node:crypto');
const { after, before, describe, it } = require('node:test');
const { PrismaClient } = require('@prisma/client');
const {
  AuthorizationDecisionService,
} = require('../dist/modules/identity/authorization-decision.service.js');
const {
  AuthorizationPolicyService,
} = require('../dist/modules/identity/authorization-policy.service.js');
const {
  PlatformWebAuthnConfiguration,
} = require('../dist/modules/identity/platform-webauthn.configuration.js');
const {
  PlatformWebAuthnService,
} = require('../dist/modules/identity/platform-webauthn.service.js');
const {
  PlatformBootstrapWebAuthnVerifier,
} = require('../dist/modules/identity/platform-bootstrap-webauthn-verifier.js');
const { SecurityAuditService } = require('../dist/modules/audit/security-audit.service.js');
const {
  PlatformSessionContextService,
} = require('../dist/modules/identity/platform-session-context.service.js');
const {
  digestPlatformMfaStepUpAction,
  digestPlatformMfaStepUpToken,
} = require('../dist/modules/identity/platform-mfa-step-up.action.js');

const databaseUrl = process.env.DATABASE_URL;
const RP_ID = 'platform.kivora.test';
const ORIGIN = 'https://platform.kivora.test';
const testCase = (name, fn) => it(name, { timeout: 30000 }, fn);

function encodeCborLength(major, length) {
  if (length < 24) {
    return Buffer.from([(major << 5) | length]);
  }
  if (length < 256) {
    return Buffer.from([(major << 5) | 24, length]);
  }
  if (length < 65536) {
    return Buffer.from([(major << 5) | 25, (length >> 8) & 0xff, length & 0xff]);
  }
  throw new Error('Test CBOR fixture value is too large.');
}

function encodeCbor(value) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    const bytes = Buffer.from(value);
    return Buffer.concat([encodeCborLength(2, bytes.length), bytes]);
  }
  if (typeof value === 'string') {
    const bytes = Buffer.from(value, 'utf8');
    return Buffer.concat([encodeCborLength(3, bytes.length), bytes]);
  }
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value >= 0 ? encodeCborLength(0, value) : encodeCborLength(1, -1 - value);
  }
  if (value instanceof Map) {
    const entries = [...value.entries()].flatMap(([key, item]) => [
      encodeCbor(key),
      encodeCbor(item),
    ]);
    return Buffer.concat([encodeCborLength(5, value.size), ...entries]);
  }
  throw new Error('Unsupported value in test CBOR encoder.');
}

function sha256(value) {
  return createHash('sha256').update(value).digest();
}

function makeAuthenticatorData(rpId, flags, counter, credentialId, cosePublicKey) {
  const counterBytes = Buffer.alloc(4);
  counterBytes.writeUInt32BE(counter);
  const prefix = Buffer.concat([sha256(rpId), Buffer.from([flags]), counterBytes]);
  if (!credentialId || !cosePublicKey) {
    return prefix;
  }

  const credentialLength = Buffer.alloc(2);
  credentialLength.writeUInt16BE(credentialId.length);
  return Buffer.concat([prefix, Buffer.alloc(16), credentialLength, credentialId, cosePublicKey]);
}

function makeRegistrationResponse(options, overrides = {}) {
  const keyPair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const publicJwk = keyPair.publicKey.export({ format: 'jwk' });
  const credentialIdBytes = randomBytes(32);
  const credentialId = credentialIdBytes.toString('base64url');
  const cosePublicKey = encodeCbor(
    new Map([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(publicJwk.x, 'base64url')],
      [-3, Buffer.from(publicJwk.y, 'base64url')],
    ]),
  );
  const authData = makeAuthenticatorData(
    overrides.rpId ?? RP_ID,
    overrides.flags ?? 0x45,
    0,
    credentialIdBytes,
    cosePublicKey,
  );
  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: 'webauthn.create',
      challenge: overrides.challenge ?? options.challenge,
      origin: overrides.origin ?? ORIGIN,
      crossOrigin: false,
    }),
  );
  const attestationObject = encodeCbor(
    new Map([
      ['fmt', 'none'],
      ['attStmt', new Map()],
      ['authData', authData],
    ]),
  );

  return {
    keyPair,
    credentialId,
    response: {
      id: credentialId,
      rawId: credentialId,
      type: 'public-key',
      response: {
        clientDataJSON: clientDataJSON.toString('base64url'),
        attestationObject: attestationObject.toString('base64url'),
        transports: ['internal'],
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform',
    },
  };
}

function makeAuthenticationResponse(options, registered, overrides = {}) {
  const counter = overrides.counter ?? 1;
  const authData = makeAuthenticatorData(overrides.rpId ?? RP_ID, overrides.flags ?? 0x05, counter);
  const clientDataJSON = Buffer.from(
    JSON.stringify({
      type: 'webauthn.get',
      challenge: overrides.challenge ?? options.challenge,
      origin: overrides.origin ?? ORIGIN,
      crossOrigin: false,
    }),
  );
  const signedData = Buffer.concat([authData, sha256(clientDataJSON)]);
  let signature = sign('sha256', signedData, registered.keyPair.privateKey);
  if (overrides.tamperSignature) {
    signature = Buffer.from(signature);
    signature[signature.length - 1] ^= 0x01;
  }

  return {
    id: registered.credentialId,
    rawId: registered.credentialId,
    type: 'public-key',
    response: {
      clientDataJSON: clientDataJSON.toString('base64url'),
      authenticatorData: authData.toString('base64url'),
      signature: signature.toString('base64url'),
      userHandle: null,
    },
    clientExtensionResults: {},
    authenticatorAttachment: 'platform',
  };
}

describe('Platform WebAuthn verification service', { skip: !databaseUrl, timeout: 180000 }, () => {
  const prisma = new PrismaClient();
  const audit = new SecurityAuditService();
  const authorization = new AuthorizationDecisionService(
    prisma,
    audit,
    new AuthorizationPolicyService(),
  );
  const configuration = new PlatformWebAuthnConfiguration();
  const service = new PlatformWebAuthnService(
    prisma,
    authorization,
    audit,
    configuration,
    new PlatformSessionContextService(),
    new PlatformBootstrapWebAuthnVerifier(configuration),
  );
  const originalEnvironment = {
    rpId: process.env.KIVORA_WEBAUTHN_RP_ID,
    rpName: process.env.KIVORA_WEBAUTHN_RP_NAME,
    origins: process.env.KIVORA_WEBAUTHN_ALLOWED_ORIGINS,
  };

  before(async () => {
    process.env.KIVORA_WEBAUTHN_RP_ID = RP_ID;
    process.env.KIVORA_WEBAUTHN_RP_NAME = 'KIVORA Platform';
    process.env.KIVORA_WEBAUTHN_ALLOWED_ORIGINS = ORIGIN;
    await prisma.$connect();
  });

  after(async () => {
    await prisma.$disconnect();
    if (originalEnvironment.rpId === undefined) delete process.env.KIVORA_WEBAUTHN_RP_ID;
    else process.env.KIVORA_WEBAUTHN_RP_ID = originalEnvironment.rpId;
    if (originalEnvironment.rpName === undefined) delete process.env.KIVORA_WEBAUTHN_RP_NAME;
    else process.env.KIVORA_WEBAUTHN_RP_NAME = originalEnvironment.rpName;
    if (originalEnvironment.origins === undefined)
      delete process.env.KIVORA_WEBAUTHN_ALLOWED_ORIGINS;
    else process.env.KIVORA_WEBAUTHN_ALLOWED_ORIGINS = originalEnvironment.origins;
  });

  async function createPrincipal(label = 'webauthn-service') {
    const user = await prisma.user.create({
      data: { normalizedEmail: `${label}-${randomUUID()}@example.test` },
    });
    const staff = await prisma.platformStaffIdentity.create({
      data: { userId: user.id, status: 'ACTIVE', activatedAt: new Date() },
    });
    const actorUser = await prisma.user.create({
      data: { normalizedEmail: `${label}-governor-${randomUUID()}@example.test` },
    });
    const actorStaff = await prisma.platformStaffIdentity.create({
      data: { userId: actorUser.id, status: 'ACTIVE', activatedAt: new Date() },
    });

    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: actorStaff.id,
        role: 'PLATFORM_OWNER',
        assignedByStaffIdentityId: staff.id,
        assignmentReason: 'WebAuthn verification test governance fixture',
      },
    });
    await prisma.platformRoleAssignment.create({
      data: {
        staffIdentityId: staff.id,
        role: 'PLATFORM_SECURITY_ADMIN',
        assignedByStaffIdentityId: actorStaff.id,
        assignmentReason: 'WebAuthn verification test principal fixture',
      },
    });

    const now = Date.now();
    const session = await prisma.browserSession.create({
      data: {
        userId: user.id,
        principalDomain: 'PLATFORM',
        platformStaffIdentityId: staff.id,
        tokenDigest: createHash('sha256').update(randomBytes(32)).digest('hex'),
        idleExpiresAt: new Date(now + 30 * 60 * 1000),
        absoluteExpiresAt: new Date(now + 8 * 60 * 60 * 1000),
        assuranceLevel: 'MFA_WEBAUTHN',
        assuranceAt: new Date(now - 1000),
      },
    });

    return {
      user,
      staff,
      actorUser,
      actorStaff,
      session,
      principal: {
        domain: 'PLATFORM',
        sessionPrincipalDomain: 'PLATFORM',
        userId: user.id,
        staffIdentityId: staff.id,
        sessionId: session.id,
        role: 'PLATFORM_SECURITY_ADMIN',
        staffStatus: 'ACTIVE',
        mfaVerified: true,
      },
    };
  }

  function createStepUpAction() {
    return {
      purpose: 'SUPPORT_GRANT_APPROVE',
      requestId: randomUUID(),
      decisionReason: 'Approve the documented support case after fresh MFA',
    };
  }

  async function registerCredential(principal) {
    const started = await service.beginRegistration(principal.principal);
    const generated = makeRegistrationResponse(started.options);
    const registered = await service.completeRegistration(
      principal.principal,
      started.challengeId,
      generated.response,
    );
    return { ...generated, ...registered };
  }

  testCase(
    'grants only self-service MFA credential management to every platform role',
    async () => {
      const policy = new AuthorizationPolicyService();
      for (const role of [
        'PLATFORM_OWNER',
        'PLATFORM_ADMIN',
        'PLATFORM_SUPPORT',
        'PLATFORM_BILLING_ADMIN',
        'PLATFORM_SECURITY_ADMIN',
        'PLATFORM_AUDITOR',
      ]) {
        assert.doesNotThrow(() =>
          policy.authorizePlatform(
            {
              domain: 'PLATFORM',
              sessionPrincipalDomain: 'PLATFORM',
              userId: randomUUID(),
              staffIdentityId: randomUUID(),
              role,
              staffStatus: 'ACTIVE',
              mfaVerified: true,
            },
            'platform.mfa.credential.manage',
          ),
        );
      }
    },
  );

  testCase('requires a valid RP ID and origin allowlist from explicit configuration', async () => {
    assert.deepEqual(
      configuration.getSettings({
        KIVORA_WEBAUTHN_RP_ID: RP_ID,
        KIVORA_WEBAUTHN_RP_NAME: 'KIVORA Platform',
        KIVORA_WEBAUTHN_ALLOWED_ORIGINS: ORIGIN,
      }),
      {
        rpName: 'KIVORA Platform',
        rpId: RP_ID,
        allowedOrigins: [ORIGIN],
      },
    );

    assert.throws(
      () =>
        configuration.getSettings({
          KIVORA_WEBAUTHN_RP_ID: 'https://platform.kivora.test',
          KIVORA_WEBAUTHN_ALLOWED_ORIGINS: ORIGIN,
        }),
      /configuration is invalid/i,
    );
    assert.throws(
      () =>
        configuration.getSettings({
          KIVORA_WEBAUTHN_RP_ID: RP_ID,
          KIVORA_WEBAUTHN_ALLOWED_ORIGINS: 'https://evil.example/path',
        }),
      /configuration is invalid/i,
    );
  });

  testCase(
    'creates registration options with required user verification and stores only a challenge digest',
    async () => {
      const principal = await createPrincipal('webauthn-register-options');
      const started = await service.beginRegistration(principal.principal);
      const challenge = await prisma.platformWebAuthnChallenge.findUniqueOrThrow({
        where: { id: started.challengeId },
      });

      assert.equal(started.options.rp.id, RP_ID);
      assert.equal(started.options.authenticatorSelection.userVerification, 'required');
      assert.equal(started.options.authenticatorSelection.residentKey, 'required');
      assert.equal(challenge.ceremony, 'REGISTRATION');
      assert.equal(challenge.browserSessionId, principal.session.id);
      assert.equal(challenge.staffIdentityId, principal.staff.id);
      assert.match(challenge.challengeDigest, /^[0-9a-f]{64}$/);
      assert.ok(challenge.expiresAt.getTime() - Date.now() <= 5 * 60 * 1000);
      assert.ok(challenge.expiresAt.getTime() - Date.now() > 3 * 60 * 1000);
    },
  );

  testCase(
    'verifies a real ES256 registration response and stores public-key material only',
    async () => {
      const principal = await createPrincipal('webauthn-valid-registration');
      const started = await service.beginRegistration(principal.principal);
      const generated = makeRegistrationResponse(started.options);
      const result = await service.completeRegistration(
        principal.principal,
        started.challengeId,
        generated.response,
      );
      const stored = await prisma.platformWebAuthnCredential.findUniqueOrThrow({
        where: { id: result.credentialRecordId },
      });
      const auditEvent = await prisma.securityAuditEvent.findFirstOrThrow({
        where: {
          eventType: 'PLATFORM.WEBAUTHN_CREDENTIAL_REGISTERED',
          targetId: stored.id,
        },
      });

      assert.equal(stored.staffIdentityId, principal.staff.id);
      assert.equal(stored.credentialId, generated.credentialId);
      assert.ok(stored.publicKey instanceof Uint8Array);
      assert.equal(stored.signCount, 0n);
      assert.equal(stored.backedUp, false);
      assert.equal(stored.revokedAt, null);
      assert.deepEqual(auditEvent.metadata, { authMethod: 'WEBAUTHN' });
      assert.equal(auditEvent.sessionId, principal.session.id);
    },
  );

  testCase(
    'rejects registration without the user-verification flag and consumes the challenge',
    async () => {
      const principal = await createPrincipal('webauthn-no-user-verification');
      const started = await service.beginRegistration(principal.principal);
      const generated = makeRegistrationResponse(started.options, { flags: 0x41 });

      await assert.rejects(
        service.completeRegistration(principal.principal, started.challengeId, generated.response),
        /could not be verified/i,
      );

      const challenge = await prisma.platformWebAuthnChallenge.findUniqueOrThrow({
        where: { id: started.challengeId },
      });
      assert.ok(challenge.consumedAt);
      assert.equal(
        await prisma.platformWebAuthnCredential.count({
          where: { staffIdentityId: principal.staff.id },
        }),
        0,
      );
    },
  );

  testCase('rejects registration responses with an unapproved origin or RP ID', async () => {
    const wrongOriginPrincipal = await createPrincipal('webauthn-wrong-origin');
    const wrongOriginStart = await service.beginRegistration(wrongOriginPrincipal.principal);
    const wrongOrigin = makeRegistrationResponse(wrongOriginStart.options, {
      origin: 'https://evil.kivora.test',
    });
    await assert.rejects(
      service.completeRegistration(
        wrongOriginPrincipal.principal,
        wrongOriginStart.challengeId,
        wrongOrigin.response,
      ),
      /could not be verified/i,
    );

    const wrongRpPrincipal = await createPrincipal('webauthn-wrong-rp');
    const wrongRpStart = await service.beginRegistration(wrongRpPrincipal.principal);
    const wrongRp = makeRegistrationResponse(wrongRpStart.options, {
      rpId: 'evil.kivora.test',
    });
    await assert.rejects(
      service.completeRegistration(
        wrongRpPrincipal.principal,
        wrongRpStart.challengeId,
        wrongRp.response,
      ),
      /could not be verified/i,
    );
  });

  testCase('rejects a mismatched challenge and does not register the credential', async () => {
    const principal = await createPrincipal('webauthn-wrong-challenge');
    const started = await service.beginRegistration(principal.principal);
    const generated = makeRegistrationResponse(started.options, {
      challenge: randomBytes(32).toString('base64url'),
    });

    await assert.rejects(
      service.completeRegistration(principal.principal, started.challengeId, generated.response),
      /could not be verified/i,
    );
    assert.equal(
      await prisma.platformWebAuthnCredential.count({
        where: { staffIdentityId: principal.staff.id },
      }),
      0,
    );
  });

  testCase('rejects challenge replay and cross-session challenge consumption', async () => {
    const principal = await createPrincipal('webauthn-replay');
    const started = await service.beginRegistration(principal.principal);
    const generated = makeRegistrationResponse(started.options);
    await service.completeRegistration(
      principal.principal,
      started.challengeId,
      generated.response,
    );

    await assert.rejects(
      service.completeRegistration(principal.principal, started.challengeId, generated.response),
      /invalid or no longer available/i,
    );

    const otherPrincipal = await createPrincipal('webauthn-cross-session');
    await assert.rejects(
      service.completeRegistration(
        otherPrincipal.principal,
        started.challengeId,
        generated.response,
      ),
      /invalid or no longer available/i,
    );
  });

  testCase(
    'verifies a real ES256 authentication signature and updates the credential counter atomically',
    async () => {
      const principal = await createPrincipal('webauthn-valid-authentication');
      const registered = await registerCredential(principal);
      const action = createStepUpAction();
      const started = await service.beginAuthentication(principal.principal, action);
      assert.equal(started.options.userVerification, 'required');
      assert.equal(started.options.allowCredentials.length, 1);

      const response = makeAuthenticationResponse(started.options, registered);
      const verified = await service.completeAuthentication(
        principal.principal,
        started.challengeId,
        action,
        response,
      );
      const stored = await prisma.platformWebAuthnCredential.findUniqueOrThrow({
        where: { id: registered.credentialRecordId },
      });

      const tokenDigest = digestPlatformMfaStepUpToken(verified.token);
      const evidence = await prisma.platformMfaStepUpEvidence.findUniqueOrThrow({
        where: { tokenDigest },
      });
      assert.equal(verified.purpose, action.purpose);
      assert.equal(verified.token.length, 43);
      assert.ok(verified.expiresAt > Date.now());
      assert.equal(evidence.staffIdentityId, principal.staff.id);
      assert.equal(evidence.browserSessionId, principal.session.id);
      assert.equal(evidence.challengeId, started.challengeId);
      assert.equal(evidence.purpose, action.purpose);
      assert.equal(evidence.actionDigest, digestPlatformMfaStepUpAction(action));
      assert.equal(evidence.tokenDigest, tokenDigest);
      assert.equal(evidence.consumedAt, null);
      assert.notEqual(evidence.tokenDigest, verified.token);
      assert.equal(stored.signCount, 1n);
      assert.ok(stored.lastUsedAt);
    },
  );

  testCase('rejects an authentication completion for a changed purpose or action', async () => {
    const principal = await createPrincipal('webauthn-action-binding');
    const registered = await registerCredential(principal);
    const action = createStepUpAction();
    const started = await service.beginAuthentication(principal.principal, action);
    const changedAction = {
      ...action,
      decisionReason: 'A different decision reason after challenge creation',
    };
    const response = makeAuthenticationResponse(started.options, registered);

    await assert.rejects(
      service.completeAuthentication(
        principal.principal,
        started.challengeId,
        changedAction,
        response,
      ),
      /could not be verified/i,
    );

    const challenge = await prisma.platformWebAuthnChallenge.findUniqueOrThrow({
      where: { id: started.challengeId },
    });
    assert.ok(challenge.consumedAt);
    assert.equal(
      await prisma.platformMfaStepUpEvidence.count({
        where: { staffIdentityId: principal.staff.id },
      }),
      0,
    );
  });

  testCase('rejects invalid authentication signatures and missing user verification', async () => {
    const principal = await createPrincipal('webauthn-invalid-assertion');
    const registered = await registerCredential(principal);
    const action = createStepUpAction();
    const started = await service.beginAuthentication(principal.principal, action);
    const tampered = makeAuthenticationResponse(started.options, registered, {
      tamperSignature: true,
    });

    await assert.rejects(
      service.completeAuthentication(principal.principal, started.challengeId, action, tampered),
      /could not be verified/i,
    );

    const secondAction = createStepUpAction();
    const secondStart = await service.beginAuthentication(principal.principal, secondAction);
    const noUv = makeAuthenticationResponse(secondStart.options, registered, { flags: 0x01 });
    await assert.rejects(
      service.completeAuthentication(
        principal.principal,
        secondStart.challengeId,
        secondAction,
        noUv,
      ),
      /could not be verified/i,
    );

    const stored = await prisma.platformWebAuthnCredential.findUniqueOrThrow({
      where: { id: registered.credentialRecordId },
    });
    assert.equal(stored.signCount, 0n);
    assert.equal(stored.lastUsedAt, null);
  });

  testCase('rejects authentication after session or platform role revocation', async () => {
    const revokedSessionPrincipal = await createPrincipal('webauthn-revoked-session');
    const sessionStart = await service.beginRegistration(revokedSessionPrincipal.principal);
    await prisma.browserSession.update({
      where: { id: revokedSessionPrincipal.session.id },
      data: { revokedAt: new Date(), revocationReason: 'SECURITY' },
    });
    const sessionResponse = makeRegistrationResponse(sessionStart.options);
    await assert.rejects(
      service.completeRegistration(
        revokedSessionPrincipal.principal,
        sessionStart.challengeId,
        sessionResponse.response,
      ),
      /invalid or no longer available/i,
    );

    const revokedRolePrincipal = await createPrincipal('webauthn-revoked-role');
    const roleStart = await service.beginRegistration(revokedRolePrincipal.principal);
    await prisma.platformRoleAssignment.updateMany({
      where: {
        staffIdentityId: revokedRolePrincipal.staff.id,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
        revokedByStaffIdentityId: revokedRolePrincipal.actorStaff.id,
        revocationReason: 'WebAuthn verification test role revocation',
      },
    });
    const roleResponse = makeRegistrationResponse(roleStart.options);
    await assert.rejects(
      service.completeRegistration(
        revokedRolePrincipal.principal,
        roleStart.challengeId,
        roleResponse.response,
      ),
      /invalid or no longer available/i,
    );
  });

  testCase(
    'serializes concurrent authentications against the same credential snapshot',
    async () => {
      const principal = await createPrincipal('webauthn-concurrent-authentication');
      const registered = await registerCredential(principal);
      const action = createStepUpAction();
      const first = await service.beginAuthentication(principal.principal, action);
      const second = await service.beginAuthentication(principal.principal, action);
      const firstResponse = makeAuthenticationResponse(first.options, registered, { counter: 1 });
      const secondResponse = makeAuthenticationResponse(second.options, registered, { counter: 1 });

      const outcomes = await Promise.allSettled([
        service.completeAuthentication(
          principal.principal,
          first.challengeId,
          action,
          firstResponse,
        ),
        service.completeAuthentication(
          principal.principal,
          second.challengeId,
          action,
          secondResponse,
        ),
      ]);

      assert.equal(outcomes.filter(({ status }) => status === 'fulfilled').length, 1);
      assert.equal(outcomes.filter(({ status }) => status === 'rejected').length, 1);
      const stored = await prisma.platformWebAuthnCredential.findUniqueOrThrow({
        where: { id: registered.credentialRecordId },
      });
      assert.equal(stored.signCount, 1n);
    },
  );
});
