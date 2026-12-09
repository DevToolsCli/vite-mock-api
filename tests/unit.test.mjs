import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compileRoutePattern,
  createMockStore,
  createTokenManager,
  generateFromSchema,
  generateOpenApiResponse,
  loadOpenApiState,
  parseCookieHeader,
  serializeClearCookie,
  serializeSetCookie,
} from '../dist/index.js';
import { loadResolvedMockConfig } from '../dist/config/load-config.js';
import { interpolateTemplates } from '../dist/supplement/templates.js';

test('compileRoutePattern matches OpenAPI {param}, Express :param, wildcards, and specificity', () => {
  const staticRoute = compileRoutePattern('GET /proxy/users/me');
  const paramRoute = compileRoutePattern('GET /proxy/users/{id}');
  const expressRoute = compileRoutePattern('POST /proxy/users/:userId/roles/:roleId');
  const wildcardRoute = compileRoutePattern('ALL /proxy/users/*');

  assert.ok(staticRoute.specificity > paramRoute.specificity);
  assert.ok(paramRoute.specificity > wildcardRoute.specificity);

  assert.deepEqual(staticRoute.match('GET', '/proxy/users/me'), { params: {} });
  assert.equal(staticRoute.match('POST', '/proxy/users/me'), null);

  assert.deepEqual(paramRoute.match('GET', '/proxy/users/u%201'), { params: { id: 'u 1' } });
  assert.deepEqual(expressRoute.match('POST', '/proxy/users/42/roles/admin'), {
    params: { userId: '42', roleId: 'admin' },
  });

  assert.deepEqual(wildcardRoute.match('DELETE', '/proxy/users/42/nested/path'), { params: {} });
});

test('OpenAPI generator respects example priority, $ref, cycles, allOf/oneOf, and headers', () => {
  const doc = {
    openapi: '3.0.3',
    info: { title: 'Test', version: '1.0.0' },
    paths: {
      '/proxy/users/{id}': {
        get: {
          responses: {
            '200': {
              description: 'ok',
              headers: {
                'X-Rate-Limit': { example: '100' },
              },
              content: {
                'application/json': {
                  examples: {
                    defaultUser: { value: { id: 'ex-1', name: 'Example User' } },
                    adminUser: { $ref: '#/components/examples/Users_Admin' },
                  },
                  schema: { $ref: '#/components/schemas/Users_User' },
                },
              },
            },
            '404': {
              description: 'not found',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      code: { type: 'string', default: 'USER_NOT_FOUND' },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
    components: {
      examples: {
        Users_Admin: {
          value: { id: 'admin-1', name: 'Admin', role: 'admin' },
        },
      },
      schemas: {
        Users_Base: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            email: { type: 'string', format: 'email' },
          },
        },
        Users_Node: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            parent: { $ref: '#/components/schemas/Users_Node' },
          },
        },
        Users_User: {
          allOf: [
            { $ref: '#/components/schemas/Users_Base' },
            {
              type: 'object',
              properties: {
                role: { type: 'string', enum: ['member', 'owner'] },
                active: { type: 'boolean' },
                age: { type: 'integer', minimum: 21, maximum: 50 },
                nickname: { type: ['string', 'null'] },
              },
            },
          ],
        },
      },
    },
  };

  const op = doc.paths['/proxy/users/{id}'].get;

  // Priority: first example by default
  const defaultResp = generateOpenApiResponse(doc, op);
  assert.equal(defaultResp.status, 200);
  assert.deepEqual(defaultResp.body, { id: 'ex-1', name: 'Example User' });
  assert.equal(defaultResp.headers['X-Rate-Limit'], '100');

  // Named $ref example
  const adminResp = generateOpenApiResponse(doc, op, { exampleName: 'adminUser' });
  assert.deepEqual(adminResp.body, { id: 'admin-1', name: 'Admin', role: 'admin' });

  // Error status generation from OpenAPI 404 schema
  const notFound = generateOpenApiResponse(doc, op, { status: 404 });
  assert.equal(notFound.status, 404);
  assert.deepEqual(notFound.body, { code: 'USER_NOT_FOUND' });

  // Direct schema synthesis (allOf + enum + constraints + OAS 3.1 nullable array)
  const generatedUser = generateFromSchema(doc, { $ref: '#/components/schemas/Users_User' });
  assert.equal(typeof generatedUser.id, 'string');
  assert.equal(generatedUser.email, 'mock.user@example.com');
  assert.equal(generatedUser.role, 'member');
  assert.equal(generatedUser.active, true);
  assert.ok(generatedUser.age >= 21 && generatedUser.age <= 50);
  assert.equal(typeof generatedUser.nickname, 'string');

  // Cycle protection should terminate cleanly
  const node = generateFromSchema(doc, { $ref: '#/components/schemas/Users_Node' });
  assert.equal(typeof node.title, 'string');
  assert.equal(node.parent, null);
});

test('Cookies parser and Set-Cookie serializer support HttpOnly and clearing', () => {
  const parsed = parseCookieHeader('session_token=abc%20123; theme="dark"; empty=');
  assert.deepEqual(parsed, { session_token: 'abc 123', theme: 'dark', empty: '' });

  const header = serializeSetCookie('session_token', 'jwt.val.here', {
    httpOnly: true,
    sameSite: 'Strict',
    secure: true,
    maxAge: 3600,
    path: '/',
  });
  assert.match(header, /^session_token=jwt\.val\.here;/);
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  assert.match(header, /Secure/);
  assert.match(header, /Max-Age=3600/);

  const cleared = serializeClearCookie('session_token');
  assert.match(cleared, /Max-Age=0/);
  assert.match(cleared, /HttpOnly/);
});

test('TokenManager signs, verifies, expires, and revokes HS256 JWTs', () => {
  const tokens = createTokenManager('test-secret', 60);
  const jwt = tokens.sign({ sub: 'user-1', role: 'admin' });

  assert.equal(jwt.split('.').length, 3);
  const decoded = tokens.decode(jwt);
  assert.equal(decoded?.sub, 'user-1');
  assert.equal(decoded?.role, 'admin');

  const ok = tokens.verify(jwt);
  assert.equal(ok.valid, true);
  assert.equal(ok.payload?.sub, 'user-1');

  // Wrong secret fails
  const badSig = tokens.verify(jwt, 'wrong-secret');
  assert.equal(badSig.valid, false);
  assert.equal(badSig.reason, 'invalid_signature');

  // Expired token fails
  const expired = tokens.sign({ sub: 'u', exp: Math.floor(Date.now() / 1000) - 10 });
  const expCheck = tokens.verify(expired);
  assert.equal(expCheck.valid, false);
  assert.equal(expCheck.reason, 'expired');

  // Revocation works and reset clears revocations
  tokens.revoke(jwt);
  assert.equal(tokens.verify(jwt).reason, 'revoked');
  tokens.reset();
  assert.equal(tokens.verify(jwt).valid, true);
});

test('MockStore manages state, collections CRUD, and resets back to seed', () => {
  const store = createMockStore({
    state: { count: 1 },
    collections: {
      items: {
        basePath: '/items',
        seed: [{ id: '1', name: 'Alpha' }],
      },
    },
  });

  assert.equal(store.get('count'), 1);
  store.set('count', 99);
  assert.equal(store.get('count'), 99);

  const items = store.collection('items');
  assert.equal(items.all().length, 1);

  const created = items.create({ name: 'Beta' });
  assert.ok(created.id);
  assert.equal(items.all().length, 2);

  items.update('1', { name: 'Alpha Updated' });
  assert.equal(items.findById('1')?.name, 'Alpha Updated');

  assert.equal(items.remove('1'), true);
  assert.equal(items.findById('1'), undefined);

  store.reset();
  assert.equal(store.get('count'), 1);
  assert.deepEqual(items.all(), [{ id: '1', name: 'Alpha' }]);
});

test('interpolateTemplates preserves native types for exact placeholders and formats inline strings', () => {
  const ctx = {
    params: { id: '42' },
    query: { tab: 'profile' },
    headers: { 'x-tenant': 'acme' },
    cookies: { lang: 'es' },
    body: { amount: 150, user: { name: 'Ana' } },
    auth: { token: 't', source: 'cookie', payload: { sub: 'u-1' } },
    state: { version: 3 },
  };

  const out = interpolateTemplates(
    {
      id: '{{params.id}}',
      amount: '{{body.amount}}',
      greeting: 'Hola {{body.user.name}} ({{headers.x-tenant}} / {{cookies.lang}})',
      sub: '{{auth.sub}}',
      version: '{{state.version}}',
      reqId: '{{uuid}}',
      ts: '{{now}}',
    },
    ctx
  );

  assert.equal(out.id, '42');
  assert.equal(out.amount, 150);
  assert.equal(out.greeting, 'Hola Ana (acme / es)');
  assert.equal(out.sub, 'u-1');
  assert.equal(out.version, 3);
  assert.match(out.reqId, /^[0-9a-f-]{36}$/);
  assert.match(out.ts, /^\d{4}-\d{2}-\d{2}T/);
});

test('Config loader merges package.json < external JSONC configFile < inline options', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vite-mock-api-cfg-'));
  try {
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name: 'fixture',
        viteMockApi: {
          delay: 50,
          headers: { 'X-From': 'pkg', 'X-Pkg-Only': '1' },
          routes: { 'GET /a': { status: 200, body: { src: 'pkg' } } },
        },
      })
    );

    writeFileSync(
      join(dir, 'vite-mock-api.jsonc'),
      `{
        // External JSONC override
        "delay": 100,
        "headers": { "X-From": "jsonc", "X-File-Only": "1", },
        "routes": { "GET /b": { "status": 201, "body": { "src": "jsonc" } } },
      }`
    );

    const loaded = await loadResolvedMockConfig(dir, {
      headers: { 'X-Inline': '1' },
    });

    assert.equal(loaded.config.delay, 100);
    assert.deepEqual(loaded.config.headers, {
      'X-From': 'jsonc',
      'X-Pkg-Only': '1',
      'X-File-Only': '1',
      'X-Inline': '1',
    });
    assert.ok(loaded.config.routes?.['GET /a']);
    assert.ok(loaded.config.routes?.['GET /b']);

    // configFile: false skips external file
    const pkgOnly = await loadResolvedMockConfig(dir, { configFile: false });
    assert.equal(pkgOnly.configFilePath, null);
    assert.equal(pkgOnly.config.delay, 50);
    assert.equal(pkgOnly.config.headers?.['X-From'], 'pkg');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadOpenApiState resolves auto-openapi contract from parent node_modules/@api', () => {
  const root = mkdtempSync(join(tmpdir(), 'vite-mock-api-oas-'));
  try {
    const appDir = join(root, 'apps', 'web');
    const apiDir = join(root, 'node_modules', '@api');
    mkdirSync(appDir, { recursive: true });
    mkdirSync(apiDir, { recursive: true });

    writeFileSync(
      join(apiDir, 'meta.json'),
      JSON.stringify({
        schemaVersion: 1,
        alias: '@api',
        proxyPrefix: '/proxy',
        generatedAt: '2026-12-09T18:00:00.000Z',
        apis: [{ name: 'users', repo: 'api-users', prefix: '/proxy/users' }],
      })
    );
    writeFileSync(
      join(apiDir, 'openapi.json'),
      JSON.stringify({
        openapi: '3.0.3',
        info: { title: 'Merged', version: '1.0.0' },
        paths: {
          '/proxy/users': {
            get: { responses: { '200': { description: 'ok' } } },
          },
        },
      })
    );

    const state = loadOpenApiState({ rootDir: appDir, alias: '@api' });
    assert.equal(state.mode, 'auto-openapi');
    assert.equal(state.meta?.schemaVersion, 1);
    assert.deepEqual(state.prefixes, ['/proxy/users']);
    assert.equal(state.operations.length, 1);
    assert.equal(state.operations[0].pathTemplate, '/proxy/users');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
