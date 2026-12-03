declare function digestPlatformBootstrapChallenge(challenge: string): string;
declare function matchesPlatformBootstrapChallenge(candidate: string, expectedDigest: string): boolean;
declare function assertPlatformBootstrapResponseSize(response: unknown): void;

interface VerifiedPlatformBootstrapCredential {
  readonly credentialId: string;
  readonly publicKey: Buffer;
  readonly signCount: number;
  readonly aaguid: string;
  readonly credentialDeviceType: string;
  readonly backedUp: boolean;
  readonly transports: readonly string[];
}

declare function normalizeVerifiedPlatformBootstrapCredential(
  verification: unknown,
): VerifiedPlatformBootstrapCredential;

declare const policy: {
  digestPlatformBootstrapChallenge: typeof digestPlatformBootstrapChallenge;
  matchesPlatformBootstrapChallenge: typeof matchesPlatformBootstrapChallenge;
  assertPlatformBootstrapResponseSize: typeof assertPlatformBootstrapResponseSize;
  normalizeVerifiedPlatformBootstrapCredential: typeof normalizeVerifiedPlatformBootstrapCredential;
};

export = policy;
