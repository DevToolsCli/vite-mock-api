import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AuthConfig, MemoryConfig, MockLogger, ViteMockApiConfig, ViteMockApiOptions } from '../types.js';
import { parseJsonc } from './jsonc.js';

export const DEFAULT_ALIAS = '@api';
export const DEFAULT_MODE = 'mock';
export const DEFAULT_PACKAGE_JSON_KEY = 'viteMockApi';
export const DEFAULT_CONTROL_PREFIX = '/__mock__';

export const EXTERNAL_CONFIG_FILENAMES = [
  'vite-mock-api.config.ts',
  'vite-mock-api.config.mts',
  'vite-mock-api.config.mjs',
  'vite-mock-api.config.js',
  'vite-mock-api.jsonc',
  'vite-mock-api.json',
] as const;

export interface LoadedConfigSources {
  config: ViteMockApiConfig;
  packageJsonPath: string | null;
  configFilePath: string | null;
}

export type JsModuleLoader = (filePath: string) => Promise<unknown>;

export function defineMockConfig(config: ViteMockApiConfig): ViteMockApiConfig {
  return config;
}

export function normalizeAlias(alias?: string): string {
  const raw = (alias ?? DEFAULT_ALIAS).trim();
  if (!raw) return DEFAULT_ALIAS;
  if (raw.includes('..') || raw.startsWith('/') || raw.endsWith('/') || /\s/.test(raw)) {
    throw new Error(
      `[vite-mock-api] Invalid alias "${raw}". Use a package-style name such as "@api" or "@acme/api".`
    );
  }
  const segments = raw.split('/');
  if (segments.length > 2 || segments.some((seg) => !seg || !/^[@a-zA-Z0-9._-]+$/.test(seg))) {
    throw new Error(
      `[vite-mock-api] Invalid alias "${raw}". Only simple package names (e.g. "@api", "@org/api") are allowed.`
    );
  }
  return raw;
}

export function normalizePrefix(prefix?: string): string {
  if (!prefix) return '';
  const trimmed = prefix.trim();
  if (!trimmed || trimmed === '/') return '';
  const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return withLeading.replace(/\/+$/, '');
}

/**
 * Walks upward from `startDir` (with fallback to `process.cwd()`) to find the nearest
 * `package.json` containing `key`. If none contains `key`, returns the nearest `package.json`
 * path so it can still be watched for live edits.
 */
export function loadPackageJsonConfig(
  startDir: string,
  key = DEFAULT_PACKAGE_JSON_KEY,
  logger?: MockLogger
): { config: Partial<ViteMockApiConfig>; packageJsonPath: string | null } {
  const candidates = [resolve(startDir), resolve(process.cwd())];
  const visited = new Set<string>();
  let nearestPackageJson: string | null = null;

  for (const base of candidates) {
    let current = base;
    while (!visited.has(current)) {
      visited.add(current);
      const pkgPath = join(current, 'package.json');
      if (existsSync(pkgPath)) {
        if (!nearestPackageJson) {
          nearestPackageJson = pkgPath;
        }
        try {
          const raw = readFileSync(pkgPath, 'utf8');
          const parsed = JSON.parse(raw) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object' && key in parsed) {
            const section = parsed[key];
            if (section && typeof section === 'object' && !Array.isArray(section)) {
              return {
                config: section as Partial<ViteMockApiConfig>,
                packageJsonPath: pkgPath,
              };
            }
            logger?.warn(
              `[vite-mock-api] "${key}" in ${pkgPath} must be a JSON object. Ignoring invalid value.`
            );
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logger?.warn(`[vite-mock-api] Could not read ${pkgPath}: ${message}`);
        }
      }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }

  return { config: {}, packageJsonPath: nearestPackageJson };
}

export function resolveExternalConfigPath(
  rootDir: string,
  configFile?: string | false
): string | null {
  if (configFile === false) {
    return null;
  }

  if (typeof configFile === 'string' && configFile.trim()) {
    const resolved = isAbsolute(configFile) ? configFile : resolve(rootDir, configFile);
    if (!existsSync(resolved)) {
      throw new Error(`[vite-mock-api] Config file not found: ${resolved}`);
    }
    return resolved;
  }

  for (const filename of EXTERNAL_CONFIG_FILENAMES) {
    const candidate = resolve(rootDir, filename);
    if (existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

export async function loadExternalConfigFile(
  filePath: string,
  jsLoader?: JsModuleLoader
): Promise<Partial<ViteMockApiConfig>> {
  const ext = extname(filePath).toLowerCase();

  if (ext === '.json' || ext === '.jsonc') {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = parseJsonc<unknown>(raw, filePath);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`[vite-mock-api] Config file ${filePath} must contain a JSON object.`);
    }
    return parsed as Partial<ViteMockApiConfig>;
  }

  if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.ts' || ext === '.mts') {
    let mod: unknown;
    if (jsLoader) {
      mod = await jsLoader(filePath);
    } else {
      const url = `${pathToFileURL(filePath).href}?t=${Date.now()}`;
      mod = await import(url);
    }
    const exported =
      mod && typeof mod === 'object' && 'default' in (mod as Record<string, unknown>)
        ? (mod as Record<string, unknown>).default
        : mod;

    const resolved =
      typeof exported === 'function' ? await (exported as () => unknown)() : exported;

    if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) {
      throw new Error(
        `[vite-mock-api] Config file ${filePath} must export an object (or a function returning an object).`
      );
    }
    return resolved as Partial<ViteMockApiConfig>;
  }

  throw new Error(
    `[vite-mock-api] Unsupported config file extension "${ext}" (${filePath}). Use .json, .jsonc, .js, .mjs, or .ts.`
  );
}

function mergeAuthConfig(base?: AuthConfig, override?: AuthConfig): AuthConfig | undefined {
  if (!base && !override) return undefined;
  if (!base) return { ...override };
  if (!override) return { ...base };
  return {
    ...base,
    ...override,
    login: override.login !== undefined ? { ...base.login, ...override.login } : base.login,
    refresh: override.refresh !== undefined ? { ...base.refresh, ...override.refresh } : base.refresh,
    logout: override.logout !== undefined ? { ...base.logout, ...override.logout } : base.logout,
    me: override.me !== undefined ? { ...base.me, ...override.me } : base.me,
    unauthorized:
      override.unauthorized !== undefined
        ? { ...base.unauthorized, ...override.unauthorized }
        : base.unauthorized,
    protectedRoutes: override.protectedRoutes ?? base.protectedRoutes,
    publicRoutes: override.publicRoutes ?? base.publicRoutes,
  };
}

function mergeMemoryConfig(base?: MemoryConfig, override?: MemoryConfig): MemoryConfig | undefined {
  if (!base && !override) return undefined;
  if (!base) return { ...override };
  if (!override) return { ...base };
  return {
    collections: {
      ...(base.collections ?? {}),
      ...(override.collections ?? {}),
    },
    state: {
      ...(base.state ?? {}),
      ...(override.state ?? {}),
    },
  };
}

export function mergeConfigs(
  ...configs: Array<Partial<ViteMockApiConfig> | undefined>
): ViteMockApiConfig {
  let result: ViteMockApiConfig = {};

  for (const cfg of configs) {
    if (!cfg) continue;

    result = {
      ...result,
      ...cfg,
      headers:
        result.headers || cfg.headers
          ? { ...(result.headers ?? {}), ...(cfg.headers ?? {}) }
          : undefined,
      auth: mergeAuthConfig(result.auth, cfg.auth),
      memory: mergeMemoryConfig(result.memory, cfg.memory),
      routes:
        result.routes || cfg.routes
          ? { ...(result.routes ?? {}), ...(cfg.routes ?? {}) }
          : undefined,
      errors:
        cfg.errors !== undefined
          ? [...(result.errors ?? []), ...cfg.errors]
          : result.errors,
      scenarios:
        result.scenarios || cfg.scenarios
          ? { ...(result.scenarios ?? {}), ...(cfg.scenarios ?? {}) }
          : undefined,
      passthrough:
        cfg.passthrough !== undefined
          ? [...(result.passthrough ?? []), ...cfg.passthrough]
          : result.passthrough,
      handlers:
        result.handlers || cfg.handlers
          ? { ...(result.handlers ?? {}), ...(cfg.handlers ?? {}) }
          : undefined,
    };
  }

  return result;
}

export async function loadResolvedMockConfig(
  rootDir: string,
  options: ViteMockApiOptions,
  jsLoader?: JsModuleLoader,
  logger?: MockLogger
): Promise<LoadedConfigSources> {
  const pkgKey = options.packageJsonKey ?? DEFAULT_PACKAGE_JSON_KEY;
  const { config: pkgConfig, packageJsonPath } = loadPackageJsonConfig(rootDir, pkgKey, logger);

  const configFilePath = resolveExternalConfigPath(rootDir, options.configFile);
  let externalConfig: Partial<ViteMockApiConfig> = {};

  if (configFilePath) {
    try {
      externalConfig = await loadExternalConfigFile(configFilePath, jsLoader);
    } catch (err) {
      if (typeof options.configFile === 'string') {
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      logger?.warn(message);
    }
  }

  // Strip plugin-only loader meta keys before merging
  const { configFile: _cf, packageJsonKey: _pk, ...inlineConfig } = options;

  const merged = mergeConfigs(pkgConfig, externalConfig, inlineConfig);

  return {
    config: merged,
    packageJsonPath,
    configFilePath,
  };
}
