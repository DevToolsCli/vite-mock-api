import { randomUUID } from 'node:crypto';
import type { ParsedRequest } from '../http/request.js';
import { type CompiledPathMatcher, compileRoutePattern, normalizePathname } from '../openapi/matcher.js';
import type {
  MemoryCollectionConfig,
  MemoryConfig,
  MockCollectionApi,
  MockResponse,
  MockStoreApi,
} from '../types.js';

interface InternalCollection {
  name: string;
  idField: string;
  items: Record<string, unknown>[];
  initialSeed: Record<string, unknown>[];
  config?: MemoryCollectionConfig;
  listMatcher?: CompiledPathMatcher;
  itemMatcher?: CompiledPathMatcher;
}

export interface MockStoreController extends MockStoreApi {
  reconfigure(memory?: MemoryConfig, preserveRuntimeData?: boolean): void;
  matchesCollectionPath(pathname: string): boolean;
  handleCollectionRequest(req: ParsedRequest): MockResponse | null;
}

function cloneRecord<T>(value: T): T {
  return structuredClone(value);
}

export function createMockStore(initialConfig?: MemoryConfig): MockStoreController {
  let initialState: Record<string, unknown> = cloneRecord(initialConfig?.state ?? {});
  const state = new Map<string, unknown>(Object.entries(cloneRecord(initialState)));
  const collections = new Map<string, InternalCollection>();

  function buildCollectionEntry(
    name: string,
    idField: string,
    seed: Record<string, unknown>[],
    config?: MemoryCollectionConfig
  ): InternalCollection {
    const normalizedBase = config ? normalizePathname(config.basePath) : undefined;
    return {
      name,
      idField,
      items: cloneRecord(seed),
      initialSeed: cloneRecord(seed),
      config,
      listMatcher: normalizedBase ? compileRoutePattern(normalizedBase) : undefined,
      itemMatcher: normalizedBase ? compileRoutePattern(`${normalizedBase}/{id}`) : undefined,
    };
  }

  function configureCollections(memory?: MemoryConfig, preserveRuntimeData = false): void {
    const nextStateSeed = cloneRecord(memory?.state ?? {});
    initialState = nextStateSeed;

    if (!preserveRuntimeData) {
      state.clear();
      for (const [k, v] of Object.entries(cloneRecord(nextStateSeed))) {
        state.set(k, v);
      }
    } else {
      for (const [k, v] of Object.entries(cloneRecord(nextStateSeed))) {
        if (!state.has(k)) {
          state.set(k, v);
        }
      }
    }

    const configuredNames = new Set<string>();
    if (memory?.collections) {
      for (const [name, cfg] of Object.entries(memory.collections)) {
        configuredNames.add(name);
        const idField = cfg.idField ?? 'id';
        const seed = cfg.seed ?? [];
        const existing = collections.get(name);
        if (preserveRuntimeData && existing) {
          const updated = buildCollectionEntry(name, idField, seed, cfg);
          updated.items = existing.items;
          collections.set(name, updated);
        } else {
          collections.set(name, buildCollectionEntry(name, idField, seed, cfg));
        }
      }
    }

    if (!preserveRuntimeData) {
      for (const existingName of Array.from(collections.keys())) {
        if (!configuredNames.has(existingName)) {
          collections.delete(existingName);
        }
      }
    }
  }

  configureCollections(initialConfig, false);

  function wrapCollectionApi<T extends Record<string, unknown>>(
    entry: InternalCollection
  ): MockCollectionApi<T> {
    return {
      get name() {
        return entry.name;
      },
      get idField() {
        return entry.idField;
      },
      all(): T[] {
        return cloneRecord(entry.items) as T[];
      },
      find(predicate: (item: T) => boolean): T | undefined {
        const found = entry.items.find((item) => predicate(item as T));
        return found ? (cloneRecord(found) as T) : undefined;
      },
      filter(predicate: (item: T) => boolean): T[] {
        return cloneRecord(entry.items.filter((item) => predicate(item as T))) as T[];
      },
      findById(id: string | number): T | undefined {
        const target = String(id);
        const found = entry.items.find((item) => String(item[entry.idField]) === target);
        return found ? (cloneRecord(found) as T) : undefined;
      },
      create(item: Partial<T>): T {
        const record: Record<string, unknown> = cloneRecord(item);
        if (record[entry.idField] === undefined || record[entry.idField] === null || record[entry.idField] === '') {
          record[entry.idField] = randomUUID();
        }
        entry.items.push(record);
        return cloneRecord(record) as T;
      },
      update(id: string | number, patch: Partial<T>): T | undefined {
        const target = String(id);
        const idx = entry.items.findIndex((item) => String(item[entry.idField]) === target);
        if (idx === -1) return undefined;
        const merged: Record<string, unknown> = {
          ...entry.items[idx],
          ...cloneRecord(patch),
          [entry.idField]: entry.items[idx][entry.idField],
        };
        entry.items[idx] = merged;
        return cloneRecord(merged) as T;
      },
      replace(id: string | number, item: Partial<T>): T | undefined {
        const target = String(id);
        const idx = entry.items.findIndex((item) => String(item[entry.idField]) === target);
        if (idx === -1) return undefined;
        const replaced: Record<string, unknown> = {
          ...cloneRecord(item),
          [entry.idField]: entry.items[idx][entry.idField],
        };
        entry.items[idx] = replaced;
        return cloneRecord(replaced) as T;
      },
      remove(id: string | number): boolean {
        const target = String(id);
        const idx = entry.items.findIndex((item) => String(item[entry.idField]) === target);
        if (idx === -1) return false;
        entry.items.splice(idx, 1);
        return true;
      },
      seed(items: T[]): void {
        entry.items = cloneRecord(items);
      },
      clear(): void {
        entry.items = [];
      },
    };
  }

  const controller: MockStoreController = {
    get<T = unknown>(key: string): T | undefined {
      return state.has(key) ? (cloneRecord(state.get(key)) as T) : undefined;
    },
    set(key: string, value: unknown): void {
      state.set(key, cloneRecord(value));
    },
    delete(key: string): boolean {
      return state.delete(key);
    },
    has(key: string): boolean {
      return state.has(key);
    },
    allState(): Record<string, unknown> {
      const out: Record<string, unknown> = {};
      for (const [k, v] of state.entries()) {
        out[k] = cloneRecord(v);
      }
      return out;
    },
    collection<T extends Record<string, unknown> = Record<string, unknown>>(
      name: string,
      idField = 'id'
    ): MockCollectionApi<T> {
      let entry = collections.get(name);
      if (!entry) {
        entry = buildCollectionEntry(name, idField, []);
        collections.set(name, entry);
      }
      return wrapCollectionApi<T>(entry);
    },
    listCollections(): string[] {
      return Array.from(collections.keys());
    },
    snapshot() {
      const cols: Record<string, Record<string, unknown>[]> = {};
      for (const [name, entry] of collections.entries()) {
        cols[name] = cloneRecord(entry.items);
      }
      return {
        state: controller.allState(),
        collections: cols,
      };
    },
    reset(): void {
      state.clear();
      for (const [k, v] of Object.entries(cloneRecord(initialState))) {
        state.set(k, v);
      }
      for (const entry of collections.values()) {
        entry.items = cloneRecord(entry.initialSeed);
      }
    },
    reconfigure(memory?: MemoryConfig, preserveRuntimeData = false): void {
      configureCollections(memory, preserveRuntimeData);
    },
    matchesCollectionPath(pathname: string): boolean {
      for (const entry of collections.values()) {
        if (entry.listMatcher?.matchPath(pathname) || entry.itemMatcher?.matchPath(pathname)) {
          return true;
        }
      }
      return false;
    },
    handleCollectionRequest(req: ParsedRequest): MockResponse | null {
      for (const entry of collections.values()) {
        const cfg = entry.config;
        if (!cfg || !entry.listMatcher || !entry.itemMatcher) continue;

        const api = wrapCollectionApi(entry);

        // List / Create on basePath
        if (entry.listMatcher.matchPath(req.path)) {
          if (req.method === 'GET') {
            let items = api.all();
            // Simple equality filter by query parameters (ignoring pagination keys)
            const ignoredKeys = new Set(['page', 'limit', 'per_page', 'offset', 'sort', 'order']);
            for (const [k, v] of Object.entries(req.query)) {
              if (ignoredKeys.has(k) || Array.isArray(v)) continue;
              items = items.filter((item) => item[k] !== undefined && String(item[k]) === v);
            }
            const limit = Number(req.query.limit ?? req.query.per_page);
            const page = Number(req.query.page);
            const offset = Number(req.query.offset);
            if (Number.isFinite(limit) && limit > 0) {
              const start = Number.isFinite(offset) && offset >= 0
                ? offset
                : Number.isFinite(page) && page > 0
                  ? (page - 1) * limit
                  : 0;
              items = items.slice(start, start + limit);
            }
            const body = cfg.listWrapper ? { [cfg.listWrapper]: items } : items;
            return { status: 200, body };
          }

          if (req.method === 'POST') {
            const payload =
              req.body && typeof req.body === 'object' && !Array.isArray(req.body)
                ? (req.body as Record<string, unknown>)
                : {};
            const created = api.create(payload);
            const body = cfg.itemWrapper ? { [cfg.itemWrapper]: created } : created;
            return { status: 201, body };
          }
        }

        // Item Get / Update / Replace / Delete on basePath/{id}
        const itemMatch = entry.itemMatcher.matchPath(req.path);
        if (itemMatch) {
          const id = itemMatch.params.id;
          if (req.method === 'GET') {
            const item = api.findById(id);
            if (!item) {
              return { status: 404, body: { error: `${entry.name} item "${id}" not found` } };
            }
            const body = cfg.itemWrapper ? { [cfg.itemWrapper]: item } : item;
            return { status: 200, body };
          }

          if (req.method === 'PATCH') {
            const patch =
              req.body && typeof req.body === 'object' && !Array.isArray(req.body)
                ? (req.body as Record<string, unknown>)
                : {};
            const updated = api.update(id, patch);
            if (!updated) {
              return { status: 404, body: { error: `${entry.name} item "${id}" not found` } };
            }
            const body = cfg.itemWrapper ? { [cfg.itemWrapper]: updated } : updated;
            return { status: 200, body };
          }

          if (req.method === 'PUT') {
            const replacement =
              req.body && typeof req.body === 'object' && !Array.isArray(req.body)
                ? (req.body as Record<string, unknown>)
                : {};
            const updated = api.replace(id, replacement);
            if (!updated) {
              return { status: 404, body: { error: `${entry.name} item "${id}" not found` } };
            }
            const body = cfg.itemWrapper ? { [cfg.itemWrapper]: updated } : updated;
            return { status: 200, body };
          }

          if (req.method === 'DELETE') {
            const deleted = api.remove(id);
            if (!deleted) {
              return { status: 404, body: { error: `${entry.name} item "${id}" not found` } };
            }
            return { status: 204 };
          }
        }
      }

      return null;
    },
  };

  return controller;
}
