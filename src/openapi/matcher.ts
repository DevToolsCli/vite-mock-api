const HTTP_METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'ALL',
  '*',
]);

export interface ParsedRoutePattern {
  method: string | null; // null or 'ALL' matches any HTTP method
  pathPattern: string;
}

export interface CompiledPathMatcher {
  readonly pattern: string;
  readonly method: string | null;
  readonly specificity: number;
  match(method: string, pathname: string): { params: Record<string, string> } | null;
  matchPath(pathname: string): { params: Record<string, string> } | null;
}

type Segment =
  | { kind: 'static'; value: string }
  | { kind: 'param'; name: string }
  | { kind: 'wildcard' }
  | { kind: 'globstar' };

export function normalizePathname(pathname: string): string {
  const clean = pathname.split('?')[0].trim();
  if (!clean || clean === '/') return '/';
  const withLeading = clean.startsWith('/') ? clean : `/${clean}`;
  return withLeading.length > 1 ? withLeading.replace(/\/+$/, '') : withLeading;
}

export function parseRoutePattern(pattern: string): ParsedRoutePattern {
  const trimmed = pattern.trim();
  const spaceIdx = trimmed.indexOf(' ');
  if (spaceIdx > 0) {
    const maybeMethod = trimmed.slice(0, spaceIdx).toUpperCase();
    if (HTTP_METHODS.has(maybeMethod)) {
      const pathPart = trimmed.slice(spaceIdx + 1).trim();
      return {
        method: maybeMethod === 'ALL' || maybeMethod === '*' ? null : maybeMethod,
        pathPattern: normalizePathname(pathPart),
      };
    }
  }
  return {
    method: null,
    pathPattern: normalizePathname(trimmed),
  };
}

function compileSegments(pathPattern: string): { segments: Segment[]; specificity: number } {
  const normalized = normalizePathname(pathPattern);
  if (normalized === '/') {
    return { segments: [], specificity: 100 };
  }

  const rawParts = normalized.slice(1).split('/');
  const segments: Segment[] = [];
  let specificity = 0;

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    const isLast = i === rawParts.length - 1;

    if (part === '**' || (part === '*' && isLast)) {
      segments.push({ kind: 'globstar' });
      specificity += 1;
    } else if (part === '*') {
      segments.push({ kind: 'wildcard' });
      specificity += 5;
    } else if (part.startsWith('{') && part.endsWith('}') && part.length > 2) {
      segments.push({ kind: 'param', name: part.slice(1, -1) });
      specificity += 20;
    } else if (part.startsWith(':') && part.length > 1) {
      segments.push({ kind: 'param', name: part.slice(1) });
      specificity += 20;
    } else {
      segments.push({ kind: 'static', value: part });
      specificity += 100;
    }
  }

  return { segments, specificity };
}

function matchSegments(
  segments: Segment[],
  pathParts: string[]
): Record<string, string> | null {
  const params: Record<string, string> = {};

  if (segments.length === 0) {
    return pathParts.length === 0 ? params : null;
  }

  let sIdx = 0;
  let pIdx = 0;

  while (sIdx < segments.length) {
    const seg = segments[sIdx];

    if (seg.kind === 'globstar') {
      // Matches zero or more remaining segments when at the end
      if (sIdx === segments.length - 1) {
        return params;
      }
      // Try matching rest of segments from any subsequent position
      const restSegments = segments.slice(sIdx + 1);
      for (let nextP = pIdx; nextP <= pathParts.length; nextP++) {
        const sub = matchSegments(restSegments, pathParts.slice(nextP));
        if (sub) {
          return { ...params, ...sub };
        }
      }
      return null;
    }

    if (pIdx >= pathParts.length) {
      return null;
    }

    const currentPart = pathParts[pIdx];

    if (seg.kind === 'static') {
      if (seg.value !== currentPart) {
        return null;
      }
    } else if (seg.kind === 'param') {
      try {
        params[seg.name] = decodeURIComponent(currentPart);
      } catch {
        params[seg.name] = currentPart;
      }
    }
    // 'wildcard' matches any single non-empty segment

    sIdx++;
    pIdx++;
  }

  return pIdx === pathParts.length ? params : null;
}

export function compileRoutePattern(pattern: string): CompiledPathMatcher {
  const { method, pathPattern } = parseRoutePattern(pattern);
  const { segments, specificity } = compileSegments(pathPattern);
  const methodBonus = method ? 10 : 0;

  const matchPath = (pathname: string): { params: Record<string, string> } | null => {
    const normalized = normalizePathname(pathname);
    const pathParts = normalized === '/' ? [] : normalized.slice(1).split('/');
    const params = matchSegments(segments, pathParts);
    return params ? { params } : null;
  };

  return {
    pattern,
    method,
    specificity: specificity + methodBonus,
    matchPath,
    match(reqMethod: string, pathname: string) {
      if (method && method !== reqMethod.toUpperCase()) {
        return null;
      }
      return matchPath(pathname);
    },
  };
}
