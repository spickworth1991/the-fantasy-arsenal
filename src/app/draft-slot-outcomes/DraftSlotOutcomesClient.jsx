"use client";

import { useMemo, useState } from "react";
import { getDraftSlotForPick } from "../../lib/draftOrder";

const API = "https://api.sleeper.app/v1";
const number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const points = (settings = {}) => number(settings.fpts) + number(settings.fpts_decimal) / 100;
const ordinal = (value) => { const n = number(value); if (!n) return "—"; const mod100 = n % 100; const suffix = mod100 >= 11 && mod100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" })[n % 10] || "th"; return `${n}${suffix}`; };

async function getJson(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(response.status === 404 ? "Sleeper could not find that username or league." : `Sleeper returned HTTP ${response.status}.`);
  return response.json();
}

function bracketRosterIds(bracket = []) {
  const ids = new Set();
  for (const matchup of bracket) {
    for (const value of [matchup.t1, matchup.t2, matchup.w, matchup.l]) {
      if (value != null) ids.add(String(value));
    }
  }
  return ids;
}

function finalPlacementMap(winners = [], losers = [], playoffTeams = 0) {
  const placements = new Map();
  for (const matchup of winners) {
    const place = number(matchup.p);
    if (!place || matchup.w == null || matchup.l == null) continue;
    placements.set(String(matchup.w), place);
    placements.set(String(matchup.l), place + 1);
  }
  const playoffRosterIds = bracketRosterIds(winners);
  for (const matchup of losers) {
    const bracketPlace = number(matchup.p);
    if (!bracketPlace || matchup.w == null || matchup.l == null) continue;
    const place = bracketPlace > playoffTeams ? bracketPlace : playoffTeams + bracketPlace;
    if (!playoffRosterIds.has(String(matchup.w))) placements.set(String(matchup.w), place);
    if (!playoffRosterIds.has(String(matchup.l))) placements.set(String(matchup.l), place + 1);
  }
  return placements;
}

function draftSlotFor(roster, draft, draftPicks = []) {
  if (!draft) return null;
  const ownerId = String(roster.owner_id || "");
  const direct = draft.draft_order?.[ownerId];
  if (number(direct)) return number(direct);
  const slotMap = draft.slot_to_roster_id || draft.metadata?.slot_to_roster_id || {};
  const found = Object.entries(slotMap).find(([, rosterId]) => String(rosterId) === String(roster.roster_id));
  if (found) return number(found[0]);
  const rosterPick = draftPicks.find((pick) => String(pick.roster_id) === String(roster.roster_id));
  return number(rosterPick?.draft_slot) || null;
}

function pickPath(slot, teams, rounds, draftType, reversalRound) {
  const path = [];
  for (let pickNo = 1; pickNo <= teams * rounds; pickNo += 1) {
    if (getDraftSlotForPick(pickNo, teams, draftType, reversalRound) === slot) path.push(pickNo);
  }
  return path;
}

async function loadSeason(leagueId) {
  const league = await getJson(`${API}/league/${encodeURIComponent(leagueId)}`);
  const [users, rosters, drafts, winners, losers] = await Promise.all([
    getJson(`${API}/league/${leagueId}/users`), getJson(`${API}/league/${leagueId}/rosters`),
    getJson(`${API}/league/${leagueId}/drafts`).catch(() => []),
    getJson(`${API}/league/${leagueId}/winners_bracket`).catch(() => []),
    getJson(`${API}/league/${leagueId}/losers_bracket`).catch(() => []),
  ]);
  const userMap = new Map(users.map((user) => [String(user.user_id), user]));
  const standings = [...rosters].sort((a, b) => number(b.settings?.wins) - number(a.settings?.wins)
    || points(b.settings) - points(a.settings) || number(a.roster_id) - number(b.roster_id));
  const standingPlace = new Map(standings.map((roster, index) => [String(roster.roster_id), index + 1]));
  const playoffTeams = number(league.settings?.playoff_teams);
  const playoffRosterIds = bracketRosterIds(winners);
  const placements = finalPlacementMap(winners, losers, playoffTeams);
  const draft = [...drafts].sort((a, b) => Number(Boolean(b.status === "complete")) - Number(Boolean(a.status === "complete"))
    || number(b.settings?.rounds) - number(a.settings?.rounds) || Number(b.type === "snake") - Number(a.type === "snake"))[0] || null;
  const draftPicks = draft?.draft_id ? await getJson(`${API}/draft/${draft.draft_id}/picks`).catch(() => []) : [];
  const complete = ["complete", "post_season"].includes(String(league.status || "").toLowerCase()) && placements.size > 0;
  return {
    league, rows: rosters.map((roster) => {
      const user = userMap.get(String(roster.owner_id)) || {};
      const startPlace = standingPlace.get(String(roster.roster_id));
      const finalPlace = placements.get(String(roster.roster_id)) || null;
      const draftSlot = draftSlotFor(roster, draft, draftPicks);
      const teamCount = number(league.total_rosters) || rosters.length;
      const draftRounds = number(draft?.settings?.rounds);
      const reversalRound = number(draft?.settings?.reversal_round) || null;
      return {
        id: `${leagueId}:${roster.roster_id}`, leagueId: String(leagueId), leagueName: league.name || String(leagueId),
        season: String(league.season || ""), manager: user.display_name || user.username || `Roster ${roster.roster_id}`,
        username: user.username || "", avatar: user.avatar || "", rosterId: number(roster.roster_id), draftSlot,
        wins: number(roster.settings?.wins), losses: number(roster.settings?.losses), ties: number(roster.settings?.ties),
        pointsFor: points(roster.settings), playoffStartPlace: startPlace,
        madePlayoffs: winners.length ? playoffRosterIds.has(String(roster.roster_id)) : playoffTeams ? startPlace <= playoffTeams : null,
        finalPlace, seasonComplete: complete, draftType: draft?.type || "", draftStatus: draft?.status || "",
        reversalRound, teamCount, draftRounds, pickPath: draftSlot ? pickPath(draftSlot, teamCount, Math.min(5, draftRounds || 5), draft?.type || "snake", reversalRound) : [],
      };
    }),
  };
}

async function loadHistory(rootId, onProgress) {
  const seasons = [];
  const seen = new Set();
  let leagueId = String(rootId || "").trim();
  while (leagueId && !seen.has(leagueId) && seasons.length < 12) {
    seen.add(leagueId); onProgress?.(`Loading league ${leagueId}…`);
    let season;
    try { season = await loadSeason(leagueId); }
    catch (error) {
      if (!seasons.length) throw error;
      break;
    }
    seasons.push(season);
    const previous = String(season.league.previous_league_id || "").trim();
    leagueId = previous && previous !== "0" ? previous : "";
  }
  return seasons;
}

function Metric({ label, value, detail }) {
  return <div className="rounded-2xl border border-white/10 bg-white/[0.035] p-4"><div className="text-xs uppercase tracking-[.15em] text-white/40">{label}</div><div className="mt-1 text-2xl font-black text-cyan-100">{value}</div>{detail ? <div className="mt-1 text-xs text-white/35">{detail}</div> : null}</div>;
}

function DraftSlotResults({ comparing, cohortSlots, allSlots, latestSeason }) {
  const cards = comparing ? cohortSlots : allSlots.map(({ slot, summary }) => ({ slot, current: summary }));
  return <section className="mt-6 rounded-3xl border border-white/10 bg-slate-950/75 p-5"><div><h2 className="text-xl font-black">Results by draft slot</h2><p className="mt-1 text-sm text-white/40">{comparing ? `Prior seasons are grouped and compared directly with ${latestSeason}.` : "Every loaded league-season is combined into one sample for each draft slot."}</p></div><div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">{cards.map(({ slot, previous, current }) => { const metrics = [{ label: "Avg wins", prior: previous?.wins, now: current.wins, lowerBetter: false, percent: false }, { label: "Avg points", prior: previous?.points, now: current.points, lowerBetter: false, percent: false }, { label: "Final finish", prior: previous?.finish, now: current.finish, lowerBetter: true, percent: false }, { label: "Title rate", prior: previous?.titles, now: current.titles, lowerBetter: false, percent: true }]; return <div key={`result-${slot}`} className="overflow-hidden rounded-2xl border border-white/[.08] bg-white/[.03]"><div className="flex items-center justify-between border-b border-white/[.07] p-4"><span className="text-xl font-black text-cyan-100">Slot {slot}</span><span className="text-xs text-white/35">{comparing ? `Prior n=${previous.sample} · ${latestSeason} n=${current.sample}` : `n=${current.sample}`}</span></div><div className={`grid gap-x-2 p-4 text-sm ${comparing ? "grid-cols-[1.35fr_.8fr_.8fr_.8fr]" : "grid-cols-[1.35fr_.8fr]"}`}><b className="pb-2 text-xs uppercase text-white/30">Metric</b>{comparing ? <><b className="pb-2 text-right text-xs uppercase text-white/30">Prior</b><b className="pb-2 text-right text-xs uppercase text-cyan-100/60">{latestSeason}</b><b className="pb-2 text-right text-xs uppercase text-white/30">Change</b></> : <b className="pb-2 text-right text-xs uppercase text-cyan-100/60">All seasons</b>}{metrics.map((metric) => { const delta = comparing && metric.prior != null && metric.now != null ? metric.now - metric.prior : null; const improved = delta != null && (metric.lowerBetter ? delta < 0 : delta > 0); const format = (value) => value == null ? "—" : metric.percent ? `${Math.round(value * 100)}%` : value.toFixed(2); return <div key={metric.label} className="contents"><span className="border-t border-white/[.05] py-2 text-white/45">{metric.label}</span>{comparing ? <><b className="border-t border-white/[.05] py-2 text-right">{format(metric.prior)}</b><b className="border-t border-white/[.05] py-2 text-right text-cyan-50">{format(metric.now)}</b><b className={`border-t border-white/[.05] py-2 text-right ${delta == null || delta === 0 ? "text-white/30" : improved ? "text-emerald-200" : "text-rose-200"}`}>{delta == null ? "—" : delta === 0 ? "Same" : metric.percent ? `${delta > 0 ? "+" : ""}${Math.round(delta * 100)} pts` : `${delta > 0 ? "+" : ""}${delta.toFixed(2)}`}</b></> : <b className="border-t border-white/[.05] py-2 text-right text-cyan-50">{format(metric.now)}</b>}</div>; })}</div></div>; })}</div></section>;
}

export default function DraftSlotOutcomesClient() {
  const [username, setUsername] = useState("");
  const [leagueIdInput, setLeagueIdInput] = useState("");
  const [available, setAvailable] = useState([]);
  const [selected, setSelected] = useState(new Set());
  const [datasets, setDatasets] = useState([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState("season");
  const [resultsView, setResultsView] = useState("compare");

  const findUsername = async () => {
    if (!username.trim()) return;
    setBusy(true); setMessage("Finding Sleeper leagues…");
    try {
      const [user, state] = await Promise.all([getJson(`${API}/user/${encodeURIComponent(username.trim())}`), getJson(`${API}/state/nfl`)]);
      const season = number(state.season) || new Date().getFullYear();
      const seasonRows = await Promise.all(Array.from({ length: Math.min(10, season - 2016) }, (_, index) => season - index).map(async (year) => ({ year, leagues: await getJson(`${API}/user/${user.user_id}/leagues/nfl/${year}`).catch(() => []) })));
      const newest = seasonRows.find((row) => row.leagues.length)?.year || season;
      const current = seasonRows.find((row) => row.year === newest)?.leagues || [];
      const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const leagues = current.map((league) => ({ ...league, historyIds: seasonRows.flatMap((row) => row.leagues)
        .filter((candidate) => String(candidate.league_id) === String(league.league_id) || normalize(candidate.name) === normalize(league.name))
        .sort((a, b) => Number(b.season) - Number(a.season)).map((candidate) => String(candidate.league_id)) }));
      setAvailable(leagues.sort((a, b) => String(a.name).localeCompare(String(b.name))));
      setSelected(new Set()); setMessage(`Found ${leagues.length} leagues in ${newest}, with history searched back to ${Math.max(2017, season - 9)}. Select one or more.`);
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  };

  const loadBallsville = async () => {
    setBusy(true); setMessage("Loading the private Ballsville directory…");
    try {
      const [directoryResponse, statsResponse] = await Promise.all([fetch("/data/ballsville-leagues-2026.json", { cache: "no-store" }), fetch("/data/ballsville-stats-2026.json", { cache: "no-store" })]);
      const [data, stats] = await Promise.all([directoryResponse.json(), statsResponse.json()]);
      const teamByLeague = new Map((stats.teams || []).map((team) => [String(team.leagueId), team]));
      const modeNames = new Map((stats.modes || []).map((mode) => [String(mode.modeSlug), mode.title]));
      const rows = (data.leagueIds || []).map((league_id) => { const team = teamByLeague.get(String(league_id)); return { league_id: String(league_id), name: team?.leagueName || `Ballsville · ${league_id}`, season: data.season, modeSlug: team?.modeSlug || "other", modeTitle: modeNames.get(String(team?.modeSlug)) || team?.modeSlug || "Other" }; });
      setAvailable(rows); setSelected(new Set()); setMessage(`Loaded ${rows.length} Ballsville league IDs. Select the leagues you want to compare.`);
    } catch { setMessage("The Ballsville league directory is unavailable."); }
    finally { setBusy(false); }
  };

  const addDirectIds = () => {
    const ids = [...new Set(leagueIdInput.split(/[\s,]+/).map((value) => value.trim()).filter(Boolean))];
    setAvailable((current) => [...new Map([...current, ...ids.map((league_id) => ({ league_id, name: `League ${league_id}` }))].map((row) => [String(row.league_id), row])).values()]);
    setSelected((current) => new Set([...current, ...ids])); setMessage(`${ids.length} league ID${ids.length === 1 ? "" : "s"} ready to analyze.`);
  };

  const analyze = async () => {
    if (!selected.size) { setMessage("Select at least one league first."); return; }
    setBusy(true); setDatasets([]);
    try {
      const results = [];
      for (const leagueId of selected) {
        const selectedLeague = available.find((row) => String(row.league_id) === String(leagueId));
        const roots = selectedLeague?.historyIds?.length ? selectedLeague.historyIds : [leagueId];
        for (const root of roots) results.push(...await loadHistory(root, setMessage));
      }
      const unique = [...new Map(results.map((item) => [String(item.league.league_id), item])).values()];
      const seasons = new Set(unique.map((item) => String(item.league.season || "")));
      setResultsView(seasons.size > 1 ? "compare" : "all");
      setDatasets(unique); setMessage(`Compared ${unique.length} league-season${unique.length === 1 ? "" : "s"} across ${selected.size} current league${selected.size === 1 ? "" : "s"}.`);
    } catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  };

  const rows = useMemo(() => datasets.flatMap((dataset) => dataset.rows), [datasets]);
  const modeGroups = useMemo(() => Object.values(available.reduce((groups, league) => { if (!league.modeSlug) return groups; const key = league.modeSlug; groups[key] ||= { slug: key, title: league.modeTitle || key, ids: [] }; groups[key].ids.push(String(league.league_id)); return groups; }, {})).sort((a, b) => a.title.localeCompare(b.title)), [available]);
  const sortedRows = useMemo(() => [...rows].sort((a, b) => {
    if (sort === "slot") return number(a.draftSlot || 999) - number(b.draftSlot || 999) || Number(b.season) - Number(a.season);
    if (sort === "record") return (b.wins - b.losses) - (a.wins - a.losses) || b.pointsFor - a.pointsFor;
    if (sort === "finish") return number(a.finalPlace || 999) - number(b.finalPlace || 999);
    return Number(b.season) - Number(a.season) || a.leagueName.localeCompare(b.leagueName) || number(a.playoffStartPlace) - number(b.playoffStartPlace);
  }), [rows, sort]);
  const completed = rows.filter((row) => row.finalPlace);
  const latestSeason = Math.max(0, ...rows.map((row) => number(row.season)));
  const currentRows = rows.filter((row) => number(row.season) === latestSeason);
  const previousRows = rows.filter((row) => number(row.season) < latestSeason);
  const cohortSummary = (sample) => ({ sample: sample.length,
    wins: sample.length ? sample.reduce((sum, row) => sum + row.wins, 0) / sample.length : null,
    points: sample.length ? sample.reduce((sum, row) => sum + row.pointsFor, 0) / sample.length : null,
    start: sample.length ? sample.reduce((sum, row) => sum + row.playoffStartPlace, 0) / sample.length : null,
    playoffs: sample.length ? sample.filter((row) => row.madePlayoffs).length / sample.length : null,
    finish: sample.some((row) => row.finalPlace) ? sample.filter((row) => row.finalPlace).reduce((sum, row) => sum + row.finalPlace, 0) / sample.filter((row) => row.finalPlace).length : null,
    titles: sample.some((row) => row.finalPlace) ? sample.filter((row) => row.finalPlace === 1).length / sample.filter((row) => row.finalPlace).length : null });
  const currentSummary = cohortSummary(currentRows), previousSummary = cohortSummary(previousRows);
  const cohortSlots = [...new Set(rows.map((row) => row.draftSlot).filter(Boolean))].sort((a, b) => a - b).map((slot) => ({
    slot, current: cohortSummary(currentRows.filter((row) => row.draftSlot === slot)), previous: cohortSummary(previousRows.filter((row) => row.draftSlot === slot)),
    currentPath: currentRows.find((row) => row.draftSlot === slot)?.pickPath || [],
    previousPath: previousRows.find((row) => row.draftSlot === slot)?.pickPath || [],
  }));
  const allSlots = [...new Set(rows.map((row) => row.draftSlot).filter(Boolean))].sort((a, b) => a - b).map((slot) => ({ slot, summary: cohortSummary(rows.filter((row) => row.draftSlot === slot)) }));
  const canCompare = previousRows.length > 0 && currentRows.length > 0;
  const comparing = canCompare && resultsView === "compare";
  const detectedReversal = [...new Set(currentRows.map((row) => row.reversalRound).filter(Boolean))];
  const champions = completed.filter((row) => row.finalPlace === 1);
  const championsWithSlots = champions.filter((row) => row.draftSlot);
  const championAverageSlot = championsWithSlots.length ? championsWithSlots.reduce((sum, row) => sum + number(row.draftSlot), 0) / championsWithSlots.length : null;
  const bestSlot = [...Array(Math.max(0, ...rows.map((row) => number(row.draftSlot))))].map((_, index) => index + 1).map((slot) => {
    const sample = completed.filter((row) => row.draftSlot === slot); return { slot, sample: sample.length, average: sample.length ? sample.reduce((sum, row) => sum + row.finalPlace, 0) / sample.length : null };
  }).filter((row) => row.sample).sort((a, b) => a.average - b.average)[0];

  return <main className="min-h-screen bg-[radial-gradient(circle_at_15%_0%,rgba(34,211,238,.13),transparent_35%),radial-gradient(circle_at_90%_15%,rgba(139,92,246,.14),transparent_32%),#050914] px-4 py-8 text-white sm:px-6 lg:px-10">
    <div className="mx-auto max-w-[1500px]">
      <header className="rounded-[2rem] border border-white/10 bg-slate-950/75 p-6 shadow-2xl shadow-black/30 sm:p-8">
        <div className="text-sm font-bold uppercase tracking-[.25em] text-cyan-200/60">Private league research</div>
        <h1 className="mt-2 text-3xl font-black sm:text-5xl">Draft Slot Outcomes</h1>
        <p className="mt-3 max-w-3xl text-base leading-7 text-white/55">Compare where every manager drafted with their regular-season record, standing when the playoffs began, and final finish. Historical seasons are followed automatically through Sleeper’s league chain.</p>
      </header>

      <section className="mt-6 grid gap-5 xl:grid-cols-3">
        <div className="rounded-3xl border border-white/10 bg-slate-950/70 p-5"><h2 className="text-lg font-black">Find by username</h2><p className="mt-1 text-sm text-white/40">Load the user’s current Sleeper leagues, then select several.</p><div className="mt-4 flex gap-2"><input value={username} onChange={(event) => setUsername(event.target.value)} onKeyDown={(event) => event.key === "Enter" && findUsername()} placeholder="Sleeper username" className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/25 px-3 py-3 text-base outline-none focus:border-cyan-300/40"/><button onClick={findUsername} disabled={busy} className="rounded-xl bg-cyan-300/15 px-4 text-sm font-black text-cyan-50 disabled:opacity-40">Find</button></div></div>
        <div className="rounded-3xl border border-white/10 bg-slate-950/70 p-5"><h2 className="text-lg font-black">Enter league IDs</h2><p className="mt-1 text-sm text-white/40">Paste one ID or several separated by commas or spaces.</p><div className="mt-4 flex gap-2"><input value={leagueIdInput} onChange={(event) => setLeagueIdInput(event.target.value)} placeholder="League ID(s)" className="min-w-0 flex-1 rounded-xl border border-white/10 bg-black/25 px-3 py-3 text-base outline-none focus:border-violet-300/40"/><button onClick={addDirectIds} className="rounded-xl bg-violet-300/15 px-4 text-sm font-black text-violet-50">Add</button></div></div>
        <div className="rounded-3xl border border-white/10 bg-slate-950/70 p-5"><h2 className="text-lg font-black">Ballsville leagues</h2><p className="mt-1 text-sm text-white/40">Open the local directory and choose any combination.</p><button onClick={loadBallsville} disabled={busy} className="mt-4 w-full rounded-xl bg-amber-300/15 px-4 py-3 text-sm font-black text-amber-50 disabled:opacity-40">Load Ballsville directory</button></div>
      </section>

      {available.length ? <section className="mt-5 rounded-3xl border border-white/10 bg-slate-950/70 p-5"><div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-black">Select leagues</h2><p className="text-sm text-white/40">{selected.size} of {available.length} selected</p></div><div className="flex gap-2"><button onClick={() => setSelected(new Set(available.map((row) => String(row.league_id))))} className="rounded-lg bg-white/[.06] px-3 py-2 text-sm font-bold">Select all</button><button onClick={() => setSelected(new Set())} className="rounded-lg bg-white/[.06] px-3 py-2 text-sm font-bold">Clear</button><button onClick={analyze} disabled={busy || !selected.size} className="rounded-lg bg-emerald-300/15 px-4 py-2 text-sm font-black text-emerald-50 disabled:opacity-40">Compare selected</button></div></div>{modeGroups.length ? <div className="mt-4 rounded-2xl border border-amber-300/10 bg-amber-300/[.035] p-4"><div className="text-xs font-black uppercase tracking-[.15em] text-amber-100/65">Select whole game modes</div><div className="mt-3 flex flex-wrap gap-2">{modeGroups.map((mode) => { const selectedCount = mode.ids.filter((id) => selected.has(id)).length; const allSelected = selectedCount === mode.ids.length; return <button key={mode.slug} onClick={() => setSelected((current) => { const next = new Set(current); mode.ids.forEach((id) => allSelected ? next.delete(id) : next.add(id)); return next; })} className={`rounded-xl border px-3 py-2 text-left text-sm ${allSelected ? "border-amber-300/30 bg-amber-300/10 text-amber-50" : "border-white/10 bg-white/[.035] text-white/65"}`}><b>{mode.title}</b><span className="ml-2 text-xs opacity-55">{selectedCount}/{mode.ids.length}</span></button>; })}</div></div> : null}<div className="mt-4 grid max-h-72 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-3">{available.map((league) => { const active = selected.has(String(league.league_id)); return <button key={league.league_id} onClick={() => setSelected((current) => { const next = new Set(current); active ? next.delete(String(league.league_id)) : next.add(String(league.league_id)); return next; })} className={`rounded-xl border p-3 text-left ${active ? "border-cyan-300/35 bg-cyan-300/[.08]" : "border-white/[.07] bg-white/[.025]"}`}><span className="block truncate text-sm font-bold">{league.name || league.league_id}</span><span className="mt-1 block text-xs text-white/35">{league.modeTitle ? `${league.modeTitle} · ` : ""}{league.season || "Current"} · {league.league_id}</span></button>; })}</div></section> : null}

      {message ? <div className="mt-5 rounded-2xl border border-amber-300/15 bg-amber-300/[.06] p-4 text-sm text-amber-50/80">{busy ? "Working · " : ""}{message}</div> : null}

      {rows.length ? <>
        <section className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Metric label="League seasons" value={datasets.length}/><Metric label="Manager seasons" value={rows.length}/><Metric label="Champion average slot" value={championAverageSlot ? championAverageSlot.toFixed(1) : "—"} detail={`${champions.length} completed champion${champions.length === 1 ? "" : "s"}`}/><Metric label="Best average finish" value={bestSlot ? `Slot ${bestSlot.slot}` : "—"} detail={bestSlot ? `${bestSlot.average.toFixed(2)} average · ${bestSlot.sample} seasons` : "No completed seasons"}/></section>
        {canCompare ? <section className="mt-6 rounded-3xl border border-white/10 bg-slate-950/70 p-3"><div className="flex flex-wrap items-center gap-2"><span className="px-2 text-sm font-bold text-white/50">Results view</span><button onClick={() => setResultsView("compare")} className={`rounded-xl px-4 py-2 text-sm font-black ${comparing ? "bg-cyan-300/15 text-cyan-50" : "bg-white/[.05] text-white/50"}`}>{latestSeason} vs prior</button><button onClick={() => setResultsView("all")} className={`rounded-xl px-4 py-2 text-sm font-black ${!comparing ? "bg-cyan-300/15 text-cyan-50" : "bg-white/[.05] text-white/50"}`}>All seasons combined</button></div></section> : null}
        {comparing ? <section className="mt-6 rounded-3xl border border-cyan-300/15 bg-slate-950/80 p-5"><div className="flex flex-wrap items-end justify-between gap-3"><div><div className="text-sm font-bold uppercase tracking-[.18em] text-cyan-200/60">Actual draft-order change</div><h2 className="mt-1 text-2xl font-black">Every slot’s Round 1–5 pick path</h2><p className="mt-1 text-sm text-white/40">Negative shifts mean the current 3RR format gives that slot an earlier overall pick than the prior format.</p></div><div className="rounded-xl bg-cyan-300/[.07] px-3 py-2 text-sm font-bold text-cyan-100">{detectedReversal.length ? `Reversal begins Round ${detectedReversal.join(", ")}` : "No reversal setting detected"}</div></div><div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3">{cohortSlots.map(({ slot, previousPath, currentPath }) => { const shifts = [2, 3, 4].map((index) => currentPath[index] != null && previousPath[index] != null ? currentPath[index] - previousPath[index] : null); return <div key={`path-${slot}`} className="rounded-2xl border border-white/[.08] bg-white/[.03] p-4"><div className="flex items-center justify-between"><b className="text-lg text-cyan-100">Slot {slot}</b><span className="text-xs text-white/35">overall pick numbers</span></div><div className="mt-3 grid grid-cols-[70px_1fr] gap-2 text-sm"><span className="text-white/40">Prior</span><b>{previousPath.slice(0, 5).map((pick, index) => `R${index + 1} #${pick}`).join(" · ") || "—"}</b><span className="text-white/40">Current</span><b>{currentPath.slice(0, 5).map((pick, index) => `R${index + 1} #${pick}`).join(" · ") || "—"}</b></div><div className="mt-3 flex flex-wrap gap-2">{shifts.map((shift, index) => <span key={index} className={`rounded-lg px-2 py-1 text-xs font-bold ${shift == null || shift === 0 ? "bg-white/[.05] text-white/35" : shift < 0 ? "bg-emerald-300/10 text-emerald-100" : "bg-rose-300/10 text-rose-100"}`}>R{index + 3}: {shift == null ? "—" : shift === 0 ? "same" : `${shift > 0 ? "+" : ""}${shift} picks`}</span>)}</div></div>; })}</div></section> : null}
        {comparing ? <section className="mt-6 overflow-hidden rounded-3xl border border-violet-300/15 bg-slate-950/80"><div className="border-b border-white/10 p-5"><div className="text-sm font-bold uppercase tracking-[.18em] text-violet-200/60">Grouped comparison</div><h2 className="mt-1 text-2xl font-black">Previous leagues vs. {latestSeason}{detectedReversal.length ? ` · reversal round ${detectedReversal.join(", ")}` : ""}</h2><p className="mt-1 text-sm text-white/40">All selected seasons before {latestSeason} are combined into one baseline cohort. The latest season remains its own comparison cohort.</p></div><div className="grid gap-4 p-5 lg:grid-cols-2"><div className="rounded-2xl border border-white/10 bg-white/[.03] p-5"><div className="text-sm font-black text-white/60">Previous leagues · grouped</div><div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4"><Metric label="Teams" value={previousSummary.sample}/><Metric label="Avg wins" value={previousSummary.wins?.toFixed(2) || "—"}/><Metric label="Avg points" value={previousSummary.points?.toFixed(2) || "—"}/><Metric label="Avg final finish" value={previousSummary.finish?.toFixed(2) || "—"}/></div></div><div className="rounded-2xl border border-cyan-300/20 bg-cyan-300/[.045] p-5"><div className="text-sm font-black text-cyan-100">{latestSeason} · current format</div><div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4"><Metric label="Teams" value={currentSummary.sample}/><Metric label="Avg wins" value={currentSummary.wins?.toFixed(2) || "—"}/><Metric label="Avg points" value={currentSummary.points?.toFixed(2) || "—"}/><Metric label="Avg final finish" value={currentSummary.finish?.toFixed(2) || "—"}/></div></div></div><div className="overflow-x-auto border-t border-white/10"><table className="w-full min-w-[900px] text-sm"><thead className="bg-white/[.035] text-left text-xs uppercase tracking-wider text-white/35"><tr><th className="p-4">Draft slot</th><th>Prior avg wins</th><th>{latestSeason} avg wins</th><th>Win difference</th><th>Prior avg points</th><th>{latestSeason} avg points</th><th>Points difference</th><th>Finish difference</th></tr></thead><tbody>{cohortSlots.map(({ slot, previous, current }) => { const winDelta = current.wins != null && previous.wins != null ? current.wins - previous.wins : null; const rankDelta = current.points != null && previous.points != null ? current.points - previous.points : null; const playoffDelta = current.finish != null && previous.finish != null ? current.finish - previous.finish : null; return <tr key={slot} className="border-t border-white/[.06]"><td className="p-4 font-black text-cyan-100">Slot {slot}</td><td>{previous.wins?.toFixed(2) || "—"}</td><td>{current.wins?.toFixed(2) || "—"}</td><td className={winDelta == null ? "text-white/30" : winDelta >= 0 ? "text-emerald-200" : "text-rose-200"}>{winDelta == null ? "—" : `${winDelta >= 0 ? "+" : ""}${winDelta.toFixed(2)}`}</td><td>{previous.points?.toFixed(2) || "—"}</td><td>{current.points?.toFixed(2) || "—"}</td><td className={rankDelta == null ? "text-white/30" : rankDelta >= 0 ? "text-emerald-200" : "text-rose-200"}>{rankDelta == null ? "—" : `${rankDelta >= 0 ? "+" : ""}${rankDelta.toFixed(2)}`}</td><td className={playoffDelta == null ? "text-white/30" : playoffDelta <= 0 ? "text-emerald-200" : "text-rose-200"}>{playoffDelta == null ? "—" : `${playoffDelta >= 0 ? "+" : ""}${playoffDelta.toFixed(2)}`}</td></tr>; })}</tbody></table></div></section> : null}
        <DraftSlotResults comparing={comparing} cohortSlots={cohortSlots} allSlots={allSlots} latestSeason={latestSeason}/>
        <section className="mt-6 overflow-hidden rounded-3xl border border-white/10 bg-slate-950/75"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 p-5"><div><h2 className="text-xl font-black">All outcomes</h2><p className="text-sm text-white/40">Final place remains open for active seasons.</p></div><select value={sort} onChange={(event) => setSort(event.target.value)} className="rounded-xl border border-white/10 bg-slate-900 px-3 py-2.5 text-sm"><option value="season">Season and league</option><option value="slot">Draft slot</option><option value="record">Best record</option><option value="finish">Final finish</option></select></div><div className="overflow-x-auto"><table className="w-full min-w-[1050px] text-sm"><thead className="bg-white/[.035] text-left text-xs uppercase tracking-wider text-white/35"><tr><th className="p-4">Season</th><th>League</th><th>Manager</th><th>Draft slot</th><th>Record</th><th>Points</th><th>At playoffs</th><th>Qualified</th><th>Final place</th></tr></thead><tbody>{sortedRows.map((row) => <tr key={row.id} className="border-t border-white/[.06] hover:bg-white/[.025]"><td className="p-4 font-bold">{row.season}</td><td><div className="max-w-64 truncate font-semibold">{row.leagueName}</div><div className="text-xs text-white/25">{row.leagueId}</div></td><td>{row.manager}{row.username ? <div className="text-xs text-white/30">@{row.username}</div> : null}</td><td className="font-black text-cyan-100">{ordinal(row.draftSlot)}</td><td>{row.wins}-{row.losses}{row.ties ? `-${row.ties}` : ""}</td><td>{row.pointsFor.toFixed(2)}</td><td>{ordinal(row.playoffStartPlace)}</td><td>{row.madePlayoffs == null ? "—" : row.madePlayoffs ? <span className="text-emerald-200">Yes</span> : <span className="text-white/35">No</span>}</td><td className="font-black text-amber-100">{row.finalPlace ? ordinal(row.finalPlace) : <span className="font-normal text-white/30">In progress</span>}</td></tr>)}</tbody></table></div></section>
      </> : null}
    </div>
  </main>;
}
