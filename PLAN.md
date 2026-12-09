# Plan y Decisiones de Arquitectura — `vite-mock-api`

> Paquete independiente y agnóstico a Nx bajo la organización npm `@dev_tools_cli/vite-mock-api` (`/home/tsure/Proyectos/Laboratorio/devtools/vite-mock-api`).

## Objetivo general
Reemplazar Prism, puertos adicionales y procesos paralelos (`mock.mjs`, `run-bin.mjs`, `mprocs.yaml`) por un plugin ligero de Vite que responda peticiones mock directamente desde el servidor HTTP de Vite usando especificaciones OpenAPI más una capa suplementaria declarativa (auth, tokens, cookies `HttpOnly`, memoria CRUD, errores, headers y escenarios) **sin ensuciar el proyecto consumidor con archivos adicionales**.

> **Límite explícito:** `vite-mock-api` **NO** gestiona ApiHub (`spec`), **NO** descarga/fusiona OpenAPI (`auto-openapi`) y **NO** depende de Nx ni de `lit-nx-devlayer`.

---

## Decisiones registradas

### Decisión 1 — Paquete independiente como plugin de Vite con Middleware en Node
- **Decisión:** Implementar un plugin de Vite (`configureServer` para `dev` y `configurePreviewServer` para `vite preview`) usando middleware HTTP directo en Node, **sin Prism** y **sin MSW (Service Workers)**.
- **Porqué:**
  - Cero subprocesos y cero puertos extra (`4010` desaparece): corre dentro del mismo proceso de Vite, igual que `@dev_tools_cli/vite-web-log`.
  - Sin Service Workers: evita bloqueos del navegador por HTTP / IP local y elimina race conditions de arranque antes del primer `fetch`.
  - Al correr en el mismo origen HTTP de Vite, soporta **cookies `HttpOnly` reales** (`Set-Cookie` / `Cookie`) indistinguibles de un backend real.
  - Funciona de forma uniforme en `dev`, `preview`, túneles, `curl` y pruebas automatizadas.

### Decisión 2 — Activación por defecto con `--mode mock`
- **Decisión:**
  - Por defecto, el plugin solo se activa cuando Vite se ejecuta en modo `mock` (`vite --mode mock` o `vite preview --mode mock`).
  - Soporta opciones `mode?: string | string[]` (default `'mock'`) y `enabled?: boolean` para forzar encendido/apagado explícito.
  - Cuando está activo, el middleware se registra antes del proxy interno de Vite; cuando está inactivo, no monta middleware y no interfiere con el proxy real ni con el `build`.

### Decisión 3 — Cero archivos extra por defecto (`package.json`) + archivo independiente opcional
- **Decisión:**
  - Por defecto funciona con **cero archivos adicionales**: basta agregar `viteMockApi()` en `vite.config.*`.
  - La configuración suplementaria (errores, memoria, auth/tokens/cookies, headers, latencia, escenarios, overrides) se lee automáticamente desde la clave **`"viteMockApi"`** en el `package.json` del proyecto consumidor.
  - **Alternativa con archivo de configuración independiente (opcional):**
    - Si el usuario prefiere separar la configuración del `package.json`, puede indicar `configFile: './ruta/archivo'` en las opciones del plugin o colocar un archivo convencional en la raíz del proyecto (`vite-mock-api.config.ts`, `.mjs`, `.js`, `vite-mock-api.jsonc` o `vite-mock-api.json`).
    - Los archivos `.jsonc`/`.json` se parsean de forma nativa (con soporte de comentarios `//`, `/* */` y comas finales) y los `.ts`/`.mjs`/`.js` permiten además exportar `handlers` programáticos tipados con `defineMockConfig(...)`.
    - `configFile: false` desactiva la autodetección de archivos externos.
    - Tanto `package.json` como el archivo de configuración independiente (si existe) y `openapi.json` se observan con **recarga en caliente** al guardar.
  - Precedencia de configuración:
    1. Defaults internos.
    2. Clave `"viteMockApi"` del `package.json` más cercano desde `config.root` (con fallback hacia directorios padre).
    3. Archivo de configuración independiente (explícito por `configFile` o autodetectado si existe).
    4. Opciones pasadas directamente a `viteMockApi(options)` en `vite.config.*` (incluyendo `handlers` programáticos inline).
    5. Escenario activo (`activeScenario` o header `x-mock-scenario`).
    6. Headers de control por petición (`x-mock-status`, `x-mock-example`, `x-mock-delay`, `x-mock-passthrough`).

### Decisión 4 — Motor base OpenAPI 3.x (liviano y sin dependencias pesadas)
- **Decisión:**
  - Dos modos de descubrimiento (ver [contrato.md](./contrato.md)):
    1. **Automático (`auto-openapi`, por defecto):** resuelve `node_modules/<alias>/meta.json` (`schemaVersion: 1`) y `openapi.json` caminando hacia arriba desde `config.root` (fallback `process.cwd()`), por defecto `alias: "@api"`. Hace matching directo contra `paths` ya prefijados.
    2. **Autónomo:** acepta `spec` (ruta a archivo OpenAPI JSON o documento inline) y `proxyPrefix` opcional.
  - **Prioridad de generación de respuesta:**
    1. Ejemplo nombrado (`x-mock-example` o `example` en override).
    2. `example` / `examples` del media type en OpenAPI (resolviendo `$ref`).
    3. `example` / `default` a nivel de JSON Schema.
    4. Generador propio liviano en TypeScript (OAS 3.0 y 3.1, resolución de `$ref` con protección de ciclos, `allOf`/`oneOf`/`anyOf`, `enum`, `const`, `nullable`, `format` y heurísticas realistas por nombre de propiedad).
  - Respeta encabezados (`headers`) definidos en las respuestas de OpenAPI.

### Decisión 5 — Capa suplementaria declarativa (sobre el OpenAPI)
Toda la capa suplementaria es opcional y 100% utilizable desde `package.json -> "viteMockApi"` (y también desde opciones en `vite.config.*`):

1. **Auth, Tokens JWT y Cookies `HttpOnly` (`auth`):**
   - Firma, verificación y revocación de JWT HS256 reales con `node:crypto` (`iat`, `exp`, payload decodificable en frontend).
   - Emisión y limpieza real de cookies `HttpOnly` (`Set-Cookie` con `HttpOnly`, `SameSite`, `Path`, `Max-Age`, `Secure`, `Domain`).
   - Endpoints declarativos listos para usar sin escribir código: `login` (validación opcional de credenciales, emisión de JWT y/o cookie `HttpOnly`, refresh token), `refresh` (rotación de token/cookie), `logout` (revocación + borrado de cookie) y `me` (perfil/claims del usuario autenticado).
   - Guard de autenticación automático: soporta Bearer token y/o cookie `HttpOnly`, protege `protectedRoutes` y/o operaciones con `security` en OpenAPI (excluyendo `publicRoutes`), respondiendo `401` (configurable) cuando falta, expiró o fue revocado.

2. **Memoria y estado CRUD en sesión (`memory`):**
   - Colecciones CRUD en memoria declaradas por `basePath` (ej. `/proxy/users`), `idField` (default `"id"`) y `seed` inicial:
     - `GET <basePath>` (lista + filtrado simple por query params), `GET <basePath>/{id}`, `POST <basePath>`, `PUT`/`PATCH <basePath>/{id}`, `DELETE <basePath>/{id}`.
   - Estado clave-valor en memoria (`memory.state`) accesible desde plantillas (`{{state.clave}}`) y endpoints de control.
   - Reset completo al estado inicial (`seed`) en cualquier momento.

3. **Overrides de rutas y plantillas (`routes`):**
   - Claves `"METHOD /ruta/{id}"` (acepta `{id}`, `:id`, wildcards `*` y `ALL`).
   - Soporta `status`, `body`, `headers`, `cookies`, `clearCookies`, `delay`, `example`, `mergeWithOpenApi` y `passthrough`.
   - Interpolación liviana de plantillas en valores string: `{{params.*}}`, `{{query.*}}`, `{{body.*}}`, `{{headers.*}}`, `{{cookies.*}}`, `{{auth.*}}`, `{{state.*}}`, `{{uuid}}`, `{{now}}`.

4. **Errores, fallos controlados y latencia (`errors`, `delay`, `headers`):**
   - Reglas de error por ruta con `status`, `body` (fallback al schema de error en OpenAPI si existe), `headers`, `delay`, `times` (fallar las primeras *N* llamadas y luego responder bien para probar retries/refresh), `rate` (probabilidad 0..1) y condiciones `when` sobre `query`/`headers`/`body`/`cookies`.
   - Latencia global (`delay: number | [min, max]`) y headers globales (`headers`).

5. **Escenarios y headers de control en runtime (`scenarios`, `x-mock-*`):**
   - Escenarios nombrados en `package.json` activables por configuración (`activeScenario`), header `x-mock-scenario` o endpoint de control.
   - Headers por petición: `x-mock-status`, `x-mock-example`, `x-mock-delay`, `x-mock-scenario`, `x-mock-passthrough`.

6. **Endpoints de control (`/__mock__/*`, habilitados por defecto y desactivables):**
   - `GET /__mock__/status` — estado actual, spec cargada, escenario activo y colecciones.
   - `POST /__mock__/reset` — reinicia colecciones al `seed`, estado, tokens revocados, contadores `times` y escenario.
   - `POST /__mock__/scenario` — cambia escenario activo en caliente.
   - `GET|POST /__mock__/store` — inspecciona o muta estado/colecciones en memoria (útil para E2E).
   - `GET /__mock__/requests` — historial circular de peticiones interceptadas.
   - `POST /__mock__/token` — genera un JWT válido al vuelo para pruebas.

7. **Observabilidad en la consola de Vite:**
   - Logs limpios en una línea por petición con timestamp, método, ruta, status coloreado, latencia, origen (`openapi`, `route`, `handler`, `memory`, `auth`, `error`, `passthrough`) y cookies emitidas.

---

## Orden del pipeline por petición HTTP

1. Endpoints de control (`/__mock__/*`) si `controlEndpoints` está activo.
2. Evaluación de `passthrough` (`passthrough` config o `x-mock-passthrough: true`) → `next()`.
3. Filtro rápido de relevancia (¿coincide con OpenAPI, auth endpoints, `handlers`, `routes`, `memory.collections` o `errors`?). Si no coincide → `next()` inmediato para no tocar assets/HMR de Vite.
4. Aplicación de latencia (`delay`).
5. Endpoints declarativos de `auth` (`login`, `refresh`, `logout`, `me`).
6. Guard de autenticación (`auth`) si aplica a la ruta → `401` si no autorizado.
7. Reglas de error (`errors`, incluyendo escenario activo).
8. Handlers programáticos inline (`handlers`, si se pasaron en `vite.config.*`).
9. Overrides declarativos (`routes`, incluyendo escenario activo).
10. Colecciones CRUD en memoria (`memory.collections`).
11. Motor OpenAPI base (ejemplos → schema).
12. Aplicación de headers globales + OpenAPI + respuesta + `Set-Cookie`, registro en historial y log en consola de Vite.

---

## Convenciones técnicas del paquete
- **Paquete:** `@dev_tools_cli/vite-mock-api` (ESM puro, `"type": "module"`, Node `>=22.18.0` / compatible `>=18`).
- **Build:** TypeScript estricto compilado con `tsc` → `dist/` (`index.js` + `index.d.ts`).
- **Tests:** Runner nativo de Node (`node --test tests/*.test.mjs`), incluyendo tests unitarios e integración HTTP con servidor Vite real (`createServer` / `preview`).
- **Dependencias en runtime:** Cero dependencias pesadas (implementación nativa con `node:crypto`, `node:fs`, `node:http`).
