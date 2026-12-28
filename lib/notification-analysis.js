// Funciones compartidas entre el lector de PDF y la interfaz.
const numbers = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciséis: 16, dieciseis: 16,
  diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintiún: 21, veintiun: 21,
  veintiuna: 21, veintidós: 22, veintidos: 22, veintitrés: 23, veintitres: 23, veinticuatro: 24,
  veinticinco: 25, veintiséis: 26, veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29,
  treinta: 30, cuarenta: 40, 'cuarenta y cinco': 45, cincuenta: 50, sesenta: 60, setenta: 70,
  ochenta: 80, noventa: 90, ciento: 100, 'ciento veinte': 120
};
const amountWords = Object.keys(numbers)
  .sort((a, b) => b.length - a.length)
  .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const amountPattern = `(?:\\d{1,3}|${amountWords})`;
const termPattern = new RegExp(`\\b(${amountPattern})(?:\\s*\\(?\\s*(\\d{1,3})\\s*\\)?|\\s*)\\s*(mes(?:es)?|d[ií]as?)(?:\\s+(h[aá]bil(?:es)?|calendario|corridos?))?\\b`, 'gi');

// Un plazo debe aparecer asociado a lenguaje de término o actuación.
// Se tolera el error de digitación «térimino» presente en algunos autos.
// No se usa «por» como única pista: citas legales como «por edicto fijado por
// dos (2) días en la alcaldía» no conceden un plazo al titular.
const beforeTermPattern = /(?:\b(?:t[eé]r?i?m?ino|plazo)\b(?:\s+(?:perentorio|m[aá]ximo|m[ií]nimo|legal|reglamentario|establecido|indicado|señalado|no mayor(?: a)?|de hasta))?\s*(?:de(?:l| los| las)?|los|las|el|la|para|hasta)?|\b(?:dentro|contad[oa]s?|m[aá]s tardar|durante|con|en|hasta)\b\s*(?:de(?:l| los| las)?|los|las|el|la|un|una|no mayor(?: a)?)?|\b(?:otorg\w*|conced\w*|tendr[aá]n?|contar[aá]n?\s+con|dispone\s+de|disponen\s+de|cuenta\s+con|cuentan\s+con|reconoc\w*)\b(?:\s+(?:un|una|el|la|de))?)\s*$/i;

const nextBasisPattern = /\b(?:(?:contad[oa]s?\s*)?(?:a partir del|desde el|del|el)\s+)?d[ií]a siguiente\s+(?:a|de|al\s+de|al)\s+(?:la\s+|su\s+|el\s+)?(notificaci[oó]n|publicaci[oó]n)\b/i;
const basisPattern = /\b(?:contad[oa]s?\s*)?(?:a partir de|desde|siguientes?\s+a)\s+(?:(?:la|su)\s+|la fecha de\s+(?:la\s+)?)?(notificaci[oó]n|publicaci[oó]n)\b/i;
const otherBasisPattern = /\b(?:contad[oa]s?\s*)?(?:a partir del?|desde el?|siguientes?\s+(?:a|al))\s+[a-záéíóúñ]/i;

function clauseBasis(clause) {
  const next = nextBasisPattern.exec(clause);
  if (next) return `${/^not/i.test(next[1]) ? 'notification' : 'publication'}-next`;
  const regular = basisPattern.exec(clause);
  if (regular) return /^not/i.test(regular[1]) ? 'notification' : 'publication';
  return otherBasisPattern.test(clause) ? 'other' : '';
}

export function isPlaceholderSummary(value) {
  return /^(?:placa (?:verificada|localizada)|sin (?:texto|datos))/i.test(String(value || '').trim());
}

// El lector anterior fabricaba este resumen al encontrar menciones de celdas.
export function isLegacyGeneratedSummary(value) {
  return /REQUERIR a los titulares mineros relacionados para que manifiesten su interés de adicionar o devolver las porciones de celdas parcialmente ocupadas/i.test(String(value || ''));
}

const operativeHeadingPattern = /\b(?:resuelve|resuelvo|dispone|disponen|disposiciones|decide|dec[ií]dese|art[ií]culo\s+primero)\b/gi;
const secondaryHeadingPattern = /\b(?:recomendaciones\s+y\s+otras\s+disposiciones)\b/gi;

function headingIsValid(flat, match) {
  const word = match[0];
  if (/^art[ií]culo\s+primero$/i.test(word)) return word === word.toUpperCase();
  const after = flat.slice(match.index + word.length, match.index + word.length + 28);
  // «disposiciones» solo se acepta como encabezado en mayúsculas para no
  // confundirlo con «las disposiciones del Código...» dentro de la prosa.
  if (/^disposiciones$/i.test(word)) {
    return word === 'DISPOSICIONES' && /^[\s.:;,-]*(?:[A-ZÁÉÍÓÚÑ0-9“"(]|$)/.test(after);
  }
  if (word === word.toUpperCase()) return true;
  // «se resuelve: “Artículo 297…”» es una cita, no el encabezado resolutivo.
  if (/^\s*[:.]\s*[“"«]/.test(after)) return false;
  return /^\s*[:.]/.test(after) || /^\s+[A-ZÁÉÍÓÚÑ0-9““(]/.test(after);
}

// Encabezado de formato que la ANM repite al cambiar de página dentro de un auto.
const runningHeaderPattern = /GESTI[OÓ]N\s+INTEGRAL\s+PARA\s+EL\s+SEGUIMIENTO\s+Y\s+CONTROL[\s\S]{0,220}?FECHA\s+DE\s+VIGENCIA:\s*\d{1,2}\s*\/\s*[A-Za-zÁÉÍÓÚáéíóú]+\s*\/\s*\d{4}\s*/gi;

function stripRunningHeaders(text) {
  return text.replace(runningHeaderPattern, '').replace(/\s+/g, ' ').trim();
}

// Devuelve la sección operativa completa (sin el encabezado). Cuando hay
// secciones «DISPOSICIONES» y «RECOMENDACIONES Y OTRAS DISPOSICIONES», empieza
// en la primera para no perder requerimientos con término que van antes de las
// recomendaciones finales.
function operativeSection(text) {
  const flat = stripRunningHeaders(String(text || ''));
  if (!flat) return '';
  const secondarySpans = [];
  let secondary = null;
  for (const match of flat.matchAll(secondaryHeadingPattern)) {
    secondarySpans.push([match.index, match.index + match[0].length]);
    secondary = { index: match.index, end: match.index + match[0].length };
  }
  let primary = null;
  for (const match of flat.matchAll(operativeHeadingPattern)) {
    if (!headingIsValid(flat, match)) continue;
    // La palabra «DISPOSICIONES» dentro de «RECOMENDACIONES Y OTRAS
    // DISPOSICIONES» no abre una sección nueva.
    if (secondarySpans.some(([start, end]) => match.index >= start && match.index < end)) continue;
    primary = { index: match.index, end: match.index + match[0].length };
  }
  const heading = primary || secondary;
  if (!heading) return '';
  return flat.slice(heading.end).replace(/^[\s.:;,\-–—]+/, '').trim();
}

export function dispositionText(text, { maxLength = 2400 } = {}) {
  const section = operativeSection(text);
  if (!section) return '';
  return Number.isFinite(maxLength) ? section.slice(0, maxLength).trim() : section;
}

export function analyzeDisposition(text, { fragment = false } = {}) {
  const flat = stripRunningHeaders(String(text || ''));
  if (!flat || isPlaceholderSummary(flat)) return { action: '', terms: [] };
  // Si el texto es el documento completo, analiza solo la sección operativa
  // para no confundir citas legales (art. 17 Ley 1437, art. 297 Ley 685) con
  // los plazos concedidos en la parte resolutiva. Un resumen ya extraído es un
  // fragmento operativo: se analiza completo aunque incluya «RECOMENDACIONES».
  const section = fragment ? '' : operativeSection(flat);
  const context = section || flat;
  // Prioriza una disposición operativa y limita la búsqueda a su contexto.
  const actionMatch = /\b(?:requerir|requi[eé]rase|se requiere|ordenar|solicitar|manifestar|informar|presentar|allegar|subsanar|decidir)\b/i.exec(context);
  const start = actionMatch ? actionMatch.index : 0;
  const actionContext = context.slice(start, start + 400);
  const stop = actionContext.search(/(?<!\d)[.;](?:\s|$)/);
  const action = actionMatch ? actionContext.slice(0, stop < 0 ? 400 : stop).trim() : '';
  const terms = [];
  let previousAcceptedEnd = -1;

  for (const match of context.matchAll(termPattern)) {
    const before = context.slice(Math.max(0, match.index - 110), match.index);
    const gap = previousAcceptedEnd >= 0 ? context.slice(previousAcceptedEnd, match.index) : '';
    const chained = previousAcceptedEnd >= 0 && /^\s*(?:y|o|,|\/)\s*$/i.test(gap);
    if (!beforeTermPattern.test(before) && !chained) continue;

    const written = numbers[match[1].toLowerCase()] || Number(match[1]);
    const amount = match[2] ? Number(match[2]) : written;
    if (!amount || (match[2] && written !== amount)) continue;

    const unit = /^mes/i.test(match[3]) ? 'month' : 'day';
    const kind = match[4] ? (/^h/i.test(match[4]) ? 'business' : 'calendar') : '';

    // El origen del plazo puede estar después del término, incluso si hay
    // varios plazos coordinados en la misma oración. Si no aparece después,
    // se busca en la cláusula previa (p. ej. "desde el día siguiente...").
    const after = context.slice(match.index + match[0].length, match.index + match[0].length + 180);
    const clauseEnd = after.search(/[.;](?:\s|$)/);
    const afterClause = clauseEnd >= 0 ? after.slice(0, clauseEnd) : after;
    const beforeClause = before.split(/[.;]/).pop() || '';
    const basis = clauseBasis(afterClause) || clauseBasis(beforeClause);

    previousAcceptedEnd = match.index + match[0].length;
    if (!terms.some((t) => t.amount === amount && t.unit === unit && t.kind === kind && t.basis === basis)) {
      terms.push({ amount, unit, kind, basis });
    }
  }
  return { action, terms };
}

export function addCalendarMonths(iso, months) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso)) || !Number.isInteger(months) || months < 1) return null;
  const [year, month, day] = iso.split('-').map(Number);
  const original = new Date(Date.UTC(year, month - 1, day));
  if (original.getUTCFullYear() !== year || original.getUTCMonth() !== month - 1 || original.getUTCDate() !== day) return null;
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(day, last));
  return first.toISOString().slice(0, 10);
}

export function termLabel({ amount, unit, kind }) {
  if (unit === 'month') return `${amount} ${amount === 1 ? 'mes' : 'meses'}`;
  return `${amount} ${amount === 1 ? 'día' : 'días'}${kind === 'business' ? (amount === 1 ? ' hábil' : ' hábiles') : kind === 'calendar' ? ' calendario' : ''}`;
}

function shiftDays(iso, days) {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Festivos nacionales de Colombia, Ley 51 de 1983.
function colombianHolidays(year) {
  const date = (m, d) => `${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const weekday = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();
  const monday = (iso) => shiftDays(iso, (8 - weekday(iso)) % 7);
  // Domingo de Pascua, algoritmo gregoriano.
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  const easter = date(Math.floor(n / 31), n % 31 + 1);
  return new Set([
    ...[[1, 1], [5, 1], [7, 20], [8, 7], [12, 8], [12, 25]].map(([m, d]) => date(m, d)),
    ...[[1, 6], [3, 19], [6, 29], [8, 15], [10, 12], [11, 1], [11, 11]].map(([m, d]) => monday(date(m, d))),
    shiftDays(easter, -3), shiftDays(easter, -2),
    ...[39, 60, 68].map((days) => monday(shiftDays(easter, days)))
  ]);
}

const holidayCache = new Map();
function isBusinessDay(iso) {
  const year = Number(iso.slice(0, 4));
  if (!holidayCache.has(year)) holidayCache.set(year, colombianHolidays(year));
  const day = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return day !== 0 && day !== 6 && !holidayCache.get(year).has(iso);
}

// Referencia orientativa. Las suspensiones particulares de la ANM requieren verificación.
export function estimateDeadline(start, term) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(start)) || !addCalendarMonths(start, 1) ||
      !Number.isInteger(term.amount) || term.amount < 1 || term.amount > 999) return null;
  let nominal;
  if (term.unit === 'month') nominal = addCalendarMonths(start, term.amount);
  else if (term.unit === 'day' && term.kind === 'calendar') nominal = shiftDays(start, term.amount);
  else if (term.unit === 'day' && term.kind === 'business') {
    nominal = start;
    for (let count = 0; count < term.amount;) {
      nominal = shiftDays(nominal, 1);
      if (isBusinessDay(nominal)) count++;
    }
  } else return null;
  let adjusted = nominal;
  if (term.unit === 'month') while (!isBusinessDay(adjusted)) adjusted = shiftDays(adjusted, 1);
  return { nominal, adjusted };
}

export function addIsoDays(iso, days) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso)) || !Number.isInteger(days)) return null;
  const date = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// Fechas orientativas de la estructura anterior del panel: calendario
// (traslada sábado o domingo al lunes siguiente) y hábiles (cuenta de lunes a
// viernes). Los festivos nacionales se advierten en el texto y no alteran esta
// estimación; cuando el término dice expresamente "días hábiles" se usa
// estimateDeadline(), que sí los descuenta.
export function estimateDisplayDeadlines(startIso, days) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startIso)) || !addCalendarMonths(startIso, 1)) return null;
  if (!Number.isInteger(days) || days < 1 || days > 9999) return null;
  let calendar = addIsoDays(startIso, days);
  while (calendar) {
    const weekday = new Date(`${calendar}T12:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) break;
    calendar = addIsoDays(calendar, 1);
  }
  let business = startIso;
  for (let count = 0; count < days;) {
    business = addIsoDays(business, 1);
    if (!business) return null;
    const weekday = new Date(`${business}T12:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) count++;
  }
  return { calendar, business };
}

export function daysUntil(iso, todayIso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(todayIso))) return null;
  const target = Date.parse(`${iso}T12:00:00Z`);
  const today = Date.parse(`${todayIso}T12:00:00Z`);
  if (Number.isNaN(target) || Number.isNaN(today)) return null;
  return Math.round((target - today) / 86400000);
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function formatShortIso(iso) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return '';
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('es-CO', {
    day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC'
  });
}

// Construye el bloque "Plazo detectado" con la estructura anterior del panel:
// encabezado con el término y su origen, opciones entre viñetas, contador de
// días y aviso de festivos. Los meses se cuentan de fecha a fecha.
export function buildDeadlineSummary({
  terms = [],
  publicationDate = '',
  effectiveDate = '',
  isStateNotification = false,
  today = new Date().toISOString().slice(0, 10),
  formatDate = formatShortIso
} = {}) {
  const pub = /^\d{4}-\d{2}-\d{2}$/.test(String(publicationDate)) ? publicationDate : '';
  const eff = /^\d{4}-\d{2}-\d{2}$/.test(String(effectiveDate)) ? effectiveDate : '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(today)) ? today : new Date().toISOString().slice(0, 10);
  const pubLabel = pub ? formatDate(pub) : '';
  const htmlBlocks = [];
  const plainParts = [];
  const caveats = new Set();

  const remainingLabel = (iso) => {
    const remaining = daysUntil(iso, day);
    if (remaining === null) return null;
    if (remaining > 0) {
      return { overdue: false, today: false, text: remaining === 1 ? '(falta 1 día)' : `(faltan ${remaining} días)` };
    }
    if (remaining === 0) return { overdue: false, today: true, text: '(último día)' };
    return { overdue: true, today: false, text: '' };
  };

  const optionLine = (name, iso) => {
    const state = remainingLabel(iso);
    if (!state) return '';
    const label = `<strong>${escapeHtml(formatDate(iso))}</strong>`;
    if (state.overdue) return `Si son <strong>${name}</strong>: <span class="overdue">¡Vencido!</span> (era el ${escapeHtml(formatDate(iso))}).`;
    if (state.today) return `Si son <strong>${name}</strong>: vence hoy ${label} (último día).`;
    return `Si son <strong>${name}</strong>: vence aprox. el ${label} ${state.text}.`;
  };

  const monthOptionLine = (name, iso) => {
    const state = remainingLabel(iso);
    if (!state) return '';
    const label = `<strong>${escapeHtml(formatDate(iso))}</strong>`;
    if (state.overdue) return `${name}: <span class="overdue">¡Vencido!</span> (era el ${escapeHtml(formatDate(iso))}).`;
    if (state.today) return `${name}: vence hoy ${label} (último día).`;
    return `${name}: vence el ${label} ${state.text}.`;
  };

  const plainState = (iso) => {
    const remaining = daysUntil(iso, day);
    if (remaining === null) return '';
    if (remaining > 0) return `vence ${formatDate(iso)} (${remaining === 1 ? 'falta 1 día' : `faltan ${remaining} días`})`;
    if (remaining === 0) return `vence hoy (${formatDate(iso)})`;
    return `vencido (${formatDate(iso)})`;
  };

  for (const term of terms) {
    if (!term || !Number.isInteger(term.amount) || term.amount < 1 || !['day', 'month'].includes(term.unit)) continue;
    const name = termLabel(term);
    const basis = term.basis || '';
    let startIso = pub;
    let phrase = pubLabel ? `desde la publicación del ${pubLabel}` : '';

    if (basis === 'notification' || basis === 'notification-next') {
      if (eff) {
        if (basis === 'notification') {
          startIso = eff;
          phrase = `desde la notificación del ${formatDate(eff)}`;
        } else {
          startIso = addIsoDays(eff, 1);
          phrase = `desde el día siguiente a la notificación del ${formatDate(eff)}`;
        }
      } else if (pub) {
        if (isStateNotification) {
          caveats.add('La notificación por estado se entiende surtida el día de publicación (ANM).');
          startIso = basis === 'notification' ? pub : addIsoDays(pub, 1);
          phrase = basis === 'notification'
            ? `desde la publicación del ${pubLabel}`
            : `desde el día siguiente a la publicación del ${pubLabel}`;
        } else {
          caveats.add('El plazo se cuenta desde la notificación; se toma la fecha de publicación como referencia y debe confirmarse la fecha efectiva en el expediente.');
          startIso = basis === 'notification' ? pub : addIsoDays(pub, 1);
          phrase = basis === 'notification'
            ? `desde la publicación del ${pubLabel}`
            : `desde el día siguiente a la publicación del ${pubLabel}`;
        }
      }
    } else if (basis === 'publication' || basis === 'publication-next') {
      if (pub) {
        startIso = basis === 'publication' ? pub : addIsoDays(pub, 1);
        phrase = basis === 'publication'
          ? `desde la publicación del ${pubLabel}`
          : `desde el día siguiente a la publicación del ${pubLabel}`;
      }
    } else if (basis === 'other') {
      caveats.add('El texto fija un inicio distinto a la publicación o la notificación; se toma la fecha de publicación como referencia y debe confirmarse en el expediente.');
    }

    const heading = `<strong>Plazo detectado:</strong> ${escapeHtml(name)}${phrase ? ` ${escapeHtml(phrase)}` : ''}.`;
    if (!startIso) {
      htmlBlocks.push(heading);
      plainParts.push(`Plazo: ${name}.`);
      continue;
    }

    let bullets = [];
    let plainOptions = [];

    if (term.unit === 'month') {
      const deadline = estimateDeadline(startIso, { amount: term.amount, unit: 'month' });
      if (!deadline) {
        htmlBlocks.push(heading);
        plainParts.push(`Plazo: ${name}${phrase ? ` ${phrase}` : ''}.`);
        continue;
      }
      bullets.push(monthOptionLine('De <strong>fecha a fecha</strong>', deadline.nominal));
      plainOptions.push(`De fecha a fecha: ${plainState(deadline.nominal)}`);
      if (deadline.adjusted !== deadline.nominal) {
        bullets.push(monthOptionLine('Siguiente día hábil', deadline.adjusted));
        plainOptions.push(`Siguiente día hábil: ${plainState(deadline.adjusted)}`);
      }
    } else if (term.kind === 'business') {
      const deadline = estimateDeadline(startIso, { amount: term.amount, unit: 'day', kind: 'business' });
      if (!deadline) continue;
      bullets.push(optionLine('días hábiles', deadline.adjusted));
      plainOptions.push(`Hábiles: ${plainState(deadline.adjusted)}`);
    } else if (term.kind === 'calendar') {
      const dates = estimateDisplayDeadlines(startIso, term.amount);
      if (!dates) continue;
      bullets.push(optionLine('días calendario', dates.calendar));
      plainOptions.push(`Calendario: ${plainState(dates.calendar)}`);
    } else {
      const dates = estimateDisplayDeadlines(startIso, term.amount);
      if (!dates) continue;
      bullets.push(optionLine('días calendario', dates.calendar));
      bullets.push(optionLine('días hábiles', dates.business));
      plainOptions.push(`Calendario: ${plainState(dates.calendar)}`);
      plainOptions.push(`Hábiles: ${plainState(dates.business)}`);
    }

    const visibleBullets = bullets.filter(Boolean);
    const visiblePlain = plainOptions.filter(Boolean);
    if (!visibleBullets.length) continue;
    htmlBlocks.push(`${heading}<ul>${visibleBullets.map((line) => `<li>${line}</li>`).join('')}</ul>`);
    plainParts.push(`Plazo: ${name}${phrase ? ` ${phrase}` : ''}. ${visiblePlain.join('. ')}.`);
  }

  if (!htmlBlocks.length) return { html: '', plain: '' };
  const html = `${htmlBlocks.join('<br>')}
      <p class="mt-1 text-[11px] opacity-80">${escapeHtml(['Las fechas exactas pueden variar por festivos de ley.', ...caveats].join(' '))}</p>`;
  const plain = `${plainParts.join(' | ')}${caveats.size ? ` ${[...caveats].join(' ')}` : ''}`;
  return { html, plain };
}
