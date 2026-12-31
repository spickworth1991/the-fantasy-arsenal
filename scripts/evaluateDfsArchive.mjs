import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const root = process.cwd();
const season = Number(process.argv.find((arg) => arg.startsWith("--season="))?.split("=")[1]) || new Date().getUTCFullYear();
const archive = path.join(root, "public", "archive", "dfs", String(season));
const results = path.join(root, "public", "stats", "projections", String(season), "accuracy-results");
const read = (file) => JSON.parse(file.endsWith(".gz") ? gunzipSync(fs.readFileSync(file)) : fs.readFileSync(file, "utf8"));
const number = (value) => Number(value || 0);
function score(line) {
  return number(line.pass_yd) * .04 + number(line.pass_td) * 4 - number(line.pass_int)
    + number(line.rush_yd) * .1 + number(line.rush_td) * 6 + number(line.rec)
    + number(line.rec_yd) * .1 + number(line.rec_td) * 6 - number(line.fum_lost)
    + 2 * (number(line.pass_2pt) + number(line.rush_2pt) + number(line.rec_2pt))
    + (number(line.pass_yd) >= 300 ? 3 : 0) + (number(line.rush_yd) >= 100 ? 3 : 0)
    + (number(line.rec_yd) >= 100 ? 3 : 0);
}
const actuals = new Map();
for (const file of fs.readdirSync(results).filter((name) => /^week-\d+\.json$/.test(name))) {
  for (const row of read(path.join(results, file)).player_results || []) {
    if (row.scoring !== "ppr" || row.lens !== "safe_expected" || number(row.player_snaps) <= 0 || !row.actual_stat_line) continue;
    actuals.set(`${row.week}:${row.player_id}`, score(row.actual_stat_line));
  }
}
const selected = new Map();
for (const folder of fs.existsSync(archive) ? fs.readdirSync(archive) : []) {
  const directory = path.join(archive, folder);
  if (!fs.statSync(directory).isDirectory()) continue;
  for (const file of fs.readdirSync(directory).filter((name) => name.endsWith(".json.gz"))) {
    const snapshot = read(path.join(directory, file));
    const captured = Date.parse(snapshot.generatedAt);
    if (!Number.isFinite(captured)) continue;
    for (const player of snapshot.players || []) {
      const kickoff = Date.parse(player.kickoff || "");
      const key = `${snapshot.week}:${player.playerId}`;
      if (!player.available || !Number.isFinite(kickoff) || captured >= kickoff || !actuals.has(key)
        || !["QB", "RB", "WR", "TE"].includes(player.position)) continue;
      if (!selected.has(key) || selected.get(key).captured < captured) selected.set(key, { ...player, week: snapshot.week, captured, actual: actuals.get(key), calibrationModel: snapshot.calibrationModel });
    }
  }
}
const rows = [...selected.values()].filter((row) => Number.isFinite(Number(row.projection)) && Number.isFinite(Number(row.incumbentProjection)));
const efficiencyRows = rows.filter((row) => row.statLine?.efficiency_stabilization && !row.calibrationModel && row.originalStatLine && ["RB", "WR", "TE"].includes(row.position)).map((row) => {
  const originalTargets = number(row.originalStatLine.rec_tgt);
  const desiredTargets = number(row.opportunity?.projected_targets);
  let factor = 1;
  if (originalTargets > 0 && desiredTargets > 0) {
    const ratio = Math.max(.5, Math.min(2.5, desiredTargets / originalTargets));
    if (Math.abs(1 - ratio) >= .15) factor = ratio;
  }
  const line = { ...row.statLine };
  for (const field of ["rec", "rec_yd", "rec_td"]) line[field] = number(row.originalStatLine[field]) * factor;
  return { ...row, withoutEfficiency: score(line) };
});
function metrics(sample, field) {
  if (!sample.length) return null;
  const error = sample.map((row) => Number(row[field]) - row.actual);
  const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  return { sample: sample.length, mae: Number(average(error.map(Math.abs)).toFixed(3)), rmse: Number(Math.sqrt(average(error.map((value) => value ** 2))).toFixed(3)), bias: Number(average(error).toFixed(3)) };
}
const summarize = (sample) => ({ rawStatLine: metrics(sample, "incumbentProjection"), archivedDfsFeed: metrics(sample, "projection") });
const weeks = [...new Set(rows.map((row) => row.week))].sort((a, b) => a - b);
console.log(JSON.stringify({ season, methodology: "Latest archived DFS feed for each player before their own kickoff, matched to finalized active-player stat lines. Raw and feed projections are compared on the same rows. The efficiency counterfactual reconstructs receiving rates before the stabilization while retaining the same opportunity adjustment, only when no separate calibration was applied. Frozen salaries and lineup recommendations are not present in these snapshots.", weeks, overall: summarize(rows), efficiencyCounterfactual: { withoutEfficiency: metrics(efficiencyRows, "withoutEfficiency"), archivedDfsFeed: metrics(efficiencyRows, "projection") }, byWeek: Object.fromEntries(weeks.map((week) => [week, summarize(rows.filter((row) => row.week === week))])), byPosition: Object.fromEntries(["QB", "RB", "WR", "TE"].map((position) => [position, summarize(rows.filter((row) => row.position === position))])) }, null, 2));
