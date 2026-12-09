import { randomUUID } from 'node:crypto';
import type { AuthInfo } from '../types.js';

export interface TemplateContext {
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  headers: Record<string, string>;
  cookies: Record<string, string>;
  body: unknown;
  auth: AuthInfo | null;
  state: Record<string, unknown>;
}

export function getNestedValue(source: unknown, dottedPath: string): unknown {
  if (!dottedPath) return source;
  const parts = dottedPath.split('.');
  let current: unknown = source;
  for (const part of parts) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function resolveExpression(expr: string, ctx: TemplateContext): unknown {
  const key = expr.trim();
  if (key === 'uuid') return randomUUID();
  if (key === 'now') return new Date().toISOString();
  if (key === 'timestamp') return Date.now();

  const dotIdx = key.indexOf('.');
  const root = dotIdx === -1 ? key : key.slice(0, dotIdx);
  const rest = dotIdx === -1 ? '' : key.slice(dotIdx + 1);

  switch (root) {
    case 'params':
      return getNestedValue(ctx.params, rest);
    case 'query':
      return getNestedValue(ctx.query, rest);
    case 'headers':
    case 'header':
      return rest ? ctx.headers[rest.toLowerCase()] : ctx.headers;
    case 'cookies':
    case 'cookie':
      return getNestedValue(ctx.cookies, rest);
    case 'body':
      return getNestedValue(ctx.body, rest);
    case 'auth':
      return getNestedValue(ctx.auth?.payload ?? null, rest);
    case 'state':
      return getNestedValue(ctx.state, rest);
    default:
      return undefined;
  }
}

const EXACT_PLACEHOLDER_RE = /^\{\{\s*([^{}]+?)\s*\}\}$/;
const INLINE_PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function interpolateTemplates<T>(value: T, ctx: TemplateContext): T {
  if (typeof value === 'string') {
    const exactMatch = EXACT_PLACEHOLDER_RE.exec(value);
    if (exactMatch) {
      const resolved = resolveExpression(exactMatch[1], ctx);
      return (resolved !== undefined ? resolved : value) as T;
    }

    if (!value.includes('{{')) return value;

    const replaced = value.replace(INLINE_PLACEHOLDER_RE, (full, expr: string) => {
      const resolved = resolveExpression(expr, ctx);
      if (resolved === undefined) return full;
      if (resolved === null) return 'null';
      if (typeof resolved === 'object') return JSON.stringify(resolved);
      return String(resolved);
    });
    return replaced as T;
  }

  if (Array.isArray(value)) {
    return value.map((item) => interpolateTemplates(item, ctx)) as T;
  }

  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = interpolateTemplates(v, ctx);
    }
    return out as T;
  }

  return value;
}
