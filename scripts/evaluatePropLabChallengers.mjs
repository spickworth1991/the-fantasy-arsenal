import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const root = process.cwd();
const clamp = (v, lo = 0.01, hi = 0.99) => Math.max(lo, Math.min(hi, Number(v)));
const num = (v) => v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const round = (v, p = 4) => Number(Number(v || 0).toFixed(p));
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const readArchive = (file) => { try { const b = fs.readFileSync(file); return JSON.parse(file.endsWith(".gz") ? gunzipSync(b) : b); } catch { return null; } };
const implied = (odds) => Number(odds) > 0 ? 100 / (Number(odds) + 100) : Math.abs(Number(odds)) / (Math.abs(Number(odds)) + 100);
const logLoss = (p, y) => -(y * Math.log(clamp(p)) + (1 - y) * Math.log(1 - clamp(p)));
const percentile = (values, q) => {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return null;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return a[lo] + (a[hi] - a[lo]) * (i - lo);
};

function accuracyRows() {
  const directory = path.join(root, "public", "stats", "projections", "2026", "accuracy-results");
  const rows = [];
  for (const file of fs.existsSync(directory) ? fs.readdirSync(directory).filter((x) => /^week-\d+\.json$/.test(x)) : []) {
    const data = readJson(path.join(directory, file), {});
    const unique = new Map();
    for (const row of data.player_results || []) {
      if (!row.stat_line || !row.actual_stat_line || row.lens !== "safe_expected" || row.scoring !== "ppr") continue;
      const key = `${row.week}:${row.player_id}`;
      if (!unique.has(key)) unique.set(key, row);
    }
    rows.push(...unique.values());
  }
  return rows;
}

function frozenOffers() {
  const directory = path.join(root, "public", "archive", "prop-lab");
  const latest = new Map();
  if (!fs.existsSync(directory)) return [];
  for (const season of fs.readdirSync(directory)) {
    const dir = path.join(directory, season);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const file of fs.readdirSync(dir).filter((x) => x.endsWith(".json") || x.endsWith(".json.gz"))) {
      const board = readArchive(path.join(dir, file));
      for (const row of board?.predictions || []) {
        const kickoff = Date.parse(row.kickoff);
        const captured = Date.parse(row.capturedAt);
        const generated = Date.parse(board.generatedAt || row.capturedAt);
        const modelGenerated = Date.parse(row.modelGeneratedAt || board.modelGeneratedAt || row.capturedAt);
        if (Number(row.season) !== 2026 || ![kickoff, captured, generated, modelGenerated].every(Number.isFinite)
          || captured >= kickoff || generated >= kickoff || modelGenerated >= kickoff) continue;
        const key = `${row.season}:${row.week}:${row.playerId}:${row.statKey}:${row.direction}:${row.line}`;
        if (!latest.has(key) || Date.parse(row.capturedAt) > Date.parse(latest.get(key).capturedAt)) latest.set(key, row);
      }
    }
  }
  return [...latest.values()];
}

function actualMap(accuracy) {
  const map = new Map();
  for (const row of accuracy) for (const [stat, value] of Object.entries(row.actual_stat_line || {})) {
    if (num(value) != null) map.set(`${row.week}:${row.player_id}:${stat}`, num(value));
  }
  return map;
}

function residualPool(rows, beforeWeek, stat, position, playerId = null) {
  return rows.filter((r) => Number(r.week) < Number(beforeWeek) && String(r.position) === String(position))
    .filter((r) => !playerId || String(r.player_id) === String(playerId))
    .map((r) => {
      const projected = num(r.stat_line?.[stat]), actual = num(r.actual_stat_line?.[stat]);
      if (projected == null || actual == null) return null;
      const scale = Math.max(1, Math.sqrt(projected + 1), projected * 0.25);
      return { residual: (actual - projected) / scale, raw: actual - projected };
    }).filter(Boolean);
}

function residualProbability(row, accuracy) {
  const group = residualPool(accuracy, row.week, row.statKey, row.position);
  const player = residualPool(accuracy, row.week, row.statKey, row.position, row.playerId);
  if (group.length < 25) return null;
  const playerWeight = Math.min(0.45, player.length / 24 * 0.45);
  const groupResiduals = group.map((x) => x.residual);
  const playerResiduals = player.map((x) => x.residual);
  const bias = percentile(groupResiduals, 0.5) || 0;
  const projection = Math.max(0, Number(row.projection) + bias * Math.max(1, Math.sqrt(Number(row.projection) + 1), Number(row.projection) * 0.25));
  const sample = playerResiduals.length ? [...playerResiduals, ...groupResiduals.slice(0, Math.max(1, Math.round(playerResiduals.length * (1 - playerWeight) / Math.max(playerWeight, .01))))] : groupResiduals;
  let wins = 0, pushes = 0;
  for (const residual of sample) {
    let value = Math.max(0, projection + residual * Math.max(1, Math.sqrt(projection + 1), projection * 0.25));
    if (["pass_att", "pass_cmp", "pass_td", "rush_att", "rec"].includes(row.statKey)) value = Math.round(value);
    if (value === Number(row.line)) pushes++;
    else if (row.direction === "over" ? value > Number(row.line) : value < Number(row.line)) wins++;
  }
  const p = wins / Math.max(1, sample.length - pushes);
  const penalty = Math.min(.06, .5 / Math.sqrt(sample.length));
  return { probability: clamp(p - penalty, .02, .98), sample: sample.length, projection: round(projection, 2) };
}

function weightedRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.evaluationGroup)) groups.set(row.evaluationGroup, []);
    groups.get(row.evaluationGroup).push(row);
  }
  return [...groups.values()].flatMap((group) => group.map((row) => ({ ...row, weight: 1 / group.length })));
}

function bestBlend(training, probabilityKey) {
  if (training.length < 30) return .75;
  let best = { weight: .75, loss: Infinity };
  for (let weight = 0; weight <= 1.0001; weight += .05) {
    const loss = training.reduce((sum, r) => {
      const p = clamp(weight * r[probabilityKey] + (1 - weight) * r.marketProbability);
      return sum + r.weight * logLoss(p, r.outcome);
    }, 0) / training.reduce((s, r) => s + r.weight, 0);
    if (loss < best.loss) best = { weight, loss };
  }
  return best.weight;
}

function reliabilityAdjust(p, training, key) {
  const bin = Math.min(9, Math.floor(p * 10));
  const exact = training.filter((r) => r.cell === key && Math.min(9, Math.floor(r.combined * 10)) === bin);
  const broad = training.filter((r) => r.direction === key.split("|")[1] && Math.min(9, Math.floor(r.combined * 10)) === bin);
  const pool = exact.length >= 20 ? exact : broad;
  if (pool.length < 20) return { probability: p, sample: pool.length };
  const weight = pool.reduce((s, r) => s + r.weight, 0);
  const observed = pool.reduce((s, r) => s + r.weight * r.outcome, 0) / weight;
  const shrink = Math.min(.7, weight / 100);
  return { probability: clamp((1 - shrink) * p + shrink * observed), sample: round(weight, 1) };
}

function metrics(rows, key) {
  const usable = weightedRows(rows.filter((r) => num(r[key]) != null));
  const weight = usable.reduce((s, r) => s + r.weight, 0);
  if (!weight) return { observations: 0, groups: 0, brier: null, logLoss: null, calibrationError: null, averagePredicted: null, actualHitRate: null };
  const brier = usable.reduce((s, r) => s + r.weight * (r[key] - r.outcome) ** 2, 0) / weight;
  const ll = usable.reduce((s, r) => s + r.weight * logLoss(r[key], r.outcome), 0) / weight;
  const predicted = usable.reduce((s, r) => s + r.weight * r[key], 0) / weight;
  const actual = usable.reduce((s, r) => s + r.weight * r.outcome, 0) / weight;
  const ece = [...Array(10)].reduce((sum, _, bin) => {
    const b = usable.filter((r) => Math.min(9, Math.floor(r[key] * 10)) === bin);
    const w = b.reduce((s, r) => s + r.weight, 0);
    if (!w) return sum;
    const bp = b.reduce((s, r) => s + r.weight * r[key], 0) / w;
    const ba = b.reduce((s, r) => s + r.weight * r.outcome, 0) / w;
    return sum + w / weight * Math.abs(bp - ba);
  }, 0);
  return { observations: usable.length, groups: round(weight, 1), brier: round(brier, 5), logLoss: round(ll, 5), calibrationError: round(ece, 5), averagePredicted: round(predicted), actualHitRate: round(actual) };
}

function selectionMetrics(rows, key, threshold) {
  const selected = rows.filter((r) => num(r[key]) != null && r[key] >= threshold);
  const summary = metrics(selected, key);
  return { ...summary, threshold, selectionRate: round(selected.length / Math.max(1, rows.length)) };
}

const accuracy = accuracyRows();
const actuals = actualMap(accuracy);
const offers = frozenOffers().map((row) => {
  const actual = actuals.get(`${row.week}:${row.playerId}:${row.statKey}`);
  if (actual == null) return null;
  const outcome = actual === Number(row.line) ? null : (row.direction === "over" ? actual > Number(row.line) : actual < Number(row.line)) ? 1 : 0;
  if (outcome == null) return null;
  const residual = residualProbability(row, accuracy);
  const incumbent = num(row.incumbentProbability);
  if (incumbent == null || num(row.probability) == null || !num(row.sportsbookOdds)) return null;
  return { ...row, outcome, actual, incumbent, published: Number(row.probability), residual: residual?.probability ?? null, residualSample: residual?.sample || 0, adjustedProjection: residual?.projection ?? row.projection, marketProbability: implied(row.sportsbookOdds), cell: `${row.market}|${row.direction}` };
}).filter(Boolean).sort((a, b) => Number(a.week) - Number(b.week));

for (const row of offers) {
  const earlier = weightedRows(offers.filter((r) => Number(r.week) < Number(row.week) && num(r.residual) != null));
  const direction = earlier.filter((r) => r.direction === row.direction);
  const residualWeight = bestBlend(direction, "residual");
  const incumbentWeight = bestBlend(direction, "incumbent");
  row.calibration = clamp(incumbentWeight * row.incumbent + (1 - incumbentWeight) * row.marketProbability);
  row.combined = num(row.residual) == null ? null : clamp(residualWeight * row.residual + (1 - residualWeight) * row.marketProbability);
  if (num(row.combined) != null) {
    const adjusted = reliabilityAdjust(row.combined, earlier, row.cell);
    const uncertainty = adjusted.sample ? Math.min(.05, .35 / Math.sqrt(adjusted.sample)) : .035;
    row.combined = clamp(adjusted.probability - uncertainty, .02, .98);
  }
}

const arms = {
  incumbent: metrics(offers, "incumbent"),
  residualDistributionV2: metrics(offers, "residual"),
  marketCalibrationV1: metrics(offers, "calibration"),
  combinedV1: metrics(offers, "combined"),
};
const publishedProbability = metrics(offers, "published");
const armKeys = { incumbent: "incumbent", published: "published", residualDistributionV2: "residual", marketCalibrationV1: "calibration", combinedV1: "combined" };
const highChance = Object.fromEntries(Object.entries(armKeys).map(([arm, key]) => [arm, {
  at80: selectionMetrics(offers, key, .8), at85: selectionMetrics(offers, key, .85), at90: selectionMetrics(offers, key, .9), at95: selectionMetrics(offers, key, .95),
}]));
const byDirection = Object.fromEntries(["over", "under"].map((direction) => [direction, Object.fromEntries(Object.entries(armKeys).map(([arm, key]) => [arm, metrics(offers.filter((r) => r.direction === direction), key)]))]));
const completedWeeks = [...new Set(offers.map((r) => Number(r.week)))].sort((a, b) => a - b);
const incumbent = arms.incumbent;
const weekly = Object.fromEntries(completedWeeks.map((week) => [week, Object.fromEntries(Object.entries(armKeys).map(([arm, key]) => [arm, metrics(offers.filter((row) => Number(row.week) === week), key)]))]));
const minimumStableWeeks = Math.max(3, Math.ceil(completedWeeks.length * .6));
const candidateGate = Object.fromEntries(Object.keys(arms).filter((arm) => arm !== "incumbent").map((arm) => {
  const overall = arms[arm];
  const stableWeeks = completedWeeks.filter((week) => {
    const candidate = weekly[week][arm], baseline = weekly[week].incumbent;
    return candidate.groups >= 20 && candidate.brier < baseline.brier && candidate.logLoss < baseline.logLoss;
  });
  // The residual challengers use player-specific pools, bias correction and
  // reliability adjustments that the live scorer does not reproduce. Their
  // replay metrics therefore cannot authorize deploying the different live formula.
  const deploymentParity = arm === "marketCalibrationV1";
  const passed = deploymentParity && completedWeeks.length >= 4 && overall.brier < incumbent.brier && overall.logLoss < incumbent.logLoss
    && overall.calibrationError < incumbent.calibrationError
    && overall.brier < publishedProbability.brier && overall.logLoss < publishedProbability.logLoss
    && overall.calibrationError < publishedProbability.calibrationError && stableWeeks.length >= minimumStableWeeks;
  return [arm, { passed, deploymentParity, stableWeeks, stableWeekCount: stableWeeks.length, requiredStableWeeks: minimumStableWeeks }];
}));
const bestArm = Object.entries(arms).filter(([arm, m]) => arm === "incumbent" || candidateGate[arm]?.passed)
  .sort((a, b) => a[1].brier - b[1].brier || a[1].logLoss - b[1].logLoss)[0]?.[0] || "incumbent";
const promotion = {
  status: bestArm !== "incumbent" ? "eligible_for_review" : "shadow_only",
  reasons: [
    `${completedWeeks.length} completed offer weeks available`,
    `${bestArm} selected by the all-metric, week-stability gate`,
    ...Object.entries(candidateGate).map(([arm, gate]) => `${arm}: ${gate.stableWeekCount}/${completedWeeks.length} stable weeks (${gate.passed ? "pass" : "fail"})`),
  ],
  bestArm, candidateGate,
};
const output = { generatedAt: new Date().toISOString(), methodology: "Chronological weekly replay using frozen raw incumbent probabilities; archived offers without a raw incumbent are excluded. Published probabilities are reported separately on the same offers. Training uses only prior-week results. Alternate lines are equally weighted within player-game-market groups. Promotion requires matching live-scoring behavior, aggregate Brier, log-loss, and calibration improvement versus both raw and published probabilities, plus Brier and log-loss improvement in at least 60% of completed weeks.", completedWeeks, statProjectionRows: accuracy.length, settledOffers: offers.length, arms, publishedProbability, weekly, highChance, byDirection, promotion };
if (process.argv.includes("--report-only")) {
  console.log(JSON.stringify(output, null, 2));
  process.exit(0);
}
const outDir = path.join(root, "data", "model-challengers", "prop-lab-v2");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify(output, null, 2)}\n`);
if (completedWeeks.length < 4) {
  console.warn("Too few weeks with archived raw probabilities to retrain; preserving the existing calibration artifact.");
  process.exit(0);
}
if (promotion.status !== "eligible_for_review") {
  console.log("No candidate passed the comparison with published probabilities; preserving the existing calibration artifact.");
  process.exit(0);
}
const training = weightedRows(offers.filter((r) => num(r.residual) != null));
const calibrationWeights = Object.fromEntries(["over", "under"].map((direction) => {
  const rows = training.filter((r) => r.direction === direction);
  return [direction, { incumbent: round(bestBlend(rows, "incumbent"), 2), residual: round(bestBlend(rows, "residual"), 2) }];
}));
const residualPools = {};
for (const row of accuracy) for (const [stat, actual] of Object.entries(row.actual_stat_line || {})) {
  const projected = num(row.stat_line?.[stat]);
  if (projected == null || num(actual) == null) continue;
  const key = `${row.position}:${stat}`;
  const scale = Math.max(1, Math.sqrt(projected + 1), projected * .25);
  (residualPools[key] ||= []).push(round((Number(actual) - projected) / scale, 5));
}
const artifact = {
  schemaVersion: 2, generatedAt: output.generatedAt, modelVersion: "prop-lab-calibrated-v2",
  evidenceThroughWeek: Math.max(...completedWeeks), calibrationWeights, residualPools,
  deployment: {
    published: promotion.status === "eligible_for_review" && bestArm !== "incumbent",
    probabilityField: bestArm,
    promotionStatus: promotion.status,
    bestArm,
  },
  note: "Calibrated model generated only from finalized frozen projection errors and frozen pregame offers.",
};
fs.writeFileSync(path.join(outDir, "calibration.json"), `${JSON.stringify(artifact)}\n`);
console.table(Object.entries(arms).map(([model, m]) => ({ model, groups: m.groups, brier: m.brier, log_loss: m.logLoss, calibration_error: m.calibrationError, predicted: m.averagePredicted, actual: m.actualHitRate })));
console.log(`Promotion gate: ${promotion.status}. Report: ${path.join(outDir, "report.json")}`);
