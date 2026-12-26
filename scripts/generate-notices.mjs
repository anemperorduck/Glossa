import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'));

const FORBIDDEN_LICENSE_RE = /\b(A?GPL|LGPL|SSPL|BUSL)\b/i;

function collectDependencyTree(rootDeps) {
  const visited = new Map();
  const queue = Object.keys(rootDeps);

  while (queue.length > 0) {
    const name = queue.shift();
    if (!name || visited.has(name)) continue;

    const depPkgPath = path.join(root, 'node_modules', name, 'package.json');
    if (!fs.existsSync(depPkgPath)) continue;

    const depPkg = JSON.parse(fs.readFileSync(depPkgPath, 'utf-8'));
    const license =
      typeof depPkg.license === 'string'
        ? depPkg.license
        : depPkg.license?.type || 'UNKNOWN';

    const repo =
      typeof depPkg.repository === 'string'
        ? depPkg.repository
        : depPkg.repository?.url || depPkg.homepage || '';

    const depDir = path.dirname(depPkgPath);
    const licenseFile = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'license']
      .map((f) => path.join(depDir, f))
      .find((f) => fs.existsSync(f));

    visited.set(name, {
      name,
      version: depPkg.version || 'unknown',
      license,
      repository: repo.replace(/^git\+/, '').replace(/\.git$/, ''),
      hasLicenseFile: Boolean(licenseFile),
      licenseText: licenseFile ? fs.readFileSync(licenseFile, 'utf-8').trim() : ''
    });

    if (depPkg.dependencies) {
      for (const child of Object.keys(depPkg.dependencies)) {
        if (!visited.has(child)) queue.push(child);
      }
    }
  }

  return Array.from(visited.values()).sort((a, b) => a.name.localeCompare(b.name));
}

const deps = collectDependencyTree(pkg.dependencies || {});

// Audit runtime dependencies against copyleft GPL/AGPL policy (spec §2)
const violations = deps.filter((d) => FORBIDDEN_LICENSE_RE.test(d.license));
if (violations.length > 0) {
  console.error('[licenses] Copyleft license violation detected:', violations);
  process.exit(1);
}

const lines = [
  '# Third-Party Notices',
  '',
  'Glossa is licensed under the MIT License. Below are the third-party runtime dependencies bundled with Glossa and their respective licenses.',
  '',
  '| Package | Version | License | Repository |',
  '| --- | --- | --- | --- |',
  ...deps.map(
    (d) => `| \`${d.name}\` | ${d.version} | ${d.license} | ${d.repository || '-'} |`
  ),
  '',
  '---',
  '',
  '## License Texts',
  ''
];

for (const d of deps) {
  lines.push(`### ${d.name} (${d.version}) — ${d.license}`);
  lines.push('');
  if (d.licenseText) {
    lines.push('```text');
    lines.push(d.licenseText.slice(0, 4000));
    lines.push('```');
  } else {
    lines.push(`License: ${d.license}`);
  }
  lines.push('');
}

const outPath = path.join(root, 'THIRD-PARTY-NOTICES.md');
fs.writeFileSync(outPath, lines.join('\n'), 'utf-8');
console.log(`[licenses] Audited ${deps.length} runtime dependencies (0 GPL/AGPL) and wrote THIRD-PARTY-NOTICES.md`);
