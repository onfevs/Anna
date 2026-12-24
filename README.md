# ANNA — Gestor de Notificaciones · Agencia Nacional de Minería

Frontend Vite + backend Express que consulta las notificaciones por avisos de la ANM por HTTP directo (sin Chromium) y extrae enlaces/metadatos de los PDFs con `unpdf`.

## Publicaciones y continuidad

La sección **Publicaciones ANM** permite consultar todas las filas disponibles por año y mes de publicación, navegar sus páginas y comparar las placas con los títulos cargados. La búsqueda filtra la página visible. Los documentos ilegibles o revisiones limitadas se indican como **Sin verificar**. La aplicación conserva las alertas previas cuando una consulta posterior no las devuelve.

Consulta [las instrucciones para agentes](AGENTS.md) y [el estado de continuidad](docs/CONTINUIDAD.md) para conocer la arquitectura, el caso de regresión LI9-10591 y los límites de cobertura.

## Desarrollo local

Requiere Node.js 24+.

```bash
npm install
npm test
npm run dev:all      # Vite en :5173 + backend en :3001
# o
npm run build && npm start   # backend sirve dist/ en :3001 (incluye PWA)
```

En producción se redirige el tráfico remoto a HTTPS; localhost queda disponible para desarrollo.

## Mobile y PWA (instalar como app)

La interfaz usa Tailwind CSS v4 + `@tailwindcss/vite`, con layout responsive (menú lateral tipo drawer en móvil, tarjetas y modales adaptados a pantallas pequeñas y `safe-area` para pantallas con notch).

ANNA se puede instalar como una aplicación normal desde el navegador, sin tienda de apps:

- **Android / Chrome / Edge**: pulsa el botón de instalar (barra superior o menú lateral) o abre el menú del navegador y elige **Instalar aplicación** / **Agregar a pantalla de inicio**.
- **iPhone / iPad (Safari)**: abre **Configuración → Instalar ANNA** (o el botón de instalación) y sigue los pasos: **Compartir → Agregar a pantalla de inicio**.
- **Escritorio (Chrome / Edge)**: usa el icono de instalar en la barra de direcciones o **Configuración → Instalar ANNA**.

Detalles técnicos:

- `public/manifest.webmanifest` define nombre, colores, `display: standalone` e iconos 192/512/maskable.
- `public/sw.js` es el service worker: precarga la interfaz (HTML, JS, CSS e iconos) para abrirla sin conexión y deja `/api/*` siempre contra la red. Solo se registra en el build de producción (`dist/`).
- Express (`lib/app.js`) y `vercel.json` envían `sw.js` y `manifest.webmanifest` con cabeceras de revalidación (`no-cache`).
- Los iconos PWA están en `public/icons/` y se generan a partir de `icon.svg`.

## Deploy en Vercel

El error de "límite de 100 MB" se debía a que el proyecto incluía `screenshots/` (~106 MB) y dependencias pesadas (`puppeteer`, `pdf-parse`, `pdfjs-dist`). Ahora:

- `.vercelignore` excluye `screenshots/`, `.git/`, `node_modules/`, `dist/`, `scratch/` y respaldos.
- Ya no se usa Puppeteer/Chromium ni se generan capturas.
- Las dependencias de producción son solo `express` y `unpdf` (~3 MB).
- `vercel.json` compila Vite a `dist/` y enruta `/api/*` a `api/index.js` (Express como Vercel Function, `maxDuration: 60`).

```bash
npx vercel          # preview
npx vercel --prod   # producción
```

Notas para Vercel:

- El frontend guarda títulos y resultados en `localStorage`; el backend en serverless usa `/tmp` para `titles.json` (efímero). Para persistencia real usa Docker con volumen.
- El frontend escanea los títulos en paralelo (4 requests concurrentes a `/api/scrape/:placa`), así cada request queda dentro del límite de ejecución.
- `/api/scrape-all` existe para uso self-hosted/Docker; con 100+ títulos puede superar el timeout de una función serverless.

## Deploy con Docker (recomendado para producción)

```bash
docker compose up -d --build
# http://localhost:3001
```

En producción publica Docker detrás de un proxy HTTPS y define `TRUST_PROXY=1` solo si hay exactamente un proxy confiable delante del contenedor.

La imagen multi-stage usa `node:24-alpine`, instala solo dependencias de producción y guarda `titles.json` en el volumen `/data`.

## Variables de entorno

| Variable | Default | Descripción |
|---|---|---|
| `PORT` | `3001` | Puerto HTTP |
| `TITLES_FILE` | `titles.json` (o `/tmp/anna-titles.json` en Vercel) | Archivo de títulos |
| `SCRAPE_CONCURRENCY` | `4` | Títulos en paralelo en `/api/scrape-all` |
| `NOTIFICATION_CONCURRENCY` | `4` | PDFs de una placa procesados en paralelo |
| `CACHE_TTL_MS` | `900000` | TTL de caché de resultados (15 min) |
| `PDF_CACHE_TTL_MS` | `3600000` | TTL de caché de PDFs de tablas (1 h) |
| `METADATA_CACHE_TTL_MS` | `21600000` | TTL de caché de metadatos (6 h) |
| `MIN_YEAR` | `2025` | Año mínimo de notificaciones a incluir |
| `MAX_PAGES` | `10` | Máximo de páginas de resultados por placa |
| `REQUEST_TIMEOUT_MS` | `30000` | Timeout por petición HTTP |
| `REQUEST_RETRIES` | `2` | Reintentos por petición |
| `TRUST_PROXY` | `0` | Usa `1` solo con exactamente un proxy HTTPS de confianza delante de Docker |

## Seguridad y privacidad

- Las rutas API son públicas, con límites de solicitudes y validación de placas y tamaño de listas. No introduzcas información personal ni contraseñas en ANNA.
- Las respuestas aplican CSP, anti-framing, `nosniff`, política de referer y permisos de navegador.
- No se conecta a una base de datos: Row Level Security y queries parametrizadas no aplican. No hay carga de archivos en el servidor. Los documentos que ANNA muestra provienen de enlaces oficiales.
- No se usa analítica ni cookies. Las páginas de [privacidad](/privacidad.html), [cookies](/cookies.html) y [términos](/terminos.html) explican el uso actual.
- Los respaldos locales de placas se ignoran en Git. La retirada de Git no borra esos datos de commits históricos previos.
- `.github/workflows/ci.yml` construye y audita dependencias en GitHub Actions. `.github/workflows/version-release.yml` crea una versión patch, etiqueta y release al recibir cada push a `main`.
- El contacto incluido actualmente es Jorge Vallejo, Manizales, Caldas, Colombia; jorgevallejo2990@gmail.com y WhatsApp +57 300 594 0829.

## API

- `GET /api/health`
- `GET /api/titles`
- `POST /api/titles` `{ "titles": [...] }`
- `GET /api/scrape/:placa`
- `GET /api/scrape/:placa?fresh=1` evita la caché del resultado por placa
- `GET /api/publications?year=2026&month=12&page=0`
- `POST /api/publications/check` compara la fila indicada con las placas enviadas
- `GET /api/scrape-all`
- `POST /api/clear-cache`

Los límites de solicitudes son por proceso; en despliegues serverless distribuidos configura también el limitador del proveedor.

## Mejoras de eficiencia

- Scraping por HTTP directo (la vista Drupal acepta `?field_pla_tit_min_value=...&page=N`), sin lanzar Chromium.
- Paginación real de resultados y filtro por año (`MIN_YEAR`).
- Caché en memoria por placa, por PDF de tabla (compartido entre títulos) y por PDF de resolución; deduplicación de peticiones concurrentes.
- Escaneo paralelo desde el frontend y en `/api/scrape-all`.
- Sin capturas de pantalla por escaneo (se eliminó el cuello de botella de `screenshot fullPage` y ~106 MB de artefactos).
