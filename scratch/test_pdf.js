import fs from 'fs';
import https from 'https';
import pdfParse from 'pdf-parse';

async function testPdf(url, placa) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', async () => {
        const buffer = Buffer.concat(chunks);
        try {
          // Parse text
          const data = await pdfParse(buffer);
          console.log("TEXT MATCH:", data.text.includes(placa));
          
          // Regex on raw buffer to find URLs
          const raw = buffer.toString('utf8');
          const urls = raw.match(/https?:\/\/[^\s"'>)\]]+/g);
          console.log("FOUND URLs in raw buffer:", urls ? urls.filter(u => u.toLowerCase().includes(placa.toLowerCase())) : []);
          
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    }).on('error', reject);
  });
}

testPdf('https://www.anm.gov.co/sites/default/files/notificaciones/ESTADO%20078%20DEL%2023%20DE%20SEPTIEMBRE%20DE%202026.pdf', 'G6139005').catch(console.error);
