export const MINE_NAMES_KEY = 'anna_mine_names';
export const MAX_MINE_NAME_LENGTH = 80;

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
    if (!names.has(title) && String(title).replace(/[^a-z0-9]/gi, '').toUpperCase() === 'G6139005') names.set(title, 'El Alemán');
  }
  return names;
}
