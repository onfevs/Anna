# Continuidad de ANNA

## Plazos y notificaciones por estado

El análisis utiliza la disposición del documento y evita buscar fechas en otros campos de la notificación. Los meses se cuentan de fecha a fecha. Las referencias de vencimiento consideran fines de semana y festivos nacionales de Colombia. Las suspensiones particulares y el horario de radicación deben confirmarse con la ANM. Los días sin clase explícita se muestran como dos hipótesis (calendario y hábiles), no como una fecha única.

La tarjeta conserva la estructura anterior del bloque «Plazo detectado»: encabezado con el término y la fecha de publicación, opciones en viñetas, contador de días restantes y aviso de festivos. El bloque también queda visible cuando la notificación está marcada como resuelta. La procedencia del detalle aportado sigue visible en el panel de análisis. Los placeholders y los resúmenes generados por el lector anterior al detectar «celdas» se descartan y quedan pendientes de verificar con un nuevo escaneo.

La [ANM](https://www.anm.gov.co/index.php/notificaciones-anm) indica que la notificación por estado se surte el día de publicación. Los artículos 59 y 62 de la [Ley 4 de 1913](https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=8426) orientan el cálculo de meses y la extensión al siguiente día hábil. El calendario nacional se basa en la Ley 51 de 1983.

Para FAF-143, Estado 114 de Cali del 24/12/2026, el usuario aportó el numeral 2.1 del auto sobre celdas parcialmente ocupadas. Se conserva como detalle aportado, con su procedencia visible. El PDF público del Estado confirma la placa en la página 4. La referencia de un mes es el 24/01/2027 y el siguiente día hábil ordinario es el 25/01/2027. La fecha efectiva y las suspensiones requieren verificar el expediente. El lector anterior fabricaba resúmenes al detectar la palabra celdas y convertía meses en 30 días. Los resúmenes antiguos de ese formato quedan pendientes de verificar mediante un nuevo escaneo.

## Cierre de tareas

El usuario solicita que cada tarea terminada incluya pruebas, commit descriptivo y push a GitHub. Revisa los archivos antes de preparar el commit y sincroniza `main` con el remoto. GitHub Actions incrementa la versión patch después del push.

## Versión visible

La versión del paquete en `package.json` se comparte mediante `lib/version.js` entre la interfaz y `/api/health`. Aparece en la barra superior, el menú lateral, el pie de página y la sección Acerca de. El flujo de GitHub incrementa la versión patch al publicar en `main` y la compilación incorpora ese número.

## Reescaneo por placa y cobertura general

La revisión reforzada distingue candidatos con coincidencia para una placa de documentos generales cuya relación sigue sin confirmar. Estos últimos se muestran como cobertura limitada en el detalle y el panel. El OCR de candidatos guarda avance por documento y conjunto de placas durante 24 horas en el navegador. Un reintento continúa las páginas pendientes dentro del presupuesto de 36 páginas. La revisión histórica explícita sigue disponible para documentos generales. Una limitación de la fuente puede persistir aunque se reintente una placa.

## Importación de listas ordenadas

La opción Importar de Mis Títulos acepta respaldos JSON versión 2.0 y CSV. Para un TXT con más de 16 códigos separados por comas o espacios, solicita confirmar que los últimos 16 se clasifiquen como títulos y los anteriores como aplicaciones. Conserva las notificaciones existentes y actualiza los tipos de los códigos incluidos. La lista privada preparada para el usuario se guarda en un archivo `anna_titulos_backup*.json` ignorado por Git.

## Seguimiento por titular

Se incorporó el seguimiento de SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S. (47999) y MINERALES CAMINO REAL SAS (63480). `lib/holders.js` consulta las capas públicas de la ANM [Títulos mineros](https://gisanm.anm.gov.co/server/rest/services/Hosted/Titulos_mineros/FeatureServer/0) y [Solicitudes](https://gisanm.anm.gov.co/server/rest/services/Hosted/Solicitudes_ARES_ANNA/FeatureServer/0). Al verificar en vivo se encontraron 23 títulos y 23 solicitudes del primer titular y 41 solicitudes del segundo. Los conteos cambian con la fuente. Son registros públicos vigentes disponibles en esas capas, sin garantía de incluir expedientes históricos o todavía no publicados.

El usuario ingresa sus placas en Mis Títulos. El catálogo se consulta al abrir la app y antes del escaneo para identificar únicamente las placas cargadas que pertenecen a estos titulares. Las solicitudes y los títulos se contrastan por separado y se muestra su clasificación de la ANM. Una asociación encontrada en los metadatos de una notificación también activa la revisión adicional. Las incorporaciones automáticas de la versión anterior se archivan si no tienen personalizaciones y se conserva su historial.

El escaneo normal mantiene la consulta individual de cada placa cargada. Para las asociadas a estos titulares añade una revisión agrupada de cinco páginas recientes, texto de PDF, autos vinculados y reconocimiento de páginas escaneadas. Se priorizan coincidencias y listados de titulares. El reconocimiento automático tiene un presupuesto de 36 páginas por ejecución y señala los documentos pendientes. La revisión de historial del panel recorre hasta MIN_YEAR y lee páginas escaneadas de PDF y autos vinculados. Puede tardar bastante y permite cancelar y reanudar. Hay límites de páginas, enlaces, tiempo y disponibilidad de la ANM. Las publicaciones incompletas se conservan con enlaces oficiales. Una nueva placa reinicia el punto de avance del historial. Los cambios en la paginación oficial pueden alterar el orden entre sesiones.

Se verificó directamente que IL3-16201 figura en la página 6 del Estado 114 de Cali del 24/12/2026. La referencia se añadió a `lib/verified-publications.js` y la consulta agrupada recupera también FAF-143, FAF-144, FAF-14C y GE3-11572X. Los nombres sugeridos de las cuatro minas se aplican cuando no hay una elección guardada.

## Recuperación de búsquedas rápidas

La búsqueda habitual vuelve a consultar texto y enlaces de PDF sin ejecutar reconocimiento de imágenes. El reconocimiento de páginas escaneadas se solicita explícitamente desde Publicaciones ANM para un documento concreto. Las cuatro coincidencias verificadas del Estado Cali 114 se conservan en `lib/verified-publications.js` con su página y enlace oficial. Este índice contiene únicamente las coincidencias verificadas y requiere ampliación manual para otros documentos escaneados.

La búsqueda de texto conserva las limitaciones de cobertura y los avisos de errores de la fuente. Una publicación escaneada sin verificar puede seguir requiriendo la revisión manual.

## Configuración de Vercel

`functions.api/index.js.includeFiles` debe ser un único patrón glob de texto. Se usa un patrón con llaves para incluir los recursos de OCR y evitar el error de validación del esquema. La prueba `test/vercel-config.test.js` protege el tipo de este campo.

## Corrección del Estado 114 y archivo de títulos

El Estado 114 de Cali del 24/12/2026 contiene las placas FAF-143, FAF-144 y FAF-14C en la página 4, y GE3-11572X en la 5. El listado oficial solo indica un grupo de titulares y las placas están en imágenes del PDF. El lector incorpora reconocimiento local en español para localizar coincidencias completas y enlazar la página del Estado. La coincidencia exige consultar el documento para confirmar el alcance del requerimiento.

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
- El escaneo por placa tiene límites configurables de páginas, Estados por ámbito y páginas de PDF. La búsqueda de autos considera enlaces identificables por nombre, texto próximo o placa en la URL. Los límites del listado se muestran como alcance limitado en el detalle. Las fallas de lectura se muestran como revisión parcial. Se conservan los resultados previos.
- El período predeterminado de autos comienza el 1 de enero de `MIN_YEAR`. Los límites efectivos se controlan con `MASS_AUTO_LOOKBACK_DAYS`, `MASS_AUTO_MAX_ESTADO_PDFS`, `MASS_AUTO_REGIONAL_PAGES`, `MAX_MASS_PDF_PAGES` y `MAX_TABLE_PDF_PAGES`. Aumentarlos eleva el tiempo y consumo de memoria. Vercel tiene límite de duración por función.
- El explorador compara la tabla y el texto de los PDF oficiales. Revisa hasta 25 autos vinculados por documento y marca «Sin verificar» si hay errores, páginas sin texto o límites. La coincidencia positiva se conserva aunque el resto quede incompleto.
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

- `npm test` comprueba coincidencias completas, enlaces oficiales, paginación por fecha y recuperación de PARME-087 desde el listado general con una fuente simulada.
- `npm run build` compila la aplicación.
- Se consultaron en vivo diciembre, junio y enero de 2026, y se comprobó PARME-087 con `LI9-10591` y una placa sin coincidencia.
- Se abrió la interfaz local y se comprobó que buscar LI9-10591 muestra la tarjeta correcta. La placa no figuraba entre los títulos de esa sesión de prueba, por lo que su indicador de coincidencia dependía de la lista cargada.

## Próximo agente

Revisa `git status` antes de editar. Ejecuta las pruebas y conserva los cambios sin publicar hasta recibir autorización. Si el usuario informa otra omisión, contrasta la fila de la fuente oficial, los filtros activos, el resultado de `/api/scrape/:placa?fresh=1` y las advertencias de cobertura. El flujo de GitHub incrementa la versión patch después de cada push a `main`.
