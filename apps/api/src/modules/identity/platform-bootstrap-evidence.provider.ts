/**
 * Trusted evidence boundary for the out-of-band platform trust-root ceremony.
 *
 * Implementations must resolve references against independently controlled
 * systems. Caller-supplied strings, booleans, documents, or asserted identities
 * are never evidence by themselves.
 */
export type PlatformBootstrapAttemptOutcome = 'STARTED' | 'SUCCEEDED' | 'FAILED';

export interface PlatformBootstrapEvidenceReference {
  readonly reference: string;
}

export interface VerifiedPlatformBootstrapOperator {
  readonly operatorIdentity: string;
  readonly attemptId: string;
  readonly controlEnvironment: 'CONTROLLED_DEPLOYMENT';
  readonly authorizedAt: Date;
}

export interface VerifiedPlatformBootstrapProofing {
  readonly candidateUserId: string;
  readonly proofingCaseReference: string;
  readonly proofingMethod: 'SUPERVISED_IN_PERSON' | 'SUPERVISED_LIVE_VIDEO';
  readonly verifiedBy: readonly string[];
  readonly verifiedAt: Date;
}

export interface VerifiedPlatformBootstrapReviewerApprovals {
  readonly candidateUserId: string;
  readonly attemptId: string;
  readonly reviewerIdentityIds: readonly [string, string];
  readonly approvedAt: readonly [Date, Date];
}

export interface PlatformBootstrapIndependentAuditRecord {
  readonly attemptId: string;
  readonly operatorIdentity: string;
  readonly candidateUserId: string;
  readonly reviewerIdentityIds: readonly [string, string];
  readonly outcome: PlatformBootstrapAttemptOutcome;
  readonly occurredAt: Date;
  readonly reasonCode: string;
}

/**
 * Production adapters must validate each reference against authoritative,
 * independently controlled systems and durably write audit records outside
 * the KIVORA database.
 */
export abstract class PlatformBootstrapEvidenceProvider {
  abstract verifyOperatorAuthorization(
    attemptId: string,
    evidence: PlatformBootstrapEvidenceReference,
  ): Promise<VerifiedPlatformBootstrapOperator>;

  abstract verifyIdentityProofing(
    candidateUserId: string,
    evidence: PlatformBootstrapEvidenceReference,
  ): Promise<VerifiedPlatformBootstrapProofing>;

  abstract verifyReviewerApprovals(
    candidateUserId: string,
    attemptId: string,
    evidence: readonly [
      PlatformBootstrapEvidenceReference,
      PlatformBootstrapEvidenceReference,
    ],
  ): Promise<VerifiedPlatformBootstrapReviewerApprovals>;

  abstract appendIndependentAuditRecord(
    record: PlatformBootstrapIndependentAuditRecord,
  ): Promise<void>;
}

/**
 * Safe default: no configured external trust provider means no bootstrap.
 * This class cannot fabricate evidence or report audit success.
 */
export class FailClosedPlatformBootstrapEvidenceProvider
  extends PlatformBootstrapEvidenceProvider {
  private unavailable(): never {
    throw new Error(
      'Platform bootstrap is blocked: trusted evidence and independent audit adapters are not configured.',
    );
  }

  async verifyOperatorAuthorization(
    _attemptId: string,
    _evidence: PlatformBootstrapEvidenceReference,
  ): Promise<VerifiedPlatformBootstrapOperator> {
    return this.unavailable();
  }

  async verifyIdentityProofing(
    _candidateUserId: string,
    _evidence: PlatformBootstrapEvidenceReference,
  ): Promise<VerifiedPlatformBootstrapProofing> {
    return this.unavailable();
  }

  async verifyReviewerApprovals(
    _candidateUserId: string,
    _attemptId: string,
    _evidence: readonly [
      PlatformBootstrapEvidenceReference,
      PlatformBootstrapEvidenceReference,
    ],
  ): Promise<VerifiedPlatformBootstrapReviewerApprovals> {
    return this.unavailable();
  }

  async appendIndependentAuditRecord(
    _record: PlatformBootstrapIndependentAuditRecord,
  ): Promise<void> {
    return this.unavailable();
  }
}
