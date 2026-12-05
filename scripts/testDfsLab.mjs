import assert from "node:assert/strict";
import { DK_RULES, joinDfsContext, lineupCsv, parseDraftKingsTemplate, salaryFor, validateDfsLineup } from "../src/lib/draftKingsDfs.js";

const classicRows = [
  ["Position", "Name + ID", "Name", "ID", "Roster Position", "Salary", "Game Info", "TeamAbbrev", "AvgPointsPerGame"],
  ["QB", "Josh Allen (101)", "Josh Allen", "101", "QB", "8000", "KC@BUF 11/27/2026 08:20PM ET", "BUF", "24.1"],
  ["RB", "Runner One (102)", "Runner One", "102", "RB/FLEX", "7000", "KC@BUF 11/27/2026 08:20PM ET", "KC", "18"],
];
const classic = parseDraftKingsTemplate(classicRows);
assert.equal(classic.format, "classic");
assert.equal(classic.players.length, 2);
assert.deepEqual(classic.players[1].rosterPositions, ["RB", "FLEX"]);
assert.equal(classic.players[0].salary, 8000);

const showdownRows = [
  ["Position", "Name + ID", "Name", "ID", "Roster Position", "Salary", "Game Info", "TeamAbbrev"],
  ["QB", "Josh Allen (201)", "Josh Allen", "201", "CPT", "12000", "KC@BUF 11/27/2026 08:20PM ET", "BUF"],
  ["QB", "Josh Allen (101)", "Josh Allen", "101", "FLEX", "8000", "KC@BUF 11/27/2026 08:20PM ET", "BUF"],
];
const showdown = parseDraftKingsTemplate(showdownRows);
assert.equal(showdown.format, "showdown");
assert.equal(showdown.players.length, 1);
assert.equal(showdown.players[0].idBySlot.CPT, "201");
assert.equal(salaryFor(showdown.players[0], "CPT"), 12000);
assert.equal(salaryFor(showdown.players[0], "FLEX"), 8000);

const malformedInstructionExport = [
  ["CPT", "FLEX", "FLEX", "FLEX", "FLEX", "FLEX", "", "Instructions"],
  [...Array(42).fill(""), "Position", "Name + ID", "Name", "ID", "Roster Position", "Salary", "Game Info", "TeamAbbrev", "AvgPointsPerGame"],
  ["", "", "", "", "", "", "", "QB", "Jordan Love (45065107)", "Jordan Love", "45065107", "CPT", "15900", "GB@LAR 11/25/2026 08:00PM ET", "GB", "21.58"],
  ["", "", "", "", "", "", "", "QB", "Jordan Love (45065137)", "Jordan Love", "45065137", "FLEX", "10600", "GB@LAR 11/25/2026 08:00PM ET", "GB", "21.58"],
];
const repairedShowdown = parseDraftKingsTemplate(malformedInstructionExport);
assert.equal(repairedShowdown.players.length, 1);
assert.equal(salaryFor(repairedShowdown.players[0], "CPT"), 15900);
assert.equal(salaryFor(repairedShowdown.players[0], "FLEX"), 10600);

const context = { season: 2026, week: 12, modelBuildId: "test", players: [{ playerId: "4984", name: "Josh Allen", team: "BUF", opponent: "KC", position: "QB", projection: 22, p10: 11, p90: 34, available: true }] };
const joined = joinDfsContext(classic, context);
assert.equal(joined.players.length, 1);
assert.equal(joined.unmatched.length, 1);

const make = (id, position, team, game, salary = 5000) => ({ dkId: id, name: id, nameId: `${id} (${id})`, position, team, gameKey: game, available: true, salary, salaryBySlot: { [position]: salary, FLEX: salary }, rosterPositions: [position, ...(position === "RB" || position === "WR" || position === "TE" ? ["FLEX"] : [])] });
const rows = [
  ["QB", make("1", "QB", "A", "A-B")], ["RB", make("2", "RB", "A", "A-B")], ["RB", make("3", "RB", "B", "A-B")],
  ["WR", make("4", "WR", "C", "C-D")], ["WR", make("5", "WR", "C", "C-D")], ["WR", make("6", "WR", "D", "C-D")],
  ["TE", make("7", "TE", "A", "A-B")], ["FLEX", make("8", "RB", "C", "C-D")], ["DST", make("9", "DST", "D", "C-D")],
].map(([slot, player]) => ({ slot, player }));
assert.equal(validateDfsLineup(rows, "classic").valid, true);
assert.equal(validateDfsLineup([...rows.slice(0, 8), { slot: "DST", player: rows[0].player }], "classic").valid, false);
assert.match(lineupCsv([rows], "classic"), /^QB,RB,RB,WR,WR,WR,TE,FLEX,DST/);
assert.equal(DK_RULES.classic.salaryCap, 50000);
console.log("DFS Lab contracts passed: template parsing, context matching, salary rules, validation, and CSV export.");

