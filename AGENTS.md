# ANNA — instrucciones para continuar

Antes de trabajar, lee [docs/CONTINUIDAD.md](docs/CONTINUIDAD.md), revisa `git status` y conserva los cambios existentes. El proyecto es un monitor de notificaciones mineras de la ANM, en español colombiano. El usuario pidió una aplicación sin inicio de sesión.

## Cómo trabajar

- Node.js 24. Ejecuta `npm ci`, `npm test` y `npm run build`. Para probar la aplicación completa usa `npm run dev:all` o `npm run build` seguido de `npm start`.
- El frontend está en `src/` e `index.html`. El servidor está en `lib/`. La lectura de tablas y el escaneo por placa viven en `lib/anm.js`, la lectura de PDF en `lib/pdf.js` y el explorador mensual en `lib/publications.js`.
- Mantén visible la diferencia entre una coincidencia confirmada, una búsqueda sin coincidencias y una revisión incompleta. Nunca conviertas errores, límites o PDF ilegibles en una respuesta negativa.
- Usa fechas de publicación de la tabla oficial para los meses. El filtro de mes de la ANM se refiere a la liberación de área y puede producir fechas distintas.
- La placa del caso de regresión es `LI9-10591`. El 24/12/2026 figura en Estado PARME-087, Medellín. Conserva una prueba de ese caso.
- No añadas autenticación sin una nueva solicitud. No publiques ni incluyas secretos, datos privados, respaldos de títulos o capturas en commits. Respeta los archivos ya modificados por el usuario.
- El versionado patch se ejecuta en GitHub Actions al hacer push a `main`. El usuario autoriza crear un commit descriptivo y hacer push al terminar cada tarea. Verifica las pruebas y sincroniza la rama antes del envío. No incluyas archivos privados ni fuerces el push. Los despliegues manuales requieren autorización. Actualiza estas notas y `docs/CONTINUIDAD.md` al cerrar cambios relevantes.

## Verificación

- Las pruebas automatizadas no dependen de la disponibilidad de la ANM. Cuando cambie el lector, contrasta además el caso de regresión con la fuente oficial si hay acceso a internet.
- La búsqueda habitual usa texto de PDF y referencias públicas verificadas en `lib/verified-publications.js`, sin OCR. En el listado general solo se leen las filas que listan una placa cargada, las grupales y las que no traen placas; las filas ajenas se omiten sin descargar PDFs. En una fila relevante se lee el Estado y todos los autos PDF vinculados (omite `.zip`), sin tope fijo de enlaces. El OCR solo se ejecuta al pulsar «Revisar páginas escaneadas» o en la revisión profunda de historial del panel.
- Las búsquedas sin coincidencias no generan pendientes; los avisos de cobertura o límites van a notas, no al panel «requieren revisión adicional». Los pendientes nuevos usan `anna_holder_unresolved_v2` y solo corresponden a fallos reales de lectura/descarga que afectan placas cargadas; un auto vinculado roto que en su nombre solo identifica otras placas de la fila se omite. El encabezado de formato repetido al cambiar de página se retira antes de analizar la disposición.
- El caso Estado Cali 114 del 24/12/2026 contiene FAF-143, FAF-144, FAF-14C, GE3-11571X, GE3-11572X e IL3-16181 en el auto PARC 832 (las cuatro primeras placas y GE3-11572X también en páginas escaneadas 4 y 5; IL3-16201 en la página 6). Verifica también estos casos al modificar el lector.
- Conserva las unidades y el origen de cada plazo. La notificación por estado se surte el día de publicación según la ANM. Los meses se cuentan de fecha a fecha y las suspensiones requieren verificación.
- Los títulos archivados conservan su historial en el navegador y quedan fuera del escaneo general. Se restauran desde Mis Títulos.
- El seguimiento de titulares consulta las capas públicas de títulos y solicitudes de la ANM en `lib/holders.js`. Nunca agrega placas automáticamente. Conserva la revisión agrupada de las últimas cinco páginas y las notas de cobertura como notas informativas. IL3-16201 está en la página 6 del Estado Cali 114.
- La interfaz usa fuentes locales con licencia OFL y debe funcionar sin solicitudes a servicios de tipografía.
