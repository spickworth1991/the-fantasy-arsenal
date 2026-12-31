import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const season = 2026;
const directory = path.join("public", "archive", "prop-lab", String(season));
const results = path.join("public", "stats", "projections", String(season), "accuracy-results");
const snapshots = [];
for (const file of fs.readdirSync(directory).filter((name) => name.endsWith(".json") || name.endsWith(".json.gz"))) {
  const bytes = fs.readFileSync(path.join(directory, file));
  const board = JSON.parse(file.endsWith(".gz") ? gunzipSync(bytes) : bytes);
  const captured = Date.parse(board.generatedAt || board.capturedAt);
  if (!Number.isFinite(captured) || !Number.isFinite(Date.parse(board.modelGeneratedAt || "")) || Date.parse(board.modelGeneratedAt) > captured) continue;
  const predictions = (board.predictions || []).filter((row) => Number.isFinite(Date.parse(row.kickoff)) && captured < Date.parse(row.kickoff) && Date.parse(row.capturedAt || board.capturedAt) < Date.parse(row.kickoff));
  const weeks = [...new Set(predictions.map((row) => Number(row.week)).filter(Number.isFinite))];
  for (const week of weeks) snapshots.push({ file, board, captured, week, predictions: predictions.filter((row) => Number(row.week) === week) });
}
const finalWeeks = new Set(fs.readdirSync(results).map((name) => Number(name.match(/^week-(\d+)\.json$/)?.[1])).filter(Number.isFinite));
const chosen = [...finalWeeks].sort((a, b) => a - b).map((week) => snapshots.filter((snapshot) => snapshot.week === week && new Set(snapshot.predictions.map((row) => row.playerId)).size >= 4).sort((a, b) => b.captured - a.captured)[0]).filter(Boolean);
const actualByWeek = new Map();
for (const { week } of chosen) {
  const result = JSON.parse(fs.readFileSync(path.join(results, `week-${week}.json`), "utf8"));
  actualByWeek.set(week, new Map((result.player_results || []).filter((row) => row.scoring === "ppr" && row.lens === "safe_expected" && row.actual_stat_line).map((row) => [String(row.player_id), row])));
}
let output;
globalThis.self = { postMessage(value) { output = value; } };
await import("../src/app/prop-lab/propTicketWorker.js");
const realNow = Date.now;
const evaluated = [];
try {
  for (const snapshot of chosen) {
    Date.now = () => snapshot.captured;
    self.onmessage({ data: { predictions: snapshot.predictions, selectedGames: [...new Set(snapshot.predictions.map((row) => row.gameKey))], enabledMarkets: [...new Set(snapshot.predictions.map((row) => row.market))], minimumProbability: .6, minimumEvidence: .55, minimumMultiplier: 3, minLegs: 4, maxLegs: 20, lockedIds: [], excludedIds: [], blockedPairs: [], dependencyModel: snapshot.board.dependencyModel, seed: `${snapshot.board.capturedAt}:${snapshot.board.modelBuildId}` } });
    const tickets = (output?.tickets || []).map((ticket) => {
      const grades = ticket.legs.map((leg) => {
        const row = actualByWeek.get(snapshot.week).get(String(leg.playerId));
        if (!row) return { result: "ungraded" };
        const actual = Number(row.actual_stat_line[leg.statKey] ?? 0);
        return { result: actual === Number(leg.line) ? "push" : (leg.direction === "over" ? actual > Number(leg.line) : actual < Number(leg.line)) ? "won" : "lost", actual };
      });
      const ungraded = grades.filter((grade) => grade.result === "ungraded").length;
      const losses = grades.filter((grade) => grade.result === "lost").length;
      const pushes = grades.filter((grade) => grade.result === "push").length;
      return { mode: ticket.ticketMode, legs: ticket.legCount, modelProbability: ticket.probability, independentPriceProduct: ticket.estimatedMultiplier, wonLegs: grades.filter((grade) => grade.result === "won").length, losses, pushes, ungraded, result: losses ? "lost" : ungraded ? "ungraded" : pushes ? "adjusted" : "won" };
    });
    evaluated.push({ week: snapshot.week, snapshot: snapshot.board.generatedAt || snapshot.board.capturedAt, model: snapshot.board.modelVersion, calibrationThroughWeek: snapshot.board.shadowModel?.trainedThroughWeek ?? null, sameWeekCalibration: Number(snapshot.board.shadowModel?.trainedThroughWeek) >= snapshot.week, eligible: output?.eligibleCount || 0, tickets });
  }
} finally { Date.now = realNow; }
console.log(JSON.stringify({ methodology: "Counterfactual replay of today's ticket optimizer on one latest pre-kickoff frozen offer snapshot per completed week, without historical user locks or rejected pairs. Uses the frozen model probabilities in each snapshot and final active-player stat lines. Calibration marked as trained through the target week may include finalized earlier games from that week; the archive does not establish the exact training cutoff. Missing active results are ungraded and pushes are not treated as wins. Sportsbook acceptance, combined ticket odds, exact recommendations originally shown, and payouts cannot be verified from these archives.", weeks: evaluated }, null, 2));
