import { DEFAULT_CONTROL_PREFIX } from '../config/load-config.js';
import type { ParsedRequest } from '../http/request.js';
import type { MockResponse, RequestHistoryEntry, TokenManagerApi } from '../types.js';
import type { MockStoreController } from './store.js';

export interface ControlContext {
  controlPrefix: string;
  getStatus: () => Record<string, unknown>;
  resetAll: () => void;
  getScenario: () => string | null;
  setScenario: (name: string | null) => { ok: boolean; available: string[]; activeScenario: string | null };
  store: MockStoreController;
  tokens: TokenManagerApi;
  authSecret: string;
  authExpiresIn: number;
  getHistory: () => RequestHistoryEntry[];
  clearHistory: () => void;
}

export function resolveControlPrefix(option: boolean | string | undefined): string | null {
  if (option === false) return null;
  if (typeof option === 'string' && option.trim()) {
    const trimmed = option.trim();
    const withLeading = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return withLeading.replace(/\/+$/, '');
  }
  return DEFAULT_CONTROL_PREFIX;
}

export function handleControlRequest(
  req: ParsedRequest,
  ctx: ControlContext
): MockResponse | null {
  if (!req.path.startsWith(`${ctx.controlPrefix}/`) && req.path !== ctx.controlPrefix) {
    return null;
  }

  const subPath = req.path.slice(ctx.controlPrefix.length) || '/';

  // GET /__mock__/status (or /__mock__)
  if ((subPath === '/' || subPath === '/status') && req.method === 'GET') {
    return {
      status: 200,
      body: ctx.getStatus(),
    };
  }

  // POST /__mock__/reset
  if (subPath === '/reset' && req.method === 'POST') {
    ctx.resetAll();
    return {
      status: 200,
      body: { ok: true, message: 'Mock store, tokens, error counters, history, and scenario reset.' },
    };
  }

  // GET /__mock__/scenario
  if (subPath === '/scenario' && req.method === 'GET') {
    const status = ctx.getStatus();
    return {
      status: 200,
      body: {
        activeScenario: ctx.getScenario(),
        availableScenarios: status.scenarios ?? [],
      },
    };
  }

  // POST /__mock__/scenario
  if (subPath === '/scenario' && req.method === 'POST') {
    const body =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const name = body.scenario === null || body.scenario === '' ? null : String(body.scenario ?? '');
    const result = ctx.setScenario(name);
    if (!result.ok) {
      return {
        status: 404,
        body: {
          error: `Unknown scenario "${name}".`,
          availableScenarios: result.available,
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        activeScenario: result.activeScenario,
        availableScenarios: result.available,
      },
    };
  }

  // GET /__mock__/store
  if (subPath === '/store' && req.method === 'GET') {
    return {
      status: 200,
      body: ctx.store.snapshot(),
    };
  }

  // POST /__mock__/store (mutate state or seed a collection)
  if (subPath === '/store' && req.method === 'POST') {
    const body =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};

    if (body.state && typeof body.state === 'object' && !Array.isArray(body.state)) {
      for (const [k, v] of Object.entries(body.state as Record<string, unknown>)) {
        ctx.store.set(k, v);
      }
    }

    if (body.collections && typeof body.collections === 'object' && !Array.isArray(body.collections)) {
      for (const [colName, items] of Object.entries(body.collections as Record<string, unknown>)) {
        if (Array.isArray(items)) {
          ctx.store.collection(colName).seed(items as Record<string, unknown>[]);
        }
      }
    }

    return {
      status: 200,
      body: { ok: true, store: ctx.store.snapshot() },
    };
  }

  // GET /__mock__/requests
  if (subPath === '/requests' && req.method === 'GET') {
    return {
      status: 200,
      body: {
        count: ctx.getHistory().length,
        requests: ctx.getHistory(),
      },
    };
  }

  // DELETE /__mock__/requests
  if (subPath === '/requests' && req.method === 'DELETE') {
    ctx.clearHistory();
    return {
      status: 200,
      body: { ok: true },
    };
  }

  // POST /__mock__/token (mint a valid JWT for quick manual/E2E testing)
  if (subPath === '/token' && req.method === 'POST') {
    const body =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const claims =
      body.claims && typeof body.claims === 'object' && !Array.isArray(body.claims)
        ? (body.claims as Record<string, unknown>)
        : { sub: 'dev-user', role: 'admin' };
    const expiresIn = typeof body.expiresIn === 'number' ? body.expiresIn : ctx.authExpiresIn;
    const token = ctx.tokens.sign(claims, { secret: ctx.authSecret, expiresIn, type: 'access' });
    return {
      status: 200,
      body: { token, claims, expiresIn },
    };
  }

  return {
    status: 404,
    body: {
      error: `Unknown mock control endpoint "${req.method} ${req.path}".`,
      endpoints: [
        `GET ${ctx.controlPrefix}/status`,
        `POST ${ctx.controlPrefix}/reset`,
        `GET|POST ${ctx.controlPrefix}/scenario`,
        `GET|POST ${ctx.controlPrefix}/store`,
        `GET|DELETE ${ctx.controlPrefix}/requests`,
        `POST ${ctx.controlPrefix}/token`,
      ],
    },
  };
}
