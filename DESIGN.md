# ANNA: dirección de diseño

Documento de referencia para cualquier cambio visual en ANNA. Toda técnica decorativa
(blur, sombra, glow, gradiente, animación) necesita el propósito que aquí se indica;
si no está escrita, no se usa.

## Identidad

ANNA es un **monitor operativo** de notificaciones por avisos de la Agencia Nacional de
Minería (ANM) para titulares de títulos mineros en Colombia. Es una aplicación de uso
personal, sin inicio de sesión, que se consulta a diario en escritorio y en celular para
responder una pregunta: *¿qué título tiene una notificación o un plazo pendiente?*

La identidad se apoya en tres ideas:

1. **Panel de instrumentos en horario nocturno.** El fondo azul noche profundo y las
   superficies escalonadas separan con claridad los datos operativos (títulos, estados,
   fechas) sin deslumbrar en sesiones largas de revisión.
2. **Semántica antes que decoración.** El color se usa para estado (alerta, vencimiento,
   resuelto, revisión) y para la acción principal; el resto es neutro.
3. **Documento oficial.** Fechas en serif y códigos de placa en mayúsculas con Montserrat
   recuerdan que los datos vienen de Estados y autos de la ANM, no de una app de consumo.

**Logo e iconos PWA:** se conservan el icono original y los iconos PWA v3 (aprobados por
el usuario). El triángulo en degradado ámbar, naranja y rojo es el único gradiente de
identidad permitido y no se replica en controles ni en fondos.

## Design Read y diales

> Lectura: panel de monitoreo operativo para un titular minero, en lenguaje de consola
> nocturna sobria, dial ENERGY 1 / RHYTHM 2 / MOTION 1.

| Dial | Valor | Significado en ANNA |
|------|-------|---------------------|
| **ENERGY** | 1 (calma) | La herramienta informa, no compite por atención. Un solo acento (marca) y estados semánticos. |
| **RHYTHM** | 2 (equilibrado) | El armazón (sidebar, topbar, barra inferior) es estable; cada vista cambia su composición según el contenido: KPI + tarjetas, lista, tabla de publicaciones, formularios. |
| **MOTION** | 1 (mínimo) | Solo transiciones de estado (hover, focus, apertura de overlays, barras de progreso ligadas a una tarea real). Nada late, flota ni se mueve en reposo. |

## Paleta

Sistema acotado: **una familia neutra (noche), un acento de marca y cuatro semánticos**.
Los grises, blancos y negros no cuentan como color de marca. Cualquier hex nuevo debe
entrar con nombre de token y rol; los valores sueltos se evitan en código nuevo.

### Neutros: superficies noche

| Token | Hex | Rol |
|-------|-----|-----|
| `night-950` | `#081121` | Fondo de página y franjas de contraste mínimas |
| `night-900` | `#0c172b` | Fondo base y topbar |
| `night-800` | `#101e36` | Superficie de sidebar, inputs y tarjetas base |
| `night-700` | `#15243d` | Superficie elevada, hover de fila |
| `night-600` | `#192a46` | Superficie de modal y toast |
| `night-500` | `#203451` | Borde/estado activo de controles |
| `night-400` | `#2b4162` | Borde fuerte y separadores de énfasis |
| `line` / `line-strong` | `rgba(255,255,255,.07)` / `.13` | Bordes y divisores |

Texto: `--text-primary` (`#f1f5f9`), `--text-secondary` (`#94a3b8`) y texto atenuado
`--text-tertiary` / `--text-muted` / `slate-500` (`#8b9fbd`, elevado para cumplir 4,5:1
sobre todas las superficies noche; ver auditoría 001, hallazgo 2).

### Acento de marca

| Token | Hex | Rol |
|-------|-----|-----|
| `brand` | `#866ec7` | Pestaña activa, indicadores, anillo de foco sólido, enlaces de marca |
| `brand-strong` | `#6b52cc` | Fondo sólido de botones primarios con texto blanco (contraste AA) |
| `brand-light` | `#c6b7ff` | Texto/icono de marca sobre fondo oscuro (contraste AA) |

El acento es **uno solo**: no se usa en fondos grandes ni en todos los bordes a la vez.

### Semánticos de estado

| Token | Hex | Rol |
|-------|-----|-----|
| `danger` | `#ef4444` | Vencido, error, alertas con pendiente, bordes y acentos |
| `danger-strong` | `#b91c1c` | Fondo sólido de botones destructivos con texto blanco (contraste AA) |
| `success` | `#22c55e` | Resuelto, escaneo completado |
| `amber` (`--accent-amber-light`) | `#fbbf24` | Advertencia, próximo a vencer, recurso pendiente |
| `info` | `#82acff` | Información, escaneo en curso, reseñas no críticas |
| `cyan` | `#b7fbff` | Solo enlaces y metadatos de Publicaciones ANM (documento oficial) |

Los estados nunca dependen solo del color: llevan icono o texto (pill de estado, etiqueta
"Revisión incompleta", etc.). El estado se aplica en pills, bordes izquierdos de tarjeta
o texto; no se pinta la tarjeta completa.

### Reglas de color

- **Gradientes:** el degradado ámbar, naranja y rojo solo existe en el logo, el icono y
  la pantalla de carga (identidad aprobada). No se usan degradados azul a púrpura ni
  de fondo en superficies, botones o tarjetas.
- **Orbes radiales:** prohibidos como fondo decorativo. El fondo base es `night-900`
  liso.
- **Glow:** prohibido en botones, iconos, tarjetas y fondos. La única "luz" admitida
  es el anillo de foco sólido (`outline: 2px solid brand`, offset 2px).
- **Contraste:** todo texto debe alcanzar WCAG AA (4,5:1 normal, 3:1 texto grande)
  medido sobre el fondo compuesto real. Los textos atenuados usan `#8b9fbd` o superior.

## Tipografía

Tres familias locales OFL alojadas en `public/fonts/` (sin peticiones a servicios de
tipografía): el usuario lo exige y el proyecto debe funcionar sin red externa.

| Familia | Uso | Razón |
|---------|-----|-------|
| **Hind Madurai** | Cuerpo, controles, tablas, etiquetas, navegación | Humanista india, cálida y muy legible en tamaños pequeños y signos latinos; un solo monosans (no serif) da cercanía sin parecer corporativa. |
| **Montserrat** | Encabezados `h1`-`h4`, títulos de tarjeta, placas y nombre de marca | Geométrica de peso alto, con mayúsculas firmes para códigos de placa; aporta el gesto "documento oficial" en el encabezado. |
| **Lora** | Fechas, encabezados de grupo de notificaciones y fechas de publicación | Serif con contraste moderado; distingue las fechas (dato jurídico) del resto de la interfaz y evoca el documento impreso. |

### Escala y tratamiento

- Cuerpo base 16px en controles (evita el zoom automático de iOS) y 13-14px en texto
  de interfaz; rótulos 11-12px, nunca menos de 11px.
- **Etiquetas en mayúsculas:** solo en rótulos cortos de sección, pills de estado y el
  eyebrow de Publicaciones ANM; tracking máximo `0.06em` salvo el eyebrow (`.14em`),
  que se conserva como firma de esa vista documental. No se usa mayúsculas con tracking
  amplio en frases ni en títulos.
- Nada de monoespaciada decorativa; los números de placa usan Montserrat 700.

## Iconografía

- Set propio en `src/icons.js` (SVG inline, rejilla 24, trazo 2, remates redondeados,
  `currentColor`, `aria-hidden="true"`). Necesario porque la app es offline y no carga
  librerías externas.
- El estilo de trazo uniforme se elige por **legibilidad a 16-20 px** y consistencia con
  el cuerpo Hind Madurai, no por imitar una librería. Cada glifo debe representar el
  contenido que acompaña (documento = `file-text`, lupa = `search`, campana = `bell`,
  capas = `layers` para Publicaciones ANM, escudo = `shield-check` para seguridad de
  permisos, etc.), y su relevancia se mantiene en la tabla de `src/icons.js`.
- Prohibidos iconos genéricos de "IA" (destellos, varitas, rayos, cubos, robot).
- Los iconos decorativos llevan `aria-hidden="true"`; los botones solo con icono llevan
  `aria-label`.
- Tamaños: 16px dentro de botones y textos, 20px en navegación y encabezados, 32-40px
  solo en estados vacíos.

## Forma, elevación y espacio

- **Radios:** jerarquía de tres pasos. `0.5rem` para controles pequeños (badges, icon
  buttons), `0.75-0.875rem` para botones, inputs y tarjetas, `1.25-1.5rem` para modales
  y contenedores de sección. Los pills (`999px`) se reservan para estados, filtros y
  contadores; nunca para tarjetas, inputs ni todos los botones a la vez.
- **Elevación:** el orden es fondo (`night-900`) < tarjeta (`night-800` con borde `line`)
  < superficie flotante (`night-600` para sidebar, modales, toast). Las sombras solo
  marcan lo que flota sobre el contenido (sidebar móvil, modales, toast); las tarjetas
  en reposo no tienen sombra y las interactivas solo cambian de borde/fondo en hover.
- **Espaciado:** base de 4px; padding de tarjeta 12-16px, separación entre bloques
  16-24px, secciones 24-32px. El espacio en blanco separa jerarquía, no se rellena con
  decoración.
- **Foco:** anillo sólido `2px` de `brand` con `outline-offset: 2px` en todos los
  controles (global `:focus-visible`), también en campos de texto.
- **Objetivos táctiles:** mínimo 44x44 px en todo control interactivo, en todos los
  anchos.
- **Layout:** sidebar fija de 272px en escritorio (colapsable), drawer con backdrop en
  móvil y barra inferior de navegación. Una sola columna de contenido en móvil; 0
  desbordamiento horizontal en 320-1440px.

## Técnica: qué se permite y cuándo

| Técnica | Veredicto | Regla |
|---------|-----------|-------|
| `backdrop-filter` / blur | Acento mínimo | Máximo en un overlay de fondo (backdrop de drawer o modal) si hace falta separar; prohibido en sidebar, topbar, barra inferior, tarjetas, toasts y encabezados. Las superficies flotantes usan fondo sólido o casi sólido. |
| Sombra (`box-shadow`) | Elevación | Solo en lo que flota (modales, sidebar móvil, toast). Sin sombra de color ni glow en botones, tarjetas o iconos. |
| Glow / `drop-shadow` | Prohibido | Único resplandor admitido: anillo de foco. `drop-shadow` decorativo fuera (logo de carga y logo de sidebar incluidos). |
| Gradiente | Identidad | Solo logo/icono/pantalla de carga (ámbar-naranja-rojo). Botones primarios y superficies usan color sólido (`brand` o `night-700`/`night-600`). |
| Orbes de fondo | Prohibido | Fondo liso `night-900`. |
| Animación infinita | Prohibido | Nada late ni flota en reposo. La única animación continua es la barra de progreso de una tarea en curso (`loading-bar-fill`) y el spinner de "escaneando", ambos ligados a estado real y ambos desactivados con `prefers-reduced-motion`. |
| Animaciones de entrada | Permitidas | `fadeIn`/`slideDown`/`modalSlideIn`/`toastIn` (≤ 0,3 s) para indicar de dónde viene un overlay o aviso; se neutralizan con `prefers-reduced-motion`. |

## Movimiento

- Transiciones de hover/focus: 120-200 ms.
- Apertura de modal, drawer y toast: 200-300 ms con `ease` suave, una sola vez.
- Progreso de escaneo y carga: barra determinada por pasos reales; spinner solo cuando
  hay una operación en curso.
- `prefers-reduced-motion: reduce` desactiva duraciones (0,01 ms) y animaciones.

## Voz y textos

- Español colombiano, claro y operativo, sin em dashes ni signos decorativos.
- Los números solo se muestran si vienen de una fuente real (conteos de títulos,
  notificaciones, páginas de la ANM); nada de cifras de relleno.
- Las acciones se nombran por lo que hacen: "Escanear Todo", "Exportar CSV", "Marcar
  como resuelto", "Revisar páginas escaneadas". Nada de "Comenzar" o "Descubrir".
- La diferencia entre coincidencia confirmada, búsqueda sin coincidencias y revisión
  incompleta se conserva también en los textos de estado.

## Razones en una línea (R-31)

- **Color de fondo azul noche:** panel de vigilancia usado en sesiones largas; reduce
  fatiga visual y hace resaltar los estados semánticos.
- **Acento morado de marca:** proviene de la paleta original aprobada por el usuario y
  distingue acción/foco de los estados semánticos.
- **Tres tipografías:** Hind Madurai para interfaz densa, Montserrat para placas y
  títulos, Lora para fechas oficiales; cada una cumple un rol que las otras no cubren
  con la misma claridad.
- **Layout sidebar + contenido:** la navegación fija entre cinco vistas permite saltar
  entre títulos, alertas y publicaciones sin perder contexto; en móvil pasa a drawer y
  barra inferior por alcance del pulgar.
- **Tarjetas con borde y no sombra:** agrupan datos heterogéneos (placa, mina, estado,
  fechas, acciones) sin apilar cajas flotantes.
- **Radios por jerarquía:** controles pequeños, tarjetas y modales se distinguen por
  forma antes que por color.
- **Sin blur generalizado:** el vidrio esmerilado en toda la interfaz reduce contraste
  y rendimiento en móvil; solo el fondo de un modal puede insinuar profundidad.
- **Iconos de trazo uniforme:** legibles a 16 px y coherentes con la interfaz, sin
  dependencias externas en una PWA offline.
- **Movimiento mínimo:** la app informa estado; el movimiento se reserva para señalar
  cambios reales (carga, apertura de overlay, escaneo en curso).
