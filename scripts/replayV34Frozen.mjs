import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const season = 2026;
const archive = path.join(root, "public", "archive", "stat-projections", String(season));
const filenames = fs.readdirSync(archive).filter((name) => name.endsWith(".json") && name !== "index.json");
const snapshots = filenames.map((filename) => {
  const snapshot = JSON.parse(fs.readFileSync(path.join(archive, filename), "utf8"));
  return { filename, snapshot };
}).filter(({ snapshot }) => [13, 14, 15, 16].includes(Number(snapshot.week)) && snapshot.capture?.pre_kickoff_players > 100 && snapshot.input_manifest?.files?.length);
const chosen = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "arsenal-frozen-replay-"));
const digest = (buffer) => crypto.createHash("sha256").update(buffer).digest("hex");
const git = (args) => {
  const result = spawnSync("git", args, { cwd: root, maxBuffer: 80 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${String(result.stderr).slice(0, 300)}`);
  return result.stdout;
};
for (const week of [13, 14, 15, 16]) {
  const options = snapshots.filter(({ snapshot }) => Number(snapshot.week) === week).sort((a, b) => Date.parse(b.snapshot.generated_at) - Date.parse(a.snapshot.generated_at));
  for (const option of options) {
    const snapshotPath = `public/archive/stat-projections/${season}/${option.filename}`;
    const commit = String(git(["log", "-1", "--format=%H", "--", snapshotPath])).trim();
    const schedule = option.snapshot.input_manifest.files.find((item) => item.path === `public/stats/projections/${season}/schedule.json`);
    if (!commit || !schedule) continue;
    try {
      if (digest(git(["show", `${commit}:${schedule.path}`])) !== schedule.sha256) continue;
    } catch { continue; }
    chosen.push({ ...option, commit });
    break;
  }
}
function write(relative, data) {
  const destination = path.join(tmp, relative);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, data);
}
function build(snapshot, contract) {
  write("scripts/lib/projectionContracts.mjs", contract);
  const run = spawnSync(process.execPath, ["--require", path.join(tmp, "replay-clock.cjs"), "scripts/buildStatProjectionModel.js", `--season=${season}`], {
    cwd: tmp, env: { ...process.env, REPLAY_FROZEN_TIME: snapshot.generated_at }, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
  });
  if (run.status !== 0) throw new Error(`Build failed: ${(run.stderr || run.stdout).slice(-1600)}`);
  return ["qb", "rb", "wr", "te", "k"].flatMap((position) => JSON.parse(fs.readFileSync(path.join(tmp, "public", "stats", "projections", String(season), `current-${position}.json`))).players);
}
const summary = [], allRows = [];
try {
  write("replay-clock.cjs", `const OriginalDate = Date; const fixed = Date.parse(process.env.REPLAY_FROZEN_TIME); global.Date = class extends OriginalDate { constructor(...args) { super(...(args.length ? args : [fixed])); } static now() { return fixed; } }; global.fetch = async () => { throw new Error('Network disabled for frozen replay'); };`);
  const candidateContract = fs.readFileSync(path.join(root, "scripts", "lib", "projectionContracts.mjs"));
  for (const { snapshot, commit } of chosen) {
    let valid = true;
    for (const item of snapshot.input_manifest.files) {
      const contents = git(["show", `${commit}:${item.path}`]);
      if (digest(contents) !== item.sha256) { summary.push({ week: snapshot.week, status: "input hash mismatch", path: item.path }); valid = false; break; }
      write(item.path, contents);
    }
    if (!valid) continue;
    for (const file of ["package.json", "scripts/buildStatProjectionModel.js", "scripts/lib/projectionFinality.mjs", "scripts/lib/trainedProjectionModel.mjs", "scripts/lib/projectionShadowArms.mjs", "scripts/lib/canonicalFileHash.mjs"]) write(file, git(["show", `${commit}:${file}`]));
    const originalContract = git(["show", `${commit}:scripts/lib/projectionContracts.mjs`]);
    const baseline = build(snapshot, originalContract);
    const candidate = build(snapshot, candidateContract);
    const baselineById = new Map(baseline.map((player) => [String(player.player_id), player]));
    const candidateById = new Map(candidate.map((player) => [String(player.player_id), player]));
    const result = JSON.parse(fs.readFileSync(path.join(root, "public", "stats", "projections", String(season), "accuracy-results", `week-${snapshot.week}.json`)));
    const actuals = new Map((result.player_results || []).filter((row) => row.scoring === "ppr" && row.lens === "safe_expected").map((row) => [String(row.player_id), row]));
    const sources = new Map();
    for (const item of result.source_comparison_results || []) {
      if (item.scoring !== "ppr" || !["Sleeper", "CBS"].includes(item.source) || Date.parse(item.source_snapshot_generated_at || "") > Date.parse(snapshot.generated_at) || !Number.isFinite(Date.parse(item.source_snapshot_generated_at || ""))) continue;
      sources.set(`${item.player_id}:${item.source}`, Number(item.projection));
    }
    let comparable = 0, reconstructionMismatch = 0; const rows = [];
    for (const player of snapshot.players || []) {
      const id = String(player.player_id), original = player.forecast?.projections?.ppr;
      const before = baselineById.get(id)?.weeks?.find((entry) => Number(entry.week) === Number(snapshot.week))?.projections?.ppr;
      const after = candidateById.get(id)?.weeks?.find((entry) => Number(entry.week) === Number(snapshot.week))?.projections?.ppr;
      const actual = actuals.get(id)?.actual;
      if (![original, before, after, actual].every((value) => value != null && Number.isFinite(Number(value)))) continue;
      comparable++;
      if (Math.abs(Number(original) - Number(before)) > .01) { reconstructionMismatch++; continue; }
      rows.push({ week: snapshot.week, position: player.position, original: Number(original), candidate: Number(after), actual: Number(actual), sleeper: sources.get(`${id}:Sleeper`), cbs: sources.get(`${id}:CBS`) });
    }
    allRows.push(...rows);
    const metric = (items, field) => items.length ? Number((items.reduce((sum, row) => sum + Math.abs(row[field] - row.actual), 0) / items.length).toFixed(3)) : null;
    summary.push({ week: snapshot.week, snapshot: snapshot.generated_at, commit, inputHashesVerified: true, comparable, reconstructionMismatch, verifiedRows: rows.length, baselineMae: metric(rows, "original"), candidateMae: metric(rows, "candidate"), byPosition: Object.fromEntries(["QB", "RB", "WR", "TE"].map((position) => { const sample = rows.filter((row) => row.position === position); return [position, { sample: sample.length, baselineMae: metric(sample, "original"), candidateMae: metric(sample, "candidate") }]; })) });
  }
  const metrics = (rows, field) => ({ sample: rows.length, mae: rows.length ? Number((rows.reduce((sum, row) => sum + Math.abs(row[field] - row.actual), 0) / rows.length).toFixed(3)) : null, rmse: rows.length ? Number(Math.sqrt(rows.reduce((sum, row) => sum + (row[field] - row.actual) ** 2, 0) / rows.length).toFixed(3)) : null });
  const paired = Object.fromEntries(["sleeper", "cbs"].map((source) => { const rows = allRows.filter((row) => Number.isFinite(row[source])); return [source, { historical: metrics(rows, "original"), candidate: metrics(rows, "candidate"), competitor: metrics(rows, source) }]; }));
  const premium = allRows.filter((row) => row.original >= 10);
  console.log(JSON.stringify({ methodology: "Historical builder and input files from each frozen snapshot commit, all manifest hashes verified; fixed clock and disabled network. Rebuild the historical baseline and rerun with only the v3.4 projection contract changed. Score only player forecasts whose baseline exactly reconstructs the archived forecast within 0.01 PPR points. Publisher comparisons use only saved publisher snapshots dated no later than the model snapshot.", overall: { historical: metrics(allRows, "original"), candidate: metrics(allRows, "candidate") }, projected10Plus: { historical: metrics(premium, "original"), candidate: metrics(premium, "candidate") }, paired, summary }, null, 2));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
