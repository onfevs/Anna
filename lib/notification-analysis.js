// Funciones compartidas entre el lector de PDF y la interfaz.
const numbers = { un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, quince: 15, veinte: 20, treinta: 30 };
const amountPattern = '(?:\\d{1,3}|una?|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|quince|veinte|treinta)';
const termPattern = new RegExp(`\\b(${amountPattern})(?:\\s*\\(\\s*(\\d{1,3})\\s*\\))?\\s*(mes(?:es)?|d[ií]as?)(?:\\s+(h[aá]bil(?:es)?|calendario|corridos))?\\b`, 'gi');

export function dispositionText(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  const match = /\b(?:resuelve|dispone|disponen|recomendaciones y otras disposiciones)\b\s*:?\s*/i.exec(flat);
  return match ? flat.slice(match.index + match[0].length, match.index + match[0].length + 2400).trim() : '';
}

export function analyzeDisposition(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat || /^(?:placa (?:verificada|localizada)|sin (?:texto|datos))/i.test(flat)) return { action: '', terms: [] };
  // Prioriza una disposición operativa y limita la búsqueda a su contexto.
  const actionMatch = /\b(?:requerir|requi[eé]rase|se requiere|ordenar|solicitar|manifestar|informar|presentar|allegar|subsanar|decidir)\b/i.exec(flat);
  const start = actionMatch ? actionMatch.index : 0;
  const context = flat.slice(start, start + 900);
  const action = actionMatch ? context.slice(0, Math.min(context.search(/(?<!\d)[.;](?:\s|$)/) < 0 ? 400 : context.search(/(?<!\d)[.;](?:\s|$)/), 400)).trim() : '';
  const terms = [];
  // Un plazo debe aparecer asociado a lenguaje de término o actuación.
  for (const match of context.matchAll(termPattern)) {
    const before = context.slice(Math.max(0, match.index - 110), match.index);
    if (!/(?:t[eé]rmino|plazo|dentro|contad[oa]s?|m[aá]s tardar|en|durante)\s*(?:de(?:l)?\s*)?$/i.test(before)) continue;
    const written = numbers[match[1].toLowerCase()] || Number(match[1]);
    const amount = match[2] ? Number(match[2]) : written;
    if (!amount || (match[2] && written !== amount)) continue;
    const unit = /^mes/i.test(match[3]) ? 'month' : 'day';
    const kind = match[4] ? (/^h/i.test(match[4]) ? 'business' : 'calendar') : '';
    const after = context.slice(match.index + match[0].length, match.index + match[0].length + 90);
    const basis = /^\s*(?:contad[oa]s?\s*)?(?:a partir de|desde|siguientes? a)\s+(?:la\s+)?notificaci[oó]n/i.test(after) ? 'notification'
      : /^\s*(?:contad[oa]s?\s*)?(?:a partir de|desde|siguientes? a)\s+(?:la\s+)?publicaci[oó]n/i.test(after) ? 'publication' : '';
    if (!terms.some((t) => t.amount === amount && t.unit === unit && t.kind === kind && t.basis === basis)) terms.push({ amount, unit, kind, basis });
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
  return `${amount} ${amount === 1 ? 'día' : 'días'}${kind === 'business' ? (amount === 1 ? ' hábil' : ' hábiles') : kind === 'calendar' ? (amount === 1 ? ' calendario' : ' calendario') : ''}`;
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

// Referencia orientativa. Las suspensiones particulares de la ANM requieren verificación.
export function estimateDeadline(start, term) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(start)) || !addCalendarMonths(start, 1) ||
      !Number.isInteger(term.amount) || term.amount < 1 || term.amount > 999) return null;
  const holidays = new Map();
  const business = (iso) => {
    const year = Number(iso.slice(0, 4));
    if (!holidays.has(year)) holidays.set(year, colombianHolidays(year));
    const day = new Date(`${iso}T12:00:00Z`).getUTCDay();
    return day !== 0 && day !== 6 && !holidays.get(year).has(iso);
  };
  let nominal;
  if (term.unit === 'month') nominal = addCalendarMonths(start, term.amount);
  else if (term.unit === 'day' && term.kind === 'calendar') nominal = shiftDays(start, term.amount);
  else if (term.unit === 'day' && term.kind === 'business') {
    nominal = start;
    for (let count = 0; count < term.amount;) {
      nominal = shiftDays(nominal, 1);
      if (business(nominal)) count++;
    }
  } else return null;
  let adjusted = nominal;
  if (term.unit === 'month') while (!business(adjusted)) adjusted = shiftDays(adjusted, 1);
  return { nominal, adjusted };
}
