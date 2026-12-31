"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Navbar from "../../components/Navbar";
import { useArsenalAccount } from "../../context/ArsenalAccountContext";

const BackgroundParticles = dynamic(() => import("../../components/BackgroundParticles"), { ssr: false });
const SNAPSHOT_MAX_AGE = 30 * 60 * 1000;
const MARKETS = {
  player_pass_yds: "Passing yards", player_pass_tds: "Passing TDs", player_pass_completions: "Completions",
  player_rush_yds: "Rushing yards", player_rush_attempts: "Rush attempts", player_receptions: "Receptions", player_reception_yds: "Receiving yards",
};
const n = (value) => Number(value || 0);
const pct = (value) => value == null ? "Unscored" : value < .001 ? "<0.1%" : `${(value * 100).toFixed(value < .01 ? 2 : 1)}%`;
const profit = (odds, stake) => odds > 0 ? stake * odds / 100 : stake * 100 / Math.abs(odds || -100);
const fairAmericanOdds = (value) => {
  const probability = Math.max(.001, Math.min(.999, Number(value) || .5));
  return Math.round(probability >= .5 ? -100 * probability / (1 - probability) : 100 * (1 - probability) / probability);
};
const propBetKey = (leg, fallbackSeason = "") => [leg.season ?? fallbackSeason, leg.week, leg.player_id ?? leg.playerId, leg.stat_key ?? leg.statKey, leg.direction, Number(leg.line)].join(":");
const lineText = (leg) => leg.direction === "over" && Number(leg.line) % 1 === .5 ? `${Math.floor(Number(leg.line)) + 1}+` : `${leg.direction === "over" ? "Over" : "Under"} ${leg.line}`;
const sameSet = (left, right) => left.size === right.size && [...left].every((value) => right.has(value));
const signedPct = (value) => value == null ? "—" : `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}%`;

function savedLegDescription(leg) {
  const direction = leg.direction === "under" ? "Under" : "Over";
  const actual = leg.actual == null ? "—" : Number(leg.actual).toFixed(Number(leg.actual) % 1 ? 1 : 0);
  return `${leg.player_name} ${direction} ${leg.line} ${leg.stat_label}: ${actual} actual`;
}

function settlementTrace(ticket) {
  const legs = ticket.legs || [];
  const lost = legs.filter((leg) => leg.result === "lost");
  const pending = legs.filter((leg) => leg.result === "pending");
  const adjusted = legs.filter((leg) => ["push", "void"].includes(leg.result));
  if (lost.length) return { tone: "rose", headline: `${lost.length} losing leg${lost.length === 1 ? "" : "s"}`, details: lost.map(savedLegDescription) };
  if (pending.length) return { tone: "amber", headline: `${pending.length} leg${pending.length === 1 ? "" : "s"} awaiting a final game or complete stats`, details: [] };
  if (ticket.result === "won") return { tone: "emerald", headline: adjusted.length ? `Winning ticket · ${adjusted.length} push/void adjustment${adjusted.length === 1 ? "" : "s"}` : "Every leg won", details: adjusted.map(savedLegDescription) };
  if (ticket.result === "push") return { tone: "cyan", headline: "All graded legs pushed or voided", details: adjusted.map(savedLegDescription) };
  if (ticket.result === "void") return { tone: "cyan", headline: "Ticket voided by non-participation", details: adjusted.map(savedLegDescription) };
  return { tone: "amber", headline: "Awaiting automatic grading", details: [] };
}

function Panel({ children, className = "" }) { return <section className={`rounded-3xl border border-white/10 bg-slate-950/80 ${className}`}>{children}</section>; }
function Toggle({ active, children, onClick }) { return <button type="button" onClick={onClick} className={`rounded-lg border px-3 py-1.5 text-xs ${active ? "border-cyan-300/25 bg-cyan-300/10 text-cyan-100" : "border-white/10 text-white/35"}`}>{children}</button>; }
function Evidence({ leg }) {
  const tone = leg.evidenceLabel === "Strong" ? "bg-emerald-300/10 text-emerald-200" : leg.evidenceLabel === "Moderate" ? "bg-cyan-300/10 text-cyan-200" : "bg-amber-300/10 text-amber-200";
  return <span className={`rounded-full px-2 py-1 text-[9px] font-bold uppercase ${tone}`}>{leg.evidenceLabel} · n={leg.historicalSample}</span>;
}

function LineEditor({ editing, options, onClose, onSelect }) {
  if (!editing) return null;
  const { leg } = editing;
  return <div className="fixed inset-0 z-[100] flex items-end justify-center bg-slate-950/80 p-3 backdrop-blur-sm sm:items-center" role="dialog" aria-modal="true" aria-labelledby="prop-line-editor-title" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-3xl border border-white/10 bg-slate-950 p-5 shadow-2xl">
      <div className="flex items-start justify-between gap-4"><div><div className="text-[10px] font-bold uppercase tracking-[.2em] text-cyan-200/55">Edit this leg</div><h2 id="prop-line-editor-title" className="mt-1 text-xl font-black">{leg.playerName}</h2><p className="mt-1 text-sm text-white/45">{leg.direction === "over" ? "Over" : "Under"} {leg.statLabel} · projection {leg.projection}</p></div><button type="button" onClick={onClose} aria-label="Close line editor" className="rounded-xl bg-white/[.06] px-3 py-2 text-sm text-white/60">Close</button></div>
      <p className="mt-4 text-xs leading-5 text-white/45">Choose a quantity currently captured from DraftKings. The leg and entire ticket probability will be recalculated.</p>
      <div className="mt-4 grid gap-2 sm:grid-cols-2">{options.map((option) => {
        const current = option.id === leg.id;
        return <button key={option.id} type="button" disabled={current} onClick={() => onSelect(option)} className={`rounded-2xl border p-3 text-left ${current ? "border-cyan-300/30 bg-cyan-300/[.08]" : "border-white/10 bg-white/[.025] hover:border-white/20"}`}><b className="block text-sm">{lineText(option)} {option.statLabel}</b><span className="mt-1 block text-xs text-white/45">{pct(option.probability)} estimated · {option.sportsbookOdds > 0 ? "+" : ""}{option.sportsbookOdds} odds</span><span className={`mt-1 block text-[10px] ${Number(option.expectedValue) >= 0 ? "text-emerald-200/65" : "text-amber-100/55"}`}>{option.impliedProbability != null ? `${pct(option.impliedProbability)} break-even · ` : ""}{option.expectedValue != null ? `${option.expectedValue >= 0 ? "+" : ""}${(option.expectedValue * 100).toFixed(1)}% model EV` : "Value unavailable"}</span>{current ? <span className="mt-1 block text-[10px] font-bold uppercase text-cyan-200/60">Current line</span> : null}</button>;
      })}</div>
      {options.length <= 1 ? <div className="mt-4 rounded-xl border border-amber-300/20 bg-amber-300/[.06] p-3 text-sm text-amber-100/70">No alternate DraftKings quantities were captured for this prop.</div> : null}
    </div>
  </div>;
}

function TicketCard({ ticket, index, stale, trackingAvailable, stake, odds, setOdds, locked, toggleLock, edit, replace, remove, copy, save, busy, tracked, blockPair }) {
  const [firstBlockedLeg, setFirstBlockedLeg] = useState("");
  const [secondBlockedLeg, setSecondBlockedLeg] = useState("");
  const groups = new Map();
  ticket.legs.forEach((leg) => { if (!groups.has(leg.gameKey)) groups.set(leg.gameKey, []); groups.get(leg.gameKey).push(leg); });
  const weakest = [...ticket.legs].sort((a, b) => a.probability - b.probability).slice(0, 3);
  const enteredOdds = String(odds ?? "").trim() === "" ? null : Number(odds);
  const validOdds = Number.isFinite(enteredOdds) && enteredOdds !== 0;
  const returns = validOdds ? stake + profit(enteredOdds, stake) : null;
  const trackingLabel = tracked ? "Tracked" : !trackingAvailable ? "Preview only" : busy ? "Saving..." : stale ? "Track placed bet" : "I took this bet";
  return <Panel className="overflow-hidden">
    <div className="border-b border-white/[.07] bg-[radial-gradient(circle_at_90%_0%,rgba(34,211,238,.12),transparent_38%)] p-5">
      <div className="flex items-start justify-between gap-3"><div><div className="text-[10px] font-bold uppercase tracking-[.2em] text-cyan-200/55">Ticket {index + 1} · {ticket.legCount} legs</div><h2 className="mt-1 text-xl font-black">{pct(ticket.probability)} estimated chance</h2><p className="mt-1 text-xs text-white/40">{groups.size} games · up to {ticket.maxLegsInGame} legs in one game{ticket.valueScore != null ? ` · ${ticket.valueScore >= 0 ? "+" : ""}${(ticket.valueScore * 100).toFixed(1)}% avg model EV` : ""}</p></div><div className="rounded-xl bg-black/20 px-3 py-2 text-right"><b>{Math.round(ticket.evidenceScore * 100)}%</b><small className="block text-[9px] text-white/35">Evidence</small></div></div>
      {ticket.maxLegsInGame > 1 ? <p className="mt-3 rounded-xl border border-amber-300/15 bg-amber-300/[.05] p-2 text-[10px] text-amber-100/65">Same-game props included. Confirm the combination and final price in DraftKings.</p> : null}
    </div>
    <div className="space-y-4 p-4">{[...groups.entries()].map(([gameKey, legs]) => <div key={gameKey}>
      <div className="mb-2 flex justify-between text-[10px] font-bold uppercase tracking-wider text-white/35"><span>{legs[0].team} vs {legs[0].opponent}</span><span>{new Date(legs[0].kickoff).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}</span></div>
      <div className="space-y-2">{legs.map((leg) => <div key={leg.id} className="rounded-xl border border-white/[.07] bg-white/[.025] p-3"><div className="flex flex-col gap-3 sm:flex-row sm:items-start"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><b className="text-sm">{leg.playerName}</b><Evidence leg={leg} /></div><div className="mt-1 text-xs text-white/50">{lineText(leg)} {leg.statLabel} · projection {leg.projection} · {pct(leg.probability)}</div><div className="mt-1 text-[10px] text-white/30">{leg.roleConcern || `${leg.position} role stable`} · updated {new Date(leg.offerUpdatedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</div></div><div className="flex shrink-0 flex-wrap gap-1 sm:justify-end"><button type="button" onClick={() => edit(ticket, leg)} className="rounded-lg bg-cyan-300/[.08] px-2 py-1 text-[10px] font-bold text-cyan-100/70">Edit line</button><button type="button" onClick={() => toggleLock(leg.id)} className={`rounded-lg px-2 py-1 text-[10px] font-bold ${locked.has(leg.id) ? "bg-cyan-300/15 text-cyan-100" : "bg-white/[.05] text-white/45"}`}>{locked.has(leg.id) ? "Locked" : "Lock"}</button><button type="button" onClick={() => remove(leg.id)} className="rounded-lg bg-white/[.05] px-2 py-1 text-[10px] text-white/45">Remove</button><button type="button" onClick={() => replace(leg.id, ticket)} className="rounded-lg bg-rose-300/[.08] px-2 py-1 text-[10px] font-bold text-rose-100/70">Replace</button></div></div></div>)}</div>
    </div>)}
      <div className="rounded-xl bg-white/[.03] p-3 text-xs text-white/45"><b className="text-white/70">Weakest:</b> {weakest.map((leg) => `${leg.playerName} ${pct(leg.probability)}`).join(" · ")}</div>
      {ticket.estimatedMultiplier != null ? <div className="rounded-xl bg-cyan-300/[.06] p-3 text-xs text-cyan-100/75"><b className="text-cyan-50">Individual-price product {ticket.estimatedMultiplier.toFixed(2)}×</b> · ${Number(stake * ticket.estimatedMultiplier).toFixed(2)} on ${stake.toFixed(2)} if priced independently. Same-game combined odds and acceptance are unverified; DraftKings may price differently or reject the combination.</div> : null}
      <details className="rounded-xl bg-white/[.03] p-3 text-xs text-white/50"><summary className="cursor-pointer font-bold text-white/70">DraftKings rejected two legs?</summary><p className="mt-2">Choose the two incompatible selections to exclude that pair from future recommendations on this device.</p><div className="mt-2 grid gap-2 sm:grid-cols-2">{[[firstBlockedLeg, setFirstBlockedLeg], [secondBlockedLeg, setSecondBlockedLeg]].map(([value, setValue], index) => <select key={index} value={value} onChange={(event) => setValue(event.target.value)} aria-label={`Rejected leg ${index + 1}`} className="rounded-xl border border-white/10 bg-slate-900 p-2 text-white"><option value="">Choose leg {index + 1}</option>{ticket.legs.map((leg) => <option key={leg.id} value={leg.id}>{leg.playerName} · {lineText(leg)} {leg.statLabel}</option>)}</select>)}</div><button type="button" disabled={!firstBlockedLeg || !secondBlockedLeg || firstBlockedLeg === secondBlockedLeg} onClick={() => blockPair(firstBlockedLeg, secondBlockedLeg)} className="mt-2 rounded-lg bg-amber-300/15 px-3 py-2 font-bold text-amber-100 disabled:opacity-35">Exclude this pair</button></details>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]"><label className="text-[10px] uppercase tracking-wider text-white/35">Actual ticket odds <span className="normal-case text-white/25">(optional)</span><input value={odds} onChange={(event) => setOdds(event.target.value)} placeholder="Example: +2500" type="number" className="mt-1 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white" /></label><button type="button" onClick={() => copy(ticket)} className="self-end rounded-xl bg-white/[.06] px-4 py-2 text-sm font-bold text-white/70">Copy legs</button><button type="button" disabled={busy || tracked || !trackingAvailable} onClick={() => save(ticket)} className="self-end rounded-xl bg-amber-300/15 px-4 py-2 text-sm font-bold text-amber-100 disabled:opacity-35">{trackingLabel}</button></div>
      {returns != null ? <p className="text-xs text-emerald-200/65">${stake.toFixed(2)} would return ${returns.toFixed(2)} at the entered odds.</p> : null}
      {stale && !tracked ? <p className="text-xs text-amber-100/65">This snapshot is too old for a new recommendation. Only track it if you already placed this exact ticket.</p> : null}
      {!validOdds ? <p className="text-xs text-white/35">You can track the bet without odds. Its legs will still grade automatically; profit cannot be calculated until a price is recorded.</p> : null}
    </div>
  </Panel>;
}

export default function PropLabClient({ embedded = false }) {
  const { isConnected, ready, accountRequest } = useArsenalAccount();
  const [board, setBoard] = useState(null), [accuracy, setAccuracy] = useState(null), [tickets, setTickets] = useState([]);
  const [saved, setSaved] = useState([]), [legacy, setLegacy] = useState([]), [recommendations, setRecommendations] = useState([]), [selectedGames, setSelectedGames] = useState(new Set());
  const [enabledMarkets, setEnabledMarkets] = useState(new Set(Object.keys(MARKETS))), [locked, setLocked] = useState(new Set()), [excluded, setExcluded] = useState(new Set());
  const [minLegs, setMinLegs] = useState(4), [maxLegs, setMaxLegs] = useState(20), [stake, setStake] = useState(10);
  const [minimumProbability, setMinimumProbability] = useState(60), [minimumEvidence, setMinimumEvidence] = useState(55), [minimumMultiplier, setMinimumMultiplier] = useState(3);
  const [appliedFilters, setAppliedFilters] = useState(() => ({
    selectedGames: new Set(),
    enabledMarkets: new Set(Object.keys(MARKETS)),
    minLegs: 4,
    maxLegs: 20,
    minimumProbability: 60,
    minimumEvidence: 55,
    minimumMultiplier: 3,
  }));
  const [actualOdds, setActualOdds] = useState({}), [building, setBuilding] = useState(false), [busy, setBusy] = useState(false), [savingBetId, setSavingBetId] = useState("");
  const [message, setMessage] = useState(""), [buildMeta, setBuildMeta] = useState(null), [now, setNow] = useState(() => Date.now());
  const [dbUnavailable, setDbUnavailable] = useState(false), [editing, setEditing] = useState(null);
  const [resultFilter, setResultFilter] = useState("all");
  const [customLegIds, setCustomLegIds] = useState(new Set()), [customSearch, setCustomSearch] = useState("");
  const [blockedPairs, setBlockedPairs] = useState([]);
  const workerRef = useRef(null), recordedRef = useRef("");

  const loadHistory = useCallback(async () => {
    if (!isConnected) return;
    try {
      const [result, recommendationResult] = await Promise.all([accountRequest("/api/arsenal/prop-bets"), accountRequest("/api/arsenal/prop-recommendations")]);
      setLegacy(result.bets || []); setSaved(result.tickets || []); setRecommendations(recommendationResult.recommendations || []);
    }
    catch (error) {
      if (process.env.NODE_ENV === "development" && /ARSENAL_DB|PUSH_DB|D1 binding/i.test(String(error?.message || error))) {
        setDbUnavailable(true);
        setMessage("Local preview mode: ticket building works, but account tracking needs a Cloudflare D1 connection.");
      } else setMessage(error?.message || "Tracked bets could not be loaded.");
    }
  }, [accountRequest, isConnected]);

  useEffect(() => {
    try { const saved = JSON.parse(window.localStorage.getItem("arsenal-prop-blocked-pairs") || "[]"); if (Array.isArray(saved)) setBlockedPairs(saved.filter((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((id) => typeof id === "string"))); } catch {}
  }, []);
  useEffect(() => {
    Promise.all([fetch("/data/odds/nfl-prop-board.json", { cache: "no-store" }).then((r) => r.ok ? r.json() : Promise.reject(new Error("Run npm run bets:update to build the Prop Lab board."))), fetch("/data/odds/prop-lab-accuracy.json", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).catch(() => null)])
      .then(([nextBoard, nextAccuracy]) => { setBoard(nextBoard); setAccuracy(nextAccuracy); }).catch((error) => setMessage(error.message));
    const timer = window.setInterval(() => setNow(Date.now()), 60000); return () => window.clearInterval(timer);
  }, []);
  useEffect(() => { loadHistory(); }, [loadHistory]);

  const games = useMemo(() => {
    const map = new Map();
    (board?.predictions || []).forEach((row) => { if (!map.has(row.gameKey)) map.set(row.gameKey, { key: row.gameKey, team: row.team, opponent: row.opponent, kickoff: row.kickoff }); });
    return [...map.values()].sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
  }, [board]);
  useEffect(() => {
    const upcoming = new Set(games.filter((game) => Date.parse(game.kickoff) > Date.now()).map((game) => game.key));
    setSelectedGames(upcoming);
    setAppliedFilters((current) => ({ ...current, selectedGames: new Set(upcoming) }));
  }, [games]);

  useEffect(() => {
    const worker = new Worker(new URL("./propTicketWorker.js", import.meta.url));
    worker.onmessage = ({ data }) => {
      if (data.type === "rescored") {
        if (data.ticket) {
          setTickets((current) => current.map((ticket) => ticket.id === data.requestId ? data.ticket : ticket));
          setMessage("Prop quantity updated and ticket probability recalculated.");
        } else setMessage("That line cannot be scored safely with the other props in this ticket.");
        return;
      }
      setTickets(data.tickets || []); setBuildMeta(data); setBuilding(false);
    };
    worker.onerror = () => { setMessage("Ticket builder failed. Reload and try again."); setBuilding(false); };
    workerRef.current = worker; return () => { worker.terminate(); workerRef.current = null; };
  }, []);
  useEffect(() => {
    if (!board || !workerRef.current) return;
    setBuilding(true); workerRef.current.postMessage({ predictions: board.predictions || [], selectedGames: [...appliedFilters.selectedGames], enabledMarkets: [...appliedFilters.enabledMarkets], minimumProbability: appliedFilters.minimumProbability / 100, minimumEvidence: appliedFilters.minimumEvidence / 100, minimumMultiplier: appliedFilters.minimumMultiplier, minLegs: appliedFilters.minLegs, maxLegs: appliedFilters.maxLegs, lockedIds: [...locked], excludedIds: [...excluded], blockedPairs, dependencyModel: board.dependencyModel, seed: `${board.capturedAt}:${board.modelBuildId}` });
  }, [appliedFilters, board, excluded, locked, blockedPairs]);
  useEffect(() => {
    if (!isConnected || dbUnavailable || !board || !tickets.length) return;
    const key = tickets.map((ticket) => ticket.recommendationId).join("|");
    if (recordedRef.current === key) return;
    accountRequest("/api/arsenal/prop-recommendations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ snapshotId: board.capturedAt, tickets }) })
      .then(() => { recordedRef.current = key; })
      .catch((error) => setMessage(error?.message || "Generated tickets could not be archived to your account."));
  }, [accountRequest, board, dbUnavailable, isConnected, tickets]);

  const toggle = (setter, key) => setter((current) => { const next = new Set(current); next.has(key) ? next.delete(key) : next.add(key); return next; });
  const filtersDirty =
    minLegs !== appliedFilters.minLegs ||
    maxLegs !== appliedFilters.maxLegs ||
    minimumProbability !== appliedFilters.minimumProbability ||
    minimumEvidence !== appliedFilters.minimumEvidence ||
    minimumMultiplier !== appliedFilters.minimumMultiplier ||
    !sameSet(selectedGames, appliedFilters.selectedGames) ||
    !sameSet(enabledMarkets, appliedFilters.enabledMarkets);
  const applyFilters = () => {
    setAppliedFilters({
      selectedGames: new Set(selectedGames),
      enabledMarkets: new Set(enabledMarkets),
      minLegs,
      maxLegs,
      minimumProbability,
      minimumEvidence,
      minimumMultiplier,
    });
    setMessage("Filters applied. Rebuilding tickets with your selected settings.");
  };
  const remove = (id) => { setExcluded((current) => new Set([...current, id])); setLocked((current) => { const next = new Set(current); next.delete(id); return next; }); };
  const replace = (id, ticket) => { setExcluded((current) => new Set([...current, id])); setLocked(new Set(ticket.legs.filter((leg) => leg.id !== id).map((leg) => leg.id))); };
  const editOptions = useMemo(() => {
    if (!editing) return [];
    const { leg } = editing;
    return (board?.predictions || []).filter((row) => row.gameKey === leg.gameKey && row.playerId === leg.playerId && row.statKey === leg.statKey && row.direction === leg.direction)
      .sort((left, right) => Number(left.line) - Number(right.line));
  }, [board, editing]);
  const applyLineEdit = (replacement) => {
    if (!editing || !workerRef.current) return;
    workerRef.current.postMessage({ type: "rescore", ticket: editing.ticket, replacement, replacedLegId: editing.leg.id, blockedPairs, dependencyModel: board.dependencyModel, seed: `${board.capturedAt}:${board.modelBuildId}`, requestId: editing.ticket.id });
    setEditing(null);
  };
  const copy = async (ticket) => { await navigator.clipboard.writeText(ticket.legs.map((leg, index) => `${index + 1}. ${leg.playerName} — ${lineText(leg)} ${leg.statLabel}`).join("\n")); setMessage("Ticket copied for DraftKings."); };
  const blockPair = (first, second) => {
    const pair = [first, second].sort();
    const next = [...blockedPairs.filter((item) => item.join("|") !== pair.join("|")), pair];
    setBlockedPairs(next);
    try { window.localStorage.setItem("arsenal-prop-blocked-pairs", JSON.stringify(next)); } catch { setMessage("Pair excluded for this session; browser storage is unavailable."); return; }
    setMessage("Rejected pair excluded. Rebuilding recommendations.");
  };
  const save = async (ticket) => {
    setBusy(true); setMessage("");
    const oddsText = String(actualOdds[ticket.id] ?? "").trim();
    const ticketOdds = oddsText === "" ? null : Number(oddsText);
    try { await accountRequest("/api/arsenal/prop-bets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...ticket, season: board.season, week: ticket.legs[0]?.week, sportsbook: "DraftKings", stake, actualTicketOdds: Number.isFinite(ticketOdds) && ticketOdds !== 0 ? ticketOdds : null, capturedAt: board.capturedAt, modelVersion: board.modelVersion }) }); await loadHistory(); setMessage(ticketOdds == null ? "Bet tracked. Every leg will grade automatically; add the actual odds before saving next time to calculate returns." : "Bet tracked and ready for automatic grading."); }
    catch (error) { setMessage(error?.message || "Ticket could not be saved."); } finally { setBusy(false); }
  };
  const customOffers = useMemo(() => {
    const query = customSearch.trim().toLowerCase();
    return (board?.predictions || []).filter((leg) => Date.parse(leg.kickoff || "") > now && (!query || `${leg.playerName} ${leg.team} ${leg.opponent} ${leg.statLabel} ${leg.direction}`.toLowerCase().includes(query))).slice(0, 80);
  }, [board, customSearch, now]);
  const customLegs = useMemo(() => (board?.predictions || []).filter((leg) => customLegIds.has(leg.id)), [board, customLegIds]);
  const customTicket = useMemo(() => {
    if (!customLegs.length) return null;
    const probability = customLegs.reduce((value, leg) => value * Math.max(0, Math.min(1, Number(leg.probability) || 0)), 1);
    return { id: "user-built-ticket", source: "user", recommendationId: null, legs: customLegs, legCount: customLegs.length, probability, evidenceScore: customLegs.reduce((sum, leg) => sum + Number(leg.evidenceScore || 0), 0) / customLegs.length };
  }, [customLegs]);
  const saveCustom = async () => {
    if (!customTicket) return;
    await save(customTicket);
    setCustomLegIds(new Set());
  };
  const saveSpecificBet = async (leg) => {
    if (!trackingAvailable) return;
    setSavingBetId(leg.id); setMessage("");
    try {
      await accountRequest("/api/arsenal/prop-bets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ season: board.season, week: leg.week, gameKey: leg.gameKey, kickoff: leg.kickoff, playerId: leg.playerId, playerName: leg.playerName, team: leg.team, opponent: leg.opponent, statKey: leg.statKey, statLabel: leg.statLabel, direction: leg.direction, line: Number(leg.line), projection: Number(leg.projection), probability: Number(leg.probability), fairOdds: fairAmericanOdds(leg.probability), sportsbookOdds: leg.sportsbookOdds, stake }) });
      await loadHistory();
      setMessage("Specific bet added to Bets you've made.");
    } catch (error) { setMessage(error?.message || "Specific bet could not be saved."); }
    finally { setSavingBetId(""); }
  };
  const snapshotTime = Date.parse(board?.capturedAt || "");
  const actionable = Number.isFinite(snapshotTime) && now - snapshotTime >= 0 && now - snapshotTime <= SNAPSHOT_MAX_AGE && Date.parse(board?.modelGeneratedAt || "") <= snapshotTime;
  const localPreview = process.env.NODE_ENV === "development" && (!isConnected || dbUnavailable);
  const trackingAvailable = isConnected && !dbUnavailable;
  const tracked = new Set(saved.map((ticket) => ticket.recommendation_id).filter(Boolean));
  const takenSpecificBets = new Set(legacy.map((bet) => propBetKey(bet)));
  const settled = saved.filter((ticket) => ["won", "lost"].includes(ticket.result)), wins = settled.filter((ticket) => ticket.result === "won").length;
  const hasAdjustedPrice = (ticket) => (ticket.legs || []).some((leg) => ["push", "void"].includes(leg.result));
  const exactReturnTickets = settled.filter((ticket) => !hasAdjustedPrice(ticket) && (ticket.result === "lost" || Number(ticket.sportsbook_odds)));
  const net = exactReturnTickets.reduce((sum, ticket) => ticket.result === "lost" ? sum - n(ticket.stake) : sum + profit(n(ticket.sportsbook_odds), n(ticket.stake)), 0);
  const gradedLegs = saved.flatMap((ticket) => ticket.legs || []);
  const decisiveLegs = gradedLegs.filter((leg) => ["won", "lost"].includes(leg.result));
  const winningLegs = decisiveLegs.filter((leg) => leg.result === "won");
  const legResultCounts = ["won", "lost", "push", "void", "pending"].map((result) => ({ result, count: gradedLegs.filter((leg) => leg.result === result).length }));
  const marketResults = [...new Set(decisiveLegs.map((leg) => leg.stat_label || leg.stat_key))].map((label) => {
    const legs = decisiveLegs.filter((leg) => (leg.stat_label || leg.stat_key) === label);
    const won = legs.filter((leg) => leg.result === "won").length;
    const averageChance = legs.reduce((sum, leg) => sum + Number(leg.model_probability || 0), 0) / Math.max(1, legs.length);
    return { label, count: legs.length, won, hitRate: won / Math.max(1, legs.length), averageChance };
  }).sort((left, right) => right.count - left.count || right.hitRate - left.hitRate);
  const directionResults = ["over", "under"].map((direction) => {
    const legs = decisiveLegs.filter((leg) => leg.direction === direction);
    return { direction, count: legs.length, won: legs.filter((leg) => leg.result === "won").length };
  }).filter((row) => row.count);
  const filteredSaved = resultFilter === "all" ? saved : saved.filter((ticket) => ticket.result === resultFilter);
  const recommendationLegs = [...new Map(recommendations.flatMap((ticket) => ticket.legs || []).map((leg) => [leg.id, leg])).values()];
  const settledRecommendationLegs = recommendationLegs.filter((leg) => ["won", "lost"].includes(leg.result));
  const correctRecommendationLegs = settledRecommendationLegs.filter((leg) => leg.result === "won").length;
  const settledRecommendationTickets = recommendations.filter((ticket) => ["won", "lost"].includes(ticket.result));
  const wonRecommendationTickets = settledRecommendationTickets.filter((ticket) => ticket.result === "won").length;
  const lostLegs = saved.flatMap((ticket) => ticket.legs || []).filter((leg) => leg.result === "lost" && leg.actual != null);
  const lossBreakdown = [...new Set(lostLegs.map((leg) => leg.stat_label))].map((label) => {
    const legs = lostLegs.filter((leg) => leg.stat_label === label);
    const averageMiss = legs.reduce((sum, leg) => sum + Math.abs(Number(leg.actual) - Number(leg.line)), 0) / Math.max(1, legs.length);
    return { label, count: legs.length, averageMiss };
  }).sort((a, b) => b.count - a.count || b.averageMiss - a.averageMiss);
  const ticketBreakdown = (keyOf) => [...new Set(settled.map(keyOf))].sort().map((key) => {
    const rows = settled.filter((ticket) => keyOf(ticket) === key);
    return { key, count: rows.length, hitRate: rows.filter((ticket) => ticket.result === "won").length / rows.length };
  });
  const concentrationKey = (ticket) => {
    const counts = (ticket.legs || []).reduce((rows, leg) => ({ ...rows, [leg.event_id || leg.kickoff]: (rows[leg.event_id || leg.kickoff] || 0) + 1 }), {});
    const maximum = Math.max(1, ...Object.values(counts));
    return maximum === 1 ? "One per game" : maximum === 2 ? "Up to 2/game" : "3+ in a game";
  };

  return <>{embedded ? null : <><div aria-hidden className="h-[35px]" /><Navbar pageTitle="Prop Lab" /><BackgroundParticles /><div aria-hidden className="h-[50px]" /></>}<main className={embedded ? "" : "mx-auto max-w-7xl px-4 pb-14"}>
    <div className="mb-6 rounded-[2rem] border border-amber-300/15 bg-[radial-gradient(circle_at_85%_0%,rgba(251,191,36,.16),transparent_38%),rgba(2,6,23,.9)] p-6 sm:p-8"><div className="text-[11px] font-bold uppercase tracking-[.28em] text-amber-200/60">Arsenal ticket builder</div><h1 className="mt-2 text-3xl font-black sm:text-5xl">Prop Lab</h1><p className="mt-3 max-w-3xl text-sm leading-6 text-white/50">Explore same-game and multi-game tickets using over lines below the model projection. Confirm availability and combined odds in DraftKings.</p>{board ? <div className={`mt-4 rounded-xl border p-3 text-xs ${actionable ? "border-emerald-300/20 bg-emerald-300/[.06] text-emerald-100/75" : "border-amber-300/25 bg-amber-300/[.07] text-amber-100/80"}`}><b className="block text-white">{actionable ? "Sportsbook data recently captured" : "Draft only — refresh sportsbook data"}</b>Odds captured {new Date(board.capturedAt).toLocaleString()} · model {board.modelVersion}. {actionable ? "Confirm every offer and the final combined price in DraftKings." : "Run npm run bets:update before placing a ticket."}</div> : null}</div>
    {!ready ? <Panel className="p-6 text-white/50">Checking Arsenal account…</Panel> : !isConnected && !localPreview ? <Panel className="p-6"><h2 className="text-xl font-black">Arsenal account required</h2><p className="mt-2 text-sm text-white/50">Sign in from My Arsenal to build and track tickets.</p><a href="/account" className="mt-4 inline-block rounded-xl bg-amber-300/15 px-4 py-2 text-sm font-bold text-amber-100">Open My Arsenal</a></Panel> : <>
      {localPreview ? <div className="mb-4 rounded-xl border border-cyan-300/20 bg-cyan-300/[.06] p-3 text-sm text-cyan-100/75"><b className="text-white">Local preview mode.</b> Building, filters, locking, replacement, and copying work locally. Saving tickets is disabled until the account API has a D1 connection.</div> : null}
      <Panel className="p-5"><div className="mb-5 flex flex-col gap-3 border-b border-white/[.07] pb-4 sm:flex-row sm:items-center sm:justify-between"><div><div className="text-[10px] font-bold uppercase tracking-[.18em] text-cyan-200/55">Ticket filters</div><h2 className="mt-1 text-lg font-black">Adjust without changing your current bets</h2><p className="mt-1 text-xs text-white/40">Your displayed tickets stay frozen while you edit these controls. Apply them only when you are ready to rebuild.</p></div><span className={`shrink-0 rounded-full px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider ${filtersDirty ? "bg-amber-300/10 text-amber-100" : "bg-emerald-300/10 text-emerald-100"}`}>{filtersDirty ? "Changes waiting" : "Filters applied"}</span></div><div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
        <label className="text-xs text-white/50">Minimum legs<input type="number" min="1" max="20" value={minLegs} onChange={(e) => { const value = Math.max(1, Math.min(20, Number(e.target.value) || 1)); setMinLegs(value); setMaxLegs((x) => Math.max(x, value)); }} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-white" /></label>
        <label className="text-xs text-white/50">Maximum legs<input type="number" min="1" max="20" value={maxLegs} onChange={(e) => { const value = Math.max(1, Math.min(20, Number(e.target.value) || 1)); setMaxLegs(value); setMinLegs((x) => Math.min(x, value)); }} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-white" /></label>
        <label className="text-xs text-white/50">Stake ($)<input type="number" min=".01" value={stake} onChange={(e) => setStake(Math.max(.01, Number(e.target.value)))} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-white" /></label>
        <label className="text-xs text-white/50">Minimum leg chance<input type="number" min="50" max="99" value={minimumProbability} onChange={(e) => setMinimumProbability(Math.max(50, Math.min(99, Number(e.target.value))))} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-white" /></label>
        <label className="text-xs text-white/50">Minimum evidence<input type="number" min="0" max="100" value={minimumEvidence} onChange={(e) => setMinimumEvidence(Math.max(0, Math.min(100, Number(e.target.value))))} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-white" /></label>
        <label className="text-xs text-white/50">Minimum individual-price product (×)<input type="number" min="1" max="100" step="0.1" value={minimumMultiplier} onChange={(e) => setMinimumMultiplier(Math.max(1, Math.min(100, Number(e.target.value) || 1)))} className="mt-2 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-white" /></label>
      </div><div className="mt-5"><div className="mb-2 text-xs font-bold uppercase tracking-wider text-white/40">Allowed markets</div><div className="flex flex-wrap gap-2">{Object.entries(MARKETS).map(([key, label]) => <Toggle key={key} active={enabledMarkets.has(key)} onClick={() => toggle(setEnabledMarkets, key)}>{label}</Toggle>)}</div></div>
      <div className="mt-5"><div className="mb-2 flex justify-between"><span className="text-xs font-bold uppercase tracking-wider text-white/40">Games</span><button type="button" onClick={() => setSelectedGames(new Set(selectedGames.size === games.length ? [] : games.map((game) => game.key)))} className="text-xs font-bold text-cyan-200">{selectedGames.size === games.length ? "Clear all" : "Select all"}</button></div><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{games.map((game) => <label key={game.key} className={`flex items-center gap-3 rounded-xl border p-3 ${selectedGames.has(game.key) ? "border-cyan-300/25 bg-cyan-300/[.06]" : "border-white/10"}`}><input type="checkbox" checked={selectedGames.has(game.key)} onChange={() => toggle(setSelectedGames, game.key)} /><span><b className="text-sm">{game.team} vs {game.opponent}</b><small className="block text-[10px] text-white/35">{new Date(game.kickoff).toLocaleString()}</small></span></label>)}</div></div>
      {(locked.size || excluded.size) ? <div className="mt-4 text-xs text-white/45">{locked.size} locked · {excluded.size} excluded <button type="button" onClick={() => { setLocked(new Set()); setExcluded(new Set()); }} className="ml-3 font-bold text-amber-200">Reset edits</button></div> : null}<div className="mt-5 flex flex-col gap-3 border-t border-white/[.07] pt-4 sm:flex-row sm:items-center sm:justify-between"><p className="text-xs leading-5 text-white/40">{filtersDirty ? "Your current tickets have not changed. Apply when you are finished choosing games and filters." : "These settings match the tickets currently displayed below."}</p><button type="button" onClick={applyFilters} disabled={!filtersDirty || building} className="shrink-0 rounded-xl border border-cyan-200/20 bg-cyan-300/12 px-5 py-2.5 text-sm font-black text-cyan-50 transition hover:bg-cyan-300/20 disabled:cursor-not-allowed disabled:border-white/10 disabled:bg-white/[.04] disabled:text-white/25">{building ? "Updating tickets…" : filtersDirty ? "Apply filters & update tickets" : "Tickets are up to date"}</button></div></Panel>
      {message ? <div className="mt-4 rounded-xl border border-amber-300/25 bg-amber-300/[.08] p-3 text-sm text-amber-100">{message}</div> : null}
      <Panel className="mt-5 overflow-hidden"><div className="border-b border-white/[.07] bg-[radial-gradient(circle_at_90%_0%,rgba(168,85,247,.12),transparent_42%)] p-5"><div className="text-[10px] font-bold uppercase tracking-[.2em] text-violet-200/55">Build your own</div><h2 className="mt-1 text-xl font-black">Your ticket, tracked beside ours</h2><p className="mt-1 max-w-3xl text-xs leading-5 text-white/40">Choose props for a custom ticket, or save one specific prop as a bet you made. Both settle automatically.</p></div><div className="grid gap-5 p-5 lg:grid-cols-[1.2fr_.8fr]"><div><input value={customSearch} onChange={(event) => setCustomSearch(event.target.value)} placeholder="Search player, team, or market…" className="w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2.5 text-sm"/><div className="mt-3 max-h-80 space-y-2 overflow-y-auto pr-1">{customOffers.map((leg) => { const selected = customLegIds.has(leg.id); const taken = takenSpecificBets.has(propBetKey(leg, board.season)); const saving = savingBetId === leg.id; return <div key={leg.id} className={`flex items-center gap-2 rounded-xl border p-2 ${selected ? "border-violet-300/30 bg-violet-300/[.08]" : "border-white/[.07] bg-white/[.025]"}`}><button type="button" onClick={() => toggle(setCustomLegIds, leg.id)} className="flex min-w-0 flex-1 items-center gap-3 p-1 text-left"><span className={`grid h-6 w-6 shrink-0 place-items-center rounded-lg ${selected ? "bg-violet-300/20 text-violet-100" : "bg-white/[.05] text-white/25"}`}>{selected ? "✓" : "+"}</span><span className="min-w-0 flex-1"><b className="block truncate text-sm">{leg.playerName} · {lineText(leg)} {leg.statLabel}</b><small className="block text-white/35">{leg.team} vs {leg.opponent} · {pct(leg.probability)} model estimate</small></span></button><button type="button" disabled={!trackingAvailable || taken || saving} onClick={() => saveSpecificBet(leg)} className="shrink-0 rounded-lg bg-amber-300/12 px-2.5 py-2 text-[10px] font-black text-amber-100 disabled:opacity-35">{taken ? "Taken" : saving ? "Saving…" : "I took this"}</button></div>; })}</div></div><div className="rounded-2xl border border-white/[.08] bg-black/15 p-4"><div className="flex items-center justify-between"><h3 className="font-black">My bet slip</h3><button type="button" onClick={() => setCustomLegIds(new Set())} className="text-[10px] font-bold text-white/35">Clear</button></div><div className="mt-3 space-y-2">{customLegs.map((leg) => <div key={leg.id} className="flex gap-2 rounded-xl bg-white/[.035] p-2.5 text-xs"><span className="min-w-0 flex-1"><b className="block truncate">{leg.playerName}</b><span className="text-white/40">{lineText(leg)} {leg.statLabel}</span></span><button type="button" onClick={() => toggle(setCustomLegIds, leg.id)} className="text-rose-100/55">×</button></div>)}{!customLegs.length ? <p className="py-8 text-center text-xs text-white/30">Add one or more props to start your ticket.</p> : null}</div>{customTicket ? <><div className="mt-4 grid grid-cols-2 gap-2"><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{customLegs.length}</b><small className="text-white/35">Legs</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{pct(customTicket.probability)}</b><small className="text-white/35">Raw model estimate</small></div></div><label className="mt-3 block text-[10px] uppercase tracking-wider text-white/35">Actual ticket odds (optional)<input value={actualOdds[customTicket.id] || ""} onChange={(event) => setActualOdds((current) => ({ ...current, [customTicket.id]: event.target.value }))} placeholder="Example: +450" type="number" className="mt-1 w-full rounded-xl border border-white/10 bg-slate-900 px-3 py-2 text-sm text-white"/></label><button type="button" disabled={busy || !trackingAvailable} onClick={saveCustom} className="mt-3 w-full rounded-xl bg-violet-300/15 px-4 py-2.5 text-sm font-black text-violet-100 disabled:opacity-35">{busy ? "Saving…" : "I took this custom bet"}</button><p className="mt-2 text-[10px] leading-4 text-white/30">The displayed chance is a raw product of leg estimates; same-game correlation may change the true combined probability.</p></> : null}</div></div></Panel>
      <div className="mt-6 flex justify-between"><div><div className="text-[11px] font-bold uppercase tracking-[.2em] text-cyan-200/55">Optimized comparisons</div><h2 className="mt-1 text-2xl font-black">Best available tickets</h2></div><div className="text-xs text-white/40">{building ? "Building…" : `${buildMeta?.eligibleCount || 0} eligible legs`}</div></div>
      {buildMeta?.shortfalls?.length ? <Panel className="mt-4 border-amber-300/20 p-4 text-sm text-amber-100/70">Not enough qualifying players for {buildMeta.shortfalls.join(", ")} legs. Adjust a filter or shorten the ticket.</Panel> : null}
      {blockedPairs.length ? <p className="mt-3 text-xs text-white/45">{blockedPairs.length} rejected pair{blockedPairs.length === 1 ? "" : "s"} excluded on this device. <button type="button" onClick={() => { setBlockedPairs([]); try { window.localStorage.removeItem("arsenal-prop-blocked-pairs"); } catch {} }} className="font-bold text-amber-200">Clear excluded pairs</button></p> : null}
      <div className="mt-4 grid gap-5 xl:grid-cols-2">{tickets.map((ticket, index) => <TicketCard key={ticket.id} ticket={ticket} index={index} stale={!actionable} trackingAvailable={trackingAvailable} stake={stake} odds={actualOdds[ticket.id] || ""} setOdds={(value) => setActualOdds((current) => ({ ...current, [ticket.id]: value }))} locked={locked} toggleLock={(id) => toggle(setLocked, id)} edit={(nextTicket, leg) => setEditing({ ticket: nextTicket, leg })} replace={replace} remove={remove} copy={copy} save={save} busy={busy} tracked={tracked.has(ticket.recommendationId)} blockPair={blockPair} />)}</div>
      {!building && !tickets.length ? <Panel className="mt-4 p-6 text-sm text-white/50">No ticket meets these filters and the minimum individual-price product. Try fewer legs, a lower target, or a lower minimum leg chance. DraftKings must confirm combinations and combined odds.</Panel> : null}
      <div className="mt-10 grid gap-5 xl:grid-cols-3"><Panel className="p-5"><div className="text-[10px] font-bold uppercase tracking-[.2em] text-violet-200/55">All high-probability offers</div><h2 className="mt-1 text-xl font-black">Did 85%+ estimates deliver?</h2>{accuracy?.highEstimatedChance?.settled ? <div className="mt-4 grid grid-cols-3 gap-2 text-center"><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{Math.round(accuracy.highEstimatedChance.hitRate * 100)}%</b><small className="text-white/35">Actual</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{Math.round(accuracy.highEstimatedChance.averagePredicted * 100)}%</b><small className="text-white/35">Predicted</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{accuracy.highEstimatedChance.groups}</b><small className="text-white/35">Groups</small></div></div> : <p className="mt-3 text-sm text-white/45">Run npm run bets:evaluate after final stats arrive to build this record.</p>}<p className="mt-3 text-[10px] leading-4 text-white/35">This is the broad offer pool, not necessarily a displayed ticket.</p></Panel><Panel className="p-5"><div className="text-[10px] font-bold uppercase tracking-[.2em] text-cyan-200/55">Displayed recommendations</div><h2 className="mt-1 text-xl font-black">What Prop Lab actually suggested</h2><div className="mt-4 grid grid-cols-3 gap-2 text-center"><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{settledRecommendationLegs.length ? Math.round(correctRecommendationLegs / settledRecommendationLegs.length * 100) : 0}%</b><small className="text-white/35">Unique-leg hit rate</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{correctRecommendationLegs}-{settledRecommendationLegs.length - correctRecommendationLegs}</b><small className="text-white/35">Right-wrong</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{settledRecommendationTickets.length ? Math.round(wonRecommendationTickets / settledRecommendationTickets.length * 100) : 0}%</b><small className="text-white/35">Full-ticket wins</small></div></div><p className="mt-3 text-[10px] leading-4 text-white/35">Duplicate legs appearing in multiple alternatives count once in the leg rate. Full tickets remain separate.</p></Panel><Panel className="p-5"><div className="text-[10px] font-bold uppercase tracking-[.2em] text-amber-200/55">Your results</div><h2 className="mt-1 text-xl font-black">Tracked tickets</h2><div className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-4 xl:grid-cols-2"><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{saved.length}</b><small className="text-white/35">Saved</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl text-emerald-200">{wins}</b><small className="text-white/35">Won</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl text-rose-200">{settled.length - wins}</b><small className="text-white/35">Lost</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{saved.length - settled.length}</b><small className="text-white/35">Open/adjusted</small></div></div><div className="mt-2 grid grid-cols-2 gap-2 text-center"><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{settled.length ? Math.round(wins / settled.length * 100) : 0}%</b><small className="text-white/35">Ticket hit rate</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className={`block text-xl ${net >= 0 ? "text-emerald-200" : "text-rose-200"}`}>{net >= 0 ? "+" : ""}${net.toFixed(2)}</b><small className="text-white/35">Known net · {exactReturnTickets.length}/{settled.length}</small></div></div></Panel></div>
      {gradedLegs.length ? <Panel className="mt-5 p-5"><div className="text-[10px] font-bold uppercase tracking-[.18em] text-cyan-200/55">Every tracked leg</div><h3 className="mt-1 text-xl font-black">Bet performance</h3><p className="mt-1 text-xs leading-5 text-white/40">Ticket results answer whether the full parlay won. Leg results show which kinds of individual recommendations are actually working.</p><div className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-3 lg:grid-cols-6"><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{gradedLegs.length}</b><small className="text-white/35">All legs</small></div>{legResultCounts.map((row) => <div key={row.result} className="rounded-xl bg-white/[.04] p-3"><b className={`block text-xl ${row.result === "won" ? "text-emerald-200" : row.result === "lost" ? "text-rose-200" : ""}`}>{row.count}</b><small className="capitalize text-white/35">{row.result}</small></div>)}</div><div className="mt-4 grid gap-5 lg:grid-cols-[2fr_1fr]"><div><div className="mb-2 text-[10px] font-bold uppercase text-white/35">Results by market</div><div className="overflow-x-auto"><table className="w-full min-w-[520px] text-xs"><thead className="text-left uppercase text-white/30"><tr><th className="py-2">Market</th><th className="py-2 text-right">Record</th><th className="py-2 text-right">Hit rate</th><th className="py-2 text-right">Model avg</th></tr></thead><tbody>{marketResults.map((row) => <tr key={row.label} className="border-t border-white/[.06]"><td className="py-2 font-bold text-white/70">{row.label}</td><td className="py-2 text-right">{row.won}-{row.count - row.won}</td><td className="py-2 text-right">{Math.round(row.hitRate * 100)}%</td><td className="py-2 text-right text-white/40">{Math.round(row.averageChance * 100)}%</td></tr>)}</tbody></table></div></div><div><div className="mb-2 text-[10px] font-bold uppercase text-white/35">Over vs under</div>{directionResults.map((row) => <div key={row.direction} className="flex justify-between border-t border-white/[.06] py-3 text-xs"><span className="capitalize">{row.direction} · {row.won}-{row.count - row.won}</span><b>{Math.round(row.won / row.count * 100)}%</b></div>)}<div className="mt-3 rounded-xl bg-white/[.03] p-3 text-xs text-white/45"><b className="block text-white/70">Decisive leg hit rate</b>{decisiveLegs.length ? Math.round(winningLegs.length / decisiveLegs.length * 100) : 0}% across {decisiveLegs.length} won/lost legs</div></div></div></Panel> : null}
      {accuracy?.overall?.settled ? <Panel className="mt-5 p-5"><div className="text-[10px] font-bold uppercase tracking-[.18em] text-violet-200/55">All frozen recommendations</div><h3 className="mt-1 text-xl font-black">Where the model is right—and wrong</h3><p className="mt-1 text-xs leading-5 text-white/40">These are every deduplicated pre-kickoff offer Prop Lab considered, not only tickets you placed. A positive calibration gap means the group won more often than predicted; a negative gap means the model was overconfident.</p><div className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-4"><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl text-emerald-200">{accuracy.overall.correct}</b><small className="text-white/35">Correct offers</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl text-rose-200">{accuracy.overall.wrong}</b><small className="text-white/35">Wrong offers</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{Math.round(accuracy.overall.hitRate * 100)}%</b><small className="text-white/35">Weighted hit rate</small></div><div className="rounded-xl bg-white/[.04] p-3"><b className="block text-xl">{accuracy.overall.brierScore?.toFixed(3) ?? "—"}</b><small className="text-white/35">Brier score · lower is better</small></div></div><div className="mt-5 grid gap-6 xl:grid-cols-2"><div><div className="mb-2 text-[10px] font-bold uppercase text-white/35">Markets</div><div className="overflow-x-auto"><table className="w-full min-w-[520px] text-xs"><thead className="text-left uppercase text-white/30"><tr><th className="py-2">Market</th><th className="py-2 text-right">Right-wrong</th><th className="py-2 text-right">Actual/model</th><th className="py-2 text-right">Gap</th></tr></thead><tbody>{Object.entries(accuracy.markets || {}).map(([key, row]) => <tr key={key} className="border-t border-white/[.06]"><td className="py-2 font-bold text-white/70">{MARKETS[key] || key}</td><td className="py-2 text-right">{row.correct}-{row.wrong}</td><td className="py-2 text-right">{Math.round(row.hitRate * 100)}% / {Math.round(row.averagePredicted * 100)}%</td><td className={`py-2 text-right ${row.calibrationGap >= 0 ? "text-emerald-200" : "text-rose-200"}`}>{signedPct(row.calibrationGap)}</td></tr>)}</tbody></table></div></div><div><div className="mb-2 text-[10px] font-bold uppercase text-white/35">Position and direction</div>{Object.entries(accuracy.positions || {}).map(([key, row]) => <div key={key} className="grid grid-cols-[1fr_auto_auto] gap-3 border-t border-white/[.06] py-2 text-xs"><span>{key} · {row.groups} groups</span><span>{row.correct}-{row.wrong}</span><span className={row.calibrationGap >= 0 ? "text-emerald-200" : "text-rose-200"}>{signedPct(row.calibrationGap)}</span></div>)}<div className="mt-4">{Object.entries(accuracy.directions || {}).map(([key, row]) => <div key={key} className="grid grid-cols-[1fr_auto_auto] gap-3 border-t border-white/[.06] py-2 text-xs"><span className="capitalize">{key} · {row.groups} groups</span><span>{row.correct}-{row.wrong}</span><span className={row.calibrationGap >= 0 ? "text-emerald-200" : "text-rose-200"}>{signedPct(row.calibrationGap)}</span></div>)}</div></div></div><div className="mt-6 grid gap-6 xl:grid-cols-2"><div><div className="mb-2 text-[10px] font-bold uppercase text-white/35">Probability bands</div>{Object.entries(accuracy.probabilityBands || {}).map(([key, row]) => <div key={key} className="grid grid-cols-[1fr_auto_auto] gap-3 border-t border-white/[.06] py-2 text-xs"><span>{key} · {row.groups} groups</span><span>{row.correct}-{row.wrong}</span><span className={row.calibrationGap >= 0 ? "text-emerald-200" : "text-rose-200"}>{signedPct(row.calibrationGap)}</span></div>)}</div><div><div className="mb-2 text-[10px] font-bold uppercase text-white/35">Week-by-week</div>{Object.entries(accuracy.weeks || {}).map(([key, row]) => <div key={key} className="grid grid-cols-[1fr_auto_auto] gap-3 border-t border-white/[.06] py-2 text-xs"><span>{key} · {row.groups} groups</span><span>{row.correct}-{row.wrong}</span><span className={row.calibrationGap >= 0 ? "text-emerald-200" : "text-rose-200"}>{signedPct(row.calibrationGap)}</span></div>)}</div></div></Panel> : null}
      {settled.length ? <Panel className="mt-5 p-5"><h3 className="font-black">Ticket results by construction</h3><div className="mt-3 grid gap-5 md:grid-cols-2"><div><div className="mb-2 text-[10px] font-bold uppercase text-white/35">Leg count</div>{ticketBreakdown((ticket) => `${ticket.leg_count} legs`).map((row) => <div key={row.key} className="flex justify-between border-t border-white/[.06] py-2 text-xs"><span>{row.key} · {row.count} tickets</span><span>{Math.round(row.hitRate * 100)}%</span></div>)}</div><div><div className="mb-2 text-[10px] font-bold uppercase text-white/35">Same-game concentration</div>{ticketBreakdown(concentrationKey).map((row) => <div key={row.key} className="flex justify-between border-t border-white/[.06] py-2 text-xs"><span>{row.key} · {row.count} tickets</span><span>{Math.round(row.hitRate * 100)}%</span></div>)}</div></div></Panel> : null}
      {lostLegs.length ? <Panel className="mt-5 p-5"><div className="text-[10px] font-bold uppercase tracking-[.18em] text-rose-200/55">Loss diagnosis</div><h3 className="mt-1 text-xl font-black">Where tracked legs missed</h3><p className="mt-1 text-xs leading-5 text-white/40">This separates the market that failed from the size of the miss so future model reviews can distinguish close losses from major projection errors.</p><div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{lossBreakdown.map((row) => <div key={row.label} className="rounded-xl border border-white/[.07] bg-white/[.025] p-3"><b className="block text-sm">{row.label}</b><span className="mt-1 block text-xs text-white/40">{row.count} losing leg{row.count === 1 ? "" : "s"} · {row.averageMiss.toFixed(1)} average line miss</span></div>)}</div></Panel> : null}
      <Panel className="mt-5 overflow-hidden"><div className="border-b border-white/[.07] p-5"><div className="text-[10px] font-bold uppercase tracking-[.18em] text-emerald-200/55">Automatic settlement</div><h3 className="mt-1 text-xl font-black">Tracked ticket audit</h3><p className="mt-1 text-xs leading-5 text-white/40">Finalized NFL statistics grade every leg automatically. Missing or unfinished data remains pending; pushes and non-participation stay separate from losses.</p><div className="mt-4 flex flex-wrap gap-2">{["all", "won", "lost", "pending", "push", "void"].map((result) => <Toggle key={result} active={resultFilter === result} onClick={() => setResultFilter(result)}>{result === "all" ? `All (${saved.length})` : `${result[0].toUpperCase()}${result.slice(1)} (${saved.filter((ticket) => ticket.result === result).length})`}</Toggle>)}</div></div><div className="overflow-x-auto"><table className="w-full min-w-[980px] text-sm"><thead className="bg-white/[.04] text-left text-[10px] uppercase text-white/35"><tr><th className="p-3">Ticket</th><th className="p-3">Chance</th><th className="p-3">Odds</th><th className="p-3">Stake</th><th className="p-3">Automatic result</th><th className="p-3">Why / status</th></tr></thead><tbody>{filteredSaved.map((ticket) => { const trace = settlementTrace(ticket); const tone = trace.tone === "rose" ? "bg-rose-300/10 text-rose-100" : trace.tone === "emerald" ? "bg-emerald-300/10 text-emerald-100" : trace.tone === "cyan" ? "bg-cyan-300/10 text-cyan-100" : "bg-amber-300/10 text-amber-100"; return <tr key={ticket.ticket_id} className="border-t border-white/[.06] align-top"><td className="p-3"><b>{ticket.leg_count}-leg DraftKings</b><div className="text-xs text-white/35">Week {ticket.week} · {ticket.legs?.length || 0} legs</div></td><td className="p-3">{pct(ticket.model_probability)}</td><td className="p-3">{ticket.sportsbook_odds > 0 ? "+" : ""}{ticket.sportsbook_odds || "—"}{hasAdjustedPrice(ticket) ? <small className="mt-1 block text-[9px] text-amber-100/55">Final price may be adjusted</small> : null}</td><td className="p-3">${n(ticket.stake).toFixed(2)}</td><td className="p-3"><span className={`inline-flex rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${tone}`}>{ticket.result}</span></td><td className="max-w-[430px] p-3"><b className="text-xs text-white/75">{trace.headline}</b>{trace.details.length ? <ul className="mt-1 space-y-1 text-[10px] leading-4 text-white/42">{trace.details.slice(0, 5).map((detail, index) => <li key={`${ticket.ticket_id}:${index}`}>• {detail}</li>)}</ul> : null}</td></tr>; })}</tbody></table></div>{!filteredSaved.length ? <div className="p-6 text-center text-sm text-white/40">{saved.length ? `No ${resultFilter} tickets.` : `No structured tickets yet.${legacy.length ? ` ${legacy.length} legacy prop record${legacy.length === 1 ? " is" : "s are"} preserved.` : ""}`}</div> : null}</Panel>
    </>}<LineEditor editing={editing} options={editOptions} onClose={() => setEditing(null)} onSelect={applyLineEdit} /></main></>;
}
