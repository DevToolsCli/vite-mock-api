import type { ParsedRequest } from '../http/request.js';
import { type CompiledPathMatcher, compileRoutePattern } from '../openapi/matcher.js';
import type {
  AuthConfig,
  AuthCookieConfig,
  AuthCredentialRule,
  AuthInfo,
  ClearCookieDirective,
  CookieDirective,
  MockResponse,
  OpenApiDocument,
  TokenManagerApi,
} from '../types.js';
import { interpolateTemplates, type TemplateContext } from './templates.js';
import {
  DEFAULT_ACCESS_EXPIRES_IN,
  DEFAULT_JWT_SECRET,
  DEFAULT_REFRESH_EXPIRES_IN,
} from './tokens.js';

const DEFAULT_COOKIE_NAME = 'mock_session';
const DEFAULT_REFRESH_COOKIE_NAME = 'mock_refresh';

export interface ResolvedCookieSettings {
  enabled: boolean;
  name: string;
  refreshName: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
  path: string;
  domain?: string;
  maxAge: number;
  refreshMaxAge: number;
  partitioned?: boolean;
}

export interface AuthEngine {
  readonly enabled: boolean;
  readonly secret: string;
  readonly expiresIn: number;
  readonly cookieSettings: ResolvedCookieSettings;
  matchesAuthEndpoint(method: string, pathname: string): boolean;
  extractAuth(req: ParsedRequest): {
    auth: AuthInfo | null;
    reason?: 'missing' | 'malformed' | 'invalid_signature' | 'expired' | 'revoked';
  };
  handleAuthEndpoint(req: ParsedRequest, templateCtx: TemplateContext): MockResponse | null;
  checkGuard(
    req: ParsedRequest,
    authResult: { auth: AuthInfo | null; reason?: string },
    openApiDoc: OpenApiDocument | null,
    openApiOperation: Record<string, unknown> | null
  ): MockResponse | null;
}

function resolveCookieSettings(
  cookie: AuthConfig['cookie'],
  expiresIn: number,
  refreshExpiresIn: number
): ResolvedCookieSettings {
  if (!cookie) {
    return {
      enabled: false,
      name: DEFAULT_COOKIE_NAME,
      refreshName: DEFAULT_REFRESH_COOKIE_NAME,
      httpOnly: true,
      secure: false,
      sameSite: 'Lax',
      path: '/',
      maxAge: expiresIn,
      refreshMaxAge: refreshExpiresIn,
    };
  }

  const obj: AuthCookieConfig =
    cookie === true ? {} : typeof cookie === 'string' ? { name: cookie } : cookie;

  return {
    enabled: true,
    name: obj.name ?? DEFAULT_COOKIE_NAME,
    refreshName: obj.refreshName ?? DEFAULT_REFRESH_COOKIE_NAME,
    httpOnly: obj.httpOnly ?? true,
    secure: obj.secure ?? false,
    sameSite: obj.sameSite ?? 'Lax',
    path: obj.path ?? '/',
    domain: obj.domain,
    maxAge: obj.maxAge ?? expiresIn,
    refreshMaxAge: obj.refreshMaxAge ?? refreshExpiresIn,
    partitioned: obj.partitioned,
  };
}

function matchesCredentials(rule: AuthCredentialRule, body: unknown): boolean {
  if (!rule.match || Object.keys(rule.match).length === 0) return true;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const record = body as Record<string, unknown>;
  for (const [k, expected] of Object.entries(rule.match)) {
    if (record[k] !== expected) return false;
  }
  return true;
}

function deriveClaimsFromBody(body: unknown, defaults?: Record<string, unknown>): Record<string, unknown> {
  const claims: Record<string, unknown> = {
    sub: 'mock-user',
    ...(defaults ?? {}),
  };
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const obj = body as Record<string, unknown>;
    if (typeof obj.email === 'string') {
      claims.email = obj.email;
      if (!defaults?.sub) claims.sub = obj.email;
    }
    if (typeof obj.username === 'string') {
      claims.username = obj.username;
      if (!defaults?.sub && !claims.email) claims.sub = obj.username;
    }
    if (typeof obj.role === 'string' && claims.role === undefined) {
      claims.role = obj.role;
    }
  }
  return claims;
}

function operationRequiresSecurity(
  doc: OpenApiDocument | null,
  operation: Record<string, unknown> | null
): boolean {
  if (!operation) return false;
  if (Array.isArray(operation.security)) {
    // OpenAPI allows `security: []` to explicitly disable global security for an operation
    return operation.security.length > 0;
  }
  if (doc && Array.isArray(doc.security) && doc.security.length > 0) {
    return true;
  }
  return false;
}

export function createAuthEngine(
  config: AuthConfig | undefined,
  tokens: TokenManagerApi
): AuthEngine {
  const enabled = Boolean(config && config.enabled !== false);
  const secret = config?.secret ?? DEFAULT_JWT_SECRET;
  const expiresIn = config?.expiresIn ?? DEFAULT_ACCESS_EXPIRES_IN;
  const refreshExpiresIn = config?.refreshExpiresIn ?? DEFAULT_REFRESH_EXPIRES_IN;
  const bearerEnabled = config?.bearer ?? true;
  const headerName = (config?.headerName ?? 'authorization').toLowerCase();
  const cookieSettings = resolveCookieSettings(config?.cookie, expiresIn, refreshExpiresIn);

  const loginMatcher = config?.login?.route ? compileRoutePattern(config.login.route) : null;
  const refreshMatcher = config?.refresh?.route ? compileRoutePattern(config.refresh.route) : null;
  const logoutMatcher = config?.logout?.route ? compileRoutePattern(config.logout.route) : null;
  const meMatcher = config?.me?.route ? compileRoutePattern(config.me.route) : null;

  const protectedMatchers: CompiledPathMatcher[] = (config?.protectedRoutes ?? []).map((p) =>
    compileRoutePattern(p)
  );
  const publicMatchers: CompiledPathMatcher[] = (config?.publicRoutes ?? []).map((p) =>
    compileRoutePattern(p)
  );

  // Built-in auth entrypoints (login/refresh/logout) are implicitly public for guard checks
  const buildUnauthorized = (reason?: string): MockResponse => {
    const status = config?.unauthorized?.status ?? 401;
    const body =
      config?.unauthorized?.body !== undefined
        ? structuredClone(config.unauthorized.body)
        : {
            error: 'Unauthorized',
            ...(reason ? { reason } : {}),
          };
    return {
      status,
      body,
      headers: config?.unauthorized?.headers ? { ...config.unauthorized.headers } : undefined,
    };
  };

  function extractTokenWithSource(req: ParsedRequest): {
    token: string;
    source: 'bearer' | 'cookie';
  } | null {
    if (bearerEnabled) {
      const headerVal = req.headers[headerName];
      if (headerVal) {
        const match = /^Bearer\s+(.+)$/i.exec(headerVal.trim());
        if (match && match[1]) {
          return { token: match[1].trim(), source: 'bearer' };
        }
      }
    }

    if (cookieSettings.enabled) {
      const cookieVal = req.cookies[cookieSettings.name];
      if (cookieVal) {
        return { token: cookieVal, source: 'cookie' };
      }
    }

    return null;
  }

  function extractAuth(req: ParsedRequest): {
    auth: AuthInfo | null;
    reason?: 'missing' | 'malformed' | 'invalid_signature' | 'expired' | 'revoked';
  } {
    if (!enabled) return { auth: null };
    const found = extractTokenWithSource(req);
    if (!found) {
      return { auth: null, reason: 'missing' };
    }
    const verified = tokens.verify(found.token, secret);
    if (!verified.valid || !verified.payload) {
      return { auth: null, reason: verified.reason ?? 'invalid_signature' };
    }
    return {
      auth: {
        token: found.token,
        payload: verified.payload,
        source: found.source,
      },
    };
  }

  function buildAuthCookies(accessToken: string, refreshToken?: string): CookieDirective[] {
    const list: CookieDirective[] = [
      {
        name: cookieSettings.name,
        value: accessToken,
        httpOnly: cookieSettings.httpOnly,
        secure: cookieSettings.secure,
        sameSite: cookieSettings.sameSite,
        path: cookieSettings.path,
        domain: cookieSettings.domain,
        maxAge: cookieSettings.maxAge,
        partitioned: cookieSettings.partitioned,
      },
    ];
    if (refreshToken) {
      list.push({
        name: cookieSettings.refreshName,
        value: refreshToken,
        httpOnly: cookieSettings.httpOnly,
        secure: cookieSettings.secure,
        sameSite: cookieSettings.sameSite,
        path: cookieSettings.path,
        domain: cookieSettings.domain,
        maxAge: cookieSettings.refreshMaxAge,
        partitioned: cookieSettings.partitioned,
      });
    }
    return list;
  }

  return {
    enabled,
    secret,
    expiresIn,
    cookieSettings,

    matchesAuthEndpoint(method: string, pathname: string): boolean {
      if (!enabled) return false;
      return Boolean(
        loginMatcher?.match(method, pathname) ||
          refreshMatcher?.match(method, pathname) ||
          logoutMatcher?.match(method, pathname) ||
          meMatcher?.match(method, pathname)
      );
    },

    extractAuth,

    handleAuthEndpoint(req: ParsedRequest, templateCtx: TemplateContext): MockResponse | null {
      if (!enabled || !config) return null;

      // 1. Login endpoint
      if (config.login && loginMatcher?.match(req.method, req.path)) {
        const loginCfg = config.login;
        let matchedRule: AuthCredentialRule | undefined;

        if (Array.isArray(loginCfg.credentials) && loginCfg.credentials.length > 0) {
          matchedRule = loginCfg.credentials.find((rule) => matchesCredentials(rule, req.body));
          if (!matchedRule) {
            return {
              status: loginCfg.invalidStatus ?? 401,
              body:
                loginCfg.invalidBody !== undefined
                  ? interpolateTemplates(loginCfg.invalidBody, templateCtx)
                  : { error: 'Invalid credentials' },
            };
          }
        }

        const claims = matchedRule?.claims
          ? { ...matchedRule.claims }
          : deriveClaimsFromBody(req.body, loginCfg.defaultClaims);

        const accessToken = tokens.sign(claims, { secret, expiresIn, type: 'access' });
        const wantsRefresh = Boolean(config.refresh || loginCfg.refreshTokenField);
        const refreshToken = wantsRefresh
          ? tokens.sign(claims, { secret, expiresIn: refreshExpiresIn, type: 'refresh' })
          : undefined;

        const shouldSetCookie = loginCfg.setCookie ?? cookieSettings.enabled;
        const cookies = shouldSetCookie ? buildAuthCookies(accessToken, refreshToken) : undefined;

        const includeTokenInBody = loginCfg.includeTokenInBody ?? true;
        const tokenField = loginCfg.tokenField ?? 'accessToken';
        const refreshField = loginCfg.refreshTokenField ?? 'refreshToken';

        const responseBody: Record<string, unknown> = {
          ...(loginCfg.response ? interpolateTemplates(loginCfg.response, templateCtx) : {}),
          ...(matchedRule?.response ? interpolateTemplates(matchedRule.response, templateCtx) : {}),
        };

        if (includeTokenInBody) {
          responseBody[tokenField] = accessToken;
          if (refreshToken) {
            responseBody[refreshField] = refreshToken;
          }
        }
        if (Object.keys(responseBody).length === 0) {
          responseBody.ok = true;
          responseBody.user = claims;
        }

        return {
          status: matchedRule?.status ?? loginCfg.status ?? 200,
          body: responseBody,
          cookies,
        };
      }

      // 2. Refresh endpoint
      if (config.refresh && refreshMatcher?.match(req.method, req.path)) {
        const refreshCfg = config.refresh;
        const refreshField = refreshCfg.refreshTokenField ?? 'refreshToken';
        const tokenField = refreshCfg.tokenField ?? 'accessToken';

        // Accept refresh token from body, HttpOnly refresh cookie, or access cookie/bearer
        const bodyRefresh =
          req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)[refreshField]
            : undefined;
        const cookieRefresh = req.cookies[cookieSettings.refreshName];
        const fallbackAuth = extractTokenWithSource(req);
        const candidateToken =
          typeof bodyRefresh === 'string' && bodyRefresh
            ? bodyRefresh
            : cookieRefresh || fallbackAuth?.token;

        if (!candidateToken) {
          return buildUnauthorized('missing');
        }

        const verified = tokens.verify(candidateToken, secret);
        if (!verified.valid || !verified.payload) {
          return buildUnauthorized(verified.reason);
        }

        // Strip old JWT timing claims before re-signing
        const { iat: _iat, exp: _exp, jti: _jti, tokenType: _tt, ...userClaims } = verified.payload;
        const newAccessToken = tokens.sign(userClaims, { secret, expiresIn, type: 'access' });
        const newRefreshToken = tokens.sign(userClaims, {
          secret,
          expiresIn: refreshExpiresIn,
          type: 'refresh',
        });

        const shouldSetCookie = refreshCfg.setCookie ?? cookieSettings.enabled;
        const cookies = shouldSetCookie ? buildAuthCookies(newAccessToken, newRefreshToken) : undefined;
        const includeTokenInBody = refreshCfg.includeTokenInBody ?? true;

        const body: Record<string, unknown> = includeTokenInBody
          ? { [tokenField]: newAccessToken, [refreshField]: newRefreshToken }
          : { ok: true };

        return {
          status: refreshCfg.status ?? 200,
          body,
          cookies,
        };
      }

      // 3. Logout endpoint
      if (config.logout && logoutMatcher?.match(req.method, req.path)) {
        const logoutCfg = config.logout;
        if (logoutCfg.revokeToken ?? true) {
          const found = extractTokenWithSource(req);
          if (found) tokens.revoke(found.token);
          const refreshCookie = req.cookies[cookieSettings.refreshName];
          if (refreshCookie) tokens.revoke(refreshCookie);
        }

        const shouldClearCookie = logoutCfg.clearCookie ?? cookieSettings.enabled;
        const clearCookies: ClearCookieDirective[] | undefined = shouldClearCookie
          ? [
              {
                name: cookieSettings.name,
                path: cookieSettings.path,
                domain: cookieSettings.domain,
                sameSite: cookieSettings.sameSite,
                secure: cookieSettings.secure,
                httpOnly: cookieSettings.httpOnly,
              },
              {
                name: cookieSettings.refreshName,
                path: cookieSettings.path,
                domain: cookieSettings.domain,
                sameSite: cookieSettings.sameSite,
                secure: cookieSettings.secure,
                httpOnly: cookieSettings.httpOnly,
              },
            ]
          : undefined;

        const status = logoutCfg.status ?? 204;
        return {
          status,
          body: status === 204 ? undefined : (logoutCfg.body ?? { ok: true }),
          clearCookies,
        };
      }

      // 4. Me endpoint
      if (config.me && meMatcher?.match(req.method, req.path)) {
        const authResult = extractAuth(req);
        if (!authResult.auth) {
          return buildUnauthorized(authResult.reason);
        }
        const meCfg = config.me;
        const body = meCfg.wrapField
          ? { [meCfg.wrapField]: authResult.auth.payload }
          : authResult.auth.payload;
        return {
          status: meCfg.status ?? 200,
          body,
        };
      }

      return null;
    },

    checkGuard(
      req: ParsedRequest,
      authResult: { auth: AuthInfo | null; reason?: string },
      openApiDoc: OpenApiDocument | null,
      openApiOperation: Record<string, unknown> | null
    ): MockResponse | null {
      if (!enabled || !config) return null;

      // Public routes always pass
      if (publicMatchers.some((m) => m.match(req.method, req.path))) {
        return null;
      }

      // Auth entrypoints are not blocked by guard
      if (
        loginMatcher?.match(req.method, req.path) ||
        refreshMatcher?.match(req.method, req.path) ||
        logoutMatcher?.match(req.method, req.path)
      ) {
        return null;
      }

      const isProtectedByRule = protectedMatchers.some((m) => m.match(req.method, req.path));
      const isProtectedByOpenApi = Boolean(
        config.respectOpenApiSecurity && operationRequiresSecurity(openApiDoc, openApiOperation)
      );

      if (!isProtectedByRule && !isProtectedByOpenApi) {
        return null;
      }

      if (!authResult.auth) {
        return buildUnauthorized(authResult.reason);
      }

      return null;
    },
  };
}
