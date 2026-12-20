import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Only descend into source folders. Next can leave broken dependency links in .next.
function fingerprint(root) {
  const hash = createHash('sha256');
  function add(file) {
    const data = fs.readFileSync(path.join(root, file));
    hash.update(JSON.stringify([file, data.length])).update(data);
  }
  function visit(dir) {
    for (const entry of fs.readdirSync(path.join(root, dir), {withFileTypes:true}).sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (entry.isSymbolicLink() || ['.next','node_modules','.git'].includes(entry.name)) continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) add(file);
    }
  }
  visit('src');
  if (fs.existsSync(path.join(root, 'public'))) visit('public');
  for (const file of ['package.json','package-lock.json','next.config.ts','tsconfig.json','postcss.config.mjs','.env','.env.local','.env.production','.env.production.local']) {
    if (fs.existsSync(path.join(root, file))) add(file);
  }
  return hash.digest('hex');
}
function check(root, save = false) {
  const dist = path.join(root, '.next');
  const marker = path.join(dist, '.nuvio-build');
  for (const file of ['BUILD_ID','routes-manifest.json','prerender-manifest.json','server/app-paths-manifest.json']) {
    const full = path.join(dist, file);
    if (!fs.existsSync(full) || !fs.statSync(full).size) return false;
  }
  const id = fs.readFileSync(path.join(dist, 'BUILD_ID'), 'utf8').trim();
  if (!id) return false;
  const signature = `${id}:${fingerprint(root)}`;
  if (save) fs.writeFileSync(marker, signature);
  return fs.existsSync(marker) && fs.readFileSync(marker,'utf8') === signature;
}
export { check };
if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  try {
    if (!check(path.resolve(import.meta.dirname,'..'), process.argv[2] === '--save')) process.exitCode = 1;
  } catch (error) {
    console.error('Erro ao verificar a compilacao:', error.message);
    process.exitCode = 2;
  }
}
