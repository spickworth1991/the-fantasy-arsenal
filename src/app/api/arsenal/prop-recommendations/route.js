export const runtime = "edge";

import { NextResponse } from "next/server";
import { finalGameForLeg, gradeLeg, propContext, readSeasonArtifact, ticketResult } from "../prop-bets/route";

export async function GET(request) {
  try {
    const { db, account } = await propContext(request);
    if (!account) return new NextResponse("Unauthorized.", { status: 401 });
    const rows = await db.prepare(`SELECT recommendation_id,snapshot_id,ticket_json,created_at
      FROM arsenal_prop_recommendations WHERE account_id=? ORDER BY created_at DESC LIMIT 250`)
      .bind(account.account_id).all();
    const recommendations = (rows.results || []).map((row) => {
      try { return { ...row, ticket: JSON.parse(row.ticket_json) }; } catch { return null; }
    }).filter(Boolean);
    const seasons = [...new Set(recommendations.flatMap(({ ticket }) => (ticket.legs || []).map((leg) => Number(leg.season))).filter(Boolean))];
    const evidence = new Map();
    await Promise.all(seasons.map(async (season) => {
      const [history, schedule] = await Promise.all([readSeasonArtifact(request, season, "sleeper"), readSeasonArtifact(request, season, "schedule")]);
      if (Array.isArray(history?.players) && Array.isArray(schedule?.weeks)) evidence.set(season, { players: new Map(history.players.map((player) => [String(player.player_id), player])), schedule });
    }));
    const graded = recommendations.map((row) => {
      const legs = (row.ticket.legs || []).map((leg) => {
        const season = Number(leg.season);
        const week = Number(leg.week);
        const seasonEvidence = evidence.get(season);
        if (!seasonEvidence) return { ...leg, result: "pending", actual: null };
        const normalized = { team: leg.team, opponent: leg.opponent, player_id: leg.playerId, stat_key: leg.statKey, direction: leg.direction, line: leg.line, week };
        const grade = gradeLeg(normalized, seasonEvidence.players.get(String(leg.playerId)), finalGameForLeg(seasonEvidence.schedule, normalized, week));
        return { ...leg, ...grade };
      });
      return { recommendationId: row.recommendation_id, snapshotId: row.snapshot_id, createdAt: row.created_at, probability: row.ticket.probability, legCount: row.ticket.legCount, result: ticketResult(legs), legs };
    });
    return NextResponse.json({ recommendations: graded });
  } catch (error) {
    return new NextResponse(error?.message || "Recommendations could not be loaded.", { status: 500 });
  }
}

export async function POST(request) {
  try {
    const { db, account } = await propContext(request);
    if (!account) return new NextResponse("Unauthorized.", { status: 401 });
    const body = await request.json();
    const tickets = Array.isArray(body.tickets) ? body.tickets.slice(0, 10) : [];
    const snapshotId = String(body.snapshotId || "").slice(0, 120);
    if (!snapshotId || !tickets.length) return new NextResponse("No recommendations supplied.", { status: 400 });
    const statements = tickets.map((ticket) => {
      const recommendationId = String(ticket.recommendationId || ticket.id || "").slice(0, 160);
      return db.prepare(`INSERT OR IGNORE INTO arsenal_prop_recommendations
        (recommendation_id,account_id,snapshot_id,ticket_json,created_at) VALUES (?,?,?,?,?)`)
        .bind(`${account.account_id}:${recommendationId}`, account.account_id, snapshotId, JSON.stringify(ticket), Date.now());
    });
    await db.batch(statements);
    return NextResponse.json({ ok: true, recorded: statements.length });
  } catch (error) {
    return new NextResponse(error?.message || "Recommendations could not be recorded.", { status: 500 });
  }
}

