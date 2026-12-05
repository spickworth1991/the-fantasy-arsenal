export const runtime = "edge";

import { NextResponse } from "next/server";
import { arsenalDb, authenticateArsenal, ensureArsenalSchema } from "../../../../lib/arsenalAccountServer";

async function context(request) {
  const db = arsenalDb();
  await ensureArsenalSchema(db);
  const account = await authenticateArsenal(request, db);
  if (!account) return { response: new NextResponse("Unauthorized.", { status: 401 }) };
  await db.prepare(`CREATE TABLE IF NOT EXISTS arsenal_dfs_slates (
    slate_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, slate_hash TEXT NOT NULL,
    format TEXT NOT NULL, season INTEGER, week INTEGER, name TEXT, lock_at TEXT,
    model_build_id TEXT, slate_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS arsenal_dfs_slates_account ON arsenal_dfs_slates(account_id,updated_at DESC)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS arsenal_dfs_lineups (
    lineup_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, slate_id TEXT NOT NULL,
    format TEXT NOT NULL, kind TEXT NOT NULL, rank_index INTEGER, lineup_json TEXT NOT NULL,
    entered INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  )`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS arsenal_dfs_lineups_account ON arsenal_dfs_lineups(account_id,created_at DESC)`).run();
  await db.prepare(`CREATE TABLE IF NOT EXISTS arsenal_dfs_results (
    result_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, slate_id TEXT,
    contest_name TEXT, entry_count INTEGER, result_json TEXT NOT NULL,
    imported_at INTEGER NOT NULL
  )`).run();
  await db.prepare(`CREATE INDEX IF NOT EXISTS arsenal_dfs_results_account ON arsenal_dfs_results(account_id,imported_at DESC)`).run();
  return { db, account };
}

const jsonSize = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
const cleanFormat = (value) => value === "showdown" ? "showdown" : "classic";

async function readHistory(request, season) {
  const url = request.nextUrl.clone();
  url.pathname = `/stats/history/${season}/sleeper.json`; url.search = "";
  try { const response = await fetch(url.toString(), { cache: "no-store" }); return response.ok ? response.json() : null; } catch { return null; }
}
const n = (value) => Number(value || 0);
function actualDraftKingsPoints(stats, position) {
  if (!stats) return null;
  if (position === "K") return n(stats.fgm_0_19) * 3 + n(stats.fgm_20_29) * 3 + n(stats.fgm_30_39) * 3 + n(stats.fgm_40_49) * 4 + (n(stats.fgm_50p) || n(stats.fgm_50_59) + n(stats.fgm_60p)) * 5 + n(stats.xpm);
  if (position === "DST") {
    const allowed = n(stats.pts_allow);
    const allowedPoints = allowed <= 0 ? 10 : allowed <= 6 ? 7 : allowed <= 13 ? 4 : allowed <= 20 ? 1 : allowed <= 27 ? 0 : allowed <= 34 ? -1 : -4;
    const touchdowns = n(stats.def_td) || n(stats.int_ret_td) + n(stats.fum_ret_td) + n(stats.def_st_td) + n(stats.def_pr_td) + n(stats.def_kr_td);
    return n(stats.sack) + n(stats.int) * 2 + n(stats.fum_rec) * 2 + touchdowns * 6 + n(stats.safe) * 2 + n(stats.blk_kick) * 2 + n(stats.def_2pt) * 2 + allowedPoints;
  }
  const passYards = n(stats.pass_yd), rushYards = n(stats.rush_yd), recYards = n(stats.rec_yd);
  return passYards * .04 + n(stats.pass_td) * 4 - n(stats.pass_int) + rushYards * .1 + n(stats.rush_td) * 6
    + n(stats.rec) + recYards * .1 + n(stats.rec_td) * 6 - n(stats.fum_lost)
    + (passYards >= 300 ? 3 : 0) + (rushYards >= 100 ? 3 : 0) + (recYards >= 100 ? 3 : 0)
    + (n(stats.pass_2pt) + n(stats.rush_2pt) + n(stats.rec_2pt)) * 2 + n(stats.ret_td) * 6;
}

async function gradeLineups(request, slateRows, lineupRows) {
  const slates = new Map(slateRows.map((row) => [row.slate_id, row]));
  const seasons = [...new Set(slateRows.map((row) => Number(row.season)).filter(Boolean))];
  const histories = new Map();
  await Promise.all(seasons.map(async (season) => histories.set(season, await readHistory(request, season))));
  return lineupRows.map((row) => {
    const lineup = JSON.parse(row.lineup_json), slate = slates.get(row.slate_id), history = histories.get(Number(slate?.season));
    const week = Number(slate?.week), ready = (history?.results_ready_weeks || history?.final_weeks || []).map(Number).includes(week);
    if (!ready) return { ...row, lineup, automatic_result: { status: "pending", points: null, players: [] } };
    const byId = new Map((history.players || []).map((player) => [String(player.player_id), player]));
    const players = (lineup.rows || []).map((entry) => {
      const player = byId.get(String(entry.player.playerId || entry.player.team));
      const stats = player?.weekly_stats?.[String(week)];
      const raw = actualDraftKingsPoints(stats, entry.player.position);
      return { playerId: entry.player.playerId, name: entry.player.name, slot: entry.slot, points: raw == null ? null : raw * (entry.slot === "CPT" ? 1.5 : 1) };
    });
    const complete = players.every((player) => player.points != null);
    return { ...row, lineup, automatic_result: { status: complete ? "graded" : "pending", points: complete ? players.reduce((sum, player) => sum + player.points, 0) : null, players } };
  });
}

export async function GET(request) {
  try {
    const ctx = await context(request); if (ctx.response) return ctx.response;
    const { db, account } = ctx;
    const [slates, lineups, results] = await Promise.all([
      db.prepare("SELECT * FROM arsenal_dfs_slates WHERE account_id=? ORDER BY updated_at DESC LIMIT 12").bind(account.account_id).all(),
      db.prepare("SELECT * FROM arsenal_dfs_lineups WHERE account_id=? ORDER BY created_at DESC LIMIT 100").bind(account.account_id).all(),
      db.prepare("SELECT * FROM arsenal_dfs_results WHERE account_id=? ORDER BY imported_at DESC LIMIT 50").bind(account.account_id).all(),
    ]);
    const slateRows = slates.results || [], lineupRows = lineups.results || [];
    const graded = await gradeLineups(request, slateRows, lineupRows);
    return NextResponse.json({
      slates: slateRows.map((row) => ({ ...row, slate: JSON.parse(row.slate_json) })),
      lineups: graded,
      results: (results.results || []).map((row) => ({ ...row, result: JSON.parse(row.result_json) })),
    });
  } catch (error) { return new NextResponse(error?.message || "DFS history could not be loaded.", { status: 500 }); }
}

export async function POST(request) {
  try {
    const ctx = await context(request); if (ctx.response) return ctx.response;
    const { db, account } = ctx;
    const body = await request.json();
    const action = String(body.action || "");
    const now = Date.now();
    if (action === "save-slate") {
      if (!body.slate?.slateHash || !Array.isArray(body.slate.players) || jsonSize(body.slate) > 900000) return new NextResponse("Invalid DFS slate.", { status: 400 });
      const format = cleanFormat(body.slate.format), slateId = `${account.account_id}:${body.slate.slateHash}`;
      await db.prepare(`INSERT INTO arsenal_dfs_slates
        (slate_id,account_id,slate_hash,format,season,week,name,lock_at,model_build_id,slate_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(slate_id) DO UPDATE SET slate_json=excluded.slate_json,model_build_id=excluded.model_build_id,lock_at=excluded.lock_at,updated_at=excluded.updated_at`)
        .bind(slateId, account.account_id, body.slate.slateHash, format, Number(body.slate.season || 0), Number(body.slate.week || 0), String(body.slate.name || `${format} slate`).slice(0, 120), body.slate.lockAt || null, String(body.slate.modelBuildId || "").slice(0, 120), JSON.stringify(body.slate), now, now).run();
      return NextResponse.json({ ok: true, slateId });
    }
    if (action === "save-lineups") {
      const lineups = Array.isArray(body.lineups) ? body.lineups.slice(0, 20) : [];
      if (!body.slateId || !lineups.length || jsonSize(lineups) > 600000) return new NextResponse("Invalid DFS lineups.", { status: 400 });
      const statements = lineups.map((lineup, index) => db.prepare(`INSERT INTO arsenal_dfs_lineups
        (lineup_id,account_id,slate_id,format,kind,rank_index,lineup_json,entered,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(lineup_id) DO UPDATE SET lineup_json=excluded.lineup_json,entered=excluded.entered,updated_at=excluded.updated_at`)
        .bind(`${account.account_id}:${body.slateId}:${lineup.id || index}`, account.account_id, body.slateId, cleanFormat(body.format), index ? "alternative" : "main", index, JSON.stringify(lineup), lineup.entered ? 1 : 0, now, now));
      await db.batch(statements);
      return NextResponse.json({ ok: true, saved: statements.length });
    }
    if (action === "import-results") {
      if (!body.result || jsonSize(body.result) > 900000) return new NextResponse("Invalid contest results.", { status: 400 });
      const id = crypto.randomUUID();
      await db.prepare(`INSERT INTO arsenal_dfs_results(result_id,account_id,slate_id,contest_name,entry_count,result_json,imported_at) VALUES (?,?,?,?,?,?,?)`)
        .bind(id, account.account_id, body.slateId || null, String(body.result.contestName || "DraftKings contest").slice(0, 160), Number(body.result.entryCount || 0), JSON.stringify(body.result), now).run();
      return NextResponse.json({ ok: true, resultId: id });
    }
    return new NextResponse("Unknown DFS action.", { status: 400 });
  } catch (error) { return new NextResponse(error?.message || "DFS data could not be saved.", { status: 500 }); }
}

export async function DELETE(request) {
  try {
    const ctx = await context(request); if (ctx.response) return ctx.response;
    const { db, account } = ctx;
    const id = request.nextUrl.searchParams.get("id") || "";
    await db.prepare("DELETE FROM arsenal_dfs_lineups WHERE lineup_id=? AND account_id=?").bind(id, account.account_id).run();
    await db.prepare("DELETE FROM arsenal_dfs_results WHERE result_id=? AND account_id=?").bind(id, account.account_id).run();
    return NextResponse.json({ ok: true });
  } catch (error) { return new NextResponse(error?.message || "DFS item could not be removed.", { status: 500 }); }
}

