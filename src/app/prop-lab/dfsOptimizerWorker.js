import { DK_RULES, eligibleFor, salaryFor, validateDfsLineup, stableHash } from "../../lib/draftKingsDfs.js";

const clamp = (value, minimum, maximum) => Math.max(minimum, Math.min(maximum, value));
const hashSeed = (value) => Number.parseInt(stableHash(value), 16) || 1;
const randomFactory = (seedValue) => {
  let seed = hashSeed(seedValue) >>> 0;
  return () => { seed += 0x6D2B79F5; let value = seed; value = Math.imul(value ^ value >>> 15, value | 1); value ^= value + Math.imul(value ^ value >>> 7, value | 61); return ((value ^ value >>> 14) >>> 0) / 4294967296; };
};
const normal = (random) => Math.sqrt(-2 * Math.log(Math.max(1e-9, random()))) * Math.cos(2 * Math.PI * random());

function ownershipPool(players, format, historyProfile = null) {
  const byPosition = new Map();
  for (const player of players) {
    const key = format === "showdown" ? "ALL" : player.position;
    if (!byPosition.has(key)) byPosition.set(key, []);
    byPosition.get(key).push(player);
  }
  for (const rows of byPosition.values()) rows.sort((a, b) => b.projection - a.projection);
  return players.map((player) => {
    const rows = byPosition.get(format === "showdown" ? "ALL" : player.position) || [];
    const rank = Math.max(0, rows.findIndex((row) => row.dkId === player.dkId));
    const rankSignal = Math.exp(-rank / (format === "showdown" ? 7 : 9));
    const valueSignal = clamp((Number(player.value || 0) - 1.5) / 3.5, 0, 1);
    const salarySignal = clamp(Number(player.salary || 0) / (format === "showdown" ? 12000 : 9000), 0, 1);
    const generic = clamp(0.025 + 0.42 * rankSignal + 0.16 * valueSignal + 0.12 * salarySignal, 0.01, format === "showdown" ? 0.88 : 0.55);
    const learned = Number(historyProfile?.playerOwnership?.[player.normalizedName]);
    const historyWeight = Number.isFinite(learned) ? Math.min(0.65, Number(historyProfile.contests || 0) * 0.12) : 0;
    const ownership = clamp(generic * (1 - historyWeight) + (Number.isFinite(learned) ? learned : generic) * historyWeight, 0.01, format === "showdown" ? 0.9 : 0.65);
    return { ...player, ownership, leverage: clamp((Number(player.projection || 0) / Math.max(1, player.salary) * 1000) / 4 - ownership, -0.5, 1) };
  });
}

function partialKey(rows, format) {
  return rows.map((row) => `${row.slot}:${row.player.dkId}`).sort().join("|") + (format === "showdown" ? `:${rows.find((row) => row.slot === "CPT")?.player.dkId || ""}` : "");
}

function lineupSummary(lineup) {
  const projection = lineup.reduce((sum, row) => sum + Number(row.player.projection || 0) * (row.slot === "CPT" ? 1.5 : 1), 0);
  const p10 = lineup.reduce((sum, row) => sum + Number(row.player.p10 || 0) * (row.slot === "CPT" ? 1.5 : 1), 0);
  const p90 = lineup.reduce((sum, row) => sum + Number(row.player.p90 || row.player.projection || 0) * (row.slot === "CPT" ? 1.5 : 1), 0);
  const ownershipProduct = lineup.reduce((product, row) => product * clamp(Number(row.player.ownership || 0.05) * (row.slot === "CPT" ? 0.55 : 1), 0.005, 0.95), 1);
  const salary = lineup.reduce((sum, row) => sum + salaryFor(row.player, row.slot), 0);
  const games = new Set(lineup.map((row) => row.player.gameKey)).size;
  const teams = new Set(lineup.map((row) => row.player.team)).size;
  const evidence = lineup.reduce((sum, row) => sum + Number(row.player.confidence || 40), 0) / lineup.length;
  const quarterback = lineup.find((row) => row.player.position === "QB")?.player;
  const qbStack = quarterback ? lineup.filter((row) => row.player.team === quarterback.team && ["WR", "TE", "RB"].includes(row.player.position)).length : 0;
  const bringBack = quarterback ? lineup.some((row) => row.player.team === quarterback.opponent) : false;
  const teamCounts = [...lineup.reduce((map, row) => map.set(row.player.team, (map.get(row.player.team) || 0) + 1), new Map()).values()].sort((a, b) => b - a).join("-");
  return { projection, p10, p90, salary, remaining: 50000 - salary, games, teams, evidence, ownershipProduct,
    qbStack, bringBack, teamSplit: teamCounts, duplicationRisk: clamp(Math.pow(ownershipProduct, 1 / lineup.length) * 1.55, 0.01, 0.95) };
}

function makeCandidates(players, format, seed, constraints = {}) {
  const rules = DK_RULES[format];
  const random = randomFactory(seed);
  const locked = new Set(constraints.lockedIds || []), excluded = new Set(constraints.excludedIds || []);
  const pool = players.filter((player) => !excluded.has(player.dkId) && player.available && !(player.position === "QB" && Number.isFinite(Number(player.depth)) && Number(player.depth) > 1) && !player.started && !(Number.isFinite(Date.parse(player.kickoff || "")) && Date.parse(player.kickoff) <= Date.now()) && Number(player.projection) > 0);
  const candidates = new Map();
  const variants = format === "showdown" ? 18 : 22;
  for (let variant = 0; variant < variants; variant += 1) {
    const ceilingWeight = variant % 4 === 0 ? 0.2 : variant % 4 === 1 ? 0.08 : 0.13;
    const leverageWeight = variant % 5 === 0 ? 5 : variant % 5 === 1 ? 2 : 3.2;
    const jitter = variant < 3 ? 0 : 2.4;
    const scored = pool.map((player) => {
      const projection = Number(player.projection);
      const baseScore = projection + ceilingWeight * (Number(player.p90) - projection) + leverageWeight * Number(player.leverage || 0) + normal(random) * jitter + (locked.has(player.dkId) ? 100000 : 0);
      const captainFormFactor = clamp(Number(player.dkForm?.captainFormFactor) || 1, .55, 1.2);
      return { player, score: baseScore, captainScore: baseScore * captainFormFactor };
    });
    let beam = [{ rows: [], used: new Set(), salary: 0, score: 0 }];
    for (let slotIndex = 0; slotIndex < rules.slots.length; slotIndex += 1) {
      const slot = rules.slots[slotIndex];
      const eligible = scored.filter(({ player }) => eligibleFor(player, slot, format)).sort((a, b) => b.score - a.score).slice(0, format === "showdown" ? 45 : 55);
      const next = [];
      for (const state of beam) {
        for (const item of eligible) {
          const player = item.player;
          if (state.used.has(player.dkId)) continue;
          const nextSalary = state.salary + salaryFor(player, slot);
          if (nextSalary > rules.salaryCap) continue;
          const remainingSlots = rules.slots.length - slotIndex - 1;
          if (remainingSlots && nextSalary > rules.salaryCap - remainingSlots * 200) continue;
          const nextUsed = new Set(state.used); nextUsed.add(player.dkId);
          const slotScore = slot === "CPT" ? item.captainScore * 1.5 : item.score;
          next.push({ rows: [...state.rows, { slot, player }], used: nextUsed, salary: nextSalary, score: state.score + slotScore });
        }
      }
      const deduped = new Map();
      for (const state of next.sort((a, b) => b.score - a.score)) {
        const key = [...state.used].sort().join("|") + (format === "showdown" ? `:${state.rows[0]?.player.dkId}` : `:${slotIndex}`);
        if (!deduped.has(key)) deduped.set(key, state);
        if (deduped.size >= (format === "showdown" ? 1100 : 1450)) break;
      }
      beam = [...deduped.values()].sort((a, b) => {
        const lockedA = [...locked].filter((id) => a.used.has(id)).length;
        const lockedB = [...locked].filter((id) => b.used.has(id)).length;
        return lockedB - lockedA || b.score - a.score;
      });
      if (!beam.length) break;
    }
    const finalistStates = beam.slice(0, 85);
    if (format === "classic") {
      const seenQbs = new Set(finalistStates.map((state) => state.rows.find((row) => row.slot === "QB")?.player.dkId).filter(Boolean));
      for (const state of beam) {
        const quarterback = state.rows.find((row) => row.slot === "QB")?.player.dkId;
        if (!quarterback || seenQbs.has(quarterback)) continue;
        finalistStates.push(state); seenQbs.add(quarterback);
      }
    }
    for (const state of finalistStates) {
      if (locked.size && [...locked].some((id) => !state.used.has(id))) continue;
      const validation = validateDfsLineup(state.rows, format);
      if (!validation.valid) continue;
      const key = partialKey(state.rows, format);
      if (!candidates.has(key)) candidates.set(key, { id: stableHash(`${seed}:${key}`), rows: state.rows, ...lineupSummary(state.rows) });
    }
  }
  const ranked = [...candidates.values()].sort((a, b) => b.projection - a.projection);
  if (format !== "classic") return ranked.slice(0, 190);
  const retained = ranked.slice(0, 190), seen = new Set(retained.map((candidate) => candidate.rows.find((row) => row.slot === "QB")?.player.dkId).filter(Boolean));
  for (const candidate of ranked) {
    const quarterback = candidate.rows.find((row) => row.slot === "QB")?.player.dkId;
    if (!quarterback || seen.has(quarterback)) continue;
    retained.push(candidate); seen.add(quarterback);
  }
  return retained;
}

function simulateCandidates(candidates, format, seed, fieldSize, historyProfile = null) {
  const random = randomFactory(`${seed}:simulation`);
  const iterations = candidates.length > 150 ? 1800 : 2400;
  const wins = new Uint32Array(candidates.length), topThree = new Uint32Array(candidates.length);
  const sums = new Float64Array(candidates.length), squareSums = new Float64Array(candidates.length);
  const learnedWeight = Math.min(0.7, Number(historyProfile?.contests || 0) * 0.12);
  const fieldWeights = candidates.map((candidate) => {
    let style = 1;
    if (Number.isFinite(Number(historyProfile?.averageSalaryLeft))) style *= Math.exp(-Math.abs(candidate.remaining - Number(historyProfile.averageSalaryLeft)) / 5000 * learnedWeight);
    if (format === "showdown") {
      const captainPosition = candidate.rows.find((row) => row.slot === "CPT")?.player.position;
      const captainRate = Number(historyProfile?.captainPositions?.[captainPosition]);
      if (Number.isFinite(captainRate)) style *= 1 - learnedWeight + learnedWeight * clamp(captainRate * 4, 0.25, 2.2);
      const splitRate = Number(historyProfile?.teamSplits?.[candidate.teamSplit]);
      if (Number.isFinite(splitRate)) style *= 1 - learnedWeight + learnedWeight * clamp(splitRate * 3, 0.3, 2);
    } else {
      if (Number.isFinite(Number(historyProfile?.averageQbStack))) style *= Math.exp(-Math.abs(candidate.qbStack - Number(historyProfile.averageQbStack)) * .55 * learnedWeight);
      if (Number.isFinite(Number(historyProfile?.bringBackRate))) style *= candidate.bringBack ? .7 + Number(historyProfile.bringBackRate) : 1.7 - Number(historyProfile.bringBackRate);
    }
    return Math.exp((candidate.projection - candidates[0].projection) / 9) * (0.4 + candidate.duplicationRisk) * style;
  });
  const totalWeight = fieldWeights.reduce((sum, value) => sum + value, 0);
  const drawField = () => { let target = random() * totalWeight; for (let i = 0; i < fieldWeights.length; i += 1) { target -= fieldWeights[i]; if (target <= 0) return i; } return 0; };
  const playerIds = [...new Set(candidates.flatMap((candidate) => candidate.rows.map((row) => row.player.dkId)))];
  const playerById = new Map(candidates.flatMap((candidate) => candidate.rows.map((row) => [row.player.dkId, row.player])));
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const gameShock = new Map(), teamShock = new Map(), scoreByPlayer = new Map();
    for (const id of playerIds) {
      const player = playerById.get(id);
      if (!gameShock.has(player.gameKey)) gameShock.set(player.gameKey, normal(random));
      if (!teamShock.has(player.team)) teamShock.set(player.team, normal(random));
      const mean = Number(player.projection || 0), spread = Math.max(1, (Number(player.p90 || mean) - Number(player.p10 || mean)) / 2.563);
      const shock = 0.48 * normal(random) + 0.34 * gameShock.get(player.gameKey) + 0.18 * teamShock.get(player.team);
      scoreByPlayer.set(id, Math.max(player.position === "DST" ? -4 : 0, mean + spread * shock));
    }
    const scores = candidates.map((candidate, index) => {
      const score = candidate.rows.reduce((sum, row) => sum + scoreByPlayer.get(row.player.dkId) * (row.slot === "CPT" ? 1.5 : 1), 0);
      sums[index] += score; squareSums[index] += score * score; return score;
    });
    const fieldScores = Array.from({ length: Math.max(1, fieldSize - 1) }, () => scores[drawField()]).sort((a, b) => b - a);
    const winning = fieldScores[0], third = fieldScores[Math.min(2, fieldScores.length - 1)];
    scores.forEach((score, index) => { if (score >= winning) wins[index] += 1; if (score >= third) topThree[index] += 1; });
  }
  return candidates.map((candidate, index) => ({ ...candidate,
    simulatedMean: sums[index] / iterations, simulatedStdDev: Math.sqrt(Math.max(0, squareSums[index] / iterations - Math.pow(sums[index] / iterations, 2))),
    winProbability: wins[index] / iterations, topThreeProbability: topThree[index] / iterations,
    format, iterations, score: wins[index] / iterations * 100 + topThree[index] / iterations * 18 + candidate.projection / 250 - candidate.duplicationRisk * 0.3,
  })).sort((a, b) => b.score - a.score);
}

function distinctTop(candidates, format, count = 6) {
  const selected = [];
  const isDistinct = (candidate) => {
    const ids = new Set(candidate.rows.map((row) => row.player.dkId));
    return selected.every((current) => {
      const currentIds = new Set(current.rows.map((row) => row.player.dkId));
      const differences = [...ids].filter((id) => !currentIds.has(id)).length;
      const captainDifferent = format === "showdown" && candidate.rows.find((row) => row.slot === "CPT")?.player.dkId !== current.rows.find((row) => row.slot === "CPT")?.player.dkId;
      return differences >= (format === "classic" ? 2 : 1) || captainDifferent;
    });
  };
  if (format === "classic") {
    const availableQbs = [...new Set(candidates.map((candidate) => candidate.rows.find((row) => row.slot === "QB")?.player.dkId).filter(Boolean))];
    const diversityTarget = Math.min(3, availableQbs.length, count);
    for (const candidate of candidates) {
      const quarterback = candidate.rows.find((row) => row.slot === "QB")?.player.dkId;
      if (selected.some((lineup) => lineup.rows.some((row) => row.slot === "QB" && row.player.dkId === quarterback))) continue;
      if (isDistinct(candidate)) selected.push(candidate);
      if (selected.length >= diversityTarget) break;
    }
  }
  for (const candidate of candidates) {
    if (!selected.some((lineup) => lineup.id === candidate.id) && isDistinct(candidate)) selected.push(candidate);
    if (selected.length >= count) break;
  }
  return selected;
}

function swapOptions(lineup, targetId, allPlayers, format) {
  const targetIndex = lineup.rows.findIndex((row) => row.player.dkId === targetId);
  if (targetIndex < 0) return [];
  const target = lineup.rows[targetIndex];
  if (target.player.started || (Number.isFinite(Date.parse(target.player.kickoff || "")) && Date.parse(target.player.kickoff) <= Date.now())) return [];
  const currentIds = new Set(lineup.rows.map((row) => row.player.dkId));
  return allPlayers.filter((player) => player.available && !(player.position === "QB" && Number.isFinite(Number(player.depth)) && Number(player.depth) > 1) && !currentIds.has(player.dkId) && !player.started && !(Number.isFinite(Date.parse(player.kickoff || "")) && Date.parse(player.kickoff) <= Date.now()) && eligibleFor(player, target.slot, format)).map((player) => {
    const rows = lineup.rows.map((row, index) => index === targetIndex ? { slot: target.slot, player } : row);
    const validation = validateDfsLineup(rows, format);
    if (!validation.valid) return null;
    const summary = lineupSummary(rows);
    const projectionDelta = summary.projection - lineup.projection;
    return { player, rows, ...summary, projectionDelta, floorDelta: summary.p10 - lineup.p10, ceilingDelta: summary.p90 - lineup.p90,
      winProbability: clamp(lineup.winProbability * Math.exp(projectionDelta / 12) * (1 + (lineup.duplicationRisk - summary.duplicationRisk) * 0.2), 0, 1), validation };
  }).filter(Boolean).sort((a, b) => b.winProbability - a.winProbability || b.projection - a.projection).slice(0, 60);
}

self.onmessage = ({ data }) => {
  try {
    if (data.type === "swaps") {
      self.postMessage({ type: "swaps", requestId: data.requestId, options: swapOptions(data.lineup, data.targetId, ownershipPool(data.players, data.format, data.historyProfile), data.format) });
      return;
    }
    const players = ownershipPool(data.players || [], data.format, data.historyProfile);
    const candidates = makeCandidates(players, data.format, data.seed, data.constraints);
    const simulated = simulateCandidates(candidates, data.format, data.seed, Number(data.fieldSize || 10), data.historyProfile);
    self.postMessage({ type: "lineups", lineups: distinctTop(simulated, data.format), candidateCount: candidates.length, playerCount: players.length });
  } catch (error) {
    self.postMessage({ type: "error", message: error?.message || "DFS optimization failed." });
  }
};

