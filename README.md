# @dev_tools_cli/vite-mock-api

> Parte de [**DevToolsCli**](https://github.com/DevToolsCli) · [Documentación](https://devtoolscli.github.io/vite-mock-api/) · [Catálogo de herramientas](https://devtoolscli.github.io/.github/)

Sirve mocks OpenAPI 3.x junto con autenticación real (JWT y cookies `HttpOnly`), estado CRUD en memoria, errores controlados, headers y escenarios directamente desde el servidor HTTP de Vite — sin Prism, sin Service Workers, sin puertos extra y sin ensuciar tu repositorio con archivos adicionales.

## Por qué existe

Mockear APIs durante el desarrollo frontend suele convertirse rápidamente en una fuente constante de fricción:

- **Procesos paralelos y puertos extra:** levantar Prism u otro servidor mock te obliga a mantener puertos adicionales (`4010`), scripts paralelos (`mprocs`, `concurrently`, `mock.mjs`) y reglas de proxy distintas para cada entorno.
- **Limitaciones de los Service Workers (MSW):** al probar en red local sin HTTPS (`vite --host`) el navegador bloquea el Service Worker, aparecen *race conditions* antes del primer `fetch`, no sirve para peticiones con `curl` y **no puede emitir cookies `HttpOnly` reales** del servidor.
- **Repositorios llenos de archivos de mock:** carpetas `mocks/`, fixtures duplicados y archivos de configuración adicionales que ensucian `git status` en cada proyecto.
- **Mocks demasiado planos:** un mock puramente estático de OpenAPI se queda corto apenas necesitas probar un flujo real de `login -> refresh -> logout` con cookies `HttpOnly`, crear y editar registros en memoria, simular un `503` solo en el primer intento para verificar *retries*, o cambiar de escenario durante pruebas E2E.

`@dev_tools_cli/vite-mock-api` resuelve todo esto corriendo como un **middleware HTTP nativo dentro del mismo proceso de Vite** (`dev` y `preview`), activo únicamente cuando ejecutas `vite --mode mock`:

- **Cero procesos extra y cero puertos adicionales:** corre en el mismo origen que Vite, antes de su proxy interno.
- **Cookies `HttpOnly` y JWT reales:** al ser HTTP real en el mismo origen, `Set-Cookie` con `HttpOnly` funciona de verdad en el navegador (sin exponerse a `document.cookie`), igual que en producción.
- **Cero archivos extra por defecto:** funciona desde `node_modules/@api` (contrato con `@dev_tools_cli/auto-openapi`) y lee toda la configuración suplementaria desde la clave `"viteMockApi"` de tu `package.json`, con recarga en caliente. Si lo prefieres, también acepta un archivo de configuración independiente.
- **Sin dependencias de runtime:** ligero y construido únicamente sobre APIs nativas de Node (`node:crypto`, `node:fs`, `node:http`) y Vite.
- **Cero impacto fuera del modo mock:** cuando corres `vite` normal o `vite build`, el plugin ni siquiera monta middleware y deja intacto tu proxy real.

---

## Qué hace

Cuando inicias Vite con `--mode mock`, el plugin intercepta las peticiones que coinciden con tu API siguiendo un pipeline claro:

1. **Descubrimiento automático del OpenAPI:**
   - Si usas [`@dev_tools_cli/auto-openapi`](https://github.com/DevToolsCli/auto-openapi), localiza automáticamente `node_modules/@api/openapi.json` y `meta.json` (caminando hacia arriba en monorepos) y hace matching directo con las rutas ya prefijadas.
   - Si trabajas de forma independiente, acepta cualquier archivo `openapi.json` mediante la opción `spec` (y `proxyPrefix` opcional).
2. **Generación automática de respuestas OpenAPI 3.x:**
   - Prioriza `examples` / `example` (incluyendo `$ref`) y `default` del OpenAPI; si no existen, sintetiza datos realistas desde el JSON Schema (`allOf`, `oneOf`, `anyOf`, `enum`, `format` como `uuid`/`email`/`date-time`, restricciones numéricas y protección contra ciclos `$ref`), además de los `headers` definidos en la especificación.
3. **Capa suplementaria encima del OpenAPI (opcional y declarativa):**
   - **Auth, JWT y cookies `HttpOnly`:** firma, valida y revoca tokens HS256 reales; provee endpoints listos de `login`, `refresh`, `logout` y `me`, y un guard que protege rutas por patrón o respetando automáticamente el bloque `security` del OpenAPI.
   - **Memoria CRUD en sesión:** colecciones en memoria con `seed` inicial que soportan `GET`, `POST`, `PATCH`, `PUT` y `DELETE` persistentes mientras corre Vite.
   - **Overrides y plantillas:** sobrescribe status, body, headers o cookies por ruta, incluso fusionando con la respuesta generada del OpenAPI (`mergeWithOpenApi: true`) e interpolando valores como `{{params.id}}`, `{{body.email}}` o `{{auth.sub}}`.
   - **Errores, latencia y escenarios:** inyecta fallos condicionales (`when`), intermitentes (`rate`) o por número de intentos (`times: 1`), simula latencia global o por ruta y cambia escenarios completos en caliente.
   - **Control en runtime:** soporta headers `x-mock-*` por petición y endpoints de control `/__mock__/*` para reiniciar memoria, cambiar escenarios o inspeccionar el historial desde `curl` o pruebas E2E.
4. **Visibilidad en la terminal de Vite:**
   - Imprime en una sola línea cada petición interceptada con método, ruta, código HTTP, latencia, origen (`openapi`, `auth`, `memory`, `route`, `error`, `scenario`, `handler`) y cookies emitidas.

---

## Requisitos

- Node.js `>= 18.0.0`
- Vite `>= 5.0.0`

## Instalación

```bash
npm install -D @dev_tools_cli/vite-mock-api
```

Con otros gestores de paquetes:

```bash
# pnpm
pnpm add -D @dev_tools_cli/vite-mock-api

# yarn
yarn add -D @dev_tools_cli/vite-mock-api

# bun
bun add -d @dev_tools_cli/vite-mock-api
```

---

## Uso rápido (cero archivos adicionales)

### 1. Registra el plugin en `vite.config.ts`

Junto con `@dev_tools_cli/auto-openapi`:

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { autoOpenApi } from '@dev_tools_cli/auto-openapi/vite';
import { viteMockApi } from '@dev_tools_cli/vite-mock-api';

export default defineConfig({
  plugins: [
    autoOpenApi({ alias: '@api' }),
    viteMockApi(),
  ],
});
```

O en modo autónomo (sin `auto-openapi`):

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import { viteMockApi } from '@dev_tools_cli/vite-mock-api';

export default defineConfig({
  plugins: [
    viteMockApi({
      spec: './openapi.json',
      proxyPrefix: '/api',
    }),
  ],
});
```

### 2. Inicia Vite en modo mock

```bash
npx vite --mode mock
# también funciona en preview:
npx vite preview --mode mock
```

En tu terminal verás cada petición mock interceptada en tiempo real:

```text
[vite-mock-api] Active in mode "mock" — @api (14 ops), config: package.json
[vite-mock-api] 18:45:01 POST   /proxy/auth/login -> 200 (auth, 3ms) [Set-Cookie: session_token, refresh_token]
[vite-mock-api] 18:45:02 GET    /proxy/users      -> 200 (memory, 1ms)
[vite-mock-api] 18:45:04 GET    /proxy/orders     -> 503 (error, 120ms)
```

---

## Configuración suplementaria en `package.json`

Para mantener el repositorio limpio, toda la capa suplementaria puede vivir en la clave `"viteMockApi"` de tu `package.json`. Cada vez que guardas `package.json`, el motor recarga la configuración en caliente sin reiniciar Vite.

```json
{
  "name": "mi-app",
  "viteMockApi": {
    "delay": [60, 180],
    "headers": {
      "X-Mock-Server": "vite-mock-api"
    },
    "auth": {
      "secret": "dev-secret",
      "expiresIn": 3600,
      "bearer": true,
      "cookie": {
        "name": "session_token",
        "refreshName": "refresh_token",
        "httpOnly": true,
        "sameSite": "Lax",
        "path": "/"
      },
      "respectOpenApiSecurity": true,
      "protectedRoutes": ["/proxy/orders/*"],
      "publicRoutes": ["/proxy/health"],
      "login": {
        "route": "POST /proxy/auth/login",
        "credentials": [
          {
            "match": { "email": "admin@acme.com", "password": "secret" },
            "claims": { "sub": "u-1", "email": "admin@acme.com", "role": "admin" },
            "response": { "user": { "id": "u-1", "email": "admin@acme.com", "role": "admin" } }
          }
        ],
        "setCookie": true,
        "includeTokenInBody": true
      },
      "refresh": {
        "route": "POST /proxy/auth/refresh",
        "setCookie": true,
        "includeTokenInBody": true
      },
      "logout": {
        "route": "POST /proxy/auth/logout",
        "clearCookie": true,
        "revokeToken": true,
        "status": 204
      },
      "me": {
        "route": "GET /proxy/auth/me",
        "wrapField": "user"
      }
    },
    "memory": {
      "collections": {
        "users": {
          "basePath": "/proxy/users",
          "idField": "id",
          "seed": [
            { "id": "u-1", "name": "Ana", "email": "admin@acme.com", "role": "admin" }
          ]
        }
      },
      "state": {
        "tenant": "acme"
      }
    },
    "routes": {
      "GET /proxy/users/{id}": {
        "mergeWithOpenApi": true,
        "headers": { "X-User-Id": "{{params.id}}" },
        "body": { "id": "{{params.id}}", "tenant": "{{state.tenant}}" }
      }
    },
    "errors": [
      {
        "match": "GET /proxy/orders",
        "status": 503,
        "body": { "error": "Service temporarily unavailable" },
        "times": 1
      },
      {
        "match": "POST /proxy/checkout",
        "status": 422,
        "when": { "body.amount": 0 },
        "body": { "error": "Amount must be greater than zero" }
      }
    ],
    "scenarios": {
      "expired": {
        "errors": [
          { "match": "ALL /proxy/*", "status": 401, "body": { "error": "Token expired" } }
        ]
      },
      "empty-orders": {
        "routes": {
          "GET /proxy/orders": { "status": 200, "body": [] }
        }
      }
    },
    "passthrough": ["/proxy/real-service/*"]
  }
}
```

### Plantillas disponibles en `routes` y `errors`

En valores string dentro de `body`, `headers` o `cookies[].value`:

| Expresión | Valor resuelto |
| :--- | :--- |
| `{{params.id}}` | Parámetro de ruta (`{id}` o `:id`) |
| `{{query.page}}` | Parámetro de query string |
| `{{body.email}}` | Propiedad del body JSON/form (soporta rutas anidadas) |
| `{{headers.x-tenant}}` | Header de la petición (case-insensitive) |
| `{{cookies.session}}` | Cookie enviada por el cliente |
| `{{auth.sub}}` | Claim del JWT autenticado |
| `{{state.tenant}}` | Clave en `memory.state` |
| `{{uuid}}` / `{{now}}` / `{{timestamp}}` | UUID v4 / ISO-8601 UTC / Epoch ms |

> Si un string contiene únicamente un placeholder (ej. `"{{body.amount}}"`), conserva su tipo original (número, booleano u objeto).

---

## Alternativa: archivo de configuración independiente

Si prefieres separar la configuración del `package.json` —o necesitas lógica personalizada en TypeScript—, puedes crear un archivo independiente en la raíz del proyecto o indicar su ruta con `configFile`:

- **Autodetectados si existen:** `vite-mock-api.config.ts`, `.mts`, `.mjs`, `.js`, `vite-mock-api.jsonc`, `vite-mock-api.json`.
- **Explícito:** `viteMockApi({ configFile: './config/mocks.jsonc' })`.
- **Solo `package.json`:** `viteMockApi({ configFile: false })`.

Los archivos `.jsonc` aceptan comentarios (`//`, `/* */`) y comas finales; los `.ts`/`.mjs`/`.js` permiten exportar `handlers` programáticos con `defineMockConfig(...)` y también se recargan en caliente:

```ts
// vite-mock-api.config.ts
import { defineMockConfig } from '@dev_tools_cli/vite-mock-api';

export default defineMockConfig({
  delay: 80,
  handlers: {
    'POST /proxy/auth/custom-login': (ctx) => {
      const token = ctx.tokens.sign({ sub: 'u-1', role: 'admin' });
      ctx.cookies.set('session_token', token, { httpOnly: true, sameSite: 'Lax', path: '/' });
      const base = ctx.openapi.generate(200);
      return ctx.json({ ...(base.body as object), accessToken: token });
    },
  },
});
```

### Precedencia de configuración

1. Defaults internos.
2. Clave `"viteMockApi"` de `package.json` (personalizable con `packageJsonKey`).
3. Archivo de configuración independiente (`configFile` o autodetectado).
4. Opciones pasadas directamente a `viteMockApi({ ... })` en `vite.config.*`.
5. Escenario activo (`activeScenario` o `x-mock-scenario`).
6. Headers de control por petición (`x-mock-*`).

---

## Headers de control en runtime (`x-mock-*`)

Permiten alterar una petición puntual desde DevTools, `curl` o tests sin tocar configuración (desactivables con `allowRuntimeHeaders: false`):

| Header | Efecto |
| :--- | :--- |
| `x-mock-status: 404` | Fuerza el código HTTP (usa el schema/ejemplo de ese status en OpenAPI si existe) |
| `x-mock-example: admin` | Selecciona un ejemplo nombrado del OpenAPI |
| `x-mock-delay: 800` | Simula latencia puntual en milisegundos |
| `x-mock-scenario: empty-orders` | Aplica un escenario nombrado solo para esa petición |
| `x-mock-passthrough: true` | Salta el mock y deja pasar la petición al proxy real |

---

## Endpoints de control (`/__mock__/*`)

Disponibles por defecto cuando el modo mock está activo (`controlEndpoints: false` para desactivarlos, o un string como `"/__dev_mock__"` para cambiar el prefijo):

| Endpoint | Descripción |
| :--- | :--- |
| `GET /__mock__/status` | Estado del motor, spec OpenAPI cargada, escenario activo y colecciones |
| `POST /__mock__/reset` | Restaura colecciones al `seed`, estado, tokens revocados, contadores `times` y escenario |
| `GET \| POST /__mock__/scenario` | Consulta o cambia el escenario activo (`{ "scenario": "empty-orders" }` o `null`) |
| `GET \| POST /__mock__/store` | Inspecciona o modifica `state` / `collections` en memoria |
| `GET \| DELETE /__mock__/requests` | Consulta o limpia el historial de peticiones interceptadas |
| `POST /__mock__/token` | Genera un JWT válido al vuelo (`{ "claims": { "sub": "qa" }, "expiresIn": 600 }`) |

---

## Opciones principales

| Opción | Default | Descripción |
| :--- | :--- | :--- |
| `alias` | `"@api"` | Alias generado por `auto-openapi` en `node_modules/<alias>` |
| `spec` | `undefined` | Ruta a `openapi.json` o documento OpenAPI inline (modo autónomo) |
| `proxyPrefix` | `""` | Prefijo aplicado solo en modo autónomo (`spec`) |
| `mode` | `"mock"` | Modo(s) de Vite que activan el plugin (`vite --mode mock`) |
| `enabled` | `undefined` | Override booleano para forzar activación/desactivación |
| `configFile` | auto | Ruta a archivo independiente (`.ts`/`.js`/`.mjs`/`.jsonc`/`.json`) o `false` |
| `packageJsonKey` | `"viteMockApi"` | Clave leída desde `package.json` |
| `delay` | `undefined` | Latencia global en ms o rango `[min, max]` |
| `headers` | `undefined` | Headers globales añadidos a cada respuesta mock |
| `auth` | `undefined` | Auth declarativo (JWT, cookies `HttpOnly`, `login`/`refresh`/`logout`/`me` y guard) |
| `memory` | `undefined` | Colecciones CRUD en memoria y estado clave-valor |
| `routes` | `undefined` | Overrides declarativos por ruta |
| `errors` | `undefined` | Reglas de error (`times`, `rate`, `when`) |
| `scenarios` | `undefined` | Escenarios nombrados intercambiables en runtime |
| `handlers` | `undefined` | Handlers programáticos (`(ctx) => MockResponse`) |
| `passthrough` | `undefined` | Rutas excluidas del mock que pasan al proxy real |
| `controlEndpoints` | `true` | Activa `/__mock__/*` (o prefijo personalizado) |
| `log` | `true` | `true`, `'minimal'`, `'verbose'` o `false` |

---

## Licencia

MIT © DevToolsCli
