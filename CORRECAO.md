# Correção — pesquisa de episódios (caso "Dexter: Resurrection" S02E09)

## Sintoma

No Nuvio, o pedido `S02E09` devolvia poucos resultados (ou nenhum) apesar de o
EXT.to ter três packs da 2.ª temporada com o episódio lá dentro:

| # | Título no ext.to | Ficheiros |
| - | ---------------- | --------- |
| 1 | `Dexter.Resurrection.S02.1080p.Ru.Ultradox` | 10 |
| 2 | `Dexter.Resurrection.S02E01-E09.HD1080p.WEBRip.Rus` | 9 |
| 3 | `Dexter.Resurrection.s02.HD1080p.WEBRip.Rus` | 10 |

Registo da consola que acompanhava o problema:

```
[btdig] S2E9 -> #0 Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv (excerpt parcial: 1/10 — não verificado)
[btdig] S2E9 -> #1 readme.mkv
[fileIdx] EXT.to 5396e89f S2E9 -> #8 Dexter.Resurrection.S02E09.1080p.Ru.Ultradox.mkv
```

## Causas encontradas

1. **O filtro de 1080p rejeitava `HD1080p`.** Em `src/lib/quality.ts` a regra
   exigia `(?:^|[^a-z0-9])` antes de `1080p`. Como em `HD1080p` o `1080` é
   precedido pela letra `D`, `is1080()` devolvia `false`. Os packs 2 e 3 do
   ext.to (e todos os lançamentos `HD1080p`/`FHD1080p`) eram descartados antes
   de chegar ao Nuvio — sobrava apenas o pack russo `…Ru.Ultradox`.
2. **O excerpt parcial do btdig virava `fileIdx`.** `1/10 ficheiros` não é a
   lista do torrent: o índice da amostra não corresponde ao ficheiro real
   (`#0` na amostra, `#8` no torrent). O stream ficava marcado como não
   verificado mas ia com o índice errado.
3. **`readme.mkv` era escolhido como episódio.** A regra do "vídeo único"
   aceitava qualquer ficheiro com extensão de vídeo; um excerpt
   `[… .nfo, readme.mkv]` resolvia para `#1 readme.mkv`.
4. **Magnet duplicado.** O mesmo infoHash aparecia duas vezes (BTDig + EXT.to),
   uma delas sem ficheiro confirmado.
5. **Listas de ficheiros perdidas entre arranques.** O cache era só em memória.

## O que mudou

| Ficheiro | Alteração |
| -------- | --------- |
| `src/lib/quality.ts` | O limite à esquerda da resolução passou a excluir apenas dígitos: `HD1080p`, `FHD1080p` e `1080p` são aceites; o filtro `other` ficou simétrico (`HD720p` deixa de poder passar como 1080p). |
| `src/lib/torrentfiles.ts` | Novo `isNotEpisodeFile()` (readme/leia-me/nfo/sample/trailer/…); `selectEpisode()` recebe `totalFiles` e devolve `null` quando a listagem é uma amostra parcial. |
| `src/app/api/stremio/[config]/stream/[type]/[id]/route.ts` | O `fileIdx` do btdig só é enviado quando o excerpt cobre o torrent todo; caso contrário fica para a revalidação por infoHash. Itens do BTDig cujo infoHash já veio do EXT.to/RuTracker são descartados. |
| `src/lib/fileindex-store.ts`, `src/db/schema.ts` | Cache persistente das listagens completas em PostgreSQL (`file_index_cache`), usada por `extto.ts` e `rutracker.ts`. Só listagens completas são guardadas; sem `DATABASE_URL` o addon continua a funcionar. |
| `src/lib/diagnosis.ts`, `src/app/api/diagnose`, `src/app/diagnostico` | Diagnóstico offline: avalia os candidatos com as mesmas regras do stream route (rank, 1080p, `fileIdx`) e compara com o comportamento anterior. Cada execução fica em `diagnosis_runs` / `diagnosis_candidates`. |
| `tests/fix-episodios.mjs` | Regressão do caso reportado (`node tests/fix-episodios.mjs`). |

## Como confirmar

1. `node tests/quality.mjs && node tests/fix-episodios.mjs`
2. Abre `/diagnostico` no painel: o caso Dexter S02E09 já vem preenchido e a
   tabela mostra, por candidato, o rank, o filtro de 1080p (agora/antes), o
   `fileIdx` (agora/antes) e o veredicto. Os dois packs `HD1080p` passam a
   aparecer como **aceites** com o ficheiro `#8` (S02E09).
3. Em `POST /api/fileindex`, uma amostra parcial é recusada:
   `{"stored": false, "reason": "amostra parcial ignorada"}`.

## Migração da base de dados

```
npx drizzle-kit push
```

Cria `file_index_cache`, `diagnosis_runs` e `diagnosis_candidates`. Em Windows
sem PostgreSQL nada disto é obrigatório: o addon funciona e apenas não guarda
o histórico do diagnóstico nem a cache de listagens.
