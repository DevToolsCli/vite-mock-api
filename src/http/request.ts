import type { IncomingMessage } from 'node:http';
import { normalizePathname } from '../openapi/matcher.js';
import { parseCookieHeader } from './cookies.js';

export interface ParsedRequest {
  req: IncomingMessage;
  method: string;
  url: URL;
  path: string;
  query: Record<string, string | string[]>;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  rawBody: string;
  body: unknown;
}

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB safety limit for mock server

function readRawBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const method = (req.method ?? 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') {
      resolve('');
      return;
    }

    // If a prior middleware already parsed req.body
    const maybeReq = req as IncomingMessage & { body?: unknown };
    if (maybeReq.body !== undefined) {
      resolve(typeof maybeReq.body === 'string' ? maybeReq.body : JSON.stringify(maybeReq.body));
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes <= MAX_BODY_BYTES) {
        chunks.push(buf);
      }
    });

    req.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });

    req.on('error', (err) => {
      reject(err);
    });
  });
}

function parseBody(rawBody: string, contentType: string | undefined): unknown {
  if (!rawBody) return undefined;
  const ct = (contentType ?? '').toLowerCase();

  if (ct.includes('application/json') || ct.includes('+json')) {
    try {
      return JSON.parse(rawBody);
    } catch {
      return rawBody;
    }
  }

  if (ct.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(rawBody);
    const obj: Record<string, string | string[]> = {};
    for (const [k, v] of params.entries()) {
      const existing = obj[k];
      if (existing === undefined) {
        obj[k] = v;
      } else if (Array.isArray(existing)) {
        existing.push(v);
      } else {
        obj[k] = [existing, v];
      }
    }
    return obj;
  }

  // Opportunistic JSON parse when content-type is omitted
  const trimmed = rawBody.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return rawBody;
    }
  }

  return rawBody;
}

export function normalizeHeaders(
  rawHeaders: IncomingMessage['headers']
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (value === undefined) continue;
    headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
  }
  return headers;
}

export function parseQueryParams(url: URL): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of url.searchParams.entries()) {
    const existing = query[key];
    if (existing === undefined) {
      query[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      query[key] = [existing, value];
    }
  }
  return query;
}

export function parseRequestHead(req: IncomingMessage): Omit<ParsedRequest, 'rawBody' | 'body'> {
  const method = (req.method ?? 'GET').toUpperCase();
  const host = req.headers.host ?? 'localhost';
  const rawUrl = req.url ?? '/';
  const url = new URL(rawUrl, `http://${host}`);
  const path = normalizePathname(url.pathname);
  const query = parseQueryParams(url);
  const headers = normalizeHeaders(req.headers);
  const cookies = parseCookieHeader(headers.cookie);

  return {
    req,
    method,
    url,
    path,
    query,
    headers,
    cookies,
  };
}

export async function readParsedRequestBody(
  head: Omit<ParsedRequest, 'rawBody' | 'body'>
): Promise<ParsedRequest> {
  const rawBody = await readRawBody(head.req);
  const body = parseBody(rawBody, head.headers['content-type']);
  return {
    ...head,
    rawBody,
    body,
  };
}
