import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DEFAULT_ALIAS, normalizeAlias, normalizePrefix } from '../config/load-config.js';
import type { MockLogger, OpenApiDocument, OpenApiMeta } from '../types.js';
import { type CompiledPathMatcher, compileRoutePattern } from './matcher.js';

const OPENAPI_HTTP_METHODS = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
]);

export interface CompiledOpenApiOperation {
  method: string;
  pathTemplate: string;
  matcher: CompiledPathMatcher;
  operation: Record<string, unknown>;
  pathItem: Record<string, unknown>;
}

export interface LoadedOpenApiState {
  mode: 'auto-openapi' | 'standalone' | 'none';
  alias: string;
  document: OpenApiDocument | null;
  meta: OpenApiMeta | null;
  specPath: string | null;
  metaPath: string | null;
  prefixes: string[];
  operations: CompiledOpenApiOperation[];
  pathTemplates: CompiledPathMatcher[];
}

export function findAutoOpenApiPackageDir(startDir: string, alias: string): string | null {
  const aliasSegments = alias.split('/');
  const candidates = [resolve(startDir), resolve(process.cwd())];
  const visited = new Set<string>();

  for (const base of candidates) {
    let current = base;
    while (!visited.has(current)) {
      visited.add(current);
      const pkgDir = join(current, 'node_modules', ...aliasSegments);
      if (existsSync(join(pkgDir, 'openapi.json'))) {
        return pkgDir;
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  return null;
}

function applyStandalonePrefix(pathKey: string, proxyPrefix: string): string {
  const normalizedPath = pathKey.startsWith('/') ? pathKey : `/${pathKey}`;
  if (!proxyPrefix) return normalizedPath;
  if (normalizedPath === proxyPrefix || normalizedPath.startsWith(`${proxyPrefix}/`)) {
    return normalizedPath;
  }
  return `${proxyPrefix}${normalizedPath}`;
}

export function compileOpenApiDocument(
  doc: OpenApiDocument,
  standalonePrefix = ''
): { operations: CompiledOpenApiOperation[]; pathTemplates: CompiledPathMatcher[] } {
  const operations: CompiledOpenApiOperation[] = [];
  const pathTemplates: CompiledPathMatcher[] = [];

  if (!doc.paths || typeof doc.paths !== 'object') {
    return { operations, pathTemplates };
  }

  for (const [rawPathKey, rawPathItem] of Object.entries(doc.paths)) {
    if (!rawPathItem || typeof rawPathItem !== 'object') continue;
    const pathItem = rawPathItem as Record<string, unknown>;
    const fullPath = applyStandalonePrefix(rawPathKey, standalonePrefix);
    const pathMatcher = compileRoutePattern(fullPath);
    pathTemplates.push(pathMatcher);

    for (const [key, value] of Object.entries(pathItem)) {
      const lowerKey = key.toLowerCase();
      if (!OPENAPI_HTTP_METHODS.has(lowerKey)) continue;
      if (!value || typeof value !== 'object') continue;

      const method = lowerKey.toUpperCase();
      operations.push({
        method,
        pathTemplate: fullPath,
        matcher: compileRoutePattern(`${method} ${fullPath}`),
        operation: value as Record<string, unknown>,
        pathItem,
      });
    }
  }

  operations.sort((a, b) => b.matcher.specificity - a.matcher.specificity);
  pathTemplates.sort((a, b) => b.specificity - a.specificity);

  return { operations, pathTemplates };
}

function validateMeta(raw: unknown, metaPath: string, logger?: MockLogger): OpenApiMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    logger?.warn(`[vite-mock-api] Invalid meta.json at ${metaPath}: expected a JSON object.`);
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1) {
    logger?.warn(
      `[vite-mock-api] Unsupported meta.json schemaVersion "${String(obj.schemaVersion)}" at ${metaPath}. Expected schemaVersion: 1.`
    );
    return null;
  }
  return obj as unknown as OpenApiMeta;
}

export function loadOpenApiState(options: {
  rootDir: string;
  alias?: string;
  spec?: string | OpenApiDocument;
  proxyPrefix?: string;
  logger?: MockLogger;
}): LoadedOpenApiState {
  const alias = normalizeAlias(options.alias ?? DEFAULT_ALIAS);
  const { rootDir, spec, logger } = options;

  // Mode 2: Standalone spec (explicit path or inline object)
  if (spec !== undefined) {
    const standalonePrefix = normalizePrefix(options.proxyPrefix);

    if (typeof spec === 'string') {
      const specPath = isAbsolute(spec) ? spec : resolve(rootDir, spec);
      if (!existsSync(specPath)) {
        logger?.warn(`[vite-mock-api] Standalone OpenAPI spec not found at ${specPath}.`);
        return {
          mode: 'standalone',
          alias,
          document: null,
          meta: null,
          specPath,
          metaPath: null,
          prefixes: standalonePrefix ? [standalonePrefix] : [],
          operations: [],
          pathTemplates: [],
        };
      }
      try {
        const document = JSON.parse(readFileSync(specPath, 'utf8')) as OpenApiDocument;
        const { operations, pathTemplates } = compileOpenApiDocument(document, standalonePrefix);
        return {
          mode: 'standalone',
          alias,
          document,
          meta: null,
          specPath,
          metaPath: null,
          prefixes: standalonePrefix ? [standalonePrefix] : [],
          operations,
          pathTemplates,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger?.error(`[vite-mock-api] Failed to parse OpenAPI spec ${specPath}: ${message}`);
        return {
          mode: 'standalone',
          alias,
          document: null,
          meta: null,
          specPath,
          metaPath: null,
          prefixes: standalonePrefix ? [standalonePrefix] : [],
          operations: [],
          pathTemplates: [],
        };
      }
    }

    const { operations, pathTemplates } = compileOpenApiDocument(spec, standalonePrefix);
    return {
      mode: 'standalone',
      alias,
      document: spec,
      meta: null,
      specPath: null,
      metaPath: null,
      prefixes: standalonePrefix ? [standalonePrefix] : [],
      operations,
      pathTemplates,
    };
  }

  // Mode 1: Auto-discovery from @dev_tools_cli/auto-openapi in node_modules/<alias>
  const pkgDir = findAutoOpenApiPackageDir(rootDir, alias);
  if (!pkgDir) {
    logger?.warn(
      `[vite-mock-api] Could not find "node_modules/${alias}/openapi.json". Run "npx auto-openapi" or configure the "spec" option.`
    );
    return {
      mode: 'none',
      alias,
      document: null,
      meta: null,
      specPath: null,
      metaPath: null,
      prefixes: [],
      operations: [],
      pathTemplates: [],
    };
  }

  const specPath = join(pkgDir, 'openapi.json');
  const metaPath = join(pkgDir, 'meta.json');

  let meta: OpenApiMeta | null = null;
  if (existsSync(metaPath)) {
    try {
      const parsedMeta = JSON.parse(readFileSync(metaPath, 'utf8'));
      meta = validateMeta(parsedMeta, metaPath, logger);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger?.warn(`[vite-mock-api] Failed to read ${metaPath}: ${message}`);
    }
  }

  let document: OpenApiDocument | null = null;
  try {
    document = JSON.parse(readFileSync(specPath, 'utf8')) as OpenApiDocument;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger?.error(`[vite-mock-api] Failed to parse ${specPath}: ${message}`);
    return {
      mode: 'auto-openapi',
      alias,
      document: null,
      meta,
      specPath,
      metaPath: existsSync(metaPath) ? metaPath : null,
      prefixes: [],
      operations: [],
      pathTemplates: [],
    };
  }

  // Per contract: paths in auto-openapi's openapi.json ALREADY include proxyPrefix + service prefix.
  const { operations, pathTemplates } = compileOpenApiDocument(document, '');

  const prefixes = meta?.apis
    ? meta.apis
        .map((a) => normalizePrefix(a.prefix))
        .filter((p) => p.length > 0)
    : [];

  return {
    mode: 'auto-openapi',
    alias,
    document,
    meta,
    specPath,
    metaPath: existsSync(metaPath) ? metaPath : null,
    prefixes,
    operations,
    pathTemplates,
  };
}
