const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  FailClosedPlatformBootstrapEvidenceProvider,
} = require('../dist/modules/identity/platform-bootstrap-evidence.provider.js');

describe('Platform bootstrap trusted evidence boundary', () => {
  it('rejects identity proofing when no trusted adapter is configured', async () => {
    const provider = new FailClosedPlatformBootstrapEvidenceProvider();
    await assert.rejects(
      provider.verifyIdentityProofing('candidate-user', { reference: 'untrusted-reference' }),
      /trusted evidence and independent audit adapters are not configured/,
    );
  });

  it('rejects reviewer approval claims when no trusted adapter is configured', async () => {
    const provider = new FailClosedPlatformBootstrapEvidenceProvider();
    await assert.rejects(
      provider.verifyReviewerApprovals('candidate-user', 'attempt-1', [
        { reference: 'review-1' },
        { reference: 'review-2' },
      ]),
      /trusted evidence and independent audit adapters are not configured/,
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
      /trusted evidence and independent audit adapters are not configured/,
    );
  });
});
