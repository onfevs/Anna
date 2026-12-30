# Continuidad de ANNA

## Plazos y notificaciones por estado

El análisis utiliza la disposición del documento y evita buscar fechas en otros campos de la notificación. Los meses se cuentan de fecha a fecha. Las referencias de vencimiento consideran fines de semana y festivos nacionales de Colombia. Las suspensiones particulares y el horario de radicación deben confirmarse con la ANM. Los días sin clase explícita se muestran como dos hipótesis (calendario y hábiles), no como una fecha única.

La tarjeta conserva la estructura anterior del bloque «Plazo detectado»: encabezado con el término y la fecha de publicación, opciones en viñetas, contador de días restantes y aviso de festivos. El bloque también queda visible cuando la notificación está marcada como resuelta. La procedencia del detalle aportado sigue visible en el panel de análisis. Los placeholders y los resúmenes generados por el lector anterior al detectar «celdas» se descartan y quedan pendientes de verificar con un nuevo escaneo.

La [ANM](https://www.anm.gov.co/index.php/notificaciones-anm) indica que la notificación por estado se surte el día de publicación. Los artículos 59 y 62 de la [Ley 4 de 1913](https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=8426) orientan el cálculo de meses y la extensión al siguiente día hábil. El calendario nacional se basa en la Ley 51 de 1983.

Para FAF-143, Estado 114 de Cali del 24/12/2026, el usuario aportó el numeral 2.1 del auto sobre celdas parcialmente ocupadas. Se conserva como detalle aportado, con su procedencia visible. El PDF público del Estado confirma la placa en la página 4. La referencia de un mes es el 24/01/2027 y el siguiente día hábil ordinario es el 25/01/2027. La fecha efectiva y las suspensiones requieren verificar el expediente. El lector anterior fabricaba resúmenes al detectar la palabra celdas y convertía meses en 30 días. Los resúmenes antiguos de ese formato quedan pendientes de verificar mediante un nuevo escaneo.

## Cierre de tareas

El usuario solicita que cada tarea terminada incluya pruebas, commit descriptivo y push a GitHub. Revisa los archivos antes de preparar el commit y sincroniza `main` con el remoto. GitHub Actions incrementa la versión patch después del push.

## Filtros de Publicaciones ANM

Publicaciones ANM permite filtrar las filas cargadas del mes por día (`#publications-day`) y por ciudad/regional (`#publications-regional`). Si se elige un día de otro mes, la vista cambia al año y mes correspondientes y recarga el listado. El filtro de día y ciudad se combina con la búsqueda local y se aplica en `filterPublicationRows`; sin filtros se conserva el listado mensual completo.

El listado carga el mes en segundo plano página a página y muestra «Mostrando X de Y publicación(es)» en el estado, además de «Página A de B». El selector «Mostrar» (`#publications-size`) permite ver 10, 20 o 30 publicaciones por página; 30 es el máximo. La paginación, los filtros y el contador se calculan en el cliente sobre las filas del mes ya cargadas; la verificación de PDFs se hace solo para las filas visibles de la página actual.

## Versión visible

La versión del paquete en `package.json` se comparte mediante `lib/version.js` entre la interfaz y `/api/health`. Aparece en la barra superior, el menú lateral, el pie de página y la sección Acerca de. El flujo de GitHub incrementa la versión patch al publicar en `main` y la compilación incorpora ese número.

## Reescaneo por placa y cobertura general

La revisión habitual ya no ejecuta OCR ni lectura de páginas escaneadas. Revisa el listado general de publicaciones y solo lee el PDF de las filas que pueden coincidir con las placas cargadas: filas que listan una placa, filas grupales (por ejemplo «TITULARES MINEROS», «varios», «masivos» o titulares vigilados) y filas sin placas. Las demás filas se omiten sin descargar nada. En una fila relevante lee el texto completo del Estado y los autos PDF vinculados (omite los `.zip`) y analiza la disposición completa de cada auto para obtener resumen y plazos; no hay tope de 25 enlaces ni presupuesto de OCR. Las cachés de tablas, autos y metadatos evitan releer documentos compartidos.

El OCR solo se usa al pulsar «Revisar páginas escaneadas» en Publicaciones ANM para un documento concreto o en la revisión profunda de historial del panel de titulares. Las coincidencias, páginas y plazos se guardan en la notificación; las búsquedas sin coincidencias no generan pendientes. «Requiere revisión» queda reservado para fallos reales de descarga o lectura de un PDF relevante para las placas cargadas. Si un auto vinculado roto identifica en su nombre únicamente placas de la fila que no están cargadas, se omite sin marcar la revisión como incompleta. Los avisos de cobertura o de límites del listado general van a notas informativas y no al panel de revisión. Las claves locales antiguas `anna_holder_unresolved` y `anna_holder_ocr_progress` se descartan al abrir la app; los pendientes reales nuevos usan `anna_holder_unresolved_v2`.

## Importación de listas ordenadas

La opción Importar de Mis Títulos acepta respaldos JSON versión 2.0 y CSV. Para un TXT con más de 16 códigos separados por comas o espacios, solicita confirmar que los últimos 16 se clasifiquen como títulos y los anteriores como aplicaciones. Conserva las notificaciones existentes y actualiza los tipos de los códigos incluidos. La lista privada preparada para el usuario se guarda en un archivo `anna_titulos_backup*.json` ignorado por Git.

## Seguimiento por titular

Se incorporó el seguimiento de SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S. (47999) y MINERALES CAMINO REAL SAS (63480). `lib/holders.js` consulta las capas públicas de la ANM [Títulos mineros](https://gisanm.anm.gov.co/server/rest/services/Hosted/Titulos_mineros/FeatureServer/0) y [Solicitudes](https://gisanm.anm.gov.co/server/rest/services/Hosted/Solicitudes_ARES_ANNA/FeatureServer/0). Al verificar en vivo se encontraron 23 títulos y 23 solicitudes del primer titular y 41 solicitudes del segundo. Los conteos cambian con la fuente. Son registros públicos vigentes disponibles en esas capas, sin garantía de incluir expedientes históricos o todavía no publicados.

El usuario ingresa sus placas en Mis Títulos. El catálogo se consulta al abrir la app y antes del escaneo para identificar únicamente las placas cargadas que pertenecen a estos titulares. Las solicitudes y los títulos se contrastan por separado y se muestra su clasificación de la ANM. Una asociación encontrada en los metadatos de una notificación también activa la revisión adicional. Las incorporaciones automáticas de la versión anterior se archivan si no tienen personalizaciones y se conserva su historial.

El escaneo normal mantiene la consulta individual de cada placa cargada y añade una revisión agrupada de las cinco páginas más recientes del listado general para todas las placas activas. Solo se consultan las filas que listan una placa cargada o que son listados grupales; en esas filas se lee el texto del Estado y de los autos vinculados, con sus plazos, y no se ejecuta OCR. El rastreo del cliente evita llamar al servidor para filas con placas ajenas. La revisión de historial del panel de titulares es explícita y profunda (`deep`): recorre hasta `MIN_YEAR`, lee texto y páginas escaneadas del Estado y de sus autos vinculados por lotes de tres páginas, sin presupuesto fijo de OCR. Puede tardar bastante y permite cancelar y reanudar. Hay límites de tiempo y disponibilidad de la ANM. Las publicaciones con fallos reales de lectura se conservan con enlaces oficiales y se listan para reintento. Una nueva placa reinicia el punto de avance del historial. Los cambios en la paginación oficial pueden alterar el orden entre sesiones.

Se verificó directamente que IL3-16201 figura en la página 6 del Estado 114 de Cali del 24/12/2026. La referencia se añadió a `lib/verified-publications.js` y la consulta agrupada recupera también FAF-143, FAF-144, FAF-14C y GE3-11572X. Los nombres sugeridos de las cuatro minas se aplican cuando no hay una elección guardada.

## Recuperación de búsquedas rápidas

La búsqueda habitual vuelve a consultar texto y enlaces de PDF sin ejecutar reconocimiento de imágenes. El reconocimiento de páginas escaneadas se solicita explícitamente desde Publicaciones ANM para un documento concreto o desde la revisión profunda de historial. Las coincidencias verificadas del Estado Cali 114 se conservan en `lib/verified-publications.js` con su página y enlace oficial; el índice contiene únicamente coincidencias verificadas y requiere ampliación manual para otros documentos escaneados. El detalle de las placas de Cali 114 se completa al leer el auto 832 enlazado en el Estado, que contiene las siete placas y el término de un mes.

La búsqueda de texto no convierte errores, límites ni PDF ilegibles en una respuesta negativa: conserva la diferencia entre coincidencia confirmada, búsqueda sin coincidencias y revisión incompleta. Una publicación escaneada sin verificar puede seguir requiriendo la revisión manual con el botón de imágenes.

## Configuración de Vercel

`functions.api/index.js.includeFiles` debe ser un único patrón glob de texto. Se usa un patrón con llaves para incluir los recursos de OCR y evitar el error de validación del esquema. La prueba `test/vercel-config.test.js` protege el tipo de este campo.

## Corrección del Estado 114 y archivo de títulos

El Estado 114 de Cali del 24/12/2026 contiene las placas FAF-143, FAF-144 y FAF-14C en la página 4, GE3-11572X en la 5 e IL3-16201 en la 6. El listado oficial solo indica un grupo de titulares y las placas están en imágenes del PDF, pero el Estado enlaza el auto PARC 832, cuyo texto contiene las siete placas y el término de un mes. La búsqueda normal lee ese auto sin OCR; el botón «Revisar páginas escaneadas» y la revisión profunda usan reconocimiento local en español para localizar coincidencias completas y enlazar la página del Estado. La coincidencia exige consultar el documento para confirmar el alcance del requerimiento.

El Dashboard permite mantener presionada una tarjeta o usar su botón de opciones para archivar o eliminar. Archivar conserva el historial en el navegador y excluye el título del escaneo general y de las vistas activas. En Mis Títulos, «Mostrar archivados» permite restaurarlo. Eliminar conserva la confirmación y la opción Deshacer.

La lectura manual de imágenes requiere CPU y memoria. Los resultados OCR se reutilizan en memoria mientras viva la instancia. Una lectura fallida o insuficiente se comunica al usuario. En entornos con duración limitada, revisar los tiempos de ejecución antes de desplegar.

La opción «Revisar páginas escaneadas» de Publicaciones ANM procesa un documento seleccionado en lotes de hasta tres páginas mediante `POST /api/scan-images`. Las coincidencias encontradas se guardan en las notificaciones locales. El navegador debe permanecer abierto hasta que termine.

## Estado al 24 de diciembre de 2026

Se añadió **Publicaciones ANM** al menú y a la vista de notificaciones. Permite elegir año y mes de publicación, navegar por páginas, buscar dentro de la página y ver fecha, tipo, número, regional, placas, coincidencias con los títulos cargados y enlace al documento oficial.

La ANM filtra su campo de mes por liberación de área. Por eso el explorador localiza el mes usando las fechas de publicación de sus páginas ordenadas. La búsqueda binaria reduce las consultas iniciales. Si cambia el orden o el formato de la fuente, hay que revisar `firstMonthPage` en `lib/publications.js`.

Se verificó contra la ANM el caso `LI9-10591` del 24/12/2026 en **Estado PARME-087**, Medellín. La consulta por placa y el listado general lo recuperaron. El enlace oficial es [Estado 087](https://saportalanm.blob.core.windows.net/public-files/file_notificaciones_por_avisos_tablas/ESTADO%20No.%20087.pdf).

El escaneo por placa contrasta también las cinco páginas más recientes del listado general, busca autos en Estados de las regionales y del listado general, y conserva notificaciones previamente guardadas cuando una consulta posterior no las devuelve. El botón de escaneo solicita una consulta fresca. Las alertas recuperadas del historial se identifican en la interfaz.

## Cobertura y límites

- No se puede garantizar ausencia de omisiones. La ANM puede cambiar el formato, rechazar consultas o publicar imágenes de baja calidad que el reconocimiento no logre leer.
- El escaneo por placa tiene límites configurables de páginas, Estados por ámbito y páginas de PDF. La búsqueda de autos directos usa la geometría de la fila del Estado (texto de la fila y enlace en la misma línea) y el nombre del archivo; los autos masivos se detectan por enlace o texto cercano. Las fallas reales de lectura se marcan como revisión incompleta; los límites del listado general solo generan notas. Se conservan los resultados previos.
- Los autos masivos buscan en los Estados recientes de las regionales de la placa (si se identifican) o del listado general, con un período predeterminado de 120 días (`MASS_AUTO_LOOKBACK_DAYS`) y hasta 40 Estados recientes en total (`MASS_AUTO_MAX_ESTADO_PDFS`). Otros límites: `MASS_AUTO_REGIONAL_PAGES` (8), `MAX_MASS_PDF_PAGES` (80) y `MAX_TABLE_PDF_PAGES` (50). Aumentarlos eleva el tiempo y consumo de memoria. Vercel tiene límite de duración por función.
- El explorador y el seguimiento de titulares comparan la tabla y el texto de los PDF oficiales. Leen todos los autos PDF vinculados (sin tope de 25), omiten archivos que no son PDF, ignoran fallos de autos rotulados solo con otras placas de la fila y analizan la disposición operativa completa de cada auto. La coincidencia positiva se conserva aunque otro documento vinculado falle; en ese caso la publicación queda como revisión incompleta.
- Los plazos se analizan en la sección operativa posterior al último encabezado válido (`RESUELVE`, `DISPONE`, `DECIDE`, `ARTÍCULO PRIMERO`…) para no confundir citas legales. Se retira el encabezado de formato que la ANM repite al cambiar de página. No se toma «por dos (2) días» de una cita del artículo 310 como plazo del titular. Si la notificación guarda `Plazos detectados` del auto completo, esos términos tienen prioridad sobre el resumen visible.
- La búsqueda de la interfaz filtra únicamente la página visible. El botón siguiente recorre el mes. El listado se ordena según la fuente oficial.
- Para cobertura histórica exhaustiva o grandes volúmenes, queda pendiente diseñar un índice persistente con tareas en segundo plano. Revisar manualmente la fuente oficial cuando el resultado indique revisión incompleta.

## Arquitectura y datos

Los nombres de mina son etiquetas opcionales y editables asociadas a la placa. Se guardan por separado en `anna_mine_names` en el navegador, sobreviven a los escaneos y a la limpieza de resultados, y se incluyen en los respaldos JSON de títulos. Para G6139005 se propone «El Alemán» al cargar el título por primera vez, mientras no exista una elección guardada.

- `GET /api/publications?year=2026&month=12&page=0` devuelve la página del mes. `refresh=1` invalida la caché del explorador.
- `POST /api/publications/check` recibe año, mes, página, índice de fila y títulos. El servidor obtiene la URL del listado oficial y valida el dominio antes de leerla.
- `GET /api/scrape/:placa?fresh=1` evita la caché del resultado por placa. Las cachés de documentos y del listado reciente siguen teniendo sus propios TTL.
- El navegador guarda resultados y preferencias en `localStorage`. En Vercel el almacenamiento del servidor en `/tmp` es efímero. En Docker puede usarse un volumen. No hay inicio de sesión ni base de datos configurada.
- Las fuentes Montserrat para títulos, Hind Madurai para interfaz y Lora para fechas se alojan en `public/fonts/` junto con sus licencias OFL. La paleta se inspira en [Coolors](https://coolors.co/palette/866ec7-866ec7-8f71ff-82acff-b7fbff), [Huemint](https://huemint.com/website-2/) y [Fontjoy](https://fontjoy.com/). Por petición del usuario se conserva el icono original con sus colores y los iconos PWA v3.

## Verificación realizada

- `npm test` comprueba coincidencias completas, enlaces oficiales, paginación por fecha, recuperación de PARME-087 desde el listado general, detección de plazos en autos reales (sin falsos positivos por citas legales) y lectura selectiva del listado general con PDFs sintéticos y OCR simulado.
- `npm run build` compila la aplicación.
- Se consultaron en vivo páginas recientes del listado general: 50 filas en menos de 7 segundos, con solo 2 filas relevantes leídas y ninguna incompleta. El Estado 114 del 24/12/2026 devolvió las siete placas de Cali 114 (FAF-143, FAF-144, FAF-14C, GE3-11571X, GE3-11572X, IL3-16181, IL3-16201) con el auto PARC 832, páginas del Estado y término de un (1) mes. Se verificaron en vivo `/api/holder-publications/check`, `/image-pages` y `/document`.
- Se consultaron en vivo `FAF-143`, `LI9-10591` y `IJN-11331`; PARME-087 conserva la coincidencia del 24/12/2026 y los autos PARME 1493 y 0600 ya no reportan el plazo falso de dos días de la cita del artículo 310. El resumen del auto PARME 1164 ya no incluye el encabezado de formato repetido.
- Se auditó el listado general en 760 páginas (7600 filas, 2025-2026): 177 filas relevantes y solo 3 filas con fallos reales de autos para placas cargadas (páginas 132, 446 y 471). Las filas grupales con autos rotos de otras placas ya no cuentan como revisión incompleta. En las cinco páginas del escaneo normal no quedaron pendientes.
- Se abrió la interfaz local y se comprobó que buscar LI9-10591 muestra la tarjeta correcta. La placa no figuraba entre los títulos de esa sesión de prueba, por lo que su indicador de coincidencia dependía de la lista cargada.

## Próximo agente

Revisa `git status` antes de editar. Ejecuta las pruebas y conserva los cambios sin publicar hasta recibir autorización. Si el usuario informa otra omisión, contrasta la fila de la fuente oficial, los filtros activos, el resultado de `/api/scrape/:placa?fresh=1` y las advertencias de cobertura. El flujo de GitHub incrementa la versión patch después de cada push a `main`.
