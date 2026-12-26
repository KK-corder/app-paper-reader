import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

test('bundled pdf.js parses the generated PDF and all 12 numbered pages', async () => {
  // Parsing text needs no canvas. Node lacks browser geometry; no raster rendering is claimed here.
  globalThis.DOMMatrix ||= class {};
  const pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await readFile(new URL('../demo/reader-demo.pdf', import.meta.url))),
    useSystemFonts: true, isEvalSupported: false,
  });
  try {
    const pdf = await task.promise;
    assert.equal(pdf.numPages, 12);
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const text = (await page.getTextContent()).items.map(item => item.str);
      assert.ok(text.includes(`Page ${number} / 12`));
      assert.ok(text.includes(String(number).padStart(2, '0')));
      assert.ok((await page.getOperatorList()).fnArray.length > 0);
    }
  } finally { await task.destroy(); }
});

for (const [name, count, translated] of [
  ['translation-long.pdf', 3, false], ['translation-long.ja.pdf', 4, true],
  ['translation-short.pdf', 3, false], ['translation-short.ja.pdf', 2, true],
]) test(`translation fixture ${name} has ${count} numbered pages and readable text`, async () => {
  globalThis.DOMMatrix ||= class {};
  const pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await readFile(new URL(`../demo/${name}`, import.meta.url))),
    cMapUrl: fileURLToPath(new URL('../vendor/pdfjs/cmaps/', import.meta.url)), cMapPacked: true,
    useSystemFonts: true, isEvalSupported: false,
  });
  try {
    const pdf = await task.promise;
    assert.equal(pdf.numPages, count);
    for (let number = 1; number <= count; number++) {
      const page = await pdf.getPage(number);
      const content = (await page.getTextContent()).items;
      const text = content.map(item => item.str).join('');
      assert.ok(text.includes(`Page ${number} / ${count}`));
      assert.ok(content.some(item => item.str === String(number).padStart(2, '0') && item.height >= 90));
      if (translated) assert.match(text, /訳のデモ：これは画面確認用の架空の文章です。/);
      assert.ok((await page.getOperatorList()).fnArray.length > 0);
    }
  } finally { await task.destroy(); }
});
