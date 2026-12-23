import https from 'https';

async function testPdfjs() {
  const url = 'https://www.anm.gov.co/sites/default/files/notificaciones/ESTADO%20078%20DEL%2023%20DE%20SEPTIEMBRE%20DE%202026.pdf';
  
  const options = {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
    },
    rejectUnauthorized: false
  };

  const data = await new Promise((resolve, reject) => {
    https.get(url, options, (res) => {
      console.log('Status Code:', res.statusCode);
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
  
  console.log('Data length:', data.length);
  console.log('Sample:', data.toString('utf8').substring(0, 100));
}

testPdfjs().catch(console.error);
