import {is1080, bySeeds} from '../src/lib/quality.ts';
import assert from 'node:assert/strict';
for (const t of ['Film.1080p.WEB-DL','[1080P]','Full HD','FHD','1920×1080','1920x1080p','Film_1080p_x265']) assert.ok(is1080(t), t);
for (const t of ['Film 1080i','720p','UHD','HD','4K','Film','1080p / 2160p','FHD 720p','1080p 4K','1080','2160p']) assert.ok(!is1080(t), t);
assert.ok(!is1080('Season 1080p','E02.720p.mkv'));
assert.ok(is1080('Season 1080p','E02.mkv'));
const list = [9,0,100,34,9].map(seeds => ({seeds}));
assert.deepEqual(list.sort(bySeeds).map(t=>t.seeds), [100,34,9,9,0]);
console.log('OK: 1080p, episódios, seeds');
