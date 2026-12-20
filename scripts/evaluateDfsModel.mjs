import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const season = Number(process.argv.find((value) => value.startsWith("--season="))?.split("=")[1]) || new Date().getUTCFullYear();
const directory = path.join(root, "public", "stats", "projections", String(season), "accuracy-results");
const outputDirectory = path.join(root, "data", "model-challengers", "dfs-calibration-v1");
const read = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const round = (value, places = 4) => Number(Number(value || 0).toFixed(places));
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function score(line = {}, position = "") {
  if (position === "K") return Number(line.fgm || 0) * 3.62 + Number(line.xpm || 0);
  return Number(line.pass_yd || 0) * .04 + Number(line.pass_td || 0) * 4 - Number(line.pass_int || 0)
    + Number(line.rush_yd || 0) * .1 + Number(line.rush_td || 0) * 6
    + Number(line.rec || 0) + Number(line.rec_yd || 0) * .1 + Number(line.rec_td || 0) * 6
    - Number(line.fum_lost || 0)
    + (Number(line.pass_yd || 0) >= 300 ? 3 : 0)
    + (Number(line.rush_yd || 0) >= 100 ? 3 : 0)
    + (Number(line.rec_yd || 0) >= 100 ? 3 : 0);
}

const rows = [];
for (const file of fs.existsSync(directory) ? fs.readdirSync(directory).filter((name) => /^week-\d+\.json$/.test(name)) : []) {
  const data = read(path.join(directory, file), {});
  const unique = new Map();
  for (const row of data.player_results || []) {
    if (row.scoring !== "ppr" || row.lens !== "safe_expected" || !["QB", "RB", "WR", "TE"].includes(row.position)) continue;
    if (!row.stat_line || !row.actual_stat_line || Number(row.player_snaps || 0) <= 0) continue;
    const projected = score(row.stat_line, row.position), actual = score(row.actual_stat_line, row.position);
    if (!Number.isFinite(projected) || !Number.isFinite(actual) || projected < 2) continue;
    unique.set(`${row.week}:${row.player_id}`, { week: Number(row.week), position: row.position, projected, actual });
  }
  rows.push(...unique.values());
}
rows.sort((a, b) => a.week - b.week);

function fit(training, position) {
  const sample = training.filter((row) => row.position === position);
  if (sample.length < 30) return { slope: 1, intercept: 0, sample: sample.length };
  const meanX = sample.reduce((sum, row) => sum + row.projected, 0) / sample.length;
  const meanY = sample.reduce((sum, row) => sum + row.actual, 0) / sample.length;
  const variance = sample.reduce((sum, row) => sum + (row.projected - meanX) ** 2, 0);
  const covariance = sample.reduce((sum, row) => sum + (row.projected - meanX) * (row.actual - meanY), 0);
  const rawSlope = variance ? covariance / variance : 1;
  const reliability = Math.min(.85, sample.length / 500);
  const slope = clamp(1 + (rawSlope - 1) * reliability, .45, 1.15);
  const intercept = clamp((meanY - slope * meanX) * reliability, -6, 4);
  return { slope: round(slope, 5), intercept: round(intercept, 5), sample: sample.length };
}

const predictions = [];
for (const row of rows) {
  const calibration = fit(rows.filter((prior) => prior.week < row.week), row.position);
  predictions.push({ ...row, calibrated: Math.max(0, calibration.intercept + calibration.slope * row.projected) });
}
const metric = (key, source = predictions) => {
  const usable = source.filter((row) => Number.isFinite(row[key]));
  return {
    sample: usable.length,
    mae: round(usable.reduce((sum, row) => sum + Math.abs(row[key] - row.actual), 0) / Math.max(1, usable.length)),
    rmse: round(Math.sqrt(usable.reduce((sum, row) => sum + (row[key] - row.actual) ** 2, 0) / Math.max(1, usable.length))),
    averageProjected: round(usable.reduce((sum, row) => sum + row[key], 0) / Math.max(1, usable.length)),
    averageActual: round(usable.reduce((sum, row) => sum + row.actual, 0) / Math.max(1, usable.length)),
  };
};
const positions = ["QB", "RB", "WR", "TE"];
const completedWeeks = [...new Set(predictions.map((row) => row.week))].sort((a, b) => a - b);
const calibrations = Object.fromEntries(positions.map((position) => [position, fit(rows, position)]));
const report = {
  generatedAt: new Date().toISOString(), season, evidenceThroughWeek: Math.max(...rows.map((row) => row.week)),
  methodology: "Chronological weekly replay. Each player-week is calibrated using completed weeks strictly before it; only players recording an offensive snap are evaluated. Publication requires MAE and RMSE improvement overall and in at least 60% of eligible completed weeks.",
  completedWeeks,
  incumbent: metric("projected"), calibrated: metric("calibrated"),
  byPosition: Object.fromEntries(positions.map((position) => [position, {
    incumbent: metric("projected", predictions.filter((row) => row.position === position)),
    calibrated: metric("calibrated", predictions.filter((row) => row.position === position)),
    calibration: calibrations[position],
  }])),
};
const stability = Object.fromEntries(positions.map((position) => {
  const eligibleWeeks = completedWeeks.map((week) => {
    const sample = predictions.filter((row) => row.position === position && row.week === week);
    return { week, sample: sample.length, incumbent: metric("projected", sample), calibrated: metric("calibrated", sample) };
  }).filter((row) => row.sample >= 8);
  const improvedWeeks = eligibleWeeks.filter((row) => row.calibrated.mae < row.incumbent.mae && row.calibrated.rmse < row.incumbent.rmse).map((row) => row.week);
  const requiredWeeks = Math.max(3, Math.ceil(eligibleWeeks.length * .6));
  return [position, { eligibleWeeks, improvedWeeks, improvedWeekCount: improvedWeeks.length, requiredWeeks, passed: eligibleWeeks.length >= 4 && improvedWeeks.length >= requiredWeeks }];
}));
for (const position of positions) report.byPosition[position].stability = stability[position];
const enabledPositions = positions.filter((position) => report.byPosition[position].calibrated.mae < report.byPosition[position].incumbent.mae
  && report.byPosition[position].calibrated.rmse < report.byPosition[position].incumbent.rmse
  && stability[position].passed);
for (const row of predictions) row.deployed = enabledPositions.includes(row.position) ? row.calibrated : row.projected;
report.deployed = metric("deployed");
report.deployment = {
  published: enabledPositions.length > 0 && report.deployed.mae < report.incumbent.mae && report.deployed.rmse < report.incumbent.rmse,
  modelVersion: "dfs-calibration-v1", enabledPositions,
};
fs.mkdirSync(outputDirectory, { recursive: true });
fs.writeFileSync(path.join(outputDirectory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const deployedCalibrations = Object.fromEntries(Object.entries(calibrations).map(([position, settings]) => [position, { ...settings, published: report.deployment.published && enabledPositions.includes(position) }]));
fs.writeFileSync(path.join(outputDirectory, "calibration.json"), `${JSON.stringify({ schemaVersion: 1, generatedAt: report.generatedAt, modelVersion: report.deployment.modelVersion, evidenceThroughWeek: report.evidenceThroughWeek, published: report.deployment.published, positions: deployedCalibrations }, null, 2)}\n`);
console.table({ incumbent: report.incumbent, calibrated: report.calibrated });
console.log(`DFS calibration ${report.deployment.published ? `passed for ${enabledPositions.join(", ")}` : "did not pass"} promotion gates.`);
