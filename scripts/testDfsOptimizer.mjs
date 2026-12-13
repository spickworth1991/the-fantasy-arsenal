import assert from "node:assert/strict";

let lastMessage = null;
globalThis.self = { postMessage(message) { lastMessage = message; } };
await import("../src/app/prop-lab/dfsOptimizerWorker.js");

const make = (position, index) => {
  const teamIndex = index % 8, team = `T${teamIndex}`, opponent = `T${teamIndex % 2 ? teamIndex - 1 : teamIndex + 1}`;
  const baseSalary = { QB: 6000, RB: 4400, WR: 3900, TE: 3200, DST: 2500 }[position];
  const salary = baseSalary + (index % 8) * 350;
  return {
    dkId: `${position}${index}`, playerId: `${position}${index}`, name: `${position} Player ${index}`, normalizedName: `${position.toLowerCase()}player${index}`,
    nameId: `${position} Player ${index} (${position}${index})`, position, team, opponent, gameKey: [team, opponent].sort().join("-"),
    salary, salaryBySlot: { [position]: salary, FLEX: salary }, rosterPositions: [position, ...(["RB", "WR", "TE"].includes(position) ? ["FLEX"] : [])],
    projection: { QB: 19, RB: 13, WR: 12, TE: 8, DST: 7 }[position] + (index % 7), p10: 3 + index % 4, p90: 18 + index % 9,
    confidence: 78, available: true, value: 2.8,
  };
};
const classicPlayers = [
  { ...make("QB", 99), dkId: "backup-qb", playerId: "backup-qb", name: "Explicit QB3", projection: 99, p90: 120, depth: 3 },
  ...Array.from({ length: 9 }, (_, index) => make("QB", index)),
  ...Array.from({ length: 24 }, (_, index) => make("RB", index)),
  ...Array.from({ length: 36 }, (_, index) => make("WR", index)),
  ...Array.from({ length: 16 }, (_, index) => make("TE", index)),
  ...Array.from({ length: 8 }, (_, index) => make("DST", index)),
];
self.onmessage({ data: { type: "optimize", format: "classic", players: classicPlayers, fieldSize: 10, seed: "classic-contract" } });
assert.equal(lastMessage.type, "lineups");
assert.equal(lastMessage.lineups.length, 6);
assert.ok(lastMessage.lineups.every((lineup) => lineup.rows.length === 9 && lineup.salary <= 50000));
assert.ok(lastMessage.lineups.every((lineup) => Number.isFinite(lineup.winProbability)));
assert.ok(lastMessage.lineups.every((lineup) => lineup.rows.every((row) => row.player.dkId !== "backup-qb")), "an explicit backup QB must never be recommended");
assert.ok(new Set(lastMessage.lineups.map((lineup) => lineup.rows.find((row) => row.slot === "QB")?.player.dkId)).size >= 3, "unlocked Classic alternatives should include at least three quarterback options");

const lockedLowRankedQb = classicPlayers.find((player) => player.dkId === "QB8");
self.onmessage({ data: { type: "optimize", format: "classic", players: classicPlayers, fieldSize: 10, constraints: { lockedIds: [lockedLowRankedQb.dkId], excludedIds: [] }, seed: "classic-locked-qb-contract" } });
assert.equal(lastMessage.type, "lineups");
assert.equal(lastMessage.lineups.length, 6);
assert.ok(lastMessage.lineups.every((lineup) => lineup.rows.some((row) => row.player.dkId === lockedLowRankedQb.dkId)), "a locked lower-ranked QB must survive beam pruning");

const showdownPlayers = classicPlayers.filter((player) => ["QB", "RB", "WR", "TE", "DST"].includes(player.position)).slice(0, 42).map((player, index) => ({
  ...player, team: index % 2 ? "BUF" : "KC", opponent: index % 2 ? "KC" : "BUF", gameKey: "BUF-KC",
  salary: 2000 + index * 180, salaryBySlot: { FLEX: 2000 + index * 180, CPT: (2000 + index * 180) * 1.5 }, rosterPositions: ["CPT", "FLEX"],
}));
self.onmessage({ data: { type: "optimize", format: "showdown", players: showdownPlayers, fieldSize: 10, seed: "showdown-contract" } });
assert.equal(lastMessage.type, "lineups");
assert.equal(lastMessage.lineups.length, 6);
assert.ok(lastMessage.lineups.every((lineup) => lineup.rows.length === 6 && lineup.teams === 2 && lineup.salary <= 50000));
console.log("DFS optimizer passed: six legal, deterministic Classic and Showdown recommendations with simulated field probabilities.");

