import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import Papa from "papaparse";
import { joinDfsContext, normalizeName, normalizeTeam, parseDraftKingsTemplate } from "../src/lib/draftKingsDfs.js";

const files = process.argv.slice(2);
if (!files.length) throw new Error("Pass one or more historical DraftKings salary CSV paths.");
const season = 2026, week = 16;
const history = JSON.parse(fs.readFileSync(`public/stats/history/${season}/sleeper.json`, "utf8"));
const playersById = new Map(history.players.map((player) => [String(player.player_id), player]));
const defenses = new Map(history.players.filter((player) => ["DEF", "DST"].includes(player.position)).map((player) => [normalizeTeam(player.team), player]));
const archive = `public/archive/dfs/${season}/week-${week}`;
const snapshots = fs.readdirSync(archive).filter((name) => name.endsWith(".json.gz")).map((name) => JSON.parse(gunzipSync(fs.readFileSync(path.join(archive, name))))).sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt));
const number = (value) => Number(value || 0);
function actualPoints(player) {
  const source = player.position === "DST" ? defenses.get(normalizeTeam(player.team)) : playersById.get(String(player.playerId));
  if (!source) return null;
  const stats = source.weekly_stats?.[week] || {};
  const v = (key) => number(stats[key]);
  if (player.position === "DST") {
    if (!source.weekly_stats?.[week]) return null;
    const allowed = v("pts_allow");
    const allowance = allowed <= 0 ? 10 : allowed <= 6 ? 7 : allowed <= 13 ? 4 : allowed <= 20 ? 1 : allowed <= 27 ? 0 : allowed <= 34 ? -1 : -4;
    return v("sack") + 2 * v("int") + 2 * Math.max(v("fum_rec"), v("def_st_fum_rec")) + 6 * Math.max(v("def_td"), v("def_st_td")) + 2 * v("safe") + 2 * v("blk_kick") + allowance;
  }
  if (player.position === "K") return 3 * (v("fgm_0_19") + v("fgm_20_29") + v("fgm_30_39")) + 4 * v("fgm_40_49") + 5 * (v("fgm_50_59") + v("fgm_60p")) + v("xpm");
  return v("pass_yd") * .04 + v("pass_td") * 4 - v("pass_int") + v("rush_yd") * .1 + v("rush_td") * 6 + v("rec") + v("rec_yd") * .1 + v("rec_td") * 6 - v("fum_lost") + 2 * (v("pass_2pt") + v("rush_2pt") + v("rec_2pt")) + (v("pass_yd") >= 300 ? 3 : 0) + (v("rush_yd") >= 100 ? 3 : 0) + (v("rec_yd") >= 100 ? 3 : 0);
}
let message;
globalThis.self = { postMessage(value) { message = value; } };
await import("../src/app/prop-lab/dfsOptimizerWorker.js");
const realNow = Date.now;
const output = [];
try {
  for (const filename of files) {
    const imported = parseDraftKingsTemplate(Papa.parse(fs.readFileSync(filename, "utf8")).data);
    const fileTime = fs.statSync(filename).mtimeMs;
    const keys = new Set(imported.players.map((player) => `${player.normalizedName}|${player.team}|${player.position}`));
    const snapshot = snapshots.find((candidate) => {
      const relevant = candidate.players.filter((player) => keys.has(`${normalizeName(player.name)}|${normalizeTeam(player.team)}|${player.position}`));
      const kickoff = Math.min(...relevant.map((player) => Date.parse(player.kickoff)).filter(Number.isFinite));
      return relevant.length && Date.parse(candidate.generatedAt) < kickoff && fileTime < kickoff;
    });
    if (!snapshot) { output.push({ file: path.basename(filename), status: "No pre-lock snapshot and salary file pairing" }); continue; }
    const replayTime = Math.max(fileTime, Date.parse(snapshot.generatedAt));
    Date.now = () => replayTime;
    const slate = joinDfsContext(imported, snapshot);
    const basePlayers = slate.players.map((player) => {
      const raw = player.position !== "DST" && Number.isFinite(Number(player.incumbentProjection)) ? Number(player.incumbentProjection) : Number(player.projection);
      const factor = Number(player.projection) > 0 ? raw / Number(player.projection) : 1;
      return { ...player, projection: raw, p10: Number(player.p10) * factor, p90: Number(player.p90) * factor, value: raw / Math.max(1, player.salary) * 1000, dkForm: player.dkForm ? { ...player.dkForm, captainFormFactor: player.dkForm.games >= 3 && raw > 0 ? Math.max(.55, Math.min(1.2, player.dkForm.recent3Average / raw)) : 1 } : undefined };
    });
    const run = (players) => {
      message = null;
      self.onmessage({ data: { type: "optimize", format: slate.format, players, fieldSize: 10, seed: `historical:${slate.slateHash}` } });
      if (message?.type !== "lineups") throw new Error(message?.message || "No optimizer output");
      return message.lineups.map((lineup) => {
        const scored = lineup.rows.map((row) => ({ points: actualPoints(row.player), multiplier: row.slot === "CPT" ? 1.5 : 1 }));
        return { projected: Number(lineup.projection.toFixed(2)), actual: scored.some((row) => row.points == null) ? null : Number(scored.reduce((sum, row) => sum + row.points * row.multiplier, 0).toFixed(2)), salary: lineup.salary, players: lineup.rows.map((row, index) => ({ name: row.player.name, position: row.player.position, slot: row.slot, projected: row.player.projection, actual: scored[index].points })) };
      });
    };
    output.push({ file: path.basename(filename), format: slate.format, salaryFileModifiedAt: new Date(fileTime).toISOString(), snapshot: snapshot.generatedAt, matched: slate.players.length, unmatched: slate.unmatched.length, mismatchedGames: slate.matchupMismatches.length, archivedDfsFeed: run(slate.players), rawStatBaseline: run(basePlayers) });
  }
} finally { Date.now = realNow; }
console.log(JSON.stringify({ methodology: "Counterfactual replay of the current optimizer using local salary-file modification times and archived pre-kickoff feeds. Both arms share the same optimizer and slate. The raw-stat arm rescales floor and ceiling with the mean. Actual scores are approximated from Sleeper player and defense stats. This is not a replay of historical user selections or contest payouts.", slates: output }, null, 2));
