"use client";

import Papa from "papaparse";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useArsenalAccount } from "../../context/ArsenalAccountContext";
import { DK_RULES, joinDfsContext, lineupCsv, normalizeName, parseDraftKingsTemplate, salaryFor, validateDfsLineup } from "../../lib/draftKingsDfs";

const Panel = ({ children, className = "" }) => <section className={`rounded-3xl border border-white/10 bg-slate-950/80 ${className}`}>{children}</section>;
const percent = (value) => `${(Number(value || 0) * 100).toFixed(value < .01 ? 2 : 1)}%`;
const points = (value) => Number(value || 0).toFixed(1);
const money = (value) => `$${Number(value || 0).toLocaleString()}`;
const statusTone = (status) => status === "questionable" ? "bg-amber-300/12 text-amber-100" : status ? "bg-rose-300/12 text-rose-100" : "bg-emerald-300/10 text-emerald-100";

function PlayerImage({ player, onInspect }) {
  const src = player.position === "DST" ? `https://sleepercdn.com/images/team_logos/nfl/${String(player.team).toLowerCase()}.png` : `https://sleepercdn.com/content/nfl/players/${player.playerId}.jpg`;
  const image = <img src={src} alt="" className="h-10 w-10 shrink-0 rounded-xl bg-white/[.05] object-contain" onError={(event) => { event.currentTarget.style.visibility = "hidden"; }} />;
  return onInspect ? <button type="button" aria-label={`Open ${player.name} season stats`} onClick={(event) => { event.stopPropagation(); onInspect(player); }} className="shrink-0 rounded-xl ring-cyan-200/50 transition hover:ring-2 focus-visible:ring-2">{image}</button> : image;
}

function actualDraftKingsPoints(stats = {}, position = "") {
  const value = (key) => Number(stats?.[key] || 0);
  if (position === "DST") { const allowed = value("pts_allow"); const allowedPoints = allowed <= 0 ? 10 : allowed <= 6 ? 7 : allowed <= 13 ? 4 : allowed <= 20 ? 1 : allowed <= 27 ? 0 : allowed <= 34 ? -1 : -4; return value("sack") + value("int") * 2 + value("fum_rec") * 2 + value("def_td") * 6 + value("safe") * 2 + value("blk_kick") * 2 + allowedPoints; }
  const passYards = value("pass_yd"), rushYards = value("rush_yd"), recYards = value("rec_yd");
  return passYards * .04 + value("pass_td") * 4 - value("pass_int") + rushYards * .1 + value("rush_td") * 6 + value("rec") + recYards * .1 + value("rec_td") * 6 - value("fum_lost") + (passYards >= 300 ? 3 : 0) + (rushYards >= 100 ? 3 : 0) + (recYards >= 100 ? 3 : 0);
}

function gameSummary(stats, position) {
  if (position === "QB") return `${Number(stats.pass_yd || 0)} pass yd · ${Number(stats.pass_td || 0)} pass TD · ${Number(stats.rush_yd || 0)} rush yd`;
  if (["RB", "WR", "TE"].includes(position)) return `${Number(stats.rush_yd || 0)} rush yd · ${Number(stats.rec || 0)} rec · ${Number(stats.rec_yd || 0)} rec yd · ${Number(stats.rush_td || 0) + Number(stats.rec_td || 0)} TD`;
  if (position === "DST") return `${Number(stats.sack || 0)} sacks · ${Number(stats.int || 0)} INT · ${Number(stats.fum_rec || 0)} FR · ${Number(stats.pts_allow || 0)} PA`;
  return `${Number(stats.fgm || 0)} FG · ${Number(stats.xpm || 0)} XP`;
}

function PlayerSeasonModal({ player, history, loading, players, onSelect, onClose }) {
  if (!player) return null;
  const index = Math.max(0, players.findIndex((row) => String(row.playerId || row.team) === String(player.playerId || player.team)));
  const record = (history?.players || []).find((row) => String(row.player_id) === String(player.playerId) || (player.position === "DST" && row.team === player.team && ["DEF", "DST"].includes(String(row.position))));
  const games = Object.entries(record?.weekly_stats || {}).map(([week, stats]) => ({ week: Number(week), stats, fantasy: actualDraftKingsPoints(stats, player.position) })).filter((row) => Number(row.stats?.gp || 0) > 0 || Number(row.stats?.off_snp || row.stats?.def_snp || 0) > 0).sort((a, b) => b.week - a.week);
  const choose = (offset) => onSelect(players[(index + offset + players.length) % players.length]);
  return <div className="fixed inset-0 z-[180] flex items-end justify-center bg-slate-950/85 p-3 backdrop-blur-xl sm:items-center" role="dialog" aria-modal="true" aria-label={`${player.name} current-season game log`} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="max-h-[90vh] w-full max-w-3xl overflow-hidden rounded-[30px] border border-cyan-200/20 bg-[#07111f] shadow-2xl"><header className="flex items-center gap-3 border-b border-white/10 p-5"><PlayerImage player={player}/><div className="min-w-0 flex-1"><h2 className="truncate text-xl font-black">{player.name}</h2><p className="text-xs text-white/40">{player.team} · {player.position} · {history?.season || "Current"} season</p></div><button onClick={onClose} className="rounded-xl border border-white/10 px-3 py-2 text-xs font-black">Close</button></header><div className="flex items-center justify-between border-b border-white/[.07] px-5 py-3"><button type="button" onClick={() => choose(-1)} className="rounded-xl bg-white/[.05] px-3 py-2 text-xs font-black">Previous player</button><span className="text-[10px] text-white/30">{index + 1} of {players.length}</span><button type="button" onClick={() => choose(1)} className="rounded-xl bg-white/[.05] px-3 py-2 text-xs font-black">Next player</button></div><div className="max-h-[62vh] overflow-y-auto p-4">{loading ? <p className="py-12 text-center text-sm text-white/40">Loading season games…</p> : games.length ? <div className="space-y-2">{games.map((game) => <div key={game.week} className="grid grid-cols-[70px_1fr_auto] items-center gap-3 rounded-2xl border border-white/[.07] bg-white/[.025] p-3"><b className="text-cyan-100">Week {game.week}</b><span className="text-xs text-white/55">{gameSummary(game.stats, player.position)}</span><span className="text-right"><b className="block text-amber-100">{game.fantasy.toFixed(1)}</b><small className="text-[9px] uppercase text-white/30">DK points</small></span></div>)}</div> : <p className="py-12 text-center text-sm text-white/40">No completed current-season games were found for this player.</p>}</div></section></div>;
}

function LineupMetrics({ lineup }) {
  return <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
    {[["First", percent(lineup.winProbability)], ["Top 3", percent(lineup.topThreeProbability)], ["Projected", points(lineup.projection)], ["Floor", points(lineup.p10)], ["Ceiling", points(lineup.p90)], ["Salary left", money(lineup.remaining)]].map(([label, value]) => <div key={label} className="rounded-xl bg-black/20 p-2.5 text-center"><b className="block text-sm text-cyan-50">{value}</b><small className="text-[9px] uppercase text-white/32">{label}</small></div>)}
  </div>;
}

function SwapDrawer({ state, onClose, onChoose }) {
  if (!state) return null;
  return <div className="fixed inset-0 z-[150] flex items-end justify-center bg-slate-950/80 p-3 backdrop-blur-xl sm:items-center" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="max-h-[88vh] w-full max-w-3xl overflow-hidden rounded-[30px] border border-cyan-200/20 bg-[#07111f] shadow-2xl">
      <header className="flex items-start justify-between gap-4 border-b border-white/10 p-5"><div><div className="text-[10px] font-black uppercase tracking-[.2em] text-cyan-100/55">One-player swap</div><h2 className="mt-1 text-xl font-black">Replace {state.player.name}</h2><p className="mt-1 text-xs text-white/40">Every option keeps the other five or eight players unchanged and shows the resulting lineup.</p></div><button onClick={onClose} className="rounded-xl border border-white/10 px-3 py-2 text-xs font-black">Close</button></header>
      <div className="max-h-[70vh] overflow-y-auto p-4">{state.loading ? <p className="p-8 text-center text-white/45">Recalculating legal replacements…</p> : <div className="space-y-2">{state.options.map((option) => <button type="button" key={option.player.dkId} onClick={() => onChoose(option)} className="grid w-full gap-3 rounded-2xl border border-white/[.07] bg-white/[.025] p-3 text-left transition hover:border-cyan-200/25 hover:bg-cyan-300/[.04] sm:grid-cols-[1fr_auto] sm:items-center"><div className="flex min-w-0 items-center gap-3"><PlayerImage player={option.player} /><div className="min-w-0"><b className="block truncate">{option.player.name}</b><span className="text-[10px] text-white/38">{option.player.team} · {option.player.position} · {money(salaryFor(option.player, state.slot))}</span></div></div><div className="grid grid-cols-4 gap-3 text-right text-[10px]"><span><b className={option.projectionDelta >= 0 ? "text-emerald-200" : "text-rose-200"}>{option.projectionDelta >= 0 ? "+" : ""}{points(option.projectionDelta)}</b><small className="block text-white/28">Points</small></span><span><b>{points(option.p90)}</b><small className="block text-white/28">Ceiling</small></span><span><b>{percent(option.winProbability)}</b><small className="block text-white/28">First</small></span><span><b>{money(option.remaining)}</b><small className="block text-white/28">Left</small></span></div></button>)}</div>}
        {!state.loading && !state.options.length ? <div className="rounded-2xl border border-amber-300/20 bg-amber-300/[.06] p-5 text-sm text-amber-100/70">No legal one-for-one replacement fits this slot and salary. Unlock another player and re-optimize for coordinated changes.</div> : null}
      </div>
    </section>
  </div>;
}

function LineupCard({ lineup, index, active, onSelect, onSwap, onInspect, onUndo, canUndo, format }) {
  const captain = lineup.rows.find((row) => row.slot === "CPT")?.player;
  const label = index === 0 ? "Main recommendation" : captain ? `Alternative ${index} · ${captain.name} Captain` : `Alternative ${index}`;
  return <Panel className={`overflow-hidden transition ${active ? "border-cyan-200/35 shadow-[0_0_35px_-20px_rgba(34,211,238,.85)]" : ""}`}>
    <button type="button" onClick={onSelect} className="w-full border-b border-white/[.07] bg-[radial-gradient(circle_at_92%_0%,rgba(34,211,238,.12),transparent_42%)] p-4 text-left"><div className="flex items-start justify-between gap-4"><div><div className="text-[9px] font-black uppercase tracking-[.18em] text-cyan-100/50">{label}</div><h3 className="mt-1 text-lg font-black">{percent(lineup.winProbability)} modeled first-place chance</h3><p className="mt-1 text-[10px] text-white/35">{lineup.custom ? "Custom lineup" : `${lineup.iterations?.toLocaleString() || "—"} simulations`} · evidence {Math.round(lineup.evidence || 0)}%</p></div><span className={`rounded-full px-2.5 py-1 text-[9px] font-black uppercase ${lineup.duplicationRisk > .45 ? "bg-amber-300/10 text-amber-100" : "bg-violet-300/10 text-violet-100"}`}>{Math.round(lineup.duplicationRisk * 100)}% duplicate risk</span></div></button>
    <div className="space-y-3 p-4"><LineupMetrics lineup={lineup} />{captain?.dkForm?.games >= 3 ? <p className="rounded-xl bg-white/[.035] px-3 py-2 text-[10px] text-white/40">Captain form: {points(captain.dkForm.recent3Average)} DK points over the last 3 · {points(captain.dkForm.seasonAverage)} season average · {points(captain.dkForm.empiricalP90)} observed ceiling</p> : null}<div className="space-y-1.5">{lineup.rows.map((row) => <div key={`${row.slot}:${row.player.dkId}`} onClick={() => onSwap(row)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSwap(row); } }} role="button" tabIndex={0} className="flex w-full items-center gap-3 rounded-xl border border-white/[.06] bg-white/[.025] p-2.5 text-left transition hover:border-cyan-200/25"><span className="w-9 shrink-0 text-[10px] font-black text-cyan-100/55">{row.slot}</span><PlayerImage player={row.player} onInspect={onInspect} /><span className="min-w-0 flex-1"><b className="block truncate text-sm">{row.player.name}</b><small className="block truncate text-[10px] text-white/35">{row.player.team} vs {row.player.opponent} · {row.player.position}{row.player.status ? ` · ${row.player.status.toUpperCase()}` : ""}</small></span><span className="text-right"><b className="block text-sm">{points(Number(row.player.projection) * (row.slot === "CPT" ? 1.5 : 1))}</b><small className="text-[9px] text-white/30">{money(salaryFor(row.player, row.slot))}</small></span><span className="hidden rounded-lg bg-cyan-300/[.07] px-2 py-1 text-[9px] font-black text-cyan-100/60 sm:block">Swap</span></div>)}</div>
      <div className="flex justify-between border-t border-white/[.06] pt-3 text-[10px] text-white/38"><span>{lineup.games} game{lineup.games === 1 ? "" : "s"} · {lineup.teams} teams</span><span>{format === "showdown" ? "Both teams required" : "At least two games"}</span></div>
      {active && canUndo ? <button onClick={onUndo} className="w-full rounded-xl border border-white/10 py-2 text-xs font-black text-white/55">Undo last swap</button> : null}
    </div>
  </Panel>;
}

function PoolControls({ lineup, locked, excluded, onLock, onExclude, onReset }) {
  return <div className="mt-4 rounded-2xl border border-white/[.07] bg-white/[.025] p-3"><div className="flex items-center justify-between"><b className="text-xs">Rebuild controls</b><button onClick={onReset} className="text-[10px] font-black text-amber-100/70">Reset</button></div><p className="mt-1 text-[10px] text-white/32">Lock players you want retained or exclude players you do not want, then run the optimizer again.</p><div className="mt-3 flex flex-wrap gap-2">{lineup.rows.map((row) => <span key={row.player.dkId} className="inline-flex overflow-hidden rounded-lg border border-white/[.07] text-[9px]"><span className="bg-black/20 px-2 py-1.5">{row.player.name}</span><button onClick={() => onLock(row.player.dkId)} className={`px-2 py-1.5 font-black ${locked.has(row.player.dkId) ? "bg-cyan-300/15 text-cyan-50" : "bg-white/[.04] text-white/38"}`}>{locked.has(row.player.dkId) ? "Locked" : "Lock"}</button><button onClick={() => onExclude(row.player.dkId)} className={`px-2 py-1.5 font-black ${excluded.has(row.player.dkId) ? "bg-rose-300/15 text-rose-50" : "bg-white/[.04] text-white/38"}`}>{excluded.has(row.player.dkId) ? "Excluded" : "Exclude"}</button></span>)}</div></div>;
}

export default function DfsLabClient({ format = "classic" }) {
  const { isConnected, accountRequest } = useArsenalAccount();
  const [context, setContext] = useState(null), [slate, setSlate] = useState(null), [lineups, setLineups] = useState([]);
  const [activeIndex, setActiveIndex] = useState(0), [fieldSize, setFieldSize] = useState(10), [building, setBuilding] = useState(false);
  const [message, setMessage] = useState(""), [swap, setSwap] = useState(null), [undo, setUndo] = useState([]), [savedSlateId, setSavedSlateId] = useState("");
  const [lockedIds, setLockedIds] = useState(new Set()), [excludedIds, setExcludedIds] = useState(new Set());
  const [history, setHistory] = useState([]), [tracked, setTracked] = useState([]), [instructions, setInstructions] = useState(false);
  const [playerModal, setPlayerModal] = useState(null), [seasonHistory, setSeasonHistory] = useState(null), [seasonHistoryLoading, setSeasonHistoryLoading] = useState(false);
  const workerRef = useRef(null), templateInput = useRef(null), resultInput = useRef(null);

  useEffect(() => { fetch("/data/dfs/nfl-current.json", { cache: "no-store" }).then((response) => response.ok ? response.json() : Promise.reject(new Error("Run npm run dfs:update to build the DFS projection feed."))).then(setContext).catch((error) => setMessage(error.message)); }, []);
  useEffect(() => {
    if (!playerModal || seasonHistory || !context?.season) return;
    setSeasonHistoryLoading(true);
    fetch(`/stats/history/${context.season}/sleeper.json`, { cache: "no-store" }).then((response) => response.ok ? response.json() : Promise.reject(new Error("Season game logs are unavailable."))).then(setSeasonHistory).catch((error) => setMessage(error.message)).finally(() => setSeasonHistoryLoading(false));
  }, [context?.season, playerModal, seasonHistory]);
  useEffect(() => {
    try { const stored = localStorage.getItem(`arsenal-dfs-slate:${format}`); if (stored) setSlate(JSON.parse(stored)); } catch {}
  }, [format]);
  useEffect(() => {
    if (!isConnected) return;
    accountRequest("/api/arsenal/dfs").then((data) => { setHistory(data.results || []); setTracked((data.lineups || []).filter((row) => row.format === format)); const latestEntries = Number(data.results?.[0]?.entry_count || 0); if (latestEntries >= 2) setFieldSize(latestEntries); const recent = (data.slates || []).find((row) => row.format === format); if (recent && !slate) { setSlate(recent.slate); setSavedSlateId(recent.slate_id); } }).catch(() => {});
  }, [accountRequest, format, isConnected, slate]);
  useEffect(() => {
    const worker = new Worker(new URL("./dfsOptimizerWorker.js", import.meta.url));
    worker.onmessage = ({ data }) => {
      if (data.type === "error") { setMessage(data.message); setBuilding(false); return; }
      if (data.type === "swaps") { setSwap((current) => current ? { ...current, loading: false, options: data.options || [] } : null); return; }
      setLineups(data.lineups || []); setActiveIndex(0); setUndo([]); setBuilding(false);
      setMessage(data.lineups?.length ? `Built six distinct lineups from ${data.candidateCount} legal finalists.` : "No legal lineup fits this slate and salary cap.");
    };
    worker.onerror = () => { setMessage("The DFS optimizer stopped unexpectedly. Reload and try again."); setBuilding(false); };
    workerRef.current = worker; return () => worker.terminate();
  }, []);

  const importTemplate = useCallback((file) => {
    if (!file || !context) return;
    Papa.parse(file, { skipEmptyLines: false, complete: async ({ data, errors }) => {
      try {
        if (errors?.length && !data?.length) throw new Error(errors[0].message);
        const parsed = parseDraftKingsTemplate(data);
        if (parsed.format !== format) throw new Error(`That is a ${parsed.format} template. Open the ${parsed.format === "classic" ? "Classic" : "Showdown"} tab to use it.`);
        const joined = joinDfsContext(parsed, context);
        if (joined.matchupMismatches?.length) {
          const game = parsed.players[0]?.away && parsed.players[0]?.home ? `${parsed.players[0].away} @ ${parsed.players[0].home}` : "this slate";
          throw new Error(`The template is for ${game}, but Arsenal still has projections for different opponents. Run npm run update:daily, reload, and import this template again.`);
        }
        if (!joined.players.length) throw new Error("No players from this slate matched the current Arsenal projections. Run the daily update before building.");
        const lockAt = joined.players.map((player) => Date.parse(player.kickoff || "")).filter(Number.isFinite).sort((a, b) => a - b)[0];
        const matchup = parsed.players[0]?.away && parsed.players[0]?.home ? `${parsed.players[0].away} @ ${parsed.players[0].home}` : `Week ${context.week}`;
        const next = { ...joined, name: `${format === "showdown" ? "Showdown" : "Classic"} · ${matchup}`, lockAt: lockAt ? new Date(lockAt).toISOString() : null };
        setSlate(next); setLineups([]); setSavedSlateId(""); localStorage.setItem(`arsenal-dfs-slate:${format}`, JSON.stringify(next));
        setMessage(`Matched ${next.players.length} DraftKings players. ${next.unmatched.length} could not be safely matched and were excluded.`);
        if (isConnected) try { const response = await accountRequest("/api/arsenal/dfs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save-slate", slate: next }) }); setSavedSlateId(response.slateId || ""); }
        catch (error) { if (process.env.NODE_ENV === "development" && /ARSENAL_DB|PUSH_DB|D1 binding/i.test(String(error?.message || error))) setMessage(`Matched ${next.players.length} players. Local preview is ready; account saving needs the deployed D1 binding.`); else throw error; }
      } catch (error) { setMessage(error.message || "The DraftKings template could not be read."); }
    } });
  }, [accountRequest, context, format, isConnected]);

  const historyProfile = useMemo(() => {
    const eligibleHistory = history.filter((row) => row.result?.slateHash !== slate?.slateHash && (!savedSlateId || row.slate_id !== savedSlateId));
    const totals = {}, weights = {};
    for (const row of eligibleHistory) for (const [name, ownership] of Object.entries(row.result?.playerOwnership || {})) { totals[name] = (totals[name] || 0) + Number(ownership || 0); weights[name] = (weights[name] || 0) + 1; }
    const profiles = eligibleHistory.map((row) => row.result?.profile).filter(Boolean);
    const mean = (key) => profiles.length ? profiles.reduce((sum, profile) => sum + Number(profile[key] || 0), 0) / profiles.length : null;
    const blendMap = (key) => { const sums = {}; for (const profile of profiles) for (const [name, value] of Object.entries(profile[key] || {})) sums[name] = (sums[name] || 0) + Number(value || 0); return Object.fromEntries(Object.entries(sums).map(([name, value]) => [name, value / profiles.length])); };
    return { contests: eligibleHistory.length, playerOwnership: Object.fromEntries(Object.entries(totals).map(([name, total]) => [name, total / weights[name]])),
      averageSalaryLeft: mean("averageSalaryLeft"), averageQbStack: mean("averageQbStack"), bringBackRate: mean("bringBackRate"),
      captainPositions: blendMap("captainPositions"), teamSplits: blendMap("teamSplits") };
  }, [history, savedSlateId, slate?.slateHash]);
  const build = () => {
    if (!slate?.players?.length || !workerRef.current) return;
    setBuilding(true); setMessage("");
    workerRef.current.postMessage({ type: "optimize", players: slate.players, format, fieldSize, historyProfile, constraints: { lockedIds: [...lockedIds], excludedIds: [...excludedIds] }, seed: `${slate.slateHash}:${slate.modelBuildId}:${fieldSize}:${historyProfile.contests}:${[...lockedIds].sort()}:${[...excludedIds].sort()}` });
  };
  useEffect(() => {
    if (!lineups.length || !isConnected || !savedSlateId) return;
    accountRequest("/api/arsenal/dfs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "save-lineups", slateId: savedSlateId, format, lineups }) }).catch(() => {});
  }, [accountRequest, format, isConnected, lineups, savedSlateId]);

  const openSwap = (row, index = activeIndex) => {
    if (row.player.started || (Number.isFinite(Date.parse(row.player.kickoff || "")) && Date.parse(row.player.kickoff) <= Date.now())) { setMessage(`${row.player.name} is locked because that game has started.`); return; }
    const lineup = lineups[index]; if (!lineup || !workerRef.current) return;
    setSwap({ player: row.player, slot: row.slot, loading: true, options: [] });
    workerRef.current.postMessage({ type: "swaps", requestId: `${lineup.id}:${row.player.dkId}`, lineup, targetId: row.player.dkId, players: slate.players, format, historyProfile });
  };
  const chooseSwap = (option) => {
    setLineups((current) => current.map((lineup, index) => index === activeIndex ? { ...lineup, ...option, id: `${lineup.id}-custom-${Date.now()}`, custom: true } : lineup));
    setUndo((current) => [...current, { index: activeIndex, lineup: lineups[activeIndex] }]); setSwap(null); setMessage("Swap applied. The other players stayed fixed.");
  };
  const undoLast = () => { const last = undo.at(-1); if (!last) return; setLineups((current) => current.map((lineup, index) => index === last.index ? last.lineup : lineup)); setUndo((current) => current.slice(0, -1)); };
  const exportLineups = async (one = false) => {
    const selected = one ? [lineups[activeIndex].rows] : lineups.map((lineup) => lineup.rows);
    const csv = lineupCsv(selected, format); const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob), anchor = document.createElement("a"); anchor.href = url; anchor.download = `arsenal-dk-${format}-week-${slate.week}.csv`; anchor.click(); URL.revokeObjectURL(url);
  };
  const copyLineup = async () => { const lineup = lineups[activeIndex]; await navigator.clipboard.writeText(lineup.rows.map((row) => `${row.slot}: ${row.player.name} · ${money(salaryFor(row.player, row.slot))}`).join("\n")); setMessage("Selected lineup copied."); };
  const markEntered = () => { setLineups((current) => current.map((lineup, index) => ({ ...lineup, entered: index === activeIndex }))); setMessage("Selected lineup marked as entered. Its frozen recommendation will be graded automatically after final stats arrive."); };
  const toggleLock = (id) => { setLockedIds((current) => { const next = new Set(current); next.has(id) ? next.delete(id) : next.add(id); return next; }); setExcludedIds((current) => { const next = new Set(current); next.delete(id); return next; }); };
  const toggleExclude = (id) => { setExcludedIds((current) => { const next = new Set(current); next.has(id) ? next.delete(id) : next.add(id); return next; }); setLockedIds((current) => { const next = new Set(current); next.delete(id); return next; }); };

  const importResults = (file) => {
    if (!file) return;
    Papa.parse(file, { header: true, skipEmptyLines: true, complete: async ({ data, meta }) => {
      const fields = meta.fields || [];
      const entryField = fields.find((field) => /entry.?name|user.?name/i.test(field)) || fields[0];
      const pointsField = fields.find((field) => /^points$|fpts/i.test(field));
      const lineupField = fields.find((field) => /lineup/i.test(field));
      const entries = data.filter((row) => row[entryField]).slice(0, 500).map((row) => ({ name: row[entryField], points: Number(row[pointsField]) || null, lineup: String(row[lineupField] || "").slice(0, 1000) }));
      const playerDrafted = {}, captainPositions = {}, teamSplits = {}; let totalSalaryLeft = 0, salarySamples = 0, qbStackTotal = 0, qbSamples = 0, bringBacks = 0;
      for (const entry of entries) {
        const normalizedLineup = normalizeName(entry.lineup), matched = (slate?.players || []).filter((player) => normalizedLineup.includes(normalizeName(player.name)));
        matched.forEach((player) => { playerDrafted[player.normalizedName] = (playerDrafted[player.normalizedName] || 0) + 1; });
        const captainText = entry.lineup.match(/(?:^|\s)CPT\s+(.+?)(?=\s+FLEX\s+|$)/i)?.[1] || "";
        const captain = matched.find((player) => normalizeName(captainText).includes(normalizeName(player.name)));
        const salary = matched.reduce((sum, player) => sum + salaryFor(player, captain?.dkId === player.dkId ? "CPT" : "FLEX"), 0);
        if (matched.length === DK_RULES[format].slots.length && salary <= 50000) { totalSalaryLeft += 50000 - salary; salarySamples += 1; }
        if (captain) captainPositions[captain.position] = (captainPositions[captain.position] || 0) + 1;
        const split = [...matched.reduce((map, player) => map.set(player.team, (map.get(player.team) || 0) + 1), new Map()).values()].sort((a, b) => b - a).join("-");
        if (split) teamSplits[split] = (teamSplits[split] || 0) + 1;
        const quarterback = matched.find((player) => player.position === "QB");
        if (quarterback && format === "classic") { qbSamples += 1; qbStackTotal += matched.filter((player) => player.team === quarterback.team && ["RB", "WR", "TE"].includes(player.position)).length; if (matched.some((player) => player.team === quarterback.opponent)) bringBacks += 1; }
      }
      const shareMap = (rows) => Object.fromEntries(Object.entries(rows).map(([key, count]) => [key, count / Math.max(1, entries.length)]));
      const profile = { averageSalaryLeft: salarySamples ? totalSalaryLeft / salarySamples : null, averageQbStack: qbSamples ? qbStackTotal / qbSamples : null, bringBackRate: qbSamples ? bringBacks / qbSamples : null, captainPositions: shareMap(captainPositions), teamSplits: shareMap(teamSplits) };
      const result = { contestName: file.name.replace(/\.csv$/i, ""), entryCount: entries.length, entries, profile, slateHash: slate?.slateHash || null, playerOwnership: Object.fromEntries(Object.entries(playerDrafted).map(([key, count]) => [key, count / Math.max(1, entries.length)])), importedAt: new Date().toISOString(), note: "Imported after lock; available only to future-slate field estimates." };
      setHistory((current) => [{ result, slate_id: savedSlateId, entry_count: entries.length, imported_at: Date.now() }, ...current]);
      if (entries.length >= 2) setFieldSize(entries.length);
      if (isConnected) try { await accountRequest("/api/arsenal/dfs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "import-results", slateId: savedSlateId, result }) }); } catch (error) { if (!(process.env.NODE_ENV === "development" && /ARSENAL_DB|PUSH_DB|D1 binding/i.test(String(error?.message || error)))) throw error; }
      setMessage(`Imported ${entries.length} contest entries. This history will only inform future slates.`);
    } });
  };

  const active = lineups[activeIndex];
  const inspectPlayers = [...new Map((slate?.players || []).map((player) => [String(player.playerId || player.team), player])).values()].sort((left, right) => String(left.position).localeCompare(String(right.position)) || left.name.localeCompare(right.name));
  const freshnessHours = context ? (Date.now() - Date.parse(context.modelGeneratedAt || context.generatedAt)) / 3600000 : null;
  return <div>
    <div className="mb-6 rounded-[2rem] border border-cyan-300/15 bg-[radial-gradient(circle_at_85%_0%,rgba(34,211,238,.18),transparent_38%),radial-gradient(circle_at_10%_100%,rgba(139,92,246,.14),transparent_38%),rgba(2,6,23,.92)] p-6 sm:p-8"><div className="text-[11px] font-black uppercase tracking-[.28em] text-cyan-100/55">DraftKings DFS command center</div><h1 className="mt-2 text-3xl font-black sm:text-5xl">{format === "showdown" ? "Showdown Captain" : "Classic Lineup"}</h1><p className="mt-3 max-w-3xl text-sm leading-6 text-white/52">Build for first place in a small friends field using Arsenal stat projections, correlated game outcomes, exact salaries, ceiling, leverage, and duplication risk.</p><div className="mt-4 flex flex-wrap gap-2 text-[10px]"><span className="rounded-full bg-white/[.05] px-3 py-1.5">$50,000 cap</span><span className="rounded-full bg-white/[.05] px-3 py-1.5">Main + 5 alternatives</span><span className="rounded-full bg-white/[.05] px-3 py-1.5">Model {context?.modelVersion || "loading"}</span><span className={`rounded-full px-3 py-1.5 ${freshnessHours != null && freshnessHours < 12 ? "bg-emerald-300/10 text-emerald-100" : "bg-amber-300/10 text-amber-100"}`}>{freshnessHours == null ? "Checking freshness" : `${freshnessHours.toFixed(1)}h model age`}</span></div></div>

    {message ? <div className="mb-4 rounded-xl border border-amber-300/20 bg-amber-300/[.06] p-3 text-sm text-amber-100/75">{message}</div> : null}
    <div className="grid gap-5 lg:grid-cols-[minmax(0,.8fr)_minmax(0,1.2fr)]"><Panel className="p-5"><div className="text-[10px] font-black uppercase tracking-[.18em] text-violet-100/50">1 · Exact slate</div><h2 className="mt-1 text-xl font-black">Import the DraftKings template</h2><p className="mt-2 text-xs leading-5 text-white/42">The official template supplies the only salaries and player IDs valid for this specific contest slate. Parsing happens in your browser.</p><input ref={templateInput} type="file" accept=".csv,text/csv" className="hidden" onChange={(event) => importTemplate(event.target.files?.[0])} /><button onClick={() => templateInput.current?.click()} disabled={!context} className="mt-4 w-full rounded-2xl border border-violet-200/20 bg-violet-300/10 px-4 py-3 text-sm font-black text-violet-50 disabled:opacity-40">{slate ? "Replace DraftKings template" : "Choose DraftKings CSV"}</button>{slate ? <div className="mt-4 rounded-2xl bg-black/20 p-4"><div className="flex justify-between"><b>{slate.name}</b><span className="text-xs text-emerald-100">{slate.players.length} matched</span></div><div className="mt-2 grid grid-cols-2 gap-2 text-[10px] text-white/38"><span>{slate.unmatched.length} safely excluded</span><span>Hash {slate.slateHash}</span><span>Week {slate.week}</span><span>{slate.lockAt ? `Locks ${new Date(slate.lockAt).toLocaleString()}` : "Lock time unavailable"}</span></div></div> : null}<button onClick={() => setInstructions((value) => !value)} className="mt-3 text-xs font-bold text-cyan-100/65">{instructions ? "Hide instructions" : "How to get the DraftKings files"}</button>{instructions ? <ol className="mt-3 space-y-2 rounded-2xl border border-white/[.07] bg-white/[.025] p-4 text-xs leading-5 text-white/48"><li><b className="text-white/75">Salary template:</b> DraftKings desktop → Lineups → Upload Lineups → choose NFL, format, and start time → Download Template.</li><li><b className="text-white/75">Friends results:</b> after lock, My Contests → Live or History → Results → Export Lineups to CSV.</li><li>Importing results is optional. The optimizer works immediately with a provisional generic field.</li></ol> : null}</Panel>

      <Panel className="p-5"><div className="text-[10px] font-black uppercase tracking-[.18em] text-cyan-100/50">2 · Friends-field strategy</div><h2 className="mt-1 text-xl font-black">Optimize the chance of finishing first</h2><div className="mt-4 grid gap-4 sm:grid-cols-[1fr_auto]"><label className="text-xs text-white/45">Expected contest entries<input type="number" min="2" max="500" value={fieldSize} onChange={(event) => setFieldSize(Math.max(2, Math.min(500, Number(event.target.value) || 2)))} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2.5 text-white" /></label><button onClick={build} disabled={!slate || building} className="self-end rounded-xl bg-cyan-300/15 px-6 py-2.5 text-sm font-black text-cyan-50 disabled:opacity-35">{building ? "Simulating…" : "Build winning lineups"}</button></div><div className="mt-4 grid gap-2 sm:grid-cols-3"><div className="rounded-xl bg-white/[.035] p-3"><b className="text-sm">Correlated games</b><p className="mt-1 text-[10px] leading-4 text-white/35">Players in the same game move together instead of being treated independently.</p></div><div className="rounded-xl bg-white/[.035] p-3"><b className="text-sm">Field-aware</b><p className="mt-1 text-[10px] leading-4 text-white/35">Balances points with leverage and likely lineup duplication.</p></div><div className="rounded-xl bg-white/[.035] p-3"><b className="text-sm">No fake certainty</b><p className="mt-1 text-[10px] leading-4 text-white/35">Ownership is provisional until your friends-contest history grows.</p></div></div><div className="mt-4 flex items-center justify-between rounded-xl border border-white/[.07] p-3 text-xs"><span><b>{history.length}</b> imported contest file{history.length === 1 ? "" : "s"}</span><input ref={resultInput} type="file" accept=".csv,text/csv" className="hidden" onChange={(event) => importResults(event.target.files?.[0])} /><button onClick={() => resultInput.current?.click()} disabled={!slate} className="font-black text-violet-100 disabled:opacity-35">Import results CSV</button></div></Panel></div>

    {lineups.length ? <><div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between"><div><div className="text-[10px] font-black uppercase tracking-[.2em] text-cyan-100/50">3 · Simulated recommendations</div><h2 className="mt-1 text-2xl font-black">Main lineup + five alternatives</h2><p className="mt-1 text-xs text-white/38">Select a card, then select any player to see legal one-player replacements.</p></div><div className="flex gap-2"><button onClick={copyLineup} className="rounded-xl border border-white/10 px-3 py-2 text-xs font-black">Copy selected</button><button onClick={() => exportLineups(true)} className="rounded-xl border border-white/10 px-3 py-2 text-xs font-black">Export selected</button><button onClick={() => exportLineups(false)} className="rounded-xl bg-emerald-300/12 px-3 py-2 text-xs font-black text-emerald-100">Export all 6</button></div></div><div className="mt-4 grid gap-5 xl:grid-cols-2">{lineups.map((lineup, index) => <LineupCard key={lineup.id} lineup={lineup} index={index} format={format} active={activeIndex === index} onSelect={() => setActiveIndex(index)} onSwap={(row) => { setActiveIndex(index); openSwap(row, index); }} onInspect={setPlayerModal} onUndo={undoLast} canUndo={undo.some((entry) => entry.index === index)} />)}</div>{active ? <Panel className="mt-5 p-5"><div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div><div className="text-[10px] font-black uppercase tracking-[.18em] text-emerald-100/50">Selected-lineup audit</div><p className="mt-2 text-xs leading-5 text-white/38">First-place probability compares this lineup with a modeled {fieldSize}-entry friends field. It is an estimate, not a guarantee. Confirm salaries, eligibility, and late injury news in DraftKings before entry.</p></div><button onClick={markEntered} className="shrink-0 rounded-xl bg-amber-300/12 px-4 py-2.5 text-xs font-black text-amber-100">{active.entered ? "Marked as entered" : "I entered this lineup"}</button></div><div className="mt-3 grid gap-2 sm:grid-cols-3">{validateDfsLineup(active.rows, format).errors.map((error) => <div key={error} className="rounded-xl bg-rose-300/10 p-3 text-xs text-rose-100">{error}</div>)}</div></Panel> : null}</> : <Panel className="mt-6 p-8 text-center"><h2 className="text-xl font-black">Your lineup board will appear here</h2><p className="mt-2 text-sm text-white/40">Import the exact DraftKings template, set the expected field size, and build.</p></Panel>}
    {active ? <PoolControls lineup={active} locked={lockedIds} excluded={excludedIds} onLock={toggleLock} onExclude={toggleExclude} onReset={() => { setLockedIds(new Set()); setExcludedIds(new Set()); }} /> : null}
    {tracked.length ? <Panel className="mt-6 overflow-hidden"><header className="border-b border-white/[.07] p-5"><div className="text-[10px] font-black uppercase tracking-[.18em] text-violet-100/50">Frozen lineup history</div><h2 className="mt-1 text-xl font-black">Automatic DFS grading</h2><p className="mt-1 text-xs text-white/38">Arsenal stat results grade saved lineups automatically; an imported DraftKings results CSV supplies exact contest placement and payout context.</p></header><div className="overflow-x-auto"><table className="w-full min-w-[720px] text-xs"><thead className="bg-white/[.035] text-left text-[9px] uppercase text-white/30"><tr><th className="p-3">Saved</th><th>Type</th><th>Projected</th><th>Actual DK</th><th>Status</th><th>Entered</th></tr></thead><tbody>{tracked.slice(0, 12).map((row) => <tr key={row.lineup_id} className="border-t border-white/[.055]"><td className="p-3">{new Date(row.created_at).toLocaleString()}</td><td>{row.kind}</td><td>{points(row.lineup?.projection)}</td><td>{row.automatic_result?.points == null ? "—" : points(row.automatic_result.points)}</td><td>{row.automatic_result?.status || "pending"}</td><td>{row.entered ? "Yes" : "No"}</td></tr>)}</tbody></table></div></Panel> : null}
    <PlayerSeasonModal player={playerModal} history={seasonHistory} loading={seasonHistoryLoading} players={inspectPlayers} onSelect={setPlayerModal} onClose={() => setPlayerModal(null)} />
    <SwapDrawer state={swap} onClose={() => setSwap(null)} onChoose={chooseSwap} />
  </div>;
}

