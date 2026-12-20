import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {check} from '../scripts/build-check.mjs';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'Nuvio Connect '));
const file = name => path.join(root, name);
try {
  assert.equal(check(root), false);
  for (const folder of ['src/app','public','.next/server','.next/node_modules']) fs.mkdirSync(file(folder), {recursive:true});
  for (const item of ['.next/BUILD_ID','.next/routes-manifest.json','.next/prerender-manifest.json','.next/server/app-paths-manifest.json','src/app/page.tsx','next.config.ts','public/logo.svg']) fs.writeFileSync(file(item),'initial');
  for (const dep of ['pg-587764f78a6c7a9c','playwright-core-f386a448524c7e9d']) fs.symlinkSync(file('absent'),file('.next/node_modules/'+dep),'junction');
  assert.equal(check(root), false);
  assert.equal(check(root,true), true);
  assert.equal(check(root), true);
  for (const item of ['src/app/page.tsx','next.config.ts','public/logo.svg']) {
    fs.writeFileSync(file(item),'updated');
    assert.equal(check(root),false);
    assert.equal(check(root,true),true);
  }
  fs.unlinkSync(file('src/app/page.tsx'));
  assert.equal(check(root), false);
  assert.equal(check(root,true),true);
  fs.unlinkSync(file('.next/routes-manifest.json'));
  assert.equal(check(root), false);
  console.log('OK: primeira compilação, ligações quebradas, cache, alterações e remoções');
} finally {
  fs.rmSync(root,{recursive:true,force:true});
}
