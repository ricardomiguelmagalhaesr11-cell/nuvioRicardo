"use client";
import Image from "next/image";
import { useState, useEffect, useRef } from "react";
import {
  Settings,
  LayoutDashboard,
  Activity,
  Play,
  Copy,
  Check,
  Layers,
  FlaskConical,
  Search,
  Film,
  Tv,
  ArrowRight,
  Cat,
  Pickaxe,
  ChevronRight,
  CircleHelp,
  X,
  ExternalLink,
  LoaderCircle,
  LockKeyhole,
  Trash2,
  Link2,
  History,
  SlidersHorizontal,
  ArrowLeft,
  Radio,
  Download,
} from "lucide-react";
const sources = [
  ["RuTracker", "rutracker.org"],
  ["EXT.to", "extto.com"],
  ["BTDig", "btdig.com"],
  ["Nyaa", "nyaa.si"],
];
type Result = { title: string; year: string; imdbId: string; type: string };
type Panel = { path: string; base: string; session: boolean; local: boolean };
type Log = { time: string; text: string };
function Planet() {
  return (
    <svg className="planet" viewBox="0 0 210 102" aria-hidden="true">
      <defs>
        <linearGradient id="p" x1="0" y1="0" x2="0.7" y2="1">
          <stop stopColor="#ad91f7" />
          <stop offset=".46" stopColor="#67519d" />
          <stop offset="1" stopColor="#251e42" />
        </linearGradient>
        <clipPath id="disc">
          <circle cx="104" cy="50" r="32" />
        </clipPath>
      </defs>
      <g transform="rotate(-23 104 50)">
        <ellipse
          cx="104"
          cy="50"
          rx="62"
          ry="12"
          stroke="#7259ab"
          strokeWidth="3"
          fill="none"
        />
        <circle cx="104" cy="50" r="32" fill="url(#p)" />
        <g clipPath="url(#disc)" fill="none" stroke="#342357" opacity=".28">
          <path
            d="M68 23Q105 34 146 25M66 37Q100 48 144 39M64 62Q102 81 146 64"
            strokeWidth="7"
          />
          <path d="M62 30Q101 42 143 32M64 44Q111 55 150 46" strokeWidth="2" />
        </g>
        <path
          d="M42 50a62 12 0 0 0 124 0"
          fill="none"
          stroke="#baa2ff"
          strokeWidth="4"
          strokeLinecap="round"
        />
      </g>
      <g fill="#ac8afd">
        {[
          [44, 39, 4],
          [67, 16, 2],
          [148, 12, 3],
          [170, 62, 5],
          [139, 84, 2],
          [25, 70, 2],
        ].map(([x, y, r]) => (
          <path
            key={x}
            transform={`translate(${x} ${y}) scale(${r / 5})`}
            d="M0 -7 Q1 -1 6 0Q1 1 0 7Q-1 1 -6 0Q-1 -1 0 -7"
          />
        ))}
        {[
          [73, 86],
          [182, 29],
          [23, 50],
          [55, 13],
          [141, 64],
          [36, 88],
          [156, 76],
          [118, 9],
          [42, 59],
          [188, 48],
          [91, 8],
        ].map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="1.2" />
        ))}
      </g>
    </svg>
  );
}
function Tailscale() {
  return (
    <span className="tailscale">
      {Array.from({ length: 9 }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}
  async function request(action: string, mask: number) {
    const r = await fetch("/api/panel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mask, action }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    return data as Panel;
  }

export default function Home() {
  const [mask, setMask] = useState(15),
    [ready, setReady] = useState(false),
    [panel, setPanel] = useState<Panel>(),
    [active, setActive] = useState(false),
    [busy, setBusy] = useState(""),
    [toast, setToast] = useState(""),
    [modal, setModal] = useState(""),
    [history, setHistory] = useState(false),
    [logs, setLogs] = useState<Log[]>([]),
    [query, setQuery] = useState(""),
    [series, setSeries] = useState(false),
    [results, setResults] = useState<Result[]>(),
    [detail, setDetail] = useState<Result>(),
    [streams, setStreams] = useState<{source: string; seeds: number; size: string; title: string}[]>([]),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [manual, setManual] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const count = sources.filter((_, i) => mask & (1 << i)).length;
  const url = panel ? (panel.base || window.location.origin) + panel.path : "";
  function notice(text: string) {
    setToast(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 3500);
  }
  function log(text: string) {
    setLogs((prev) =>
      [{ time: new Date().toLocaleString("pt-PT"), text }, ...prev].slice(
        0,
        50,
      ),
    );
  }
  useEffect(() => {
    const init = window.setTimeout(() => {
      try {
        const stored = Number(localStorage.mask);
        if (Number.isInteger(stored) && stored > 0 && stored <= 15) setMask(stored);
        const entries = JSON.parse(localStorage.nuvioLogs || "[]");
        if (Array.isArray(entries)) setLogs(entries.filter(e => typeof e?.time === "string" && typeof e?.text === "string").slice(0, 50));
      } catch {}
      setReady(true);
    }, 0);
    return () => window.clearTimeout(init);
  }, []);
  useEffect(() => {
    if (ready) {
      try { localStorage.nuvioLogs = JSON.stringify(logs); } catch {}
    }
  }, [logs, ready]);
  useEffect(() => {
    if (!ready) return;
    let live = true;
    try { localStorage.mask = String(mask); } catch {}
    request("status", mask)
      .then((p) => {
        if (live) setPanel(p);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [ready, mask]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") setModal("");
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  async function run(action: string) {
    setBusy(action);
    try {
      const p = await request(action, mask);
      setPanel(p);
      if (action === "start") {
        const r = await fetch(p.path, { cache: "no-store" });
        if (!r.ok || !(await r.json()).catalogs?.length)
          throw new Error("Não foi possível validar o manifesto.");
        setActive(true);
        log(`Addon iniciado com ${count} ${count === 1 ? "fonte" : "fontes"}`);
        setModal("install");
      } else if (action === "login") {
        notice("Conclui o login no Chrome e guarda a sessão.");
      } else {
        log("Sessão RuTracker guardada");
        notice("Sessão guardada");
      }
    } catch (e) {
      notice((e as Error).message);
      log((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      notice("URL copiado");
      log("URL do addon copiado");
    } catch {
      setManual(url);
      setModal("install");
    }
  }
  async function search(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim() || busy) return;
    setResults(undefined);
    setDetail(undefined);
    setMessage("");
    setBusy("search");
    try {
      const r = await fetch(
        `/api/search?type=${series ? "series" : "movie"}&q=${encodeURIComponent(query.trim())}`,
      );
      if (!r.ok) throw new Error();
      const data = await r.json();
      setResults(data.results);
      log(`Pesquisa: ${query} · ${data.results.length} resultados`);
      if (!data.results.length)
        setMessage("Sem resultados. Verifica o título ou tenta mais tarde.");
    } catch {
      setMessage("Pesquisa indisponível. Tenta de novo.");
    } finally {
      setBusy("");
    }
  }
  async function test(item: Result) {
    if (!panel || busy) return;
    setDetail(item);
    setMessage("");
    setBusy("test");
    setStreams([]);
    try {
      const r = await fetch(
        panel.path.replace(
          "manifest.json",
          `stream/${item.type}/${item.imdbId}${series ? ":1:1" : ""}.json`,
        ),
        { signal: AbortSignal.timeout(20000) },
      );
      if (!r.ok) throw new Error();
      const data = await r.json();
      const matches = data.streams.map((s: {name: string; size: string; seeds: number; title: string}) => ({
        source: s.name.split("\n")[0], seeds: s.seeds,
        title: s.title.split("\n")[0], size: s.size || "—",
      }));
      setStreams(matches);
      if (!matches.length)
        setMessage(
          "Sem streams em 1080p. Verifica a sessão e o acesso às fontes.",
        );
      log(`${item.title}: ${matches.length} streams`);
    } catch {
      setMessage("As fontes não responderam a tempo.");
    } finally {
      setBusy("");
    }
  }
  const settings = modal === "settings";
  return (
    <>
      <header>
        <div className="wrap bar">
          <button className="brand" onClick={() => setHistory(false)}>
            <Image src="/logo.svg" width={44} height={44} alt="" unoptimized />
            Nuvio
          </button>
          <nav>
            {[false, true].map((h) => (
              <button
                key={String(h)}
                className={history === h ? "selected" : ""}
                onClick={() => setHistory(h)}
              >
                {h ? <Activity /> : <LayoutDashboard />}
                {h ? "Atividade" : "Painel"}
              </button>
            ))}
          </nav>
          <div className="status">
            <i className={error ? "dot off" : "dot"} />
            {error ? "Sem acesso" : "Servidor online"}
          </div>
          <button
            className="gear"
            aria-label="Definições"
            onClick={() => setModal("settings")}
          >
            <Settings />
          </button>
        </div>
      </header>
      <main className="wrap">
        {history ? (
          <section className="card logs">
            <div className="title">
              <History />
              <h2>Atividade</h2>
              <button onClick={() => setLogs([])}>
                <Trash2 />
                Limpar
              </button>
            </div>
            {!logs.length ? (
              <p>Ainda não há atividade neste dispositivo.</p>
            ) : (
              logs.map((l, i) => (
                <div className="log" key={i}>
                  {l.text}
                  <small>{l.time}</small>
                </div>
              ))
            )}
          </section>
        ) : (
          <>
            <section className="hero">
              <div className={"badge " + (active ? "on" : "")}>
                <i className="dot" />
                {active
                  ? "Addon ativo"
                  : error
                    ? "Sem acesso"
                    : "Pronto para iniciar"}
              </div>
              <h1>Nuvio Connect</h1>
              <p>Só 1080p · Do maior para o menor número de seeds.</p>
              <div className="actions">
                <button
                  className="primary"
                  disabled={!panel || !!busy}
                  onClick={() => (active ? setModal("install") : run("start"))}
                >
                  {busy === "start" ? (
                    <LoaderCircle className="spin" />
                  ) : active ? (
                    <Link2 />
                  ) : (
                    <Play fill="currentColor" />
                  )}
                  {active ? "Ver instalação" : "Iniciar addon"}
                </button>
                <button className="secondary" disabled={!url} onClick={copy}>
                  <Copy />
                  Copiar URL
                </button>
              </div>
            </section>
            {error && <p>{error}</p>}
            <div className="grid">
              <section className="card sources">
                <div className="title">
                  <Layers />
                  <h2>Fontes</h2>
                  <span className="total">
                    {count} {count === 1 ? "ativa" : "ativas"}
                  </span>
                </div>
                {sources.map(([name, domain], i) => (
                  <div className="source" key={name}>
                    <span className={"icon s" + i}>
                      {i === 0 ? (
                        "R"
                      ) : i === 1 ? (
                        <b>EX</b>
                      ) : i === 2 ? (
                        <Pickaxe />
                      ) : (
                        <Cat />
                      )}
                    </span>
                    <div>
                      <strong>{name}</strong>
                      <small>{domain}</small>
                    </div>
                    {!i && (
                      <button
                        aria-label="Sessão RuTracker"
                        className="lock"
                        title="Sessão RuTracker"
                        onClick={() => setModal("settings")}
                      >
                        {panel?.session ? <Check /> : <LockKeyhole />}
                      </button>
                    )}
                    <button
                      className="switch"
                      role="switch"
                      aria-checked={!!(mask & (1 << i))}
                      aria-label={name}
                      disabled={!!busy}
                      onClick={() => {
                        const value = mask ^ (1 << i);
                        if (!value)
                          return notice("Mantém pelo menos uma fonte ativa.");
                        setPanel(undefined);
                        setActive(false);
                        setError("");
                        setMask(value);
                        setDetail(undefined);
                        log(
                          `${name} ${value & (1 << i) ? "ativada" : "desativada"}`,
                        );
                      }}
                    >
                      <i />
                    </button>
                  </div>
                ))}
              </section>
              <section className="card test">
                <div className="title">
                  <FlaskConical />
                  <h2>Testar pesquisa</h2>
                  <div className="types">
                    {[false, true].map((t) => (
                      <button
                        key={String(t)}
                        disabled={!!busy}
                        onClick={() => {
                          setSeries(t);
                          setResults(undefined);
                          setMessage("");
                          setDetail(undefined);
                        }}
                        className={series === t ? "chosen" : ""}
                      >
                        {t ? <Tv /> : <Film />}
                        {t ? "Séries" : "Filmes"}
                      </button>
                    ))}
                  </div>
                </div>
                <form onSubmit={search}>
                  <label>
                    <Search />
                    <input
                      required
                      maxLength={100}
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder={
                        series
                          ? "Pesquisar uma série..."
                          : "Pesquisar um filme..."
                      }
                      aria-label="Título"
                    />
                    {query && (
                      <button
                        type="button"
                        aria-label="Limpar pesquisa"
                        onClick={() => {
                          setQuery("");
                          setResults(undefined);
                          setDetail(undefined);
                          setMessage("");
                        }}
                        disabled={!!busy}
                      >
                        <X />
                      </button>
                    )}
                  </label>
                  <button
                    className="primary"
                    aria-label="Pesquisar"
                    disabled={!!busy}
                  >
                    <ArrowRight />
                  </button>
                </form>
                <div className="output" aria-live="polite">
                  {busy === "test" || busy === "search" ? (
                    <div className="empty">
                      <LoaderCircle className="spin" />
                      {busy === "test" ? "A testar fontes…" : "A pesquisar…"}
                    </div>
                  ) : detail ? (
                    <>
                      <button
                        className="back"
                        onClick={() => {
                          setDetail(undefined);
                          setMessage("");
                        }}
                      >
                        <ArrowLeft />
                        {detail.title} {series ? "• T1 E1" : ""}
                      </button>
                      {message ||
                        streams.map((s, i) => (
                          <div className="log stream" key={i}>
                            <div>{s.source} · 1080p · {s.size}<small>{s.title}</small></div>
                            <span>{s.seeds} {s.seeds === 1 ? "seed" : "seeds"}</span>
                          </div>
                        ))}
                    </>
                  ) : results?.length ? (
                    results.map((item) => (
                      <button
                        className="result"
                        key={item.imdbId}
                        onClick={() => test(item)}
                      >
                        <span>
                          {item.title} <small>{item.year}</small>
                        </span>
                        Testar
                        <ChevronRight />
                      </button>
                    ))
                  ) : (
                    <div className="empty">
                      <Planet />
                      {message || "Os resultados vão aparecer aqui"}
                    </div>
                  )}
                </div>
              </section>
            </div>
          </>
        )}
        <footer>
          <button onClick={() => setModal("settings")}>
            <Tailscale />
            Tailscale <span>·</span>{" "}
            {panel?.base ? new URL(panel.base).host : "Não ligado"}
          </button>
          <span>v2.1.1</span>
          {!panel?.local && (
            <a href="/nuvio-connect.zip" download>
              <Download />
              Transferir para Windows
            </a>
          )}
          <button onClick={() => setModal("help")}>
            <CircleHelp />
            Ajuda
          </button>
        </footer>
      </main>
      {modal && (
        <div
          className="overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setModal("");
          }}
        >
          <section role="dialog" aria-modal="true" className="card dialog">
            <div className="title">
              {settings ? (
                <SlidersHorizontal />
              ) : modal === "help" ? (
                <CircleHelp />
              ) : (
                <Radio />
              )}
              <h2>
                {settings
                  ? "Definições"
                  : modal === "help"
                    ? "Ajuda"
                    : "Instalar no Nuvio"}
              </h2>
              <button aria-label="Fechar" onClick={() => setModal("")}>
                <X />
              </button>
            </div>
            {settings ? (
              <>
                <h3>RuTracker.org</h3>
                <p>
                  {panel?.session
                    ? "Sessão local guardada."
                    : panel?.local
                      ? "Entra no Chrome que será aberto no teu PC e guarda a sessão após o login."
                      : "O login requer o painel local do Windows. Executa iniciar-site.bat no PC e abre as Definições."}
                </p>
                {panel?.local && (
                  <div className="actions">
                    <button
                      className="primary"
                      disabled={!!busy}
                      onClick={() => run("login")}
                    >
                      <ExternalLink />
                      Abrir login
                    </button>
                    <button
                      className="secondary"
                      disabled={!!busy}
                      onClick={() => run("save")}
                    >
                      Guardar sessão
                    </button>
                  </div>
                )}
                <h3>Tailscale Funnel</h3>
                <p>
                  {panel?.base ||
                    "Não ligado. O arranque no Windows tenta ativar o Funnel para a porta 3000. Confirma que o Tailscale tem sessão iniciada."}
                </p>
                <button className="link" onClick={() => setModal("help")}>
                  Como instalar <ChevronRight />
                </button>
              </>
            ) : modal === "help" ? (
              <>
                <h3>1. Inicia no Windows</h3>
                <p>
                  Na pasta do projeto, abre iniciar-site.bat. Autoriza o
                  Tailscale se solicitado. Mantém a janela aberta.
                </p>
                <h3>2. Seleciona as fontes</h3>
                <p>
                  Para usar o RuTracker, guarda a sessão nas Definições.
                  Pesquisa um título e seleciona Testar para consultar as
                  fontes. Nas séries, o teste usa o primeiro episódio.
                </p>
                <h3>3. Adiciona ao Nuvio</h3>
                <p>
                  Clica em Iniciar addon e cola o URL nos addons do Nuvio. Se
                  mudares as fontes, instala o novo URL.
                </p>
                {!panel?.local && (
                  <a className="link" href="/nuvio-connect.zip" download>
                    <Download />
                    Transferir para Windows
                  </a>
                )}
              </>
            ) : (
              <>
                <p>
                  Em Addons no Nuvio, adiciona este URL. Não o partilhes: dá
                  acesso às fontes selecionadas.
                </p>
                <input
                  readOnly
                  value={url}
                  onFocus={(e) => e.target.select()}
                />
                <p>
                  {manual
                    ? "Seleciona o endereço e copia-o manualmente."
                    : panel?.base
                      ? "Mantém o PC e o Tailscale ligados."
                      : panel?.local
                        ? "URL local. Ativa o Tailscale para usar noutros dispositivos."
                        : "Este URL usa o servidor atual, não o teu PC."}
                </p>
                {!!(mask & 1) && !panel?.session && (
                  <p>RuTracker: falta guardar a sessão local nas Definições.</p>
                )}
                <div className="actions">
                  <button className="primary" onClick={copy}>
                    <Copy />
                    Copiar URL
                  </button>
                  <button
                    className="secondary"
                    onClick={() => setModal("settings")}
                  >
                    <Settings />
                    Definições
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </>
  );
}
