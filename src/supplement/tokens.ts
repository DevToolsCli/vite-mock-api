import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { TokenManagerApi, TokenSignOptions, TokenVerifyResult } from '../types.js';

export const DEFAULT_JWT_SECRET = 'vite-mock-api-dev-secret';
export const DEFAULT_ACCESS_EXPIRES_IN = 3600;
export const DEFAULT_REFRESH_EXPIRES_IN = 60 * 60 * 24 * 7;

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4;
  const padded = pad === 0 ? normalized : normalized + '='.repeat(4 - pad);
  return Buffer.from(padded, 'base64').toString('utf8');
}

function signHmacSha256(data: string, secret: string): string {
  return createHmac('sha256', secret)
    .update(data)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export function createTokenManager(
  defaultSecret = DEFAULT_JWT_SECRET,
  defaultExpiresIn = DEFAULT_ACCESS_EXPIRES_IN
): TokenManagerApi {
  let activeSecret = defaultSecret;
  let activeExpiresIn = defaultExpiresIn;
  const revokedTokens = new Set<string>();

  return {
    sign(payload: Record<string, unknown>, options: TokenSignOptions = {}): string {
      const secret = options.secret ?? activeSecret;
      const nowSec = Math.floor(Date.now() / 1000);
      const expiresIn = options.expiresIn ?? activeExpiresIn;

      const header = { alg: 'HS256', typ: 'JWT' };
      const claims: Record<string, unknown> = {
        ...payload,
        jti: typeof payload.jti === 'string' ? payload.jti : randomUUID(),
        iat: typeof payload.iat === 'number' ? payload.iat : nowSec,
      };
      if (options.type) {
        claims.tokenType = options.type;
      }
      if (expiresIn > 0 && payload.exp === undefined) {
        claims.exp = nowSec + expiresIn;
      }

      const encodedHeader = base64UrlEncode(JSON.stringify(header));
      const encodedPayload = base64UrlEncode(JSON.stringify(claims));
      const signingInput = `${encodedHeader}.${encodedPayload}`;
      const signature = signHmacSha256(signingInput, secret);
      return `${signingInput}.${signature}`;
    },

    verify(token: string, secret?: string): TokenVerifyResult {
      if (!token || typeof token !== 'string') {
        return { valid: false, reason: 'malformed' };
      }

      if (revokedTokens.has(token)) {
        return { valid: false, reason: 'revoked' };
      }

      const parts = token.split('.');
      if (parts.length !== 3) {
        return { valid: false, reason: 'malformed' };
      }

      const [encodedHeader, encodedPayload, providedSig] = parts;
      const expectedSig = signHmacSha256(`${encodedHeader}.${encodedPayload}`, secret ?? activeSecret);

      const providedBuf = Buffer.from(providedSig);
      const expectedBuf = Buffer.from(expectedSig);
      if (providedBuf.length !== expectedBuf.length || !timingSafeEqual(providedBuf, expectedBuf)) {
        return { valid: false, reason: 'invalid_signature' };
      }

      try {
        const parsed = JSON.parse(base64UrlDecode(encodedPayload)) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { valid: false, reason: 'malformed' };
        }
        if (typeof parsed.exp === 'number') {
          const nowSec = Math.floor(Date.now() / 1000);
          if (nowSec >= parsed.exp) {
            return { valid: false, payload: parsed, reason: 'expired' };
          }
        }
        return { valid: true, payload: parsed };
      } catch {
        return { valid: false, reason: 'malformed' };
      }
    },

    decode(token: string): Record<string, unknown> | null {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      try {
        const parsed = JSON.parse(base64UrlDecode(parts[1]));
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    },

    revoke(token: string): void {
      if (token) {
        revokedTokens.add(token);
      }
    },

    isRevoked(token: string): boolean {
      return revokedTokens.has(token);
    },

    reset(): void {
      revokedTokens.clear();
      activeSecret = defaultSecret;
      activeExpiresIn = defaultExpiresIn;
    },
  };
}
