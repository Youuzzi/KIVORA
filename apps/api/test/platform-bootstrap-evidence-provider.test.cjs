const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  FailClosedPlatformBootstrapEvidenceProvider,
} = require('../dist/modules/identity/platform-bootstrap-evidence.provider.js');

const unavailable = /trusted evidence and independent audit adapters are not configured/;

describe('Platform bootstrap trusted evidence boundary', () => {
  it('rejects operator authorization when no trusted adapter is configured', async () => {
    const provider = new FailClosedPlatformBootstrapEvidenceProvider();
    await assert.rejects(
      provider.verifyOperatorAuthorization('attempt-1', { reference: 'operator-proof' }),
      unavailable,
    );
  });

  it('rejects identity proofing when no trusted adapter is configured', async () => {
    const provider = new FailClosedPlatformBootstrapEvidenceProvider();
    await assert.rejects(
      provider.verifyIdentityProofing('candidate-user', { reference: 'proofing-case' }),
      unavailable,
    );
  });

  it('rejects reviewer approval claims when no trusted adapter is configured', async () => {
    const provider = new FailClosedPlatformBootstrapEvidenceProvider();
    await assert.rejects(
      provider.verifyReviewerApprovals('candidate-user', 'attempt-1', [
        { reference: 'review-1' },
        { reference: 'review-2' },
      ]),
      unavailable,
    );
  });

  it('never reports independent audit success without a durable sink', async () => {
    const provider = new FailClosedPlatformBootstrapEvidenceProvider();
    await assert.rejects(
      provider.appendIndependentAuditRecord({
        attemptId: 'attempt-1',
        operatorIdentity: 'operator',
        candidateUserId: 'candidate-user',
        reviewerIdentityIds: ['reviewer-1', 'reviewer-2'],
        outcome: 'STARTED',
        occurredAt: new Date(),
        reasonCode: 'BOOTSTRAP_ATTEMPT',
      }),
      unavailable,
    );
  });
});
