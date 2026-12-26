// Regressão do catálogo WWE: datas com espaços, ano de 2 dígitos e "último evento".
// Correr com: node tests/wwe-query.mjs  (Node 22.12+)
import assert from 'node:assert/strict';
import { parseRequestDate, dateVariants, withDate, pickLatestDate } from '../src/lib/wwequery.ts';

// "wwe 25 12 26" = 25/12/2026 (antes era rejeitado: exigia separadores . - /)
assert.deepEqual(parseRequestDate('wwe 25 12 26'), { iso: '2026-12-25', raw: '25 12 26' });
assert.equal(parseRequestDate('wwe 25.12.2026')?.iso, '2026-12-25');
assert.equal(parseRequestDate('wwe 2026-12-25')?.iso, '2026-12-25');
assert.equal(parseRequestDate('wwe 25/1/26')?.iso, '2026-01-25');
assert.equal(parseRequestDate('wwe'), null);
assert.equal(parseRequestDate('wwe 45'), null);
assert.equal(parseRequestDate('wwe 32 13 26'), null); // mês/dia inválidos

const v = dateVariants('wwe 25 12 26');
for (const f of ['wwe 25.12.2026', 'wwe 2026.12.25', 'wwe 25-12-2026', 'wwe 2026-12-25'])
  assert.ok(v.includes(f), `falta a variante ${f}`);
assert.ok(!v.includes('wwe 25 12 26'), 'a forma crua não devia ser pesquisada');
assert.deepEqual(dateVariants('wwe'), ['wwe']);

// "wwe" sozinho → usa o último evento, escrito como no RuTracker
assert.equal(withDate('wwe', '2026-12-18'), 'wwe 18.12.2026');
assert.equal(withDate(' wwe raw ', '2026-12-21'), 'wwe raw 21.12.2026');
assert.ok(dateVariants(withDate('wwe', '2026-12-18')).includes('wwe 18.12.2026'));

// Escolha do evento mais recente, sem datas futuras
assert.equal(pickLatestDate(['2026-12-18', null, '2026-12-21', '2026-12-30'], '2026-12-26'), '2026-12-21');
assert.equal(pickLatestDate([null, undefined], '2026-12-26'), null);
assert.equal(pickLatestDate([], '2026-12-26'), null);

console.log('OK: datas WWE, variantes e último evento');
