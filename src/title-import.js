// Formato de lista simple para una importación expresamente confirmada.
export function parseOrderedTitleList(content) {
  const codes = String(content || '').trim().split(/[\s,;]+/).filter(Boolean).map((code) => code.toUpperCase());
  if (codes.length <= 16 || codes.some((code) => !/^[A-Z0-9][A-Z0-9-]{2,19}$/.test(code))) return null;
  if (new Set(codes).size !== codes.length) throw new Error('La lista contiene placas repetidas. Revisa el orden antes de importar.');
  const split = codes.length - 16;
  return {
    version: '2.0',
    titles: codes,
    configs: Object.fromEntries(codes.map((code, index) => {
      const tipo = index < split ? 'Aplicación' : 'Título';
      return [code, { tipo, userDefinedTipo: tipo }];
    }))
  };
}
