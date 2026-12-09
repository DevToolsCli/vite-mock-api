# Contrato compartido: `auto-openapi` → `vite-mock-api`

Este documento define el contrato técnico exacto entre el productor de especificaciones/cliente (`@dev_tools_cli/auto-openapi`) y el consumidor de mocks en Vite (`@dev_tools_cli/vite-mock-api`).

## Referencia al proyecto productor

- **Paquete npm:** `@dev_tools_cli/auto-openapi`
- **Repositorio / proyecto local:** [`/home/tsure/Proyectos/Laboratorio/devtools/auto-openapi`](../auto-openapi)
- **Documentos y código fuente de referencia:**
  - Plan de arquitectura: [`../auto-openapi/PLAN.md`](../auto-openapi/PLAN.md)
  - Tipos del contrato (`OpenApiMeta`, `OpenApiDocument`): [`../auto-openapi/src/types.ts`](../auto-openapi/src/types.ts)
  - Emisión del paquete generado: [`../auto-openapi/src/codegen/emit-package.ts`](../auto-openapi/src/codegen/emit-package.ts)
  - Normalización de rutas y prefijos: [`../auto-openapi/src/openapi/normalize.ts`](../auto-openapi/src/openapi/normalize.ts)
  - Fusión de especificaciones y namespace de `$ref`: [`../auto-openapi/src/openapi/merge.ts`](../auto-openapi/src/openapi/merge.ts)
  - Resolución de `node_modules/<alias>` en Vite: [`../auto-openapi/src/vite-plugin.ts`](../auto-openapi/src/vite-plugin.ts)

---

## 1. Ubicación y estructura generada

Al ejecutarse, `auto-openapi` escribe un paquete ESM estándar en `node_modules/<alias>/` (por defecto `node_modules/@api/`):

```text
node_modules/<alias>/
├── package.json         # exports: ".", "./openapi.json", "./meta.json"
├── api.js               # entrada unificada ESM (export default api + named exports)
├── api.d.ts             # tipos TypeScript de la entrada unificada
├── services/
│   ├── <service>.js     # cliente fetch por servicio (Orval)
│   └── <service>.d.ts   # tipos TypeScript por servicio
├── openapi.json         # OpenAPI 3.x consolidado (consumido por vite-mock-api)
└── meta.json            # metadatos de las APIs generadas (consumido por vite-mock-api)
```

### Ubicación en monorepos vs proyectos standalone

- **Proyecto standalone:** `<projectRoot>/node_modules/<alias>/`
- **Monorepo (hoisted):** `<monorepoRoot>/node_modules/<alias>/` (o también espejado/enlazado en proyectos fuera del árbol raíz).

Para resolverlo en `vite-mock-api`, se debe caminar hacia arriba desde `viteConfig.root` (con fallback a `process.cwd()`) buscando `node_modules/<alias>/openapi.json` y `node_modules/<alias>/meta.json` (soporta alias de 1 segmento como `@api` y de 2 segmentos como `@acme/api`).

---

## 2. Contrato de `package.json` generado

```json
{
  "name": "@api",
  "version": "0.0.0-generated",
  "private": true,
  "type": "module",
  "main": "./api.js",
  "module": "./api.js",
  "types": "./api.d.ts",
  "exports": {
    ".": {
      "types": "./api.d.ts",
      "import": "./api.js",
      "default": "./api.js"
    },
    "./openapi.json": "./openapi.json",
    "./meta.json": "./meta.json"
  }
}
```

Los subpaths `./openapi.json` y `./meta.json` quedan expuestos explícitamente tanto en disco como en `exports` (y en el `resolve.alias` del plugin `autoOpenApi()`).

---

## 3. Contrato de `meta.json` (`schemaVersion: 1`)

```json
{
  "schemaVersion": 1,
  "alias": "@api",
  "proxyPrefix": "/proxy",
  "generatedAt": "2026-12-09T17:45:00.000Z",
  "apis": [
    {
      "name": "auth",
      "repo": "api-auth",
      "prefix": "/proxy/auth"
    },
    {
      "name": "usuarios",
      "repo": "usuarios",
      "prefix": "/proxy/users"
    }
  ]
}
```

### Definición de campos

| Campo | Tipo | Garantía |
| :--- | :--- | :--- |
| `schemaVersion` | `1` | Versión entera del esquema. `vite-mock-api` debe validar compatibilidad con `1`. |
| `alias` | `string` | Alias normalizado del paquete (ej. `"@api"`, `"@acme/api"`). |
| `proxyPrefix` | `string` | Prefijo de proxy normalizado sin `/` final (ej. `"/proxy"`) o `""` si no se configuró. |
| `generatedAt` | `string` | Fecha/hora de generación en formato ISO-8601 UTC. |
| `apis` | `Array<OpenApiMetaApi>` | Lista ordenada de los servicios incluidos en `openapi.json`. |
| `apis[].name` | `string` | Identificador JS/TS único en camelCase del servicio (ej. `"auth"`, `"userProfile"`). |
| `apis[].repo` | `string` | En modo GitHub: nombre exacto del repo (`"api-auth"`). En modo `urls`: `name` explícito o URL origen. |
| `apis[].prefix` | `string` | Prefijo final normalizado (`proxyPrefix` + prefijo del servicio, sin duplicaciones ni `/` final). |

---

## 4. Contrato y garantías de `openapi.json`

1. **Formato OpenAPI 3.x válido:** el documento consolidado siempre es OpenAPI `3.x` (toma la versión `3.x` más alta entre las fuentes, por defecto `"3.0.3"`).
2. **Rutas finales ya prefijadas (regla clave):**
   - Todas las claves en `paths` ya incluyen `proxyPrefix` (si existe) + el prefijo propio del servicio, **sin duplicar** ninguno de los dos (ej. `/auth/login` con `proxyPrefix: "/proxy"` y servicio `auth` se normaliza a `/proxy/auth/login`).
   - `vite-mock-api` **no** debe volver a anteponer `proxyPrefix` ni `apis[].prefix` al leer este archivo; debe hacer matching directo entre `req.url` (pathname) y las claves de `openapi.json -> paths`.
3. **Peticiones relativas al servidor de Vite:**
   - El cliente `fetch` generado por `auto-openapi` elimina `servers` externos, por lo que las llamadas del navegador van al mismo origen que Vite (ej. `fetch('/proxy/auth/login')`) y son interceptables directamente por el middleware de `vite-mock-api` en `configureServer` / `configurePreviewServer`.
4. **Sin colisiones entre servicios:**
   - Todos los componentes bajo `components` (`schemas`, `responses`, `parameters`, `examples`, `requestBodies`, `headers`, `securitySchemes`, `links`, `callbacks`, `pathItems`) están prefijados por servicio (`<ServicePascal>_<ComponentName>`) con todos sus `$ref` locales reescritos (`#/components/schemas/Auth_User`).
   - Los `operationId` repetidos entre servicios distintos se desambiguan automáticamente (`<service>_<operationId>`).

---

## 5. Reglas de integración recomendadas para `vite-mock-api`

1. **Modo automático (por defecto, integrado con `auto-openapi`):**
   - Aceptar opción `alias?: string` (default `"@api"`).
   - Localizar `node_modules/<alias>/meta.json` y `node_modules/<alias>/openapi.json` caminando hacia arriba desde `config.root` (y fallback a `process.cwd()`).
   - Usar `apis[].prefix` de `meta.json` (o las rutas de `openapi.json`) para saber rápidamente qué peticiones interceptar y dejar pasar el resto (`next()`) a Vite.
   - Si los archivos no existen cuando el modo mock está activo, mostrar una advertencia clara sugiriendo ejecutar `npx auto-openapi` (o configurar `spec` manualmente).
2. **Modo autónomo (sin `auto-openapi`):**
   - Si el usuario pasa `spec: './ruta/openapi.json'`, `vite-mock-api` ignora `node_modules/<alias>` y carga ese archivo directamente (aplicando `proxyPrefix` solo si el usuario lo especifica explícitamente en las opciones del plugin).
3. **Coexistencia en `vite.config.*`:**
   - Ambos plugins son independientes y componibles en el arreglo `plugins` de Vite:
     ```ts
     import { defineConfig } from 'vite';
     import { autoOpenApi } from '@dev_tools_cli/auto-openapi/vite';
     import { viteMockApi } from '@dev_tools_cli/vite-mock-api';

     export default defineConfig({
       plugins: [
         autoOpenApi({ alias: '@api' }),
         viteMockApi({ alias: '@api' }),
       ],
     });
     ```
