// Regressão do caso reportado: "Dexter: Resurrection" S02E09.
// Correr com: node tests/fix-episodios.mjs  (Node 22.12+)
import assert from 'node:assert/strict';
import { is1080 } from '../src/lib/quality.ts';
import { selectEpisode, isNotEpisodeFile } from '../src/lib/torrentfiles.ts';
// Nota: o rank por temporada/episódio (rankTitle, em imdb.ts) é validado na
// página /diagnostico e em /api/diagnose, porque imdb.ts usa imports sem
// extensão que o Node não resolve diretamente.

// 1) O filtro de 1080p tem de aceitar "HD1080p" / "FHD1080p" — eram estes os
//    dois packs do ext.to que desapareciam da lista final.
for (const t of [
  'Dexter.Resurrection.S02.1080p.Ru.Ultradox',
  'Dexter.Resurrection.S02E01-E09.HD1080p.WEBRip.Rus',
  'Dexter.Resurrection.s02.HD1080p.WEBRip.Rus',
  'Show.FHD1080p.WEB-DL',
  'Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv',
]) assert.ok(is1080(t), `devia ser 1080p: ${t}`);

// ...e continuar a rejeitar o que não é 1080p (incluindo "HD720p", que antes
// passava como 1080p se o título tivesse outro rótulo).
for (const t of [
  'Show.720p.HDTV.x264',
  'Show.HD720p.WEB',
  'Show.2160p.UHD',
  'Show.1080i.HDTV',
  'Show.WEBRip.x264-GRP',
  'Show.4K.HDR',
]) assert.ok(!is1080(t), `não devia ser 1080p: ${t}`);

// 3) "readme.mkv" nunca é o episódio (registo: "[btdig] S2E9 -> #1 readme.mkv").
assert.ok(isNotEpisodeFile('readme.mkv'));
assert.ok(isNotEpisodeFile('READ_ME.mp4'));
assert.ok(!isNotEpisodeFile('Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv'));
assert.equal(
  selectEpisode(
    [
      { name: 'Dexter.Resurrection.S02.1080p.Ru.Ultradox.nfo', size: 0 },
      { name: 'readme.mkv', size: 0 },
    ],
    2,
    9,
  ),
  null,
);

// 4) Excerpt parcial do btdig (1 de 10 ficheiros) não pode devolver índice.
assert.equal(
  selectEpisode(
    [{ name: 'Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv', size: 0 }],
    2,
    9,
    10,
  ),
  null,
);

// 5) Listagem completa: o pack de 10 ficheiros resolve para o #8 (S02E09).
const pack = Array.from({ length: 10 }, (_, i) => ({
  name: `Dexter.Resurrection.S02E${String(i + 1).padStart(2, '0')}.1080p.Ru.Ultradox.mkv`,
  size: 0,
}));
const hit = selectEpisode(pack, 2, 9, 10);
assert.equal(hit?.fileIdx, 8);
assert.equal(hit?.name, 'Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv');

// 6) Pack do ext.to com readme pelo meio: continua a escolher o episódio certo.
const withReadme = [...pack, { name: 'readme.mkv', size: 0 }];
assert.equal(selectEpisode(withReadme, 2, 9)?.fileIdx, 8);

console.log('OK: 1080p HD1080p, packs do ext.to, excerpt parcial e readme.mkv');
