"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Navbar from "../../components/Navbar";
import BackgroundParticles from "../../components/BackgroundParticles";
import { accountAvatar, useArsenalAccount } from "../../context/ArsenalAccountContext";

const pct = (record) => ((Number(record?.wins || 0) + Number(record?.ties || 0) * .5) / Math.max(1, Number(record?.wins || 0) + Number(record?.losses || 0) + Number(record?.ties || 0))) * 100;
function Panel({ children, className = "" }) { return <section className={`rounded-[28px] border border-white/10 bg-gradient-to-b from-slate-900/95 to-slate-950/90 ${className}`}>{children}</section>; }

export default function LeaderboardClient() {
  const { account, isConnected, refreshRecord } = useArsenalAccount();
  const [rows, setRows] = useState([]), [season, setSeason] = useState(new Date().getFullYear());
  const [loading, setLoading] = useState(true), [message, setMessage] = useState("");
  const [ranking, setRanking] = useState("season"), [minimumGames, setMinimumGames] = useState(0);
  const [recordsUpdatedAt, setRecordsUpdatedAt] = useState(0), [ballsvilleOnly, setBallsvilleOnly] = useState(false);

  useEffect(() => { try { setBallsvilleOnly(localStorage.getItem("arsenal-leaderboard:ballsville-only") === "1"); } catch {} }, []);
  useEffect(() => {
    try { localStorage.setItem("arsenal-leaderboard:ballsville-only", ballsvilleOnly ? "1" : "0"); } catch {}
    if (ballsvilleOnly) setRanking("season");
  }, [ballsvilleOnly]);

  const recordFor = (row, career = false) => ballsvilleOnly && !career ? row.ballsvilleRecord || {} : career ? row.career || {} : row.record || {};
  const hasBallsvilleRecord = (row) => Number(row.ballsvilleRecord?.season) === Number(season) && Number(row.ballsvilleRecord?.updatedAt || 0) > 0 && Number(row.ballsvilleRecord?.leagues || 0) > 0;
  const games = (row, career = false) => { const record = recordFor(row, career); return Number(record?.wins || 0) + Number(record?.losses || 0) + Number(record?.ties || 0); };
  const sortedRows = useMemo(() => [...rows]
    .filter((row) => !ballsvilleOnly || row.ballsvilleMember)
    .filter((row) => minimumGames === 0 || games(row, ranking !== "season") >= minimumGames)
    .sort((a, b) => {
      if (ballsvilleOnly && hasBallsvilleRecord(a) !== hasBallsvilleRecord(b)) return hasBallsvilleRecord(a) ? -1 : 1;
      if (ranking === "championships") return Number(b.career?.championships || 0) - Number(a.career?.championships || 0) || pct(b.career) - pct(a.career);
      if (ranking === "playoffs") return Number(b.career?.playoffs || 0) - Number(a.career?.playoffs || 0) || pct(b.career) - pct(a.career);
      if (ranking === "points") return Number(b.career?.points || 0) / Math.max(1, games(b, true)) - Number(a.career?.points || 0) / Math.max(1, games(a, true));
      if (ranking === "career") return pct(b.career) - pct(a.career) || games(b, true) - games(a, true);
      return pct(recordFor(b)) - pct(recordFor(a)) || games(b) - games(a);
    }), [rows, minimumGames, ranking, ballsvilleOnly, season]);
  const pendingBallsville = ballsvilleOnly ? sortedRows.filter((row) => !hasBallsvilleRecord(row)).length : 0;

  const load = async () => {
    setLoading(true);
    try {
      const response = await fetch("/api/arsenal/leaderboard", { cache: "no-store" });
      if (!response.ok) throw new Error(await response.text());
      const result = await response.json(), accounts = result.accounts || [];
      setRows(accounts); setRecordsUpdatedAt(Math.max(0, ...accounts.map((row) => Number(row.record?.updatedAt || 0))));
      setSeason(result.season || new Date().getFullYear());
    } catch (error) { setMessage(error.message || "Leaderboard unavailable."); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { if (account?.record?.updatedAt) load(); }, [account?.record?.updatedAt]);
  const refresh = async () => {
    setMessage("");
    try { await refreshRecord(); await load(); setMessage(`Your verified ${ballsvilleOnly ? "Ballsville " : ""}record and leaderboard position were refreshed.`); }
    catch (error) { setMessage(error.message || "Record refresh failed."); }
  };

  return <main className="min-h-screen text-white"><BackgroundParticles /><Navbar pageTitle="Manager Leaderboard" /><div className="mx-auto max-w-6xl px-4 pb-20 pt-20">
    <header className="overflow-hidden rounded-[34px] border border-emerald-300/15 bg-[radial-gradient(circle_at_88%_0%,rgba(16,185,129,.2),transparent_38%),radial-gradient(circle_at_5%_100%,rgba(139,92,246,.16),transparent_34%),linear-gradient(145deg,rgba(15,23,42,.98),rgba(2,6,23,.96))] p-5 sm:p-8">
      <div className="text-[10px] font-bold uppercase tracking-[.28em] text-emerald-200/60">Verified portfolio performance</div><h1 className="mt-2 text-3xl font-black sm:text-5xl">Arsenal Manager Leaderboard</h1>
      <p className="mt-3 max-w-3xl text-sm leading-6 text-white/48">{ballsvilleOnly ? "Compare verified current-season performance from Ballsville leagues only." : "Compare current and all-time verified Sleeper performance."} Minimum-game thresholds prevent tiny samples from controlling the standings.</p>
      <div className="mt-5 flex flex-wrap gap-2"><span className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-2 text-xs text-white/55">{season} season</span><span className="rounded-full border border-white/10 bg-white/[0.04] px-3 py-2 text-xs text-white/55">{sortedRows.length} qualified managers</span>
        {ballsvilleOnly ? <span className="rounded-full border border-violet-300/15 bg-violet-300/[0.08] px-3 py-2 text-xs font-black text-violet-100">Ballsville records</span> : null}{pendingBallsville ? <span className="rounded-full border border-amber-300/15 bg-amber-300/[0.08] px-3 py-2 text-xs text-amber-100">{pendingBallsville} indexing</span> : null}
        {recordsUpdatedAt ? <span className="cursor-help rounded-full border border-cyan-300/15 bg-cyan-300/[0.06] px-3 py-2 text-xs text-cyan-100/70" title="Records update after Sleeper finalizes the fantasy week.">Records checked {new Date(recordsUpdatedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ⓘ</span> : null}
        {isConnected ? <button type="button" onClick={refresh} className="rounded-full bg-emerald-300/10 px-4 py-2 text-xs font-black text-emerald-100">Refresh my record</button> : null}</div>
      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <select value={ranking} onChange={(event) => setRanking(event.target.value)} className="rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-xs"><option value="season">Current-season win percentage</option>{!ballsvilleOnly ? <option value="career">All-time win percentage</option> : null}{!ballsvilleOnly ? <option value="championships">Championships</option> : null}{!ballsvilleOnly ? <option value="playoffs">Playoff finishes</option> : null}{!ballsvilleOnly ? <option value="points">Career points per game</option> : null}</select>
        <select value={minimumGames} onChange={(event) => setMinimumGames(Number(event.target.value))} className="rounded-xl border border-white/10 bg-slate-950 px-3 py-2 text-xs"><option value="0">No game minimum</option><option value="5">Minimum 5 games</option><option value="25">Minimum 25 games</option><option value="50">Minimum 50 games</option></select>
        <button type="button" role="switch" aria-checked={ballsvilleOnly} onClick={() => setBallsvilleOnly((value) => !value)} className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs font-black transition ${ballsvilleOnly ? "border-violet-300/30 bg-violet-300/15 text-violet-50" : "border-white/10 bg-slate-950 text-white/55"}`}>Ballsville leagues only<span className={`relative h-5 w-9 rounded-full transition ${ballsvilleOnly ? "bg-violet-300" : "bg-white/15"}`}><span className={`absolute top-0.5 h-4 w-4 rounded-full bg-slate-950 transition ${ballsvilleOnly ? "left-[18px]" : "left-0.5"}`} /></span></button>
      </div>{ballsvilleOnly ? <p className="mt-3 text-[10px] text-violet-100/45">Ballsville membership comes from the saved season league directory. All-time titles and career rankings remain in the all-leagues view.</p> : null}
    </header>
    {message ? <div className="mt-4 rounded-2xl border border-cyan-300/15 bg-cyan-300/[0.05] p-4 text-sm text-cyan-100">{message}</div> : null}
    {loading ? <div className="mt-5 rounded-2xl bg-white/[0.04] p-5 text-sm text-white/45">Loading verified records...</div> : <div className="mt-5 space-y-3">{sortedRows.map((row, index) => {
      const record = ranking === "season" ? recordFor(row) : row.career || {}, recordReady = !ballsvilleOnly || hasBallsvilleRecord(row);
      const primary = !recordReady ? "—" : ranking === "championships" ? row.career?.championships || 0 : ranking === "playoffs" ? row.career?.playoffs || 0 : ranking === "points" ? (Number(row.career?.points || 0) / Math.max(1, games(row, true))).toFixed(1) : `${pct(record).toFixed(1)}%`;
      return <Link key={row.accountId} href={`/managers/${row.accountId}`} className="block transition hover:-translate-y-0.5"><Panel className={`p-4 ${row.accountId === account?.accountId ? "border-cyan-300/25" : ""}`}><div className="grid grid-cols-[46px_52px_minmax(0,1fr)_72px] items-center gap-3 sm:grid-cols-[54px_58px_minmax(0,1fr)_90px_90px_90px]">
        <div className={`grid h-11 w-11 place-items-center rounded-xl text-sm font-black ${index < 3 ? "bg-amber-300/10 text-amber-100" : "bg-white/[0.04] text-white/45"}`}>#{index + 1}</div><div className="grid h-12 w-12 place-items-center overflow-hidden rounded-2xl border border-white/10 bg-black/20"><img src={accountAvatar(row)} alt="" className="h-9 w-9 object-contain" /></div>
        <div className="min-w-0"><div className="truncate font-black">{row.displayName}</div><div className="mt-1 truncate text-[10px] text-white/32">@{row.sleeperUsername}{row.favoriteTeam ? ` · ${row.favoriteTeam}` : ""} · {row.fantasyStyle}{ballsvilleOnly ? ` · ${row.ballsvilleRecord?.leagues || 0} Ballsville leagues` : ""}</div></div>
        <div className="text-right"><div className="text-xl font-black text-emerald-100">{primary}</div><div className="text-[8px] uppercase text-white/25">{recordReady ? ranking === "championships" ? "Titles" : ranking === "playoffs" ? "Playoffs" : ranking === "points" ? "Pts/game" : "Win rate" : "Indexing"}</div></div><div className="hidden text-right sm:block"><div className="font-black">{recordReady ? `${record.wins || 0}-${record.losses || 0}` : "—"}</div><div className="text-[8px] uppercase text-white/25">Record</div></div><div className="hidden text-right sm:block"><div className="font-black">{recordReady ? games(row, ranking !== "season") : "—"}</div><div className="text-[8px] uppercase text-white/25">Games</div></div>
      </div></Panel></Link>;
    })}{!sortedRows.length ? <Panel className="p-8 text-center"><h2 className="text-xl font-black">{ballsvilleOnly ? "Ballsville records are being indexed" : "No profiles meet this threshold yet"}</h2><p className="mt-2 text-sm text-white/40">{ballsvilleOnly ? "The next leaderboard refresh will add Ballsville-only records for participating managers." : "Managers appear after refreshing their verified record or career résumé and enabling leaderboard visibility."}</p></Panel> : null}</div>}
  </div></main>;
}
