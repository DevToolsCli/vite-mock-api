import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { viteMockApi } from '../dist/index.js';

function createSampleOpenApi() {
  return {
    openapi: '3.0.3',
    info: { title: 'Merged APIs', version: '1.0.0' },
    paths: {
      '/proxy/auth/login': {
        post: {
          responses: {
            '200': { description: 'Logged in' },
          },
        },
      },
      '/proxy/users': {
        get: {
          security: [{ bearerAuth: [] }],
          responses: {
            '200': {
              description: 'List users',
              content: {
                'application/json': {
                  schema: {
                    type: 'array',
                    items: { $ref: '#/components/schemas/Users_User' },
                  },
                },
              },
            },
          },
        },
      },
      '/proxy/users/{id}': {
        get: {
          responses: {
            '200': {
              description: 'Single user',
              content: {
                'application/json': {
                  examples: {
                    regular: { value: { id: 'u-regular', name: 'Regular', role: 'user' } },
                    admin: { value: { id: 'u-admin', name: 'Admin', role: 'admin' } },
                  },
                  schema: { $ref: '#/components/schemas/Users_User' },
                },
              },
            },
            '404': {
              description: 'Not found',
              content: {
                'application/json': {
                  example: { error: 'User not found in OpenAPI', code: 'NOT_FOUND' },
                },
              },
            },
          },
        },
      },
      '/proxy/orders': {
        get: {
          responses: {
            '200': {
              description: 'Orders list',
              content: {
                'application/json': {
                  example: [{ id: 'ord-1', total: 120 }],
                },
              },
            },
          },
        },
      },
      '/proxy/passthrough-check': {
        get: {
          responses: {
            '200': {
              description: 'Mocked unless passthrough',
              content: { 'application/json': { example: { mocked: true } } },
            },
          },
        },
      },
    },
    components: {
      schemas: {
        Users_User: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string' },
            email: { type: 'string', format: 'email' },
          },
        },
      },
    },
  };
}

function setupFixtureProject(pkgMockConfig) {
  const dir = mkdtempSync(join(tmpdir(), 'vite-mock-api-e2e-'));
  const apiDir = join(dir, 'node_modules', '@api');
  mkdirSync(apiDir, { recursive: true });

  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body>OK</body></html>');
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'fixture-vite-app',
        type: 'module',
        ...(pkgMockConfig ? { viteMockApi: pkgMockConfig } : {}),
      },
      null,
      2
    )
  );
  writeFileSync(
    join(apiDir, 'meta.json'),
    JSON.stringify({
      schemaVersion: 1,
      alias: '@api',
      proxyPrefix: '/proxy',
      generatedAt: '2026-12-09T18:00:00.000Z',
      apis: [
        { name: 'auth', repo: 'api-auth', prefix: '/proxy/auth' },
        { name: 'users', repo: 'api-users', prefix: '/proxy/users' },
        { name: 'orders', repo: 'api-orders', prefix: '/proxy/orders' },
      ],
    })
  );
  writeFileSync(join(apiDir, 'openapi.json'), JSON.stringify(createSampleOpenApi(), null, 2));

  return dir;
}

function extractCookiePairs(setCookieHeaders) {
  return setCookieHeaders
    .map((h) => h.split(';')[0])
    .filter(Boolean)
    .join('; ');
}

test('Inactive outside --mode mock and active in --mode mock', async () => {
  const dir = setupFixtureProject({ log: false });

  // 1. Default development mode -> plugin does NOT intercept
  const devServer = await createServer({
    root: dir,
    mode: 'development',
    logLevel: 'silent',
    server: { port: 0 },
    plugins: [
      viteMockApi(),
      {
        name: 'downstream-check',
        configureServer(server) {
          server.middlewares.use('/proxy/orders', (_req, res) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ fromDownstream: true }));
          });
        },
      },
    ],
  });

  try {
    await devServer.listen();
    const baseUrl = devServer.resolvedUrls.local[0].replace(/\/$/, '');
    const resp = await fetch(`${baseUrl}/proxy/orders`);
    assert.deepEqual(await resp.json(), { fromDownstream: true });
  } finally {
    await devServer.close();
  }

  // 2. --mode mock -> plugin DOES intercept before downstream middleware
  const mockServer = await createServer({
    root: dir,
    mode: 'mock',
    logLevel: 'silent',
    server: { port: 0 },
    plugins: [
      viteMockApi(),
      {
        name: 'downstream-check',
        configureServer(server) {
          server.middlewares.use('/proxy/orders', (_req, res) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ fromDownstream: true }));
          });
        },
      },
    ],
  });

  try {
    await mockServer.listen();
    const baseUrl = mockServer.resolvedUrls.local[0].replace(/\/$/, '');
    const resp = await fetch(`${baseUrl}/proxy/orders`);
    assert.equal(resp.status, 200);
    assert.deepEqual(await resp.json(), [{ id: 'ord-1', total: 120 }]);
  } finally {
    await mockServer.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Full declarative package.json flow: auth, JWT, HttpOnly cookies, memory CRUD, errors, scenarios, headers, control API', async () => {
  const dir = setupFixtureProject({
    log: false,
    headers: { 'X-Global-Mock': 'yes' },
    passthrough: ['GET /proxy/passthrough-check'],
    auth: {
      secret: 'e2e-secret',
      bearer: true,
      cookie: {
        name: 'session_token',
        refreshName: 'refresh_token',
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
      },
      respectOpenApiSecurity: true,
      protectedRoutes: ['/proxy/orders'],
      publicRoutes: ['/proxy/public/*'],
      login: {
        route: 'POST /proxy/auth/login',
        credentials: [
          {
            match: { email: 'admin@acme.com', password: 'secret' },
            claims: { sub: 'u-1', email: 'admin@acme.com', role: 'admin' },
            response: { user: { id: 'u-1', email: 'admin@acme.com' } },
          },
        ],
        setCookie: true,
        includeTokenInBody: true,
      },
      refresh: {
        route: 'POST /proxy/auth/refresh',
        setCookie: true,
        includeTokenInBody: true,
      },
      logout: {
        route: 'POST /proxy/auth/logout',
        clearCookie: true,
        revokeToken: true,
        status: 204,
      },
      me: {
        route: 'GET /proxy/auth/me',
        wrapField: 'user',
      },
    },
    memory: {
      collections: {
        users: {
          basePath: '/proxy/users',
          seed: [{ id: 'u-1', name: 'Ana', email: 'admin@acme.com' }],
        },
      },
      state: { env: 'mock-e2e' },
    },
    routes: {
      'GET /proxy/public/info/{slug}': {
        status: 200,
        headers: { 'X-Route-Header': 'custom-{{params.slug}}' },
        body: { slug: '{{params.slug}}', env: '{{state.env}}' },
      },
    },
    errors: [
      {
        match: 'GET /proxy/orders',
        status: 503,
        body: { error: 'Transient failure' },
        times: 1,
      },
      {
        match: 'GET /proxy/orders',
        status: 422,
        body: { error: 'Conditional failure' },
        when: { 'query.fail': '1' },
      },
    ],
    scenarios: {
      'empty-orders': {
        routes: {
          'GET /proxy/orders': { status: 200, body: [] },
        },
      },
    },
  });

  const server = await createServer({
    root: dir,
    mode: 'mock',
    logLevel: 'silent',
    server: { port: 0 },
    plugins: [
      viteMockApi(),
      {
        name: 'passthrough-target',
        configureServer(s) {
          s.middlewares.use('/proxy/passthrough-check', (_req, res) => {
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ passedThrough: true }));
          });
        },
      },
    ],
  });

  try {
    await server.listen();
    const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');

    // 1. Public route with template interpolation and headers
    const pubResp = await fetch(`${baseUrl}/proxy/public/info/hello`);
    assert.equal(pubResp.status, 200);
    assert.equal(pubResp.headers.get('x-global-mock'), 'yes');
    assert.equal(pubResp.headers.get('x-route-header'), 'custom-hello');
    assert.deepEqual(await pubResp.json(), { slug: 'hello', env: 'mock-e2e' });

    // 2. Passthrough route bypasses mock
    const ptResp = await fetch(`${baseUrl}/proxy/passthrough-check`);
    assert.deepEqual(await ptResp.json(), { passedThrough: true });

    // 3. Protected routes reject unauthenticated calls (OpenAPI security + protectedRoutes)
    assert.equal((await fetch(`${baseUrl}/proxy/users`)).status, 401);
    assert.equal((await fetch(`${baseUrl}/proxy/orders`)).status, 401);

    // 4. Login with wrong credentials -> 401
    const badLogin = await fetch(`${baseUrl}/proxy/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@acme.com', password: 'wrong' }),
    });
    assert.equal(badLogin.status, 401);

    // 5. Login with valid credentials -> JWT + real HttpOnly Set-Cookie headers
    const loginResp = await fetch(`${baseUrl}/proxy/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@acme.com', password: 'secret' }),
    });
    assert.equal(loginResp.status, 200);
    const loginBody = await loginResp.json();
    assert.ok(loginBody.accessToken);
    assert.ok(loginBody.refreshToken);
    assert.equal(loginBody.user.email, 'admin@acme.com');

    const setCookies = loginResp.headers.getSetCookie();
    assert.equal(setCookies.length, 2);
    assert.ok(setCookies.some((c) => c.startsWith('session_token=') && c.includes('HttpOnly')));
    assert.ok(setCookies.some((c) => c.startsWith('refresh_token=') && c.includes('HttpOnly')));
    const cookieHeader = extractCookiePairs(setCookies);

    // 6. GET /proxy/auth/me authenticated via HttpOnly cookie
    const meResp = await fetch(`${baseUrl}/proxy/auth/me`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(meResp.status, 200);
    const meBody = await meResp.json();
    assert.equal(meBody.user.sub, 'u-1');
    assert.equal(meBody.user.role, 'admin');

    // 7. Error rule `times: 1` fails first call with 503, second call succeeds with OpenAPI response!
    const ordFail = await fetch(`${baseUrl}/proxy/orders`, {
      headers: { Authorization: `Bearer ${loginBody.accessToken}` },
    });
    assert.equal(ordFail.status, 503);
    assert.deepEqual(await ordFail.json(), { error: 'Transient failure' });

    const ordOk = await fetch(`${baseUrl}/proxy/orders`, {
      headers: { Authorization: `Bearer ${loginBody.accessToken}` },
    });
    assert.equal(ordOk.status, 200);
    assert.deepEqual(await ordOk.json(), [{ id: 'ord-1', total: 120 }]);

    // 8. Conditional error rule `when: { query.fail: '1' }`
    const ordCond = await fetch(`${baseUrl}/proxy/orders?fail=1`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(ordCond.status, 422);

    // 9. Scenario switching via header and via control endpoint
    const ordEmptyHeader = await fetch(`${baseUrl}/proxy/orders`, {
      headers: { Cookie: cookieHeader, 'x-mock-scenario': 'empty-orders' },
    });
    assert.deepEqual(await ordEmptyHeader.json(), []);

    await fetch(`${baseUrl}/__mock__/scenario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'empty-orders' }),
    });
    const ordEmptyActive = await fetch(`${baseUrl}/proxy/orders`, {
      headers: { Cookie: cookieHeader },
    });
    assert.deepEqual(await ordEmptyActive.json(), []);

    // Clear scenario
    await fetch(`${baseUrl}/__mock__/scenario`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: null }),
    });

    // 10. Memory CRUD persistence (GET -> POST -> GET -> PATCH -> DELETE -> 404)
    const usersInitial = await (
      await fetch(`${baseUrl}/proxy/users`, { headers: { Cookie: cookieHeader } })
    ).json();
    assert.equal(usersInitial.length, 1);

    const createdUserResp = await fetch(`${baseUrl}/proxy/users`, {
      method: 'POST',
      headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Luis', email: 'luis@acme.com' }),
    });
    assert.equal(createdUserResp.status, 201);
    const createdUser = await createdUserResp.json();
    assert.ok(createdUser.id);
    assert.equal(createdUser.name, 'Luis');

    const patchedUser = await (
      await fetch(`${baseUrl}/proxy/users/${createdUser.id}`, {
        method: 'PATCH',
        headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Luis M.' }),
      })
    ).json();
    assert.equal(patchedUser.name, 'Luis M.');

    const deletedResp = await fetch(`${baseUrl}/proxy/users/${createdUser.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(deletedResp.status, 204);

    // 11. Runtime OpenAPI control headers (x-mock-status: 404)
    const runtime404 = await fetch(`${baseUrl}/proxy/users/u-1`, {
      headers: { Cookie: cookieHeader, 'x-mock-status': '404' },
    });
    assert.equal(runtime404.status, 404);
    assert.deepEqual(await runtime404.json(), {
      error: 'User not found in OpenAPI',
      code: 'NOT_FOUND',
    });

    // 12. Refresh token flow via HttpOnly cookie
    const refreshResp = await fetch(`${baseUrl}/proxy/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(refreshResp.status, 200);
    const refreshed = await refreshResp.json();
    assert.ok(refreshed.accessToken);
    assert.notEqual(refreshed.accessToken, loginBody.accessToken);

    // 13. Logout revokes token and emits Set-Cookie with Max-Age=0
    const logoutResp = await fetch(`${baseUrl}/proxy/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookieHeader },
    });
    assert.equal(logoutResp.status, 204);
    const clearedCookies = logoutResp.headers.getSetCookie();
    assert.ok(clearedCookies.some((c) => c.startsWith('session_token=') && c.includes('Max-Age=0')));

    // Old token is now revoked!
    const afterLogout = await fetch(`${baseUrl}/proxy/auth/me`, {
      headers: { Authorization: `Bearer ${loginBody.accessToken}` },
    });
    assert.equal(afterLogout.status, 401);
    const afterLogoutBody = await afterLogout.json();
    assert.equal(afterLogoutBody.reason, 'revoked');

    // 14. Control endpoints: status, requests, token, reset
    const statusResp = await (await fetch(`${baseUrl}/__mock__/status`)).json();
    assert.equal(statusResp.openApiMode, 'auto-openapi');
    assert.equal(statusResp.authEnabled, true);
    assert.ok(statusResp.historyCount > 5);

    const reqHistory = await (await fetch(`${baseUrl}/__mock__/requests`)).json();
    assert.ok(reqHistory.count > 5);

    const minted = await (
      await fetch(`${baseUrl}/__mock__/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ claims: { sub: 'qa-bot', role: 'qa' } }),
      })
    ).json();
    assert.ok(minted.token);

    const meBot = await (
      await fetch(`${baseUrl}/proxy/auth/me`, {
        headers: { Authorization: `Bearer ${minted.token}` },
      })
    ).json();
    assert.equal(meBot.user.sub, 'qa-bot');

    // Reset restores error counters & collections
    await fetch(`${baseUrl}/__mock__/reset`, { method: 'POST' });
    const ordFailAgain = await fetch(`${baseUrl}/proxy/orders`, {
      headers: { Authorization: `Bearer ${minted.token}` },
    });
    assert.equal(ordFailAgain.status, 503);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Independent configFile (.ts with handlers) and standalone spec + proxyPrefix work cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vite-mock-api-ext-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body>OK</body></html>');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'ext-app', type: 'module' }));
  writeFileSync(
    join(dir, 'openapi.json'),
    JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Standalone', version: '1.0.0' },
      paths: {
        '/products/{id}': {
          get: {
            responses: {
              '200': {
                description: 'ok',
                content: {
                  'application/json': {
                    example: { id: 'p-default', name: 'Widget', price: 10 },
                  },
                },
              },
            },
          },
        },
      },
    })
  );

  writeFileSync(
    join(dir, 'vite-mock-api.config.ts'),
    `
    export default {
      spec: './openapi.json',
      proxyPrefix: '/api',
      log: false,
      handlers: {
        'GET /api/products/{id}': (ctx) => {
          const base = ctx.openapi.generate();
          ctx.cookies.set('last_product', ctx.params.id, { httpOnly: true });
          return ctx.json({ ...(base.body as object), id: ctx.params.id, custom: true });
        },
      },
    };
    `
  );

  const server = await createServer({
    root: dir,
    mode: 'mock',
    logLevel: 'silent',
    server: { port: 0 },
    plugins: [viteMockApi()],
  });

  try {
    await server.listen();
    const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');
    const resp = await fetch(`${baseUrl}/api/products/sku-99`);
    assert.equal(resp.status, 200);
    assert.deepEqual(await resp.json(), {
      id: 'sku-99',
      name: 'Widget',
      price: 10,
      custom: true,
    });
    const cookies = resp.headers.getSetCookie();
    assert.ok(cookies.some((c) => c.startsWith('last_product=sku-99') && c.includes('HttpOnly')));
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mergeWithOpenApi, x-mock-example, and live hot-reload on package.json edit', async () => {
  const dir = setupFixtureProject({
    log: false,
    headers: { 'X-Version': 'v1' },
    routes: {
      'GET /proxy/users/{id}': {
        mergeWithOpenApi: true,
        body: { id: '{{params.id}}', enriched: true },
      },
    },
  });

  const server = await createServer({
    root: dir,
    mode: 'mock',
    logLevel: 'silent',
    server: { port: 0 },
    plugins: [viteMockApi()],
  });

  try {
    await server.listen();
    const baseUrl = server.resolvedUrls.local[0].replace(/\/$/, '');

    // mergeWithOpenApi + x-mock-example
    const resp1 = await fetch(`${baseUrl}/proxy/users/u-77`, {
      headers: { 'x-mock-example': 'admin' },
    });
    assert.equal(resp1.status, 200);
    assert.equal(resp1.headers.get('x-version'), 'v1');
    assert.deepEqual(await resp1.json(), {
      id: 'u-77',
      name: 'Admin',
      role: 'admin',
      enriched: true,
    });

    // Live hot-reload by modifying package.json
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'fixture-vite-app',
        type: 'module',
        viteMockApi: {
          log: false,
          headers: { 'X-Version': 'v2' },
          routes: {
            'GET /proxy/users/{id}': {
              mergeWithOpenApi: true,
              body: { id: '{{params.id}}', enriched: false, reloaded: true },
            },
          },
        },
      })
    );

    // Wait briefly for debounced fs.watch reload
    await new Promise((r) => setTimeout(r, 350));

    const resp2 = await fetch(`${baseUrl}/proxy/users/u-88`, {
      headers: { 'x-mock-example': 'regular' },
    });
    assert.equal(resp2.status, 200);
    assert.equal(resp2.headers.get('x-version'), 'v2');
    assert.deepEqual(await resp2.json(), {
      id: 'u-88',
      name: 'Regular',
      role: 'user',
      enriched: false,
      reloaded: true,
    });
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

