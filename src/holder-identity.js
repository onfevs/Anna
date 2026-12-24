export const WATCHED_HOLDERS = [
  { id: '47999', name: 'SOCIEDAD EXPLORACIONES NORTHERN COLOMBIA S.A.S.', match: 'EXPLORACIONES NORTHERN COLOMBIA' },
  { id: '63480', name: 'MINERALES CAMINO REAL SAS', match: 'MINERALES CAMINO REAL' }
];

const normalizeName = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();

export function holderMatches(value, holder) {
  const text = ` ${normalizeName(value)} `;
  return text.includes(` ${normalizeName(holder.match)} `);
}

export function identifyHolder(value) {
  return WATCHED_HOLDERS.find((holder) => holderMatches(value, holder) ||
    String(value || '').includes(`(${holder.id})`));
}

export function matchLoadedHolders(titles, records) {
  const key = (value) => String(value).replace(/[^a-z0-9]/gi, '').toUpperCase();
  const loaded = new Map(titles.map((title) => [key(title), title]));
  return records.flatMap((record) => {
    const title = loaded.get(key(record.code));
    return title ? [[title, record]] : [];
  });
}
