import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pdfjsRoot = path.join(root, 'node_modules', 'pdfjs-dist');
const outDir = path.join(root, 'src', 'renderer', 'public', 'pdfjs');

function copyDir(src, dest) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing source directory: ${src}`);
  }
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.mkdirSync(outDir, { recursive: true });

const workerCandidates = [
  path.join(pdfjsRoot, 'legacy', 'build', 'pdf.worker.min.mjs'),
  path.join(pdfjsRoot, 'legacy', 'build', 'pdf.worker.mjs'),
  path.join(pdfjsRoot, 'build', 'pdf.worker.min.mjs'),
  path.join(pdfjsRoot, 'build', 'pdf.worker.mjs')
];
const workerSrc = workerCandidates.find((p) => fs.existsSync(p));
if (!workerSrc) {
  throw new Error('Could not find pdfjs-dist worker file in node_modules/pdfjs-dist/build');
}
fs.copyFileSync(workerSrc, path.join(outDir, 'pdf.worker.min.mjs'));

copyDir(path.join(pdfjsRoot, 'cmaps'), path.join(outDir, 'cmaps'));
copyDir(path.join(pdfjsRoot, 'standard_fonts'), path.join(outDir, 'standard_fonts'));

console.log('[prepare:assets] Copied pdfjs worker, cmaps, and standard_fonts to src/renderer/public/pdfjs');
