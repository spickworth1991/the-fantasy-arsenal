import fs from "node:fs";
import path from "node:path";

const clamp = (v, lo = .02, hi = .98) => Math.max(lo, Math.min(hi, Number(v)));
const round = (v, p = 4) => Number(Number(v || 0).toFixed(p));
const implied = (odds) => Number(odds) > 0 ? 100 / (Number(odds) + 100) : Math.abs(Number(odds)) / (Math.abs(Number(odds)) + 100);
const countStats = new Set(["pass_att", "pass_cmp", "pass_td", "rush_att", "rec"]);

export function loadPropLabShadowArtifact(root = process.cwd()) {
  try { return JSON.parse(fs.readFileSync(path.join(root, "data", "model-challengers", "prop-lab-v2", "calibration.json"), "utf8")); }
  catch { return null; }
}

function residualProbability({ artifact, position, statKey, projection, line, direction }) {
  const pool = artifact?.residualPools?.[`${position}:${statKey}`] || [];
  if (pool.length < 30) return null;
  const scale = Math.max(1, Math.sqrt(Number(projection) + 1), Number(projection) * .25);
  let wins = 0, pushes = 0;
  for (const residual of pool) {
    let value = Math.max(0, Number(projection) + Number(residual) * scale);
    if (countStats.has(statKey)) value = Math.round(value);
    if (value === Number(line)) pushes++;
    else if (direction === "over" ? value > Number(line) : value < Number(line)) wins++;
  }
  return clamp(wins / Math.max(1, pool.length - pushes));
}

export function scorePropLabShadows({ artifact, incumbent, sportsbookOdds, position, statKey, projection, line, direction }) {
  if (!artifact) return null;
  const market = implied(sportsbookOdds);
  const residual = residualProbability({ artifact, position, statKey, projection, line, direction });
  if (!Number.isFinite(market) || residual == null) return null;
  const weights = artifact.calibrationWeights?.[direction] || { incumbent: .5, residual: .5 };
  const calibrated = clamp(Number(weights.incumbent) * Number(incumbent) + (1 - Number(weights.incumbent)) * market);
  const combined = clamp(Number(weights.residual) * residual + (1 - Number(weights.residual)) * market);
  const sample = artifact.residualPools[`${position}:${statKey}`].length;
  const conservative = clamp(combined - Math.min(.05, .5 / Math.sqrt(sample)));
  return {
    modelVersion: artifact.modelVersion, trainedThroughWeek: artifact.evidenceThroughWeek,
    residualDistributionV2: round(residual), marketCalibrationV1: round(calibrated), combinedV1: round(combined),
    conservativeRankingV1: round(conservative), residualSample: sample,
  };
}
