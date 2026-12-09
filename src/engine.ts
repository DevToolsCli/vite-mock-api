import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  type ClearCookieDirective,
  type CookieDirective,
  type CookieOptions,
  type DelayConfig,
  type MockContext,
  type MockHandler,
  type MockLogger,
  type MockResponse,
  type RequestHistoryEntry,
  type ResponseSource,
  type RouteOverrideConfig,
  type ScenarioConfig,
  type ViteMockApiConfig,
} from './types.js';
import { serializeClearCookie, serializeSetCookie } from './http/cookies.js';
import { parseRequestHead, readParsedRequestBody, type ParsedRequest } from './http/request.js';
import { createConsoleLogger, formatRequestLog } from './logger.js';
import { generateOpenApiResponse, getOpenApiExample } from './openapi/generator.js';
import { type CompiledOpenApiOperation, loadOpenApiState, type LoadedOpenApiState } from './openapi/loader.js';
import { type CompiledPathMatcher, compileRoutePattern } from './openapi/matcher.js';
import { createAuthEngine, type AuthEngine } from './supplement/auth.js';
import { handleControlRequest, resolveControlPrefix } from './supplement/control.js';
import { createErrorRuleEngine, type ErrorRuleEngine } from './supplement/errors.js';
import { createMockStore, type MockStoreController } from './supplement/store.js';
import { interpolateTemplates, type TemplateContext } from './supplement/templates.js';
import {
  createTokenManager,
  DEFAULT_ACCESS_EXPIRES_IN,
  DEFAULT_JWT_SECRET,
} from './supplement/tokens.js';

interface CompiledRouteEntry {
  pattern: string;
  matcher: CompiledPathMatcher;
  override: RouteOverrideConfig;
}

interface CompiledHandlerEntry {
  pattern: string;
  matcher: CompiledPathMatcher;
  handler: MockHandler;
}

export interface MockEngine {
  readonly config: ViteMockApiConfig;
  readonly openApi: LoadedOpenApiState;
  readonly store: MockStoreController;
  update(nextConfig: ViteMockApiConfig, preserveStore?: boolean): void;
  reloadOpenApi(): void;
  resetAll(): void;
  handleRequest(req: IncomingMessage, res: ServerResponse, next: () => void): Promise<void>;
}

function resolveDelayMs(delay?: DelayConfig): number {
  if (delay === undefined) return 0;
  if (typeof delay === 'number') {
    return Number.isFinite(delay) && delay > 0 ? Math.floor(delay) : 0;
  }
  if (Array.isArray(delay) && delay.length === 2) {
    const min = Math.max(0, Number(delay[0]) || 0);
    const max = Math.max(min, Number(delay[1]) || min);
    return Math.floor(min + Math.random() * (max - min + 1));
  }
  return 0;
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function compileRoutesMap(routes?: Record<string, RouteOverrideConfig>): CompiledRouteEntry[] {
  if (!routes) return [];
  return Object.entries(routes)
    .map(([pattern, override]) => ({
      pattern,
      matcher: compileRoutePattern(pattern),
      override,
    }))
    .sort((a, b) => b.matcher.specificity - a.matcher.specificity);
}

function compileHandlersMap(handlers?: Record<string, MockHandler>): CompiledHandlerEntry[] {
  if (!handlers) return [];
  return Object.entries(handlers)
    .map(([pattern, handler]) => ({
      pattern,
      matcher: compileRoutePattern(pattern),
      handler,
    }))
    .sort((a, b) => b.matcher.specificity - a.matcher.specificity);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function createMockEngine(options: {
  rootDir: string;
  config: ViteMockApiConfig;
  logger?: MockLogger;
}): MockEngine {
  const rootDir = options.rootDir;
  const logger = createConsoleLogger(options.logger);
  const store = createMockStore(options.config.memory);
  const tokens = createTokenManager(
    options.config.auth?.secret ?? DEFAULT_JWT_SECRET,
    options.config.auth?.expiresIn ?? DEFAULT_ACCESS_EXPIRES_IN
  );

  let config: ViteMockApiConfig = options.config;
  let openApi: LoadedOpenApiState = loadOpenApiState({
    rootDir,
    alias: config.alias,
    spec: config.spec,
    proxyPrefix: config.proxyPrefix,
    logger,
  });

  let authEngine: AuthEngine = createAuthEngine(config.auth, tokens);
  let errorEngine: ErrorRuleEngine = createErrorRuleEngine(config.errors);
  let compiledRoutes: CompiledRouteEntry[] = compileRoutesMap(config.routes);
  let compiledHandlers: CompiledHandlerEntry[] = compileHandlersMap(config.handlers);
  let passthroughMatchers: CompiledPathMatcher[] = (config.passthrough ?? []).map((p) =>
    compileRoutePattern(p)
  );
  let activeScenario: string | null = config.activeScenario ?? null;
  let history: RequestHistoryEntry[] = [];

  function rebuildCompiledState(preserveStore: boolean): void {
    store.reconfigure(config.memory, preserveStore);
    authEngine = createAuthEngine(config.auth, tokens);
    errorEngine = createErrorRuleEngine(config.errors);
    compiledRoutes = compileRoutesMap(config.routes);
    compiledHandlers = compileHandlersMap(config.handlers);
    passthroughMatchers = (config.passthrough ?? []).map((p) => compileRoutePattern(p));
    if (config.activeScenario !== undefined) {
      activeScenario = config.activeScenario;
    }
  }

  function reloadOpenApi(): void {
    openApi = loadOpenApiState({
      rootDir,
      alias: config.alias,
      spec: config.spec,
      proxyPrefix: config.proxyPrefix,
      logger,
    });
  }

  function resetAll(): void {
    store.reset();
    tokens.reset();
    errorEngine.reset();
    activeScenario = config.activeScenario ?? null;
    history = [];
  }

  function getActiveScenarioConfig(reqHeaderScenario?: string): {
    name: string | null;
    scenario: ScenarioConfig | null;
  } {
    const requested = reqHeaderScenario ?? activeScenario;
    if (!requested || !config.scenarios || !(requested in config.scenarios)) {
      return { name: null, scenario: null };
    }
    return { name: requested, scenario: config.scenarios[requested] };
  }

  function findOpenApiMatch(
    method: string,
    pathname: string
  ): { operation: CompiledOpenApiOperation; params: Record<string, string> } | null {
    for (const op of openApi.operations) {
      const m = op.matcher.match(method, pathname);
      if (m) {
        return { operation: op, params: m.params };
      }
    }
    return null;
  }

  function findRouteMatch(
    method: string,
    pathname: string,
    scenario: ScenarioConfig | null
  ): { entry: CompiledRouteEntry; params: Record<string, string>; fromScenario: boolean } | null {
    if (scenario?.routes) {
      const scenarioRoutes = compileRoutesMap(scenario.routes);
      for (const entry of scenarioRoutes) {
        const m = entry.matcher.match(method, pathname);
        if (m) return { entry, params: m.params, fromScenario: true };
      }
    }
    for (const entry of compiledRoutes) {
      const m = entry.matcher.match(method, pathname);
      if (m) return { entry, params: m.params, fromScenario: false };
    }
    return null;
  }

  function findHandlerMatch(
    method: string,
    pathname: string
  ): { entry: CompiledHandlerEntry; params: Record<string, string> } | null {
    for (const entry of compiledHandlers) {
      const m = entry.matcher.match(method, pathname);
      if (m) return { entry, params: m.params };
    }
    return null;
  }

  function matchesAnyScenarioError(method: string, pathname: string, scenario: ScenarioConfig | null): boolean {
    if (!scenario?.errors || scenario.errors.length === 0) return false;
    return scenario.errors.some((r) => Boolean(compileRoutePattern(r.match).match(method, pathname)));
  }

  function recordHistory(entry: RequestHistoryEntry): void {
    const limit = config.historyLimit ?? 100;
    if (limit <= 0) return;
    history.push(entry);
    if (history.length > limit) {
      history.splice(0, history.length - limit);
    }
  }

  function writeMockResponse(
    res: ServerResponse,
    req: ParsedRequest,
    response: MockResponse,
    source: ResponseSource,
    startedAt: number,
    scenarioHeaders?: Record<string, string>,
    openApiHeaders?: Record<string, string>,
    extraSetCookies: string[] = []
  ): void {
    const status = response.status ?? (response.body === undefined ? 204 : 200);

    // Merge headers: global -> scenario -> openApi -> response
    const finalHeaders: Record<string, string> = {
      ...(config.headers ?? {}),
      ...(scenarioHeaders ?? {}),
      ...(openApiHeaders ?? {}),
      ...(response.headers ?? {}),
    };

    const setCookies: string[] = [...extraSetCookies];
    const cookieNames: string[] = [];

    if (response.cookies) {
      for (const cookie of response.cookies) {
        setCookies.push(serializeSetCookie(cookie.name, cookie.value, cookie));
        cookieNames.push(cookie.name);
      }
    }

    if (response.clearCookies) {
      for (const clear of response.clearCookies) {
        const name = typeof clear === 'string' ? clear : clear.name;
        setCookies.push(serializeClearCookie(clear));
        cookieNames.push(`-${name}`);
      }
    }

    // Track cookies set via ctx.cookies.set/clear
    for (const raw of extraSetCookies) {
      const name = raw.split('=')[0]?.trim();
      if (name && !cookieNames.includes(name) && !cookieNames.includes(`-${name}`)) {
        cookieNames.push(raw.includes('Max-Age=0') ? `-${name}` : name);
      }
    }

    let payload: string | Buffer | undefined;
    const hasContentType = Object.keys(finalHeaders).some(
      (k) => k.toLowerCase() === 'content-type'
    );

    if (status !== 204 && status !== 304 && response.body !== undefined) {
      if (Buffer.isBuffer(response.body)) {
        payload = response.body;
        if (!hasContentType) {
          finalHeaders['Content-Type'] = response.contentType ?? 'application/octet-stream';
        }
      } else if (typeof response.body === 'string') {
        payload = response.body;
        if (!hasContentType) {
          finalHeaders['Content-Type'] = response.contentType ?? 'text/plain; charset=utf-8';
        }
      } else {
        payload = JSON.stringify(response.body);
        if (!hasContentType) {
          finalHeaders['Content-Type'] = response.contentType ?? 'application/json; charset=utf-8';
        }
      }
    }

    for (const [k, v] of Object.entries(finalHeaders)) {
      res.setHeader(k, v);
    }
    if (setCookies.length > 0) {
      res.setHeader('Set-Cookie', setCookies);
    }

    res.statusCode = status;
    if (payload !== undefined && req.method !== 'HEAD') {
      res.end(payload);
    } else {
      res.end();
    }

    const durationMs = Date.now() - startedAt;

    if (source !== 'control') {
      recordHistory({
        id: randomUUID(),
        timestamp: new Date().toISOString(),
        method: req.method,
        path: req.path,
        query: req.query,
        status,
        durationMs,
        source,
        cookiesSet: cookieNames,
      });

      const line = formatRequestLog(
        {
          method: req.method,
          path: req.path,
          status,
          durationMs,
          source,
          cookiesSet: cookieNames,
        },
        {
          mode: config.log ?? true,
          colors: config.colors ?? true,
        }
      );
      if (line) {
        logger.info(line);
      }
    }
  }

  async function handleRequest(
    rawReq: IncomingMessage,
    res: ServerResponse,
    next: () => void
  ): Promise<void> {
    const startedAt = Date.now();
    const head = parseRequestHead(rawReq);
    const allowRuntimeHeaders = config.allowRuntimeHeaders ?? true;

    // 1. Control endpoints (/__mock__/*)
    const controlPrefix = resolveControlPrefix(config.controlEndpoints);
    if (controlPrefix && (head.path === controlPrefix || head.path.startsWith(`${controlPrefix}/`))) {
      const parsedReq = await readParsedRequestBody(head);
      const controlResp = handleControlRequest(parsedReq, {
        controlPrefix,
        getStatus: () => ({
          active: true,
          openApiMode: openApi.mode,
          alias: openApi.alias,
          specPath: openApi.specPath,
          meta: openApi.meta,
          operationsCount: openApi.operations.length,
          activeScenario,
          scenarios: Object.keys(config.scenarios ?? {}),
          collections: store.listCollections(),
          authEnabled: authEngine.enabled,
          historyCount: history.length,
        }),
        resetAll,
        getScenario: () => activeScenario,
        setScenario: (name) => {
          const available = Object.keys(config.scenarios ?? {});
          if (name === null) {
            activeScenario = null;
            return { ok: true, available, activeScenario };
          }
          if (!available.includes(name)) {
            return { ok: false, available, activeScenario };
          }
          activeScenario = name;
          return { ok: true, available, activeScenario };
        },
        store,
        tokens,
        authSecret: authEngine.secret,
        authExpiresIn: authEngine.expiresIn,
        getHistory: () => structuredClone(history),
        clearHistory: () => {
          history = [];
        },
      });

      if (controlResp) {
        writeMockResponse(res, parsedReq, controlResp, 'control', startedAt);
        return;
      }
    }

    // 2. Runtime passthrough header or declarative passthrough list (checked BEFORE reading body!)
    if (
      (allowRuntimeHeaders && head.headers['x-mock-passthrough'] === 'true') ||
      passthroughMatchers.some((m) => m.match(head.method, head.path))
    ) {
      next();
      return;
    }

    const headerScenario = allowRuntimeHeaders ? head.headers['x-mock-scenario'] : undefined;
    const { scenario } = getActiveScenarioConfig(headerScenario);

    // 3. Quick relevance check BEFORE consuming request body stream
    const openApiMatch = findOpenApiMatch(head.method, head.path);
    const routeMatch = findRouteMatch(head.method, head.path, scenario);
    const handlerMatch = findHandlerMatch(head.method, head.path);
    const isAuthEndpoint = authEngine.matchesAuthEndpoint(head.method, head.path);
    const isCollectionPath = store.matchesCollectionPath(head.path);
    const isErrorMatch =
      errorEngine.matchesAnyPath(head.method, head.path) ||
      matchesAnyScenarioError(head.method, head.path, scenario);

    if (
      !openApiMatch &&
      !routeMatch &&
      !handlerMatch &&
      !isAuthEndpoint &&
      !isCollectionPath &&
      !isErrorMatch
    ) {
      next();
      return;
    }

    // Check declarative route passthrough BEFORE reading body
    if (routeMatch?.entry.override.passthrough) {
      next();
      return;
    }

    // Now safe to read request body because this request is handled by mock engine
    const parsedReq = await readParsedRequestBody(head);

    const runtimeDelayHeader = allowRuntimeHeaders ? parsedReq.headers['x-mock-delay'] : undefined;
    const runtimeStatusHeader = allowRuntimeHeaders ? parsedReq.headers['x-mock-status'] : undefined;
    const runtimeExampleHeader = allowRuntimeHeaders ? parsedReq.headers['x-mock-example'] : undefined;

    const mergedParams: Record<string, string> = {
      ...(openApiMatch?.params ?? {}),
      ...(routeMatch?.params ?? {}),
      ...(handlerMatch?.params ?? {}),
    };

    const authResult = authEngine.extractAuth(parsedReq);

    const templateCtx: TemplateContext = {
      params: mergedParams,
      query: parsedReq.query,
      headers: parsedReq.headers,
      cookies: parsedReq.cookies,
      body: parsedReq.body,
      auth: authResult.auth,
      state: store.allState(),
    };

    // Resolve delay (runtime header > route > scenario > global)
    const applyDelay = async (specificDelay?: DelayConfig) => {
      if (runtimeDelayHeader !== undefined && /^\d+$/.test(runtimeDelayHeader.trim())) {
        await sleep(Number(runtimeDelayHeader.trim()));
        return;
      }
      const chosen = specificDelay ?? scenario?.delay ?? config.delay;
      await sleep(resolveDelayMs(chosen));
    };

    // 4. Built-in declarative Auth endpoints (login, refresh, logout, me)
    if (isAuthEndpoint) {
      await applyDelay();
      const authResp = authEngine.handleAuthEndpoint(parsedReq, templateCtx);
      if (authResp) {
        writeMockResponse(res, parsedReq, authResp, 'auth', startedAt, scenario?.headers);
        return;
      }
    }

    // 5. Auth Guard (Bearer + HttpOnly Cookie + OpenAPI security)
    const guardResp = authEngine.checkGuard(
      parsedReq,
      authResult,
      openApi.document,
      openApiMatch?.operation.operation ?? null
    );
    if (guardResp) {
      await applyDelay();
      writeMockResponse(res, parsedReq, guardResp, 'auth', startedAt, scenario?.headers);
      return;
    }

    // 6. Error injection rules (scenario errors take priority over base errors)
    const matchedError = errorEngine.evaluate(parsedReq, scenario?.errors);
    if (matchedError) {
      await applyDelay(matchedError.rule.delay);
      const errStatus = matchedError.rule.status ?? 500;
      let errBody = matchedError.rule.body;
      let errHeaders = matchedError.rule.headers;

      if (errBody !== undefined) {
        errBody = interpolateTemplates(errBody, {
          ...templateCtx,
          params: { ...mergedParams, ...matchedError.params },
        });
      } else if (openApi.document && openApiMatch) {
        const generated = generateOpenApiResponse(openApi.document, openApiMatch.operation.operation, {
          status: errStatus,
        });
        errBody = generated.body;
        errHeaders = { ...generated.headers, ...(errHeaders ?? {}) };
      } else {
        errBody = { error: `Simulated error ${errStatus}`, status: errStatus };
      }

      writeMockResponse(
        res,
        parsedReq,
        { status: errStatus, body: errBody, headers: errHeaders },
        scenario?.errors?.includes(matchedError.rule) ? 'scenario' : 'error',
        startedAt,
        scenario?.headers
      );
      return;
    }

    // 7. Programmatic inline handlers
    if (handlerMatch) {
      const ctxExtraHeaders: Record<string, string> = {};
      const ctxSetCookies: string[] = [];

      const ctx: MockContext = {
        req: parsedReq.req,
        method: parsedReq.method,
        path: parsedReq.path,
        url: parsedReq.url,
        params: handlerMatch.params,
        query: parsedReq.query,
        headers: parsedReq.headers,
        body: parsedReq.body,
        rawBody: parsedReq.rawBody,
        auth: authResult.auth,
        cookies: {
          get: (name: string) => parsedReq.cookies[name],
          all: () => ({ ...parsedReq.cookies }),
          set: (name: string, value: string, cookieOpts?: CookieOptions) => {
            ctxSetCookies.push(serializeSetCookie(name, value, cookieOpts));
          },
          clear: (name: string, clearOpts?: Omit<ClearCookieDirective, 'name'>) => {
            ctxSetCookies.push(serializeClearCookie({ name, ...clearOpts }));
          },
        },
        store,
        tokens,
        openapi: {
          matched: Boolean(openApiMatch),
          pathTemplate: openApiMatch?.operation.pathTemplate ?? null,
          operation: openApiMatch?.operation.operation ?? null,
          generate: (status?: number | string, exampleName?: string) => {
            if (!openApi.document || !openApiMatch) {
              return { status: Number(status ?? 200), body: {}, headers: {}, contentType: 'application/json' };
            }
            return generateOpenApiResponse(openApi.document, openApiMatch.operation.operation, {
              status,
              exampleName,
            });
          },
          example: (name: string, status?: number | string) => {
            if (!openApi.document || !openApiMatch) return undefined;
            return getOpenApiExample(openApi.document, openApiMatch.operation.operation, name, status);
          },
        },
        setHeader(name: string, value: string) {
          ctxExtraHeaders[name] = value;
        },
        delay: sleep,
        json(body: unknown, status = 200, headers?: Record<string, string>): MockResponse {
          return { status, body, headers, contentType: 'application/json; charset=utf-8' };
        },
        text(body: string, status = 200, headers?: Record<string, string>): MockResponse {
          return { status, body, headers, contentType: 'text/plain; charset=utf-8' };
        },
        empty(status = 204, headers?: Record<string, string>): MockResponse {
          return { status, headers };
        },
        error(status: number, bodyOrMessage?: unknown, headers?: Record<string, string>): MockResponse {
          const body =
            typeof bodyOrMessage === 'string'
              ? { error: bodyOrMessage, status }
              : bodyOrMessage !== undefined
                ? bodyOrMessage
                : { error: `Error ${status}`, status };
          return { status, body, headers };
        },
        passThrough(): MockResponse {
          return { passthrough: true };
        },
      };

      const result = await handlerMatch.entry.handler(ctx);
      if (result) {
        if (result.passthrough) {
          next();
          return;
        }
        await applyDelay();
        const combinedHeaders = { ...ctxExtraHeaders, ...(result.headers ?? {}) };
        writeMockResponse(
          res,
          parsedReq,
          { ...result, headers: combinedHeaders },
          'handler',
          startedAt,
          scenario?.headers,
          undefined,
          ctxSetCookies
        );
        return;
      }
    }

    // 8. Declarative route overrides (including active scenario routes)
    if (routeMatch) {
      const override = routeMatch.entry.override;
      await applyDelay(override.delay);

      const routeTemplateCtx: TemplateContext = {
        ...templateCtx,
        params: routeMatch.params,
      };

      const requestedStatus =
        runtimeStatusHeader ?? (override.status !== undefined ? override.status : undefined);
      const requestedExample = runtimeExampleHeader ?? override.example;

      let baseGenerated =
        openApi.document && openApiMatch
          ? generateOpenApiResponse(openApi.document, openApiMatch.operation.operation, {
              status: requestedStatus,
              exampleName: requestedExample,
            })
          : null;

      let finalBody: unknown;
      if (override.body !== undefined) {
        const interpolated = interpolateTemplates(override.body, routeTemplateCtx);
        if (override.mergeWithOpenApi && baseGenerated && isPlainObject(baseGenerated.body) && isPlainObject(interpolated)) {
          finalBody = { ...baseGenerated.body, ...interpolated };
        } else {
          finalBody = interpolated;
        }
      } else if (baseGenerated) {
        finalBody = baseGenerated.body;
      }

      const finalStatus =
        runtimeStatusHeader && Number.isFinite(Number(runtimeStatusHeader))
          ? Number(runtimeStatusHeader)
          : override.status ?? baseGenerated?.status ?? (finalBody === undefined ? 204 : 200);

      const interpolatedCookies: CookieDirective[] | undefined = override.cookies?.map((c) => ({
        ...c,
        value: String(interpolateTemplates(c.value, routeTemplateCtx)),
      }));

      const interpolatedHeaders = override.headers
        ? interpolateTemplates(override.headers, routeTemplateCtx)
        : undefined;

      writeMockResponse(
        res,
        parsedReq,
        {
          status: finalStatus,
          body: finalBody,
          headers: interpolatedHeaders,
          cookies: interpolatedCookies,
          clearCookies: override.clearCookies,
          contentType: override.contentType ?? baseGenerated?.contentType,
        },
        routeMatch.fromScenario ? 'scenario' : 'route',
        startedAt,
        scenario?.headers,
        baseGenerated?.headers
      );
      return;
    }

    // 9. Runtime status override header without route override (e.g. x-mock-status: 500)
    if (runtimeStatusHeader && openApi.document && openApiMatch) {
      await applyDelay();
      const generated = generateOpenApiResponse(openApi.document, openApiMatch.operation.operation, {
        status: runtimeStatusHeader,
        exampleName: runtimeExampleHeader,
      });
      writeMockResponse(
        res,
        parsedReq,
        {
          status: generated.status,
          body: generated.body,
          contentType: generated.contentType,
        },
        'openapi',
        startedAt,
        scenario?.headers,
        generated.headers
      );
      return;
    }

    // 10. Stateful in-memory CRUD collections
    if (isCollectionPath) {
      const memResp = store.handleCollectionRequest(parsedReq);
      if (memResp) {
        await applyDelay();
        writeMockResponse(res, parsedReq, memResp, 'memory', startedAt, scenario?.headers);
        return;
      }
    }

    // 11. Base OpenAPI generator
    if (openApi.document && openApiMatch) {
      await applyDelay();
      const generated = generateOpenApiResponse(openApi.document, openApiMatch.operation.operation, {
        status: runtimeStatusHeader,
        exampleName: runtimeExampleHeader,
      });
      writeMockResponse(
        res,
        parsedReq,
        {
          status: generated.status,
          body: generated.body,
          contentType: generated.contentType,
        },
        'openapi',
        startedAt,
        scenario?.headers,
        generated.headers
      );
      return;
    }

    next();
  }

  return {
    get config() {
      return config;
    },
    get openApi() {
      return openApi;
    },
    store,
    update(nextConfig: ViteMockApiConfig, preserveStore = true) {
      const prevSpec = config.spec;
      const prevAlias = config.alias;
      const prevPrefix = config.proxyPrefix;
      config = nextConfig;
      rebuildCompiledState(preserveStore);
      if (prevSpec !== nextConfig.spec || prevAlias !== nextConfig.alias || prevPrefix !== nextConfig.proxyPrefix) {
        reloadOpenApi();
      }
    },
    reloadOpenApi,
    resetAll,
    handleRequest,
  };
}
