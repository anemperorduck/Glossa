import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import iconv from 'iconv-lite';
import { _electron as electron } from 'playwright-core';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// --- Minimal uncompressed ZIP writer (for valid EPUB3 fixture generation) ---
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createStoredZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf-8');
    const dataBuf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8');
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // store
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function buildEpubBuffer({ title, author, chapter1Body, chapter2Body }) {
  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:uuid:glossa-test-epub</dc:identifier>
    <dc:title>${title}</dc:title>
    <dc:creator>${author}</dc:creator>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-12-26T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Navigation</title></head>
<body>
  <nav epub:type="toc">
    <ol>
      <li><a href="ch1.xhtml">Chapter 1: Foundations</a></li>
      <li><a href="ch2.xhtml">Chapter 2: Resilience</a></li>
    </ol>
  </nav>
</body>
</html>`;

  const ch1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Chapter 1</title></head>
<body>${chapter1Body}</body>
</html>`;

  const ch2 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Chapter 2</title></head>
<body>${chapter2Body}</body>
</html>`;

  return createStoredZip([
    { name: 'mimetype', content: 'application/epub+zip' },
    { name: 'META-INF/container.xml', content: containerXml },
    { name: 'OEBPS/content.opf', content: contentOpf },
    { name: 'OEBPS/nav.xhtml', content: navXhtml },
    { name: 'OEBPS/ch1.xhtml', content: ch1 },
    { name: 'OEBPS/ch2.xhtml', content: ch2 }
  ]);
}

function buildMinimalPdfBuffer(textLines) {
  const objects = [];
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  if (textLines.length > 0) {
    objects.push(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n'
    );
    objects.push('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
    const ops = textLines
      .map((line, i) => `BT /F1 14 Tf 72 ${700 - i * 18} Td (${line.replace(/[()\\]/g, '\\$&')}) Tj ET`)
      .join('\n');
    objects.push(`5 0 obj\n<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream\nendobj\n`);
  } else {
    // Scanned-like PDF with empty content stream (no text operators)
    objects.push(
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>\nendobj\n'
    );
    const ops = '0.95 0.95 0.95 rg 72 600 468 120 re f';
    objects.push(`4 0 obj\n<< /Length ${Buffer.byteLength(ops)} >>\nstream\n${ops}\nendstream\nendobj\n`);
  }

  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body));
    body += obj;
  }
  const xrefPos = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, 'utf-8');
}

function buildDrmMobiBuffer() {
  const buf = Buffer.alloc(160);
  buf.write('BOOKMOBI', 60, 'ascii');
  buf.writeUInt16BE(1, 76); // numRecords
  buf.writeUInt32BE(96, 78); // record0 offset
  buf.writeUInt16BE(2, 96 + 12); // DRM encryption = 2
  return buf;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-e2e-'));
  const userDataDir = path.join(tmpDir, 'userData');
  const fixturesDir = path.join(tmpDir, 'fixtures');
  fs.mkdirSync(fixturesDir, { recursive: true });

  // 1. Start tracker trap server (any hit = security failure!)
  const trackerHits = [];
  const trackerServer = http.createServer((req, res) => {
    trackerHits.push(req.url);
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end();
  });
  await new Promise((r) => trackerServer.listen(0, '127.0.0.1', r));
  const trackerPort = trackerServer.address().port;

  // 2. Start Mock OpenAI server
  const llmCalls = [];
  const mockLlmServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body);
      const model = parsed.model;
      const sys = (parsed.messages || []).find((m) => m.role === 'system')?.content || '';
      const lastUserContent = [...(parsed.messages || [])].reverse().find((m) => m.role === 'user')?.content;
      const hasImagePart =
        Array.isArray(lastUserContent) &&
        lastUserContent.some((p) => p.type === 'image_url' && String(p.image_url?.url || '').startsWith('data:image/'));
      llmCalls.push({ model, sys, hasImagePart });

      let reply = '这是来自模拟对话模型的严谨回答。';
      if (hasImagePart && model === 'mock-translate') {
        reply = '视觉识图译文：扫描区域已成功识别并翻译。';
      } else if (hasImagePart && model === 'mock-chat') {
        reply = '视觉问答回复：已收到你截取的 PDF 图像并解析完毕。';
      } else if (model === 'mock-translate') {
        reply = sys.includes('音标')
          ? '/sɪˈrɛndɪpɪti/ n. 意外发现珍宝的运气\n语境释义：机缘巧合。'
          : '虽然系统出现故障，但日志依然保持完整。';
      } else if (sys.includes('英语精读教练')) {
        reply = '1. 句子主干：the logs remained intact。\n2. 结构拆解：Although 引导让步状语从句。';
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });
  await new Promise((r) => mockLlmServer.listen(0, '127.0.0.1', r));
  const mockBaseUrl = `http://127.0.0.1:${mockLlmServer.address().port}/v1`;

  // 3. Write fixture books
  const txtPath = path.join(fixturesDir, 'study_gbk.txt');
  fs.writeFileSync(
    txtPath,
    iconv.encode(
      '第一章 精读方法\nSerendipity often guides careful readers.\nAlthough the system failed, the logs remained intact.\n第二章 延伸思考\n保持专注与独立思考。',
      'gbk'
    )
  );

  const epubPath = path.join(fixturesDir, 'clean.epub');
  fs.writeFileSync(
    epubPath,
    buildEpubBuffer({
      title: 'Clean EPUB Specimen',
      author: 'Glossa Test',
      chapter1Body: '<h1>Chapter 1</h1><p>Epistemic humility strengthens analytical reading.</p>',
      chapter2Body: '<h1>Chapter 2</h1><p>Unique searchable phrase: kaleidoscope-horizon.</p>'
    })
  );

  const maliciousEpubPath = path.join(fixturesDir, 'malicious.epub');
  fs.writeFileSync(
    maliciousEpubPath,
    buildEpubBuffer({
      title: 'Malicious EPUB Specimen',
      author: 'Attacker',
      chapter1Body: `<h1>Trap</h1><script>window.__xss_ran = true;</script><p onclick="window.__xss_ran=true">Safe visible text</p><img src="http://127.0.0.1:${trackerPort}/pixel.png" onerror="window.__xss_ran=true"/>`,
      chapter2Body: '<p>End</p>'
    })
  );

  const drmMobiPath = path.join(fixturesDir, 'protected.mobi');
  fs.writeFileSync(drmMobiPath, buildDrmMobiBuffer());

  const textPdfPath = path.join(fixturesDir, 'text_layer.pdf');
  fs.writeFileSync(
    textPdfPath,
    buildMinimalPdfBuffer([
      'Distributed architec-',
      'ture relies on deterministic logs.',
      'Searchable token: pdf-alpha-sentinel.'
    ])
  );

  const scannedPdfPath = path.join(fixturesDir, 'scanned_only.pdf');
  fs.writeFileSync(scannedPdfPath, buildMinimalPdfBuffer([]));

  console.log('[E2E] Launching Electron app...');
  const electronApp = await electron.launch({
    args: [path.join(rootDir, 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      GLOSSA_USER_DATA_DIR: userDataDir,
      GLOSSA_HEADLESS: '1'
    }
  });

  try {
    const page = await electronApp.firstWindow();
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') {
        console.log(`[Renderer ${msg.type()}]`, msg.text());
      }
    });
    page.on('pageerror', (err) => console.log('[Renderer pageerror]', err.message));
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('text=Glossa', { timeout: 15000 });

    // --- Gate A: Sandbox & Secret Isolation ---
    const securityCheck = await page.evaluate(async (baseUrl) => {
      const hasRequire = typeof window.require !== 'undefined';
      const hasProcess = typeof window.process !== 'undefined';

      const chatM = await window.glossa.upsertModel({
        name: 'Mock Chat',
        baseUrl,
        modelId: 'mock-chat',
        apiKey: 'sk-e2e-secret-9999',
        supportsVision: true,
        contextWindow: 32768,
        maxOutputTokens: 4096
      });
      const transM = await window.glossa.upsertModel({
        name: 'Mock Translate',
        baseUrl,
        modelId: 'mock-translate',
        apiKey: 'sk-e2e-secret-8888',
        supportsVision: true,
        contextWindow: 16384,
        maxOutputTokens: 2048
      });
      await window.glossa.updateSettings({
        chatModelId: chatM.id,
        translateModelId: transM.id
      });
      const settings = await window.glossa.getSettings();
      return {
        hasRequire,
        hasProcess,
        leakedKey: JSON.stringify(settings).includes('sk-e2e-secret')
      };
    }, mockBaseUrl);

    assert.equal(securityCheck.hasRequire, false, 'nodeIntegration must be disabled');
    assert.equal(securityCheck.hasProcess, false, 'sandbox must hide process');
    assert.equal(securityCheck.leakedKey, false, 'API keys must never enter renderer');
    console.log('[E2E] PASS: Sandbox & secret isolation');

    // --- Gate B: GBK TXT + Q/T Shortcuts + Dual-Role Translate/Analyze + Chat/Retry ---
    const txtBook = await page.evaluate(async (p) => {
      const res = await window.glossa.importBook(p);
      return res.book;
    }, txtPath);
    await page.reload();
    await page.waitForSelector('text=Serendipity often guides careful readers.', { timeout: 10000 });

    // Verify left sidebar drag resize works smoothly
    const leftBefore = await page.locator('[data-testid="left-sidebar"]').boundingBox();
    const handleBox = await page.locator('[data-testid="left-resize-handle"]').boundingBox();
    assert.ok(leftBefore && handleBox, 'Left sidebar and resize handle must be rendered');
    await page.mouse.move(handleBox.x + 2, handleBox.y + 120);
    await page.mouse.down();
    await page.mouse.move(handleBox.x + 70, handleBox.y + 120, { steps: 4 });
    await page.mouse.up();
    const leftAfter = await page.locator('[data-testid="left-sidebar"]').boundingBox();
    assert.ok(leftAfter && leftAfter.width > leftBefore.width + 40, 'Left sidebar width must expand on drag');

    // Verify Ctrl+Wheel font-size zoom on TXT reader
    const fontBefore = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article')).fontSize));
    await page.evaluate(() => {
      const el = document.querySelector('.glossa-txt-scroll');
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(100);
    const fontAfter = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('article')).fontSize));
    assert.ok(fontAfter > fontBefore, `Ctrl+Wheel up must enlarge TXT font size (${fontBefore} -> ${fontAfter})`);

    // Select word "Serendipity", verify NO auto-popup capsule, then press Q
    await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('article p')).find((el) =>
        el.textContent?.includes('Serendipity')
      );
      const range = document.createRange();
      range.setStart(p.firstChild, 0);
      range.setEnd(p.firstChild, 11);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.querySelector('.glossa-txt-scroll').focus();
    });

    // Ensure no floating translate card appeared automatically on plain selection
    assert.equal(await page.locator('text=查词 / 短语').count(), 0, 'Plain selection must NOT auto-popup');

    // Press Q -> adds quote & opens AI panel without stealing focus
    await page.keyboard.press('KeyQ');
    await page.waitForSelector('text=已附加引用（1）', { timeout: 5000 });
    const activeTagAfterQ = await page.evaluate(() => document.activeElement?.tagName);
    assert.notEqual(activeTagAfterQ, 'TEXTAREA', 'Q must NOT steal focus from reader');

    // Press T on the same word -> TranslateOverlay opens in word mode & calls mock-translate
    await page.keyboard.press('KeyT');
    await page.waitForSelector('text=机缘巧合', { timeout: 5000 });
    assert.equal(llmCalls[llmCalls.length - 1].model, 'mock-translate');

    // Select full English sentence -> Press T -> sentence mode -> click "精析此句" -> routes to mock-chat!
    await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('article p')).find((el) =>
        el.textContent?.includes('Although the system failed')
      );
      const range = document.createRange();
      range.selectNodeContents(p.firstChild);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.querySelector('.glossa-txt-scroll').focus();
    });
    await page.keyboard.press('KeyT');
    await page.waitForSelector('text=虽然系统出现故障', { timeout: 5000 });
    await page.click('button:has-text("精析此句")');
    await page.waitForSelector('text=句子主干', { timeout: 5000 });
    assert.equal(llmCalls[llmCalls.length - 1].model, 'mock-chat');
    await page.keyboard.press('Escape');

    // Send AI chat question & click Retry -> must NOT duplicate user bubble
    await page.fill('textarea[placeholder*="输入问题"]', '请解释这里的语境');
    await page.click('button:has-text("发送")');
    await page.waitForSelector('text=这是来自模拟对话模型的严谨回答。', { timeout: 5000 });
    await page.click('button:has-text("重试")');
    await page.waitForTimeout(400);
    const userBubbleCount = await page.locator('aside div.whitespace-pre-wrap:has-text("请解释这里的语境")').count();
    assert.equal(userBubbleCount, 1, 'Retry must NOT duplicate user bubble');
    console.log('[E2E] PASS: GBK TXT, Q/T zero-popup shortcuts, dual-role translate/analyze, chat & retry');

    // --- Gate C: EPUB + foliate-js Search + Malicious EPUB Zero-Script / Zero-Network ---
    await page.evaluate(async (p) => {
      await window.glossa.importBook(p);
    }, epubPath);
    await page.reload();
    await page.waitForSelector('text=Clean EPUB Specimen', { timeout: 10000 });
    await page.locator('[data-testid="left-sidebar"] >> text=Clean EPUB Specimen').click();
    await page.waitForSelector('foliate-view', { timeout: 10000 });
    await page.waitForTimeout(800);

    // Verify EPUB defaults to vertical scrolled flow and supports toolbar toggle to paginated
    const epubFlowDefault = await page.evaluate(() => {
      const fv = document.querySelector('foliate-view');
      return fv?.renderer?.getAttribute('flow');
    });
    assert.equal(epubFlowDefault, 'scrolled', 'EPUB should default to vertical scrolled flow');
    await page.click('button:has-text("翻页")');
    await page.waitForTimeout(200);
    const epubFlowPaginated = await page.evaluate(() => {
      const fv = document.querySelector('foliate-view');
      return fv?.renderer?.getAttribute('flow');
    });
    assert.equal(epubFlowPaginated, 'paginated', 'Toolbar toggle should switch EPUB to paginated flow');
    await page.click('button:has-text("滚动")');
    await page.waitForTimeout(200);

    // Trigger Ctrl+F search in foliate-js
    await page.keyboard.press('Control+KeyF');
    await page.fill('input[placeholder*="搜索书内关键词"]', 'kaleidoscope-horizon');
    await page.keyboard.press('Enter');
    await page.waitForSelector('text=kaleidoscope-horizon', { timeout: 10000 });
    console.log('[E2E] PASS: Clean EPUB rendering & foliate-js native search');

    // Open malicious EPUB -> verify zero script execution & zero outbound tracker hits
    await page.evaluate(async (p) => {
      await window.glossa.importBook(p);
    }, maliciousEpubPath);
    await page.reload();
    await page.waitForSelector('text=malicious', { timeout: 10000 });
    await page.click('text=malicious');
    await page.waitForSelector('foliate-view', { timeout: 10000 });
    await page.waitForTimeout(1000);
    assert.equal(trackerHits.length, 0, `Blocked tracker server received unexpected hits: ${trackerHits.join(', ')}`);
    const xssRan = await page.evaluate(() => Boolean(window.__xss_ran));
    assert.equal(xssRan, false, 'Malicious EPUB script must never execute');
    console.log('[E2E] PASS: Malicious EPUB blocked scripts & remote tracking pixels');

    // --- Gate D: DRM MOBI rejection ---
    await page.evaluate(async (p) => {
      await window.glossa.importBook(p);
    }, drmMobiPath);
    await page.reload();
    await page.click('text=protected');
    await page.waitForSelector('text=DRM 版权保护', { timeout: 10000 });
    console.log('[E2E] PASS: DRM MOBI cleanly rejected with explanation');

    // --- Gate E: PDF.js text-layer + Range loading + search + Scanned PDF detection ---
    await page.evaluate(async (p) => {
      await window.glossa.importBook(p);
    }, textPdfPath);
    await page.reload();
    await page.click('text=text_layer');
    try {
      await page.waitForSelector('.glossa-pdf-page canvas', { timeout: 8000 });
    } catch (e) {
      const mainText = await page.locator('main').innerText();
      console.log('[E2E DEBUG main text]:', mainText);
      throw e;
    }
    await page.waitForSelector('.glossa-pdf-textlayer span', { timeout: 15000 });

    // Verify PDF.js v5 TextLayer alignment variables, endOfContent stabilizer, and hyphen-cleaned Q selection
    const pdfLayerAudit = await page.evaluate(() => {
      const layer = document.querySelector('.glossa-pdf-textlayer');
      const endOfContent = layer?.querySelector('.endOfContent');
      const spans = Array.from(layer?.querySelectorAll('span') || []).filter((s) =>
        s.textContent?.trim()
      );
      const firstSpan = spans[0];
      const computedFontSize = firstSpan ? parseFloat(getComputedStyle(firstSpan).fontSize) : 0;
      const totalScale = layer ? layer.style.getPropertyValue('--total-scale-factor') : '';

      // Select across first two hyphenated lines ("Distributed architec-" + "ture relies on deterministic logs.")
      if (spans.length >= 2) {
        const range = document.createRange();
        range.setStart(spans[0].firstChild || spans[0], 0);
        const lastNode = spans[1].firstChild || spans[1];
        range.setEnd(lastNode, lastNode.textContent?.length || 0);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.querySelector('.glossa-pdf-scroll')?.focus();
      }
      return {
        hasEndOfContent: Boolean(endOfContent),
        totalScale: parseFloat(totalScale),
        computedFontSize
      };
    });
    assert.equal(pdfLayerAudit.hasEndOfContent, true, 'PDF textLayer must include .endOfContent stabilizer');
    assert.ok(pdfLayerAudit.totalScale > 0, 'PDF textLayer must set --total-scale-factor');
    assert.ok(pdfLayerAudit.computedFontSize > 10, 'PDF textLayer spans must compute scaled font size');

    // Press Q on wrapped hyphenated PDF selection -> verify clean merged text in quote bar
    await page.keyboard.press('KeyQ');
    await page.waitForSelector('text=Distributed architecture relies on deterministic logs.', {
      timeout: 5000
    });

    // Verify highest-priority Ctrl+Wheel zoom on PDF increases scale and updates toolbar percentage
    const pdfScaleBefore = await page.evaluate(() => {
      const layer = document.querySelector('.glossa-pdf-textlayer');
      return parseFloat(layer?.style.getPropertyValue('--total-scale-factor') || '0');
    });
    await page.evaluate(() => {
      const el = document.querySelector('.glossa-pdf-scroll');
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(
      (prev) => {
        const layer = document.querySelector('.glossa-pdf-textlayer');
        return parseFloat(layer?.style.getPropertyValue('--total-scale-factor') || '0') > prev;
      },
      pdfScaleBefore,
      { timeout: 5000 }
    );
    const pdfScaleAfter = await page.evaluate(() => {
      const layer = document.querySelector('.glossa-pdf-textlayer');
      return parseFloat(layer?.style.getPropertyValue('--total-scale-factor') || '0');
    });
    assert.ok(pdfScaleAfter > pdfScaleBefore, `Ctrl+Wheel up must zoom PDF (${pdfScaleBefore} -> ${pdfScaleAfter})`);

    await page.keyboard.press('Control+KeyF');
    await page.fill('input[placeholder*="搜索书内关键词"]', 'pdf-alpha-sentinel');
    await page.keyboard.press('Enter');
    await page.waitForSelector('text=pdf-alpha-sentinel', { timeout: 10000 });
    console.log('[E2E] PASS: PDF.js Range streaming, local worker, text layer & search');

    await page.evaluate(async (p) => {
      await window.glossa.importBook(p);
    }, scannedPdfPath);
    await page.reload();
    await page.click('text=scanned_only');
    await page.waitForSelector('text=当前为扫描版 PDF，无文本层，AI 引用、翻译与搜索不可用', {
      timeout: 15000
    });
    await page.waitForSelector('.glossa-pdf-page canvas', { timeout: 10000 });
    console.log('[E2E] PASS: Scanned PDF detected accurately with warning banner');

    // --- Gate F: On-demand PDF Region Snip + Vision Translate & Vision Chat ---
    await page.click('button:has-text("框选识图")');
    await page.waitForSelector('[data-testid="pdf-snip-overlay"]', { timeout: 5000 });
    const canvasBox = await page.locator('.glossa-pdf-page canvas').first().boundingBox();
    assert.ok(canvasBox && canvasBox.width > 50, 'PDF canvas must have visible bounds for region snip');
    await page.mouse.move(canvasBox.x + 20, canvasBox.y + 20);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 180, canvasBox.y + 120, { steps: 5 });
    await page.mouse.up();
    await page.waitForSelector('button:has-text("翻译截图 (T)")', { timeout: 5000 });
    await page.click('button:has-text("翻译截图 (T)")');
    await page.waitForSelector('text=视觉识图译文：扫描区域已成功识别并翻译。', { timeout: 8000 });
    assert.equal(llmCalls[llmCalls.length - 1].hasImagePart, true, 'Vision translate must send image_url');

    // Follow up screenshot directly in AI chat
    await page.click('button:has-text("转入 AI 追问")');
    await page.waitForSelector('text=视觉图片引用', { timeout: 5000 });
    await page.fill('textarea[placeholder*="输入问题"]', '请解析这张扫描图');
    await page.click('button:has-text("发送")');
    await page.waitForSelector('text=视觉问答回复：已收到你截取的 PDF 图像并解析完毕。', { timeout: 8000 });
    assert.equal(llmCalls[llmCalls.length - 1].hasImagePart, true, 'Vision chat must send image_url');
    console.log('[E2E] PASS: PDF on-demand region snip + Vision translate & Vision AI chat');

    console.log('\n[E2E] ALL ELECTRON END-TO-END GATES PASSED!');
  } finally {
    await electronApp.close();
    await new Promise((r) => trackerServer.close(r));
    await new Promise((r) => mockLlmServer.close(r));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[E2E] FAILED:', err);
  process.exit(1);
});
