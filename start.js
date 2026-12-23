try {
  process.loadEnvFile();
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const { default: app } = await import('./lib/app.js');

const PORT = Number(process.env.PORT || 3001);

const server = app.listen(PORT, () => {
  console.log(`ANNA backend running on http://localhost:${PORT}`);
  console.log('API: /api/titles, /api/scrape/:placa, /api/scrape-all, /api/clear-cache, /api/health');
});

function shutdown(signal) {
  console.log(`\n${signal} recibido, cerrando servidor...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
