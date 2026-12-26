import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exePath = path.join(rootDir, 'release', 'win-unpacked', 'Glossa.exe');

async function main() {
  assert.ok(fs.existsSync(exePath), `Packaged executable not found: ${exePath}`);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossa-pkg-smoke-'));
  const userDataDir = path.join(tmpDir, 'userData');
  const sampleTxt = path.join(tmpDir, 'smoke.txt');
  fs.writeFileSync(sampleTxt, 'Chapter 1\nPackaged smoke test succeeded.', 'utf-8');

  console.log('[Packaged Smoke] Launching:', exePath);
  const electronApp = await electron.launch({
    executablePath: exePath,
    env: {
      ...process.env,
      GLOSSA_USER_DATA_DIR: userDataDir,
      GLOSSA_HEADLESS: '1'
    }
  });

  try {
    const page = await electronApp.firstWindow();
    await page.waitForLoadState('domcontentloaded');
    await page.waitForSelector('text=Glossa', { timeout: 15000 });

    const res = await page.evaluate(async (txtPath) => {
      // 1. Verify better-sqlite3 read/write via IPC
      const imported = await window.glossa.importBook(txtPath);
      const books = await window.glossa.listBooks();
      // 2. Verify safeStorage key storage via IPC
      const savedModel = await window.glossa.upsertModel({
        name: 'Smoke Model',
        baseUrl: 'https://api.openai.com/v1',
        modelId: 'gpt-4o-mini',
        apiKey: 'sk-packaged-smoke-secret',
        contextWindow: 32768,
        maxOutputTokens: 4096
      });
      const settings = await window.glossa.getSettings();
      // 3. Verify local packaged pdfjs worker is accessible via app-book://asset/
      const workerResp = await fetch('app-book://asset/pdfjs/pdf.worker.min.mjs');
      return {
        bookCount: books.length,
        bookId: imported.book.id,
        hasApiKey: savedModel.hasApiKey,
        safeStorageAvailable: settings.safeStorageAvailable,
        keyLeaked: JSON.stringify(settings).includes('sk-packaged-smoke-secret'),
        workerOk: workerResp.ok
      };
    }, sampleTxt);

    assert.equal(res.bookCount, 1);
    assert.equal(res.hasApiKey, true);
    assert.equal(res.safeStorageAvailable, true, 'Windows safeStorage should be available');
    assert.equal(res.keyLeaked, false);
    assert.equal(res.workerOk, true, 'Packaged pdfjs worker asset must be served via app-book://');

    // Verify encrypted secrets file exists on disk and does NOT contain plaintext secret
    const encFile = path.join(userDataDir, 'secrets.enc.json');
    assert.ok(fs.existsSync(encFile), 'Encrypted secrets file should exist on disk');
    const encContent = fs.readFileSync(encFile, 'utf-8');
    assert.equal(encContent.includes('sk-packaged-smoke-secret'), false, 'Plaintext key must never be written to disk');

    console.log('[Packaged Smoke] PASS: Packaged Glossa.exe, better-sqlite3 asarUnpack, safeStorage, and app-book:// assets all verified!');
  } finally {
    await electronApp.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[Packaged Smoke] FAILED:', err);
  process.exit(1);
});
