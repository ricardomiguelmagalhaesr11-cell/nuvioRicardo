// Regressão do caso reportado: "Harry Potter" (série nova, 2026, HBO).
//
// Sintoma: as pesquisas saíam como "Harry Potter сезон 0" / "S00E01" (não
// existe) e os lançamentos reais — com o subtítulo da temporada pelo meio
// ("Harry.Potter.and.the.Philosophers.Stone.S01E01…") — ficavam com
// rank=Infinity / nunca casavam os Especiais.
//
// Correr com: node tests/episodios-por-nome.mjs  (Node 22.12+)
import assert from 'node:assert/strict';
import {
  episodeNameTokens,
  isTrivialEpisodeName,
  rankByEpisodeName,
} from '../src/lib/episode.ts';
import { parseTorrentFileEntries, selectEpisode } from '../src/lib/torrentfiles.ts';

// ─── 1) tokens do nome do episódio ──────────────────────────────────────────
// "boy" e "who" têm 3 letras: só contam os tokens distintivos (≥ 4 letras).
assert.deepEqual(episodeNameTokens('The Boy Who Lived'), ['lived']);
assert.deepEqual(episodeNameTokens('The Sorting Hat'), ['sorting']);
assert.deepEqual(
  episodeNameTokens('Finding Harry: The Craft Behind the Magic'),
  ['finding', 'harry', 'craft', 'behind', 'magic'],
);
// Nomes que não identificam nada nunca servem para casar torrents.
for (const n of ['TBA', 'TBD', 'Episode 3', 'Ep 2', 'Part 1', '', null, undefined])
  assert.ok(isTrivialEpisodeName(n), `devia ser trivial: ${n}`);
assert.equal(episodeNameTokens('TBA').length, 0);

// ─── 2) S01E01: o lançamento real do Harry Potter é aceite ──────────────────
const HP_EP1 = [
  'www.UIndex.org    -    Harry.Potter.and.the.Philosophers.Stone.S01E01.1080p.HEVC.x265-MeGusta',
  'Harry.Potter.and.the.Philosophers.Stone.S01E01.Il.bambino.che.e.sopravvissuto.ITA.ENG.1080p.AMZN.WEB',
  'Harry.Potter.S01E01.The.Boy.Who.Lived.1080p.WEBRip.10Bit.DDP5.1.x265-NeoNoir.mkv',
  'Harry Potter S01E01 WEB-DL 1080p x264 DUAL 5.1.mkv',
];
for (const t of HP_EP1)
  assert.equal(rankByEpisodeName(t, 'The Boy Who Lived', 1, 1), 0, t);

// ─── 3) …e o episódio ERRADO continua rejeitado, mesmo com o nome certo ─────
// (é esta a guarda que impede "S01E02 … The Sorting Hat" de aparecer no E01)
assert.equal(
  rankByEpisodeName(
    'Harry.Potter.S01E02.The.Sorting.Hat.1080p.WEB-DL',
    'The Boy Who Lived',
    1,
    1,
  ),
  Infinity,
);
for (const t of [
  'Harry Potter S01E02 2160p AMZN WEB-DL DDP5 1 Atmos DV HDR H 265-FLUX',
  'Harry.Potter.and.the.Philosophers.Stone.S01E02.1080p.HEVC.x265-MeGusta',
])
  assert.equal(rankByEpisodeName(t, 'The Boy Who Lived', 1, 1), Infinity, t);

// ─── 4) ESPECIAIS (temporada 0): só o nome do episódio identifica ───────────
// "S00E01" não existe em nenhum release: sem esta regra os Especiais ficavam
// sempre "INDISPONÍVEL".
assert.equal(
  rankByEpisodeName(
    'Harry.Potter.Finding.Harry.The.Craft.Behind.the.Magic.1080p.WEB-DL',
    'Finding Harry: The Craft Behind the Magic',
    0,
    1,
  ),
  0.25,
);
assert.equal(
  rankByEpisodeName(
    'Harry.Potter.Making.Magic.Episode.1.1080p.WEB-DL',
    'Making Magic: Episode 1',
    0,
    2,
  ),
  0.25,
);
// Um episódio da 1.ª temporada NUNCA serve para um Especial.
assert.equal(
  rankByEpisodeName(
    'Harry.Potter.and.the.Philosophers.Stone.S01E01.1080p',
    'Finding Harry: The Craft Behind the Magic',
    0,
    1,
  ),
  Infinity,
);

// ─── 5) Series sem marcação SxxEyy: o nome do episódio resolve ──────────────
assert.equal(
  rankByEpisodeName(
    'Harry Potter The Boy Who Lived 1080p WEB-DL x264',
    'The Boy Who Lived',
    1,
    1,
  ),
  1.5,
);
assert.equal(
  rankByEpisodeName('Harry Potter S01E05 1080p', 'The Boy Who Lived', 1, 1),
  Infinity,
);
// Nome trivial ("TBA") → NÃO decide (Infinity): quem decide é o rankTitle.
assert.equal(rankByEpisodeName('Harry Potter S01E01 1080p', 'TBA', 1, 1), Infinity);

// ─── 6) Torrent de ficheiro único: fileIdx 0 + nome (dá o "✅ ficheiro") ────
const single = Buffer.from(
  'd8:announce29:http://tracker.opentrackr.org4:infod6:lengthi1234e4:name22:Movie.S01E01.1080p.mkv12:piece lengthi16384e6:pieces20:01234567890123456789ee',
  'latin1',
);
const entries = parseTorrentFileEntries(single);
assert.deepEqual(entries, [{ name: 'Movie.S01E01.1080p.mkv', size: 1234 }]);
const hit = selectEpisode(entries, 1, 1);
assert.equal(hit?.fileIdx, 0);
assert.equal(hit?.name, 'Movie.S01E01.1080p.mkv');

console.log('OK: identificação de episódio pelo nome (Harry Potter / Especiais)');
