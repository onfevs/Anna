// Coincidencias verificadas en imágenes de documentos públicos de la ANM.
// Se conserva la referencia exacta para que el usuario pueda revisar cada página.
const verified = [{
  date: '2026-12-24',
  number: '114',
  regional: 'Cali',
  url: 'https://saportalanm.blob.core.windows.net/public-files/file_notificaciones_por_avisos_tablas/ESTADO%20PAR%20CALI%20No.%20114-26%20%20DE%20%2024-12-2026_1.pdf',
  pages: { 'FAF-143': 4, 'FAF-144': 4, 'FAF-14C': 4, 'GE3-11572X': 5, 'IL3-16201': 6 }
}];

export function verifiedNotifications(title, minYear) {
  const key = String(title).trim().toUpperCase();
  return verified.flatMap((entry) => {
    const page = Object.hasOwn(entry.pages, key) ? entry.pages[key] : null;
    if (!page || Number(entry.date.slice(0, 4)) < minYear) return [];
    return [{
      'Fecha de publicación': entry.date,
      'Placa título minero': key,
      'Tipo notificación': 'Estado',
      'Número': entry.number,
      'Punto atención regional': entry.regional,
      Documento_url: entry.url,
      'Página del PDF': String(page),
      'Resumen (Resuelve)': 'Placa verificada en la página indicada del Estado oficial.',
      ...(key === 'FAF-143' ? {
        'Detalle informado': 'REQUERIR a los titulares mineros para que manifiesten su interés de adicionar o devolver las porciones de celdas parcialmente ocupadas. Se concede el término de un (1) mes contado a partir de la notificación del presente auto.',
        'Fuente del detalle': 'Fragmento del auto aportado por el usuario; confirmar la fecha efectiva de notificación en el expediente.'
      } : {})
    }];
  });
}
