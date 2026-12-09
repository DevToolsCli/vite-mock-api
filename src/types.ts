import type { IncomingMessage } from 'node:http';

// ============================================================================
// OpenAPI & Contract Types (shared with @dev_tools_cli/auto-openapi)
// ============================================================================

export interface OpenApiMetaApi {
  name: string;
  repo: string;
  prefix: string;
}

export interface OpenApiMeta {
  schemaVersion: 1;
  alias: string;
  proxyPrefix: string;
  generatedAt: string;
  apis: OpenApiMetaApi[];
}

export interface OpenApiDocument {
  openapi: string;
  info?: {
    title?: string;
    version?: string;
    description?: string;
    [key: string]: unknown;
  };
  servers?: Array<{ url: string; description?: string; [key: string]: unknown }>;
  paths: Record<string, Record<string, unknown>>;
  components?: Record<string, Record<string, unknown>>;
  tags?: Array<{ name: string; description?: string; [key: string]: unknown }>;
  security?: Array<Record<string, string[]>>;
  [key: string]: unknown;
}

// ============================================================================
// Cookies
// ============================================================================

export interface CookieOptions {
  /** Default: `true` in `vite-mock-api` cookie helpers. */
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
  path?: string;
  domain?: string;
  maxAge?: number;
  expires?: Date | string;
  partitioned?: boolean;
}

export interface CookieDirective extends CookieOptions {
  name: string;
  value: string;
}

export interface ClearCookieDirective {
  name: string;
  path?: string;
  domain?: string;
  sameSite?: 'Strict' | 'Lax' | 'None';
  secure?: boolean;
  httpOnly?: boolean;
}

// ============================================================================
// Auth, JWT Tokens & HttpOnly Cookies
// ============================================================================

export interface AuthCookieConfig {
  /** Access token cookie name (default: `"mock_session"`). */
  name?: string;
  /** Refresh token cookie name (default: `"mock_refresh"`). */
  refreshName?: string;
  /** Default: `true`. */
  httpOnly?: boolean;
  /** Default: `false` (so local `http://localhost` works out of the box). */
  secure?: boolean;
  /** Default: `"Lax"`. */
  sameSite?: 'Strict' | 'Lax' | 'None';
  /** Default: `"/"`. */
  path?: string;
  domain?: string;
  maxAge?: number;
  refreshMaxAge?: number;
  partitioned?: boolean;
}

export interface AuthCredentialRule {
  /** Partial body match (e.g. `{ "email": "admin@acme.com", "password": "secret" }`). */
  match?: Record<string, unknown>;
  /** Claims embedded into the signed JWT. */
  claims?: Record<string, unknown>;
  /** Extra fields merged into the login JSON response. */
  response?: Record<string, unknown>;
  /** Optional status override (default: `200`). */
  status?: number;
}

export interface AuthLoginConfig {
  /** Route pattern, e.g. `"POST /proxy/auth/login"`. */
  route: string;
  /** Optional list of allowed credentials. If omitted, any login payload succeeds. */
  credentials?: AuthCredentialRule[];
  /** Default JWT claims when no specific credential rule sets them. */
  defaultClaims?: Record<string, unknown>;
  /** Emit HttpOnly cookie on login (default: `true` when `auth.cookie` is configured). */
  setCookie?: boolean;
  /** Include access token in JSON response body (default: `true`). */
  includeTokenInBody?: boolean;
  /** Field name for access token in response body (default: `"accessToken"`). */
  tokenField?: string;
  /** Optional field name for refresh token in response body (default: `"refreshToken"` when refresh is configured). */
  refreshTokenField?: string;
  /** Status code for successful login (default: `200`). */
  status?: number;
  /** Static/templated response fields merged into login JSON response. */
  response?: Record<string, unknown>;
  /** Status code when credentials fail (default: `401`). */
  invalidStatus?: number;
  /** Body when credentials fail (default: `{ error: "Invalid credentials" }`). */
  invalidBody?: unknown;
}

export interface AuthRefreshConfig {
  /** Route pattern, e.g. `"POST /proxy/auth/refresh"`. */
  route: string;
  /** Emit refreshed HttpOnly cookie (default: `true` when `auth.cookie` is configured). */
  setCookie?: boolean;
  /** Include refreshed token in JSON response body (default: `true`). */
  includeTokenInBody?: boolean;
  /** Field name for access token in response body (default: `"accessToken"`). */
  tokenField?: string;
  /** Field name for refresh token in request/response body (default: `"refreshToken"`). */
  refreshTokenField?: string;
  /** Status code on success (default: `200`). */
  status?: number;
}

export interface AuthLogoutConfig {
  /** Route pattern, e.g. `"POST /proxy/auth/logout"`. */
  route: string;
  /** Clear access & refresh HttpOnly cookies (default: `true`). */
  clearCookie?: boolean;
  /** Revoke the presented token(s) in memory (default: `true`). */
  revokeToken?: boolean;
  /** Status code on logout (default: `204`). */
  status?: number;
  /** Optional body if status is not 204. */
  body?: unknown;
}

export interface AuthMeConfig {
  /** Route pattern, e.g. `"GET /proxy/auth/me"`. */
  route: string;
  /** Status code on success (default: `200`). */
  status?: number;
  /** Optional wrapper property name, e.g. `"user"` -> `{ user: claims }`. */
  wrapField?: string;
}

export interface AuthConfig {
  /** Enable/disable auth guard & endpoints (default: `true` when `auth` is defined). */
  enabled?: boolean;
  /** HMAC-SHA256 signing secret (default: `"vite-mock-api-dev-secret"`). */
  secret?: string;
  /** Access token lifetime in seconds (default: `3600`). */
  expiresIn?: number;
  /** Refresh token lifetime in seconds (default: `86400 * 7`). */
  refreshExpiresIn?: number;
  /** Accept `Authorization: Bearer <token>` header (default: `true`). */
  bearer?: boolean;
  /** Header name to inspect for bearer token (default: `"authorization"`). */
  headerName?: string;
  /**
   * Enable HttpOnly cookie authentication.
   * - `true` uses default `{ name: "mock_session", httpOnly: true, sameSite: "Lax", path: "/" }`
   * - `string` sets the cookie name with defaults
   * - `AuthCookieConfig` customizes cookie attributes
   */
  cookie?: boolean | string | AuthCookieConfig;
  /** Automatically require valid auth when the matched OpenAPI operation (or root doc) declares `security`. */
  respectOpenApiSecurity?: boolean;
  /** Route patterns requiring auth, e.g. `["/proxy/users/*", "POST /proxy/orders"]`. */
  protectedRoutes?: string[];
  /** Route patterns always public (exempt from guard and OpenAPI `security`). */
  publicRoutes?: string[];
  login?: AuthLoginConfig;
  refresh?: AuthRefreshConfig;
  logout?: AuthLogoutConfig;
  me?: AuthMeConfig;
  unauthorized?: {
    status?: number;
    body?: unknown;
    headers?: Record<string, string>;
  };
}

export interface AuthInfo {
  token: string;
  payload: Record<string, unknown>;
  source: 'bearer' | 'cookie';
}

// ============================================================================
// In-Memory CRUD & State
// ============================================================================

export interface MemoryCollectionConfig {
  /** Base path of the REST resource, e.g. `"/proxy/users"`. */
  basePath: string;
  /** Primary key field name (default: `"id"`). */
  idField?: string;
  /** Initial records seeded on boot and restored on reset. */
  seed?: Array<Record<string, unknown>>;
  /** Optional wrapper field for GET list responses, e.g. `"items"` -> `{ items: [...] }`. */
  listWrapper?: string;
  /** Optional wrapper field for single-item responses, e.g. `"data"` -> `{ data: {...} }`. */
  itemWrapper?: string;
}

export interface MemoryConfig {
  collections?: Record<string, MemoryCollectionConfig>;
  state?: Record<string, unknown>;
}

export interface MockCollectionApi<T extends Record<string, unknown> = Record<string, unknown>> {
  readonly name: string;
  readonly idField: string;
  all(): T[];
  find(predicate: (item: T) => boolean): T | undefined;
  filter(predicate: (item: T) => boolean): T[];
  findById(id: string | number): T | undefined;
  create(item: Partial<T>): T;
  update(id: string | number, patch: Partial<T>): T | undefined;
  replace(id: string | number, item: Partial<T>): T | undefined;
  remove(id: string | number): boolean;
  seed(items: T[]): void;
  clear(): void;
}

export interface MockStoreApi {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): boolean;
  has(key: string): boolean;
  allState(): Record<string, unknown>;
  collection<T extends Record<string, unknown> = Record<string, unknown>>(
    name: string,
    idField?: string
  ): MockCollectionApi<T>;
  listCollections(): string[];
  snapshot(): { state: Record<string, unknown>; collections: Record<string, Record<string, unknown>[]> };
  reset(): void;
}

// ============================================================================
// Token Manager API
// ============================================================================

export interface TokenSignOptions {
  expiresIn?: number;
  secret?: string;
  type?: 'access' | 'refresh';
}

export interface TokenVerifyResult {
  valid: boolean;
  payload?: Record<string, unknown>;
  reason?: 'malformed' | 'invalid_signature' | 'expired' | 'revoked';
}

export interface TokenManagerApi {
  sign(payload: Record<string, unknown>, options?: TokenSignOptions): string;
  verify(token: string, secret?: string): TokenVerifyResult;
  decode(token: string): Record<string, unknown> | null;
  revoke(token: string): void;
  isRevoked(token: string): boolean;
  reset(): void;
}

// ============================================================================
// Route Overrides, Error Rules, Scenarios & Handlers
// ============================================================================

export type DelayConfig = number | [number, number];

export interface RouteOverrideConfig {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  cookies?: CookieDirective[];
  clearCookies?: Array<string | ClearCookieDirective>;
  delay?: DelayConfig;
  /** Select a specific named OpenAPI example for this route. */
  example?: string;
  /** When `true` and `body` is a plain object, shallow-merges `body` on top of the OpenAPI generated response. */
  mergeWithOpenApi?: boolean;
  /** When `true`, skips mocking and forwards the request to Vite's next middleware / proxy. */
  passthrough?: boolean;
  contentType?: string;
}

export interface ErrorRuleConfig {
  /** Pattern like `"GET /proxy/orders"`, `"ALL /proxy/*"`, or `"/proxy/payments"`. */
  match: string;
  /** HTTP error status code (default: `500`). */
  status?: number;
  /** Custom error payload. Falls back to OpenAPI error schema/example or `{ error, status }`. */
  body?: unknown;
  headers?: Record<string, string>;
  delay?: DelayConfig;
  /** Trigger only on the first `N` matching calls, then allow subsequent calls to succeed. */
  times?: number;
  /** Random failure probability between `0` and `1` (e.g. `0.25` = 25% of matching requests). */
  rate?: number;
  /**
   * Conditional matchers against request data, e.g.
   * `{ "query.fail": "1", "header.x-test": "err", "body.amount": 0 }`.
   */
  when?: Record<string, unknown>;
}

export interface ScenarioConfig {
  routes?: Record<string, RouteOverrideConfig>;
  errors?: ErrorRuleConfig[];
  headers?: Record<string, string>;
  delay?: DelayConfig;
}

export interface MockResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  cookies?: CookieDirective[];
  clearCookies?: Array<string | ClearCookieDirective>;
  contentType?: string;
  passthrough?: boolean;
}

export interface GeneratedOpenApiResponse {
  status: number;
  body: unknown;
  headers: Record<string, string>;
  contentType: string;
}

export interface MockContext {
  readonly req: IncomingMessage;
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  readonly params: Record<string, string>;
  readonly query: Record<string, string | string[]>;
  readonly headers: Record<string, string>;
  readonly body: unknown;
  readonly rawBody: string;
  readonly auth: AuthInfo | null;
  readonly cookies: {
    get(name: string): string | undefined;
    all(): Record<string, string>;
    set(name: string, value: string, options?: CookieOptions): void;
    clear(name: string, options?: Omit<ClearCookieDirective, 'name'>): void;
  };
  readonly store: MockStoreApi;
  readonly tokens: TokenManagerApi;
  readonly openapi: {
    readonly matched: boolean;
    readonly pathTemplate: string | null;
    readonly operation: Record<string, unknown> | null;
    generate(status?: number | string, exampleName?: string): GeneratedOpenApiResponse;
    example(name: string, status?: number | string): unknown;
  };
  setHeader(name: string, value: string): void;
  delay(ms: number): Promise<void>;
  json(body: unknown, status?: number, headers?: Record<string, string>): MockResponse;
  text(body: string, status?: number, headers?: Record<string, string>): MockResponse;
  empty(status?: number, headers?: Record<string, string>): MockResponse;
  error(status: number, bodyOrMessage?: unknown, headers?: Record<string, string>): MockResponse;
  passThrough(): MockResponse;
}

export type MockHandler = (ctx: MockContext) => MockResponse | void | Promise<MockResponse | void>;

// ============================================================================
// Plugin & Config File Options
// ============================================================================

export type LogMode = boolean | 'minimal' | 'verbose';

export interface ViteMockApiConfig {
  /** Alias generated by `@dev_tools_cli/auto-openapi` in `node_modules/<alias>` (default: `"@api"`). */
  alias?: string;
  /** Standalone OpenAPI spec path (JSON) or inline `OpenApiDocument`. Ignores `node_modules/<alias>` when set. */
  spec?: string | OpenApiDocument;
  /** Optional proxy prefix applied ONLY in standalone `spec` mode (auto-openapi specs already include prefixes). */
  proxyPrefix?: string;
  /** Vite mode(s) that activate the mock plugin automatically (default: `"mock"`). */
  mode?: string | string[];
  /** Explicit boolean override to enable/disable the plugin regardless of Vite mode. */
  enabled?: boolean;
  /** Optional root directory to resolve `node_modules/<alias>`, `package.json`, and `configFile`. */
  root?: string;
  /** Global latency in ms or `[min, max]` range. */
  delay?: DelayConfig;
  /** Global HTTP headers added to every mock response. */
  headers?: Record<string, string>;
  /** Declarative authentication, JWT tokens, and HttpOnly cookies. */
  auth?: AuthConfig;
  /** Stateful in-memory CRUD collections and key-value state. */
  memory?: MemoryConfig;
  /** Declarative route overrides keyed by `"METHOD /path/{param}"`. */
  routes?: Record<string, RouteOverrideConfig>;
  /** Declarative error injection / fault rules. */
  errors?: ErrorRuleConfig[];
  /** Named runtime scenarios. */
  scenarios?: Record<string, ScenarioConfig>;
  /** Initially active scenario name. */
  activeScenario?: string | null;
  /** Route patterns that bypass mocking and pass through to Vite's proxy / next middleware. */
  passthrough?: string[];
  /**
   * Enable built-in control endpoints (`/__mock__/status`, `/__mock__/reset`, etc.).
   * Default: `true`. Pass a string (e.g. `"/__dev_mock__"`) to customize the base prefix, or `false` to disable.
   */
  controlEndpoints?: boolean | string;
  /** Allow per-request runtime control headers (`x-mock-status`, `x-mock-example`, `x-mock-delay`, `x-mock-scenario`, `x-mock-passthrough`). Default: `true`. */
  allowRuntimeHeaders?: boolean;
  /** Terminal logging mode (default: `true`). */
  log?: LogMode;
  /** Use ANSI colors in terminal logs (default: `true`). */
  colors?: boolean;
  /** Maximum number of intercepted requests kept in memory for `/__mock__/requests` (default: `100`). */
  historyLimit?: number;
  /** Optional programmatic handlers (usable inline in `vite.config.*` or in a `.ts`/`.js`/`.mjs` config file). */
  handlers?: Record<string, MockHandler>;
}

export interface ViteMockApiOptions extends ViteMockApiConfig {
  /**
   * Optional independent config file path (`.json`, `.jsonc`, `.js`, `.mjs`, `.ts`).
   * - Omit to auto-detect `vite-mock-api.config.ts|mjs|js` / `vite-mock-api.jsonc|json` in project root if present.
   * - Pass `false` to disable external config file discovery and read only `package.json` + plugin options.
   */
  configFile?: string | false;
  /** Key inside `package.json` to read declarative config from (default: `"viteMockApi"`). */
  packageJsonKey?: string;
}

export interface RequestHistoryEntry {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  query: Record<string, string | string[]>;
  status: number;
  durationMs: number;
  source: ResponseSource;
  cookiesSet: string[];
}

export type ResponseSource =
  | 'openapi'
  | 'route'
  | 'handler'
  | 'memory'
  | 'auth'
  | 'error'
  | 'scenario'
  | 'passthrough'
  | 'control';

export interface MockLogger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}
