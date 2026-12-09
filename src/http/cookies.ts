import type { ClearCookieDirective, CookieOptions } from '../types.js';

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;

  const pairs = header.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    if (!name) continue;
    let rawValue = pair.slice(eqIdx + 1).trim();
    if (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
      rawValue = rawValue.slice(1, -1);
    }
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }

  return cookies;
}

export function serializeSetCookie(
  name: string,
  value: string,
  options: CookieOptions = {}
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];

  const path = options.path ?? '/';
  if (path) {
    parts.push(`Path=${path}`);
  }
  if (options.domain) {
    parts.push(`Domain=${options.domain}`);
  }
  if (typeof options.maxAge === 'number' && Number.isFinite(options.maxAge)) {
    parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  }
  if (options.expires) {
    const date = options.expires instanceof Date ? options.expires : new Date(options.expires);
    if (!Number.isNaN(date.getTime())) {
      parts.push(`Expires=${date.toUTCString()}`);
    }
  }
  // Default httpOnly to true so mock cookies behave safely out of the box
  if (options.httpOnly ?? true) {
    parts.push('HttpOnly');
  }
  if (options.secure) {
    parts.push('Secure');
  }
  const sameSite = options.sameSite ?? 'Lax';
  if (sameSite) {
    parts.push(`SameSite=${sameSite}`);
  }
  if (options.partitioned) {
    parts.push('Partitioned');
  }

  return parts.join('; ');
}

export function serializeClearCookie(directive: string | ClearCookieDirective): string {
  const opts: ClearCookieDirective =
    typeof directive === 'string' ? { name: directive } : directive;

  return serializeSetCookie(opts.name, '', {
    path: opts.path ?? '/',
    domain: opts.domain,
    sameSite: opts.sameSite ?? 'Lax',
    secure: opts.secure,
    httpOnly: opts.httpOnly ?? true,
    maxAge: 0,
    expires: new Date(0),
  });
}
