import type { ParsedRequest } from '../http/request.js';
import { type CompiledPathMatcher, compileRoutePattern } from '../openapi/matcher.js';
import type { ErrorRuleConfig } from '../types.js';
import { getNestedValue } from './templates.js';

interface CompiledErrorRule {
  id: string;
  config: ErrorRuleConfig;
  matcher: CompiledPathMatcher;
}

export interface ErrorRuleEngine {
  matchesAnyPath(method: string, pathname: string): boolean;
  evaluate(
    req: ParsedRequest,
    extraRules?: ErrorRuleConfig[]
  ): { rule: ErrorRuleConfig; params: Record<string, string> } | null;
  reset(): void;
}

function matchesWhenCondition(req: ParsedRequest, when?: Record<string, unknown>): boolean {
  if (!when) return true;

  for (const [key, expected] of Object.entries(when)) {
    const dotIdx = key.indexOf('.');
    if (dotIdx === -1) continue;
    const scope = key.slice(0, dotIdx);
    const field = key.slice(dotIdx + 1);

    let actual: unknown;
    switch (scope) {
      case 'query':
        actual = getNestedValue(req.query, field);
        break;
      case 'header':
      case 'headers':
        actual = req.headers[field.toLowerCase()];
        break;
      case 'cookie':
      case 'cookies':
        actual = getNestedValue(req.cookies, field);
        break;
      case 'body':
        actual = getNestedValue(req.body, field);
        break;
      default:
        actual = undefined;
    }

    if (actual !== expected && String(actual) !== String(expected)) {
      return false;
    }
  }

  return true;
}

export function createErrorRuleEngine(baseRules: ErrorRuleConfig[] = []): ErrorRuleEngine {
  const triggerCounts = new Map<string, number>();

  const compileList = (rules: ErrorRuleConfig[], prefix: string): CompiledErrorRule[] =>
    rules.map((rule, idx) => ({
      id: `${prefix}:${idx}:${rule.match}`,
      config: rule,
      matcher: compileRoutePattern(rule.match),
    }));

  const compiledBase = compileList(baseRules, 'base');

  return {
    matchesAnyPath(method: string, pathname: string): boolean {
      return compiledBase.some((r) => Boolean(r.matcher.match(method, pathname)));
    },

    evaluate(
      req: ParsedRequest,
      extraRules?: ErrorRuleConfig[]
    ): { rule: ErrorRuleConfig; params: Record<string, string> } | null {
      // Scenario error rules take precedence over base error rules
      const allRules = [
        ...(extraRules ? compileList(extraRules, 'scenario') : []),
        ...compiledBase,
      ];

      for (const entry of allRules) {
        const matched = entry.matcher.match(req.method, req.path);
        if (!matched) continue;

        if (!matchesWhenCondition(req, entry.config.when)) {
          continue;
        }

        if (typeof entry.config.times === 'number') {
          const used = triggerCounts.get(entry.id) ?? 0;
          if (used >= entry.config.times) {
            continue;
          }
          triggerCounts.set(entry.id, used + 1);
        }

        if (typeof entry.config.rate === 'number') {
          const clamped = Math.max(0, Math.min(1, entry.config.rate));
          if (Math.random() >= clamped) {
            continue;
          }
        }

        return { rule: entry.config, params: matched.params };
      }

      return null;
    },

    reset(): void {
      triggerCounts.clear();
    },
  };
}
