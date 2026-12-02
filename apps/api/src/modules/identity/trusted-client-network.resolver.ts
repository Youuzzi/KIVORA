import { Injectable } from '@nestjs/common';

interface IpAddress {
  kind(): 'ipv4' | 'ipv6';
  toByteArray(): number[];
  toString(): string;
}

interface IpAddressModule {
  process(input: string): IpAddress;
  parseCIDR(input: string): [IpAddress, number];
  fromByteArray(bytes: number[]): IpAddress;
}

const ipaddr = require('ipaddr.js') as IpAddressModule;

function maskAddress(address: IpAddress, prefix: number): string {
  const maskedBytes = address.toByteArray().map((byte, index) => {
    const remainingBits = prefix - index * 8;
    if (remainingBits >= 8) {
      return byte;
    }
    if (remainingBits <= 0) {
      return 0;
    }
    return byte & (0xff << (8 - remainingBits));
  });

  return ipaddr.fromByteArray(maskedBytes).toString();
}

@Injectable()
export class TrustedClientNetworkResolver {
  static parseTrustedProxyCidrs(rawValue: string | undefined): string[] {
    if (!rawValue || rawValue.trim() === '') {
      return [];
    }

    const entries = rawValue.split(',').map((entry) => entry.trim());
    if (entries.some((entry) => entry.length === 0)) {
      throw new Error('KIVORA_TRUSTED_PROXY_CIDRS contains an empty network entry.');
    }

    const normalized = entries.map((entry) => {
      if (!entry.includes('/')) {
        throw new Error('Trusted proxy entries must be explicit CIDR networks.');
      }

      let address: IpAddress;
      let prefix: number;
      try {
        [address, prefix] = ipaddr.parseCIDR(entry);
      } catch {
        throw new Error(`KIVORA_TRUSTED_PROXY_CIDRS contains an invalid CIDR: ${entry}`);
      }

      const maximumPrefix = address.kind() === 'ipv4' ? 32 : 128;
      if (!Number.isInteger(prefix) || prefix < 1 || prefix > maximumPrefix) {
        throw new Error('Trusted proxy CIDRs must not include universal or invalid networks.');
      }

      return `${maskAddress(address, prefix)}/${prefix}`;
    });

    return [...new Set(normalized)];
  }

  resolveClientNetwork(clientIp: string): string {
    if (typeof clientIp !== 'string' || clientIp.length === 0 || clientIp !== clientIp.trim()) {
      throw new Error('A trusted client IP address is required for rate limiting.');
    }

    let address: IpAddress;
    try {
      address = ipaddr.process(clientIp);
    } catch {
      throw new Error('The trusted client IP address is invalid.');
    }

    const prefix = address.kind() === 'ipv4' ? 24 : 64;
    return `${maskAddress(address, prefix)}/${prefix}`;
  }
}
