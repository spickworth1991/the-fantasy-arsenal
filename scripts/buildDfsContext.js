import fs from "fs";
import path from "path";
import { gzipSync } from "zlib";

const root = process.cwd();
const arg = (name) => process.argv.find((value) => value.startsWith(`--${name}=`))?.split("=")[1];
const season = Number(arg("season")) || new Date().getUTCFullYear();
const projectionRoot = path.join(root, "public", "stats", "projections", String(season));
const historyFile = path.join(root, "public", "stats", "history", String(season), "sleeper.json");
const scheduleFile = path.join(projectionRoot, "schedule.json");
const outputDir = path.join(root, "public", "data", "dfs");
const read = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const round = (value, places = 3) => Number(Number(value || 0).toFixed(places));
const calibration = read(path.join(root, "data", "model-challengers", "dfs-calibration-v1", "calibration.json"));
const calibrate = (value, position) => {
  const settings = calibration?.published && calibration.positions?.[position]?.published ? calibration.positions[position] : null;
  return settings ? Math.max(0, Number(settings.intercept || 0) + Number(settings.slope || 1) * Number(value || 0)) : Number(value || 0);
};
const average = (rows) => rows.length ? rows.reduce((sum, value) => sum + Number(value || 0), 0) / rows.length : 0;
const quantile = (values, q) => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const index = (sorted.length - 1) * q;
  const lower = Math.floor(index), upper = Math.ceil(index);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
};

function scoreDraftKings(line = {}, position = "") {
  if (position === "K") {
    const made = Number(line.fgm || 0);
    // Historical NFL field-goal distance mix. The simulator can vary this;
    // the compact expected score must not pretend every make is worth 3.
    return made * 3.62 + Number(line.xpm || 0);
  }
  return Number(line.pass_yd || 0) * 0.04 + Number(line.pass_td || 0) * 4 - Number(line.pass_int || 0)
    + Number(line.rush_yd || 0) * 0.1 + Number(line.rush_td || 0) * 6
    + Number(line.rec || 0) + Number(line.rec_yd || 0) * 0.1 + Number(line.rec_td || 0) * 6
    - Number(line.fum_lost || 0)
    + (Number(line.pass_yd || 0) >= 300 ? 3 : 0)
    + (Number(line.rush_yd || 0) >= 100 ? 3 : 0)
    + (Number(line.rec_yd || 0) >= 100 ? 3 : 0);
}

function opportunityAdjustedLine(line = {}, opportunity = {}, position = "", historyStats = {}) {
  const adjusted = { ...line };
  const rescale = (volumeKey, target, related) => {
    const current = Number(line[volumeKey] || 0), desired = Number(target);
    if (!Number.isFinite(desired) || desired <= 0 || current <= 0) return;
    const ratio = Math.max(.5, Math.min(2.5, desired / current));
    // Ignore small differences; these models do not need to agree to a decimal.
    if (Math.abs(1 - ratio) < .15) return;
    adjusted[volumeKey] = desired;
    for (const key of related) if (Number.isFinite(Number(line[key]))) adjusted[key] = Number(line[key]) * ratio;
  };
  if (position === "QB") {
    rescale("pass_att", opportunity.projected_pass_attempts, ["pass_cmp", "pass_yd", "pass_td", "pass_int"]);
    rescale("rush_att", opportunity.projected_carries, ["rush_yd", "rush_td"]);
  } else if (["RB", "WR", "TE"].includes(position)) {
    rescale("rush_att", opportunity.projected_carries, ["rush_yd", "rush_td"]);
    rescale("rec_tgt", opportunity.projected_targets, ["rec", "rec_yd", "rec_td"]);
    // A target-volume correction is not useful if it preserves a clearly broken
    // efficiency forecast. Stabilize the per-target line with the player's
    // completed in-season sample. The cap keeps recent results from replacing
    // the forward model, while a small/absent sample leaves the model untouched.
    const historicalTargets = Number(historyStats.rec_tgt || 0);
    const projectedTargets = Number(adjusted.rec_tgt || 0);
    if (historicalTargets >= 20 && projectedTargets > 0) {
      const historyWeight = Math.min(.8, historicalTargets / 100);
      const blendRate = (modelValue, historicalValue, low, high) => {
        const model = Number(modelValue);
        const historical = Number(historicalValue);
        if (!Number.isFinite(model) || !Number.isFinite(historical)) return model;
        return Math.max(low, Math.min(high, model * (1 - historyWeight) + historical * historyWeight));
      };
      const modelTargets = Math.max(.01, Number(line.rec_tgt || projectedTargets));
      const catchRate = blendRate(Number(line.rec || 0) / modelTargets, Number(historyStats.rec || 0) / historicalTargets, .35, .9);
      const yardsPerTarget = blendRate(Number(line.rec_yd || 0) / modelTargets, Number(historyStats.rec_yd || 0) / historicalTargets, 3, 13);
      const touchdownsPerTarget = blendRate(Number(line.rec_td || 0) / modelTargets, Number(historyStats.rec_td || 0) / historicalTargets, 0, .12);
      adjusted.rec = projectedTargets * catchRate;
      adjusted.rec_yd = projectedTargets * yardsPerTarget;
      adjusted.rec_td = projectedTargets * touchdownsPerTarget;
      adjusted.efficiency_stabilization = {
        history_targets: historicalTargets,
        history_weight: round(historyWeight),
        catch_rate: round(catchRate),
        yards_per_target: round(yardsPerTarget),
        touchdowns_per_target: round(touchdownsPerTarget, 4),
      };
    }
  }
  return adjusted;
}

const meta = read(path.join(projectionRoot, "current.json"));
const schedule = read(scheduleFile, { weeks: [] });
const history = read(historyFile, { players: [] });
if (!meta?.model_build_id) throw new Error(`No current ${season} projection model was found.`);

const shards = (meta.player_shards || []).map((entry) => read(path.join(root, "public", entry.path.replace(/^\//, "")), { players: [] }));
const sourcePlayers = shards.flatMap((entry) => entry.players || []);
const historyByPlayerId = new Map((history.players || []).map((player) => [String(player.player_id), player]));
const now = Date.now();
const futureWeeks = sourcePlayers.flatMap((player) => player.weeks || [])
  .filter((week) => !week.completed && !week.bye && Date.parse(week.kickoff || "") > now - 6 * 3600000)
  .map((week) => Number(week.week)).filter(Number.isFinite);
const forecastWeek = futureWeeks.length ? Math.min(...futureWeeks) : Number(meta.forecast_week || 1);
const gameRows = schedule.weeks?.find((entry) => Number(entry.week) === forecastWeek)?.games || [];
const gameKey = (team, opponent, kickoff) => [team, opponent].sort().join("-") + `:${kickoff || ""}`;

const players = [];
const marketByTeam = new Map();
for (const player of sourcePlayers) {
  const week = (player.weeks || []).find((entry) => Number(entry.week) === forecastWeek && !entry.completed && !entry.bye);
  if (!week) continue;
  const playerHistory = historyByPlayerId.get(String(player.player_id));
  const priorStats = Object.entries(playerHistory?.weekly_stats || {})
    .filter(([weekNumber, stats]) => Number(weekNumber) < forecastWeek && Number(stats?.gp ?? stats?.gms_active ?? 0) > 0)
    .reduce((totals, [, stats]) => {
      for (const key of ["rec_tgt", "rec", "rec_yd", "rec_td"]) totals[key] = (totals[key] || 0) + Number(stats[key] || 0);
      return totals;
    }, {});
  const adjustedStatLine = opportunityAdjustedLine(week.stat_line || {}, week.opportunity_projection || {}, player.position, priorStats);
  const rawStatProjection = scoreDraftKings(week.stat_line || {}, player.position);
  const incumbentProjection = scoreDraftKings(adjustedStatLine, player.position);
  const calibratedProjection = calibrate(incumbentProjection, player.position);
  // Keep quarterback output coherent with the team's scoring environment when
  // the player-stat total and sportsbook-implied points materially disagree.
  const qbMarketFactor = player.position === "QB" && week.market?.implied_points != null
    ? Math.max(.8, Math.min(1.25, Number(week.market.implied_points) / 22)) : 1;
  const projection = calibratedProjection * qbMarketFactor;
  const completedDkScores = Object.entries(playerHistory?.weekly_stats || {})
    .filter(([weekNumber, stats]) => Number(weekNumber) < forecastWeek && Number(stats?.gp ?? stats?.gms_active ?? 0) > 0)
    .sort((left, right) => Number(left[0]) - Number(right[0]))
    .map(([, stats]) => scoreDraftKings(stats, player.position));
  const recentDkScores = completedDkScores.slice(-3);
  const seasonDkAverage = average(completedDkScores);
  const recentDkAverage = average(recentDkScores);
  const empiricalDkCeiling = quantile(completedDkScores, .9);
  const captainFormFactor = completedDkScores.length >= 3 && projection > 0
    ? Math.max(.55, Math.min(1.2, recentDkAverage / projection)) : 1;
  const profile = week.outcome_profile || {};
  const opportunityFactor = rawStatProjection > 0 ? Math.max(.5, Math.min(2, incumbentProjection / rawStatProjection)) : 1;
  const p10 = Number(profile.p10 ?? profile.simulation?.p10 ?? projection * 0.48) * opportunityFactor;
  const modelP90 = Number(profile.p90 ?? profile.simulation?.p90 ?? projection * 1.58) * opportunityFactor;
  const p90 = completedDkScores.length >= 5 ? modelP90 * .55 + empiricalDkCeiling * .45 : modelP90;
  const status = String(week.availability?.status || "").toLowerCase() || null;
  const depth = player.depth_chart_order ?? null;
  const unavailableStatus = ["out", "ir", "pup", "suspended", "inactive"].includes(status);
  // DraftKings may keep healthy backup quarterbacks in its salary file. A
  // positive projection must never override an explicit non-starter depth.
  const nonStartingQuarterback = player.position === "QB" && Number.isFinite(Number(depth)) && Number(depth) > 1;
  if (week.market) marketByTeam.set(player.team, week.market);
  players.push({
    playerId: String(player.player_id), name: player.name, team: player.team, opponent: week.opponent,
    position: player.position, week: forecastWeek, kickoff: week.kickoff,
    gameKey: gameKey(player.team, week.opponent, week.kickoff), projection: round(projection), incumbentProjection: round(rawStatProjection), opportunityAdjustedProjection: round(incumbentProjection),
    p10: round(Math.max(player.position === "K" ? 0 : -2, calibrate(p10, player.position) * qbMarketFactor)), median: round(calibrate(Number(profile.median ?? rawStatProjection) * opportunityFactor, player.position) * qbMarketFactor),
    p90: round(Math.max(projection, calibrate(p90, player.position) * qbMarketFactor)), confidence: Number(player.confidence || 0),
    evidenceGames: Number(player.volatility?.games || profile.sample || 0), volatility: round(Number(player.volatility?.cv || profile.historical_cv || 0.45)),
    dkForm: { games: completedDkScores.length, seasonAverage: round(seasonDkAverage), recent3Average: round(recentDkAverage), empiricalP90: round(empiricalDkCeiling), captainFormFactor: round(captainFormFactor) },
    boomProbability: round(Number(profile.boom_probability || 0)), bustProbability: round(Number(profile.bust_probability || 0)),
    status, available: !unavailableStatus && !nonStartingQuarterback,
    availabilityReason: unavailableStatus ? status : nonStartingQuarterback ? `QB${depth} on current depth chart` : null,
    depth, statLine: adjustedStatLine, originalStatLine: week.stat_line || {}, opportunity: week.opportunity_projection || null,
    market: week.market || null, marketSanityFactor: round(qbMarketFactor), weather: week.weather || null, venue: week.venue || null,
  });
}

const defenses = (history.players || []).filter((player) => ["DEF", "DST"].includes(String(player.position).toUpperCase()));
const leagueDefenseScores = defenses.flatMap((defense) => Object.values(defense.weeks || {}).map((week) => Number(week.ppr ?? week.std)).filter(Number.isFinite));
const leagueMean = average(leagueDefenseScores) || 6;
for (const game of gameRows) {
  for (const team of [game.home, game.away]) {
    const opponent = team === game.home ? game.away : game.home;
    const defense = defenses.find((row) => row.team === team || row.player_id === team);
    const own = Object.entries(defense?.weeks || {}).filter(([week]) => Number(week) < forecastWeek)
      .sort((a, b) => Number(b[0]) - Number(a[0])).map(([, value]) => Number(value.ppr ?? value.std)).filter(Number.isFinite);
    const opponentAllowed = defenses.flatMap((row) => Object.entries(row.weekly_stats || {}).map(([week, stats]) => {
      const scheduled = schedule.weeks?.find((entry) => Number(entry.week) === Number(week))?.games?.find((item) => [item.home, item.away].includes(row.team));
      const faced = scheduled ? (scheduled.home === row.team ? scheduled.away : scheduled.home) : null;
      return faced === opponent ? Number(row.weeks?.[week]?.ppr ?? row.weeks?.[week]?.std) : null;
    })).filter(Number.isFinite);
    const market = marketByTeam.get(team) || marketByTeam.get(opponent) || null;
    const teamSpread = Number(market?.team_spread ?? 0);
    const opponentImplied = market?.total != null ? Number(market.total) / 2 + teamSpread / 2 : 22;
    const base = 0.42 * average(own.slice(0, 5)) + 0.23 * average(own) + 0.2 * average(opponentAllowed.slice(-8)) + 0.15 * leagueMean;
    const projection = Math.max(0, base + (22 - opponentImplied) * 0.16);
    const sample = own.length ? own : leagueDefenseScores;
    const kickoff = game.date;
    players.push({
      playerId: team, name: `${team} Defense`, team, opponent, position: "DST", week: forecastWeek,
      kickoff, gameKey: gameKey(team, opponent, kickoff), projection: round(projection),
      p10: round(Math.max(-4, quantile(sample, 0.1))), median: round(projection), p90: round(Math.max(projection, quantile(sample, 0.9))),
      confidence: Math.min(92, 48 + own.length * 4), evidenceGames: own.length, volatility: 0.72,
      boomProbability: 0, bustProbability: 0, status: null, available: true, depth: 1,
      statLine: {}, opportunity: null, market, weather: null, venue: null,
      projectionMethod: "team defense form + opponent allowance + market regression",
    });
  }
}

const output = {
  schemaVersion: 1, source: "The Fantasy Arsenal DFS context", season, week: forecastWeek,
  generatedAt: new Date().toISOString(), modelGeneratedAt: meta.generated_at, modelVersion: meta.model_version,
  modelBuildId: meta.model_build_id, salarySource: "DraftKings CSV import required", scoring: "DraftKings NFL",
  calibrationModel: calibration?.published ? { modelVersion: calibration.modelVersion, evidenceThroughWeek: calibration.evidenceThroughWeek, published: true, positions: Object.entries(calibration.positions || {}).filter(([, value]) => value.published).map(([position]) => position) } : null,
  rules: { salaryCap: 50000, classic: ["QB", "RB", "RB", "WR", "WR", "WR", "TE", "FLEX", "DST"], showdown: ["CPT", "FLEX", "FLEX", "FLEX", "FLEX", "FLEX"] },
  games: gameRows.map((game) => ({ home: game.home, away: game.away, kickoff: game.date, completed: Boolean(game.completed) })),
  players: players.sort((a, b) => b.projection - a.projection || a.name.localeCompare(b.name)),
};
fs.mkdirSync(outputDir, { recursive: true });
const destination = path.join(outputDir, "nfl-current.json");
fs.writeFileSync(destination, JSON.stringify(output));
if (process.argv.includes("--archive")) {
  const archiveDir = path.join(root, "public", "archive", "dfs", String(season), `week-${forecastWeek}`);
  fs.mkdirSync(archiveDir, { recursive: true });
  const archiveFile = path.join(archiveDir, `${output.generatedAt.replace(/[:.]/g, "-")}.json.gz`);
  fs.writeFileSync(archiveFile, gzipSync(JSON.stringify(output)));
}
console.log(`Saved DraftKings DFS context for ${season} Week ${forecastWeek}: ${players.length} players (${meta.model_build_id}).`);

