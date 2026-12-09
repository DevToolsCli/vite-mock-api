import { existsSync, watch, type FSWatcher } from 'node:fs';
import { dirname, basename } from 'node:path';
import type { Plugin, PreviewServer, ResolvedConfig, ViteDevServer } from 'vite';
import {
  DEFAULT_MODE,
  defineMockConfig,
  loadResolvedMockConfig,
  type JsModuleLoader,
} from './config/load-config.js';
import { createMockEngine, type MockEngine } from './engine.js';
import type { MockLogger, ViteMockApiOptions } from './types.js';

export { defineMockConfig } from './config/load-config.js';
export { createMockEngine, type MockEngine } from './engine.js';
export { parseCookieHeader, serializeClearCookie, serializeSetCookie } from './http/cookies.js';
export { createTokenManager } from './supplement/tokens.js';
export { createMockStore } from './supplement/store.js';
export { generateFromSchema, generateOpenApiResponse } from './openapi/generator.js';
export { compileRoutePattern } from './openapi/matcher.js';
export { loadOpenApiState } from './openapi/loader.js';
export type {
  AuthConfig,
  AuthCookieConfig,
  AuthCredentialRule,
  AuthInfo,
  AuthLoginConfig,
  AuthLogoutConfig,
  AuthMeConfig,
  AuthRefreshConfig,
  ClearCookieDirective,
  CookieDirective,
  CookieOptions,
  DelayConfig,
  ErrorRuleConfig,
  GeneratedOpenApiResponse,
  LogMode,
  MemoryCollectionConfig,
  MemoryConfig,
  MockCollectionApi,
  MockContext,
  MockHandler,
  MockLogger,
  MockResponse,
  MockStoreApi,
  OpenApiDocument,
  OpenApiMeta,
  OpenApiMetaApi,
  RequestHistoryEntry,
  ResponseSource,
  RouteOverrideConfig,
  ScenarioConfig,
  TokenManagerApi,
  TokenSignOptions,
  TokenVerifyResult,
  ViteMockApiConfig,
  ViteMockApiOptions,
} from './types.js';

function isMockModeActive(
  viteMode: string,
  enabledOption: boolean | undefined,
  modeOption: string | string[] | undefined
): boolean {
  if (typeof enabledOption === 'boolean') {
    return enabledOption;
  }
  const allowedModes = Array.isArray(modeOption)
    ? modeOption
    : [modeOption ?? DEFAULT_MODE];
  return allowedModes.includes(viteMode);
}

function createDebouncedWatcher(
  filePath: string,
  onChange: () => void,
  debounceMs = 120
): FSWatcher | null {
  const dir = dirname(filePath);
  const targetName = basename(filePath);
  if (!existsSync(dir)) return null;

  let timer: NodeJS.Timeout | null = null;
  try {
    return watch(dir, { persistent: false }, (_eventType, changedFilename) => {
      if (changedFilename && changedFilename !== targetName) {
        return;
      }
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        onChange();
      }, debounceMs);
    });
  } catch {
    return null;
  }
}

/**
 * Vite plugin that serves OpenAPI mocks plus a declarative supplement layer
 * (auth, JWT tokens, HttpOnly cookies, in-memory CRUD, errors, headers, scenarios)
 * directly from Vite's HTTP server when running in `--mode mock`.
 */
export function viteMockApi(options: ViteMockApiOptions = {}): Plugin {
  let viteConfig: ResolvedConfig | null = null;
  let active = false;
  let rootDir = options.root ?? process.cwd();
  let engine: MockEngine | null = null;
  let watchers: FSWatcher[] = [];

  const cleanupWatchers = () => {
    for (const w of watchers) {
      try {
        w.close();
      } catch {
        // ignore close errors
      }
    }
    watchers = [];
  };

  const makeLogger = (cfg: ResolvedConfig | null): MockLogger => ({
    info: (msg) => (cfg ? cfg.logger.info(msg) : console.log(msg)),
    warn: (msg) => (cfg ? cfg.logger.warn(msg) : console.warn(msg)),
    error: (msg) => (cfg ? cfg.logger.error(msg) : console.error(msg)),
  });

  async function mountMiddleware(
    server: ViteDevServer | PreviewServer,
    isDevServer: boolean
  ): Promise<void> {
    const logger = makeLogger(viteConfig);
    const viteMode = viteConfig?.mode ?? process.env.NODE_ENV ?? 'development';

    const jsLoader: JsModuleLoader | undefined = isDevServer
      ? async (filePath: string) => {
          const devServer = server as ViteDevServer;
          const existing = devServer.moduleGraph.getModulesByFile(filePath);
          if (existing) {
            for (const mod of existing) {
              devServer.moduleGraph.invalidateModule(mod);
            }
          }
          return devServer.ssrLoadModule(filePath);
        }
      : undefined;

    const loaded = await loadResolvedMockConfig(rootDir, options, jsLoader, logger);

    active = isMockModeActive(viteMode, loaded.config.enabled, loaded.config.mode);
    if (!active) {
      return;
    }

    engine = createMockEngine({
      rootDir,
      config: loaded.config,
      logger,
    });

    const specSummary =
      engine.openApi.mode === 'auto-openapi'
        ? `${engine.openApi.alias} (${engine.openApi.operations.length} ops)`
        : engine.openApi.mode === 'standalone'
          ? `standalone spec (${engine.openApi.operations.length} ops)`
          : 'no OpenAPI spec loaded';

    const configSummary = loaded.configFilePath
      ? `, config: ${basename(loaded.configFilePath)}`
      : loaded.packageJsonPath
        ? ', config: package.json'
        : '';

    logger.info(`[vite-mock-api] Active in mode "${viteMode}" — ${specSummary}${configSummary}`);

    // Register HTTP middleware BEFORE Vite's internal proxy middleware
    server.middlewares.use((req, res, next) => {
      if (!engine) {
        next();
        return;
      }
      engine.handleRequest(req, res, next).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`[vite-mock-api] Unhandled error while mocking ${req.method} ${req.url}: ${message}`);
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ error: 'vite-mock-api internal error', message }));
        }
      });
    });

    // Hot-reload watchers for package.json, external configFile, and OpenAPI spec
    cleanupWatchers();

    const reloadConfig = () => {
      loadResolvedMockConfig(rootDir, options, jsLoader, logger)
        .then((reloaded) => {
          engine?.update(reloaded.config, true);
          logger.info('[vite-mock-api] Reloaded mock configuration.');
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          logger.error(`[vite-mock-api] Failed to reload config: ${message}`);
        });
    };

    const reloadSpec = () => {
      engine?.reloadOpenApi();
      logger.info(
        `[vite-mock-api] Reloaded OpenAPI spec (${engine?.openApi.operations.length ?? 0} ops).`
      );
    };

    const watchedPaths = new Set<string>();
    const watchFile = (filePath: string | null, handler: () => void) => {
      if (!filePath || watchedPaths.has(filePath)) return;
      watchedPaths.add(filePath);
      const w = createDebouncedWatcher(filePath, handler);
      if (w) watchers.push(w);
    };

    watchFile(loaded.packageJsonPath, reloadConfig);
    watchFile(loaded.configFilePath, reloadConfig);
    watchFile(engine.openApi.specPath, reloadSpec);
    watchFile(engine.openApi.metaPath, reloadSpec);

    server.httpServer?.once('close', cleanupWatchers);
  }

  return {
    name: 'vite-mock-api',

    configResolved(config) {
      viteConfig = config;
      rootDir = options.root ?? config.root ?? process.cwd();
    },

    async configureServer(server) {
      await mountMiddleware(server, true);
    },

    async configurePreviewServer(server) {
      await mountMiddleware(server, false);
    },

    closeBundle() {
      cleanupWatchers();
    },
  };
}

export default viteMockApi;
export { defineMockConfig as defineMocks };
