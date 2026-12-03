import { ServiceUnavailableException } from '@nestjs/common';

export interface CustomerWebAuthnSettings {
  rpName: string;
  rpId: string;
  allowedOrigins: string[];
}

export class CustomerWebAuthnConfiguration {
  getSettings(environment: NodeJS.ProcessEnv = process.env): CustomerWebAuthnSettings {
    const rpId = environment.KIVORA_CUSTOMER_WEBAUTHN_RP_ID?.trim().toLowerCase();
    const rpName = environment.KIVORA_CUSTOMER_WEBAUTHN_RP_NAME?.trim() || 'KIVORA';
    const rawOrigins = environment.KIVORA_CUSTOMER_WEBAUTHN_ALLOWED_ORIGINS;

    if (!rpId || !rawOrigins || rpName.length > 64) {
      throw new ServiceUnavailableException('CUSTOMER WebAuthn is not configured.');
    }

    let rpUrl: URL;
    try {
      rpUrl = new URL(`https://${rpId}`);
    } catch {
      throw new ServiceUnavailableException('CUSTOMER WebAuthn configuration is invalid.');
    }

    if (
      rpUrl.hostname !== rpId ||
      (rpId !== 'localhost' && !rpId.includes('.')) ||
      rpUrl.pathname !== '/' ||
      rpUrl.port ||
      rpUrl.username ||
      rpUrl.password ||
      rpUrl.search ||
      rpUrl.hash ||
      !/^(localhost|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/.test(
        rpId,
      )
    ) {
      throw new ServiceUnavailableException('CUSTOMER WebAuthn configuration is invalid.');
    }

    const allowedOrigins = rawOrigins
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

    if (allowedOrigins.length === 0 || allowedOrigins.length > 10) {
      throw new ServiceUnavailableException('CUSTOMER WebAuthn configuration is invalid.');
    }

    for (const origin of allowedOrigins) {
      let parsed: URL;
      try {
        parsed = new URL(origin);
      } catch {
        throw new ServiceUnavailableException('CUSTOMER WebAuthn configuration is invalid.');
      }

      const localDevelopmentOrigin =
        parsed.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
      const originMatchesRpId = parsed.hostname === rpId || parsed.hostname.endsWith(`.${rpId}`);
      if (
        parsed.origin !== origin ||
        (!localDevelopmentOrigin && parsed.protocol !== 'https:') ||
        !originMatchesRpId ||
        parsed.username ||
        parsed.password
      ) {
        throw new ServiceUnavailableException('CUSTOMER WebAuthn configuration is invalid.');
      }
    }

    if (new Set(allowedOrigins).size !== allowedOrigins.length) {
      throw new ServiceUnavailableException('CUSTOMER WebAuthn configuration is invalid.');
    }

    return { rpName, rpId, allowedOrigins };
  }
}
