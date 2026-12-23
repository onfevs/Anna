import puppeteer from 'puppeteer';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { pathToFileURL } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;

async function test() {
  const browser = await puppeteer.launch({ headless: 'new' });
  const page = await browser.newPage();
  
  // Placa and generic document URL (using an example, you would replace this with the real URL)
  const placa = 'GE3-11571X';
  const url = 'https://www.anm.gov.co/?q=notificaciones-por-avisos&field_pla_tit_min_value=GE3-11571X';
  
  await page.goto(url, { waitUntil: 'networkidle2' });
  
  const docUrl = await page.evaluate(() => {
    const link = document.querySelector('.views-row a[href$=".pdf"]');
    return link ? link.href : null;
  });
  
  if (!docUrl) {
    console.log('No PDF found');
    await browser.close();
    return;
  }
  
  console.log('Found PDF URL:', docUrl);
  
  const arrayBufferData = await page.evaluate(async (url) => {
    const res = await fetch(url);
    const buf = await res.arrayBuffer();
    return Array.from(new Uint8Array(buf));
  }, docUrl);
  
  const buffer = Buffer.from(arrayBufferData);
  const uint8Array = new Uint8Array(buffer);
  
  const loadingTask = pdfjsLib.getDocument({ data: uint8Array, disableFontFace: true });
  const pdfDocument = await loadingTask.promise;
  
  for (let i = 1; i <= pdfDocument.numPages; i++) {
    const p = await pdfDocument.getPage(i);
    const textContent = await p.getTextContent();
    const annotations = await p.getAnnotations();
    
    const links = annotations.filter(a => a.subtype === 'Link' && a.url).map(a => ({
      url: a.url,
      rect: a.rect
    }));
    
    for (const item of textContent.items) {
      if (item.str.toLowerCase().includes(placa.toLowerCase())) {
        console.log(`Found text '${item.str}' at Y: ${item.transform[5]}`);
        
        links.forEach(l => {
          const dist = Math.abs(l.rect[1] - item.transform[5]);
          console.log(`- Link: ${l.url} (Y: ${l.rect[1]}, Dist: ${dist})`);
        });
      }
    }
  }
  
  await browser.close();
}

test().catch(console.error);
