export const MINE_NAMES_KEY = 'anna_mine_names';
export const MAX_MINE_NAME_LENGTH = 80;
const suggestedNames = {
  'SGL09001': 'Margarita',
  'G6139005': 'El Alemán',
  'IJN11331': 'Guintar Niverengo',
  'LI910591': 'Chuscalita'
};

export function cleanMineName(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_MINE_NAME_LENGTH);
}

export function loadMineNames(raw, titles) {
  let entries = {};
  try {
    const parsed = JSON.parse(raw || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) entries = parsed;
  } catch {
    // Un registro local inválido no impide abrir la aplicación.
  }
  const names = new Map();
  for (const [title, name] of Object.entries(entries)) {
    if (/^[A-Z0-9][A-Z0-9-]{2,19}$/.test(title)) names.set(title, cleanMineName(name));
  }
  for (const title of titles) {
    const key = String(title).replace(/[^a-z0-9]/gi, '').toUpperCase();
    if (!names.has(title) && suggestedNames[key]) names.set(title, suggestedNames[key]);
  }
  return names;
}
