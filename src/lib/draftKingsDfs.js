export const DK_RULES = {
  classic: { salaryCap: 50000, slots: ["QB", "RB", "RB", "WR", "WR", "WR", "TE", "FLEX", "DST"], minimumGames: 2 },
  showdown: { salaryCap: 50000, slots: ["CPT", "FLEX", "FLEX", "FLEX", "FLEX", "FLEX"], minimumTeams: 2 },
};

export const normalizeTeam = (value) => {
  const team = String(value || "").trim().toUpperCase();
  return ({ JAX: "JAC", WSH: "WAS", LA: "LAR", OAK: "LV" })[team] || team;
};
export const normalizeName = (value) => String(value || "").toLowerCase()
  .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\b(jr|sr|ii|iii|iv)\b/g, "")
  .replace(/[^a-z0-9]/g, "");
export const stableHash = (value) => {
  let hash = 2166136261;
  for (const character of String(value)) { hash ^= character.charCodeAt(0); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16).padStart(8, "0");
};

const cell = (row, index) => String(row?.[index] ?? "").trim();
const headerKey = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function parseDraftKingsTemplate(rows) {
  const headerIndex = rows.findIndex((row) => row.some((value) => ["nameid", "name", "salary"].includes(headerKey(value))) && row.some((value) => headerKey(value) === "salary"));
  if (headerIndex < 0) throw new Error("This does not look like a DraftKings player-list or lineup-template CSV.");
  const rawHeaders = rows[headerIndex].map(headerKey);
  // DraftKings sometimes leaves multiline instructions unquoted. CSV parsers then
  // fold those instructions and the real salary header into one very wide row,
  // while player rows retain only the normal leading lineup cells. Anchor to the
  // final Position/Name/ID/Salary header block instead of its absolute columns.
  let headerStart = -1;
  for (let index = 0; index < rawHeaders.length; index += 1) {
    const tail = rawHeaders.slice(index);
    if (rawHeaders[index] === "position" && tail.includes("nameid") && tail.includes("salary")) headerStart = index;
  }
  if (headerStart < 0) headerStart = 0;
  const headers = rawHeaders.slice(headerStart);
  const indexOf = (...names) => headers.findIndex((value) => names.includes(value));
  const indexes = {
    position: indexOf("position"), nameId: indexOf("nameid"), name: indexOf("name"), id: indexOf("id"),
    roster: indexOf("rosterposition"), salary: indexOf("salary"), game: indexOf("gameinfo"), team: indexOf("teamabbrev", "team"), avg: indexOf("avgpointspergame", "fppg"),
  };
  if (indexes.salary < 0 || (indexes.name < 0 && indexes.nameId < 0)) throw new Error("DraftKings salary and player-name columns were not found.");
  const parsed = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const rowStart = Math.max(0, row.length - headers.length);
    const value = (index) => cell(row, rowStart + index);
    const salary = Number(value(indexes.salary).replace(/[$,]/g, ""));
    const nameId = value(indexes.nameId);
    const name = value(indexes.name) || nameId.replace(/\s*\(\d+\)\s*$/, "");
    const id = value(indexes.id) || nameId.match(/\((\d+)\)\s*$/)?.[1] || "";
    if (!name || !id || !Number.isFinite(salary)) continue;
    const roster = value(indexes.roster).toUpperCase().split("/").filter(Boolean);
    const position = value(indexes.position).toUpperCase();
    const gameInfo = value(indexes.game);
    const matchup = gameInfo.match(/([A-Z]{2,3})@([A-Z]{2,3})/i);
    const kickoffText = gameInfo.replace(/^.*?\s(?=\d{1,2}\/\d{1,2}\/\d{4})/, "").replace(/\s+[A-Z]{2,4}$/, "");
    const kickoff = Date.parse(kickoffText);
    parsed.push({ dkId: id, nameId: nameId || `${name} (${id})`, name, normalizedName: normalizeName(name),
      team: normalizeTeam(value(indexes.team)), position: position === "D" || position === "DEF" ? "DST" : position,
      rosterPositions: roster.length ? roster : [position], salary, gameInfo,
      away: normalizeTeam(matchup?.[1]), home: normalizeTeam(matchup?.[2]), kickoff: Number.isFinite(kickoff) ? new Date(kickoff).toISOString() : null,
      avgPoints: Number(value(indexes.avg)) || 0 });
  }
  if (!parsed.length) throw new Error("No DraftKings players with IDs and salaries were found.");
  const format = parsed.some((player) => player.rosterPositions.includes("CPT")) ? "showdown" : "classic";
  const byId = new Map();
  for (const row of parsed) {
    const identityKey = `${row.normalizedName}|${row.team}|${row.position}`;
    const current = byId.get(identityKey) || { ...row, playerKey: identityKey, rosterPositions: [], salaryBySlot: {}, idBySlot: {}, nameIdBySlot: {} };
    for (const slot of row.rosterPositions) {
      if (!current.rosterPositions.includes(slot)) current.rosterPositions.push(slot);
      current.salaryBySlot[slot] = row.salary;
      current.idBySlot[slot] = row.dkId;
      current.nameIdBySlot[slot] = row.nameId;
    }
    if (format === "showdown" && row.rosterPositions.includes("FLEX")) { current.salary = row.salary; current.dkId = row.dkId; current.nameId = row.nameId; }
    byId.set(identityKey, current);
  }
  const players = [...byId.values()];
  if (format === "showdown") for (const player of players) {
    if (player.salaryBySlot.FLEX != null && player.salaryBySlot.CPT === player.salaryBySlot.FLEX)
      player.salaryBySlot.CPT = Math.round(player.salaryBySlot.FLEX * 1.5);
    if (player.salaryBySlot.FLEX == null && player.salaryBySlot.CPT != null)
      player.salaryBySlot.FLEX = Math.round(player.salaryBySlot.CPT / 1.5);
    player.salary = Number(player.salaryBySlot.FLEX ?? player.salary);
  }
  return { format, players, slateHash: stableHash(JSON.stringify(players.map((row) => [row.playerKey, row.idBySlot, row.salaryBySlot, row.team, row.gameInfo]))), importedAt: new Date().toISOString() };
}

export function joinDfsContext(slate, context) {
  const contextByKey = new Map((context?.players || []).map((player) => [`${normalizeName(player.name)}|${normalizeTeam(player.team)}|${player.position}`, player]));
  const contextByTeamDst = new Map((context?.players || []).filter((player) => player.position === "DST").map((player) => [normalizeTeam(player.team), player]));
  const unmatched = [], players = [], matchupMismatches = [];
  for (const player of slate.players) {
    const projection = player.position === "DST" ? contextByTeamDst.get(player.team) : contextByKey.get(`${player.normalizedName}|${player.team}|${player.position}`);
    if (!projection) { unmatched.push(player); continue; }
    const templateOpponent = player.team === player.away ? player.home : player.team === player.home ? player.away : "";
    if (templateOpponent && normalizeTeam(projection.opponent) !== normalizeTeam(templateOpponent)) {
      matchupMismatches.push({ ...player, projectedOpponent: projection.opponent, templateOpponent });
      continue;
    }
    players.push({ ...player, ...projection, dkId: player.dkId, nameId: player.nameId, salary: player.salary,
      rosterPositions: player.rosterPositions, salaryBySlot: player.salaryBySlot, gameInfo: player.gameInfo,
      started: Number.isFinite(Date.parse(projection.kickoff || player.kickoff || "")) && Date.parse(projection.kickoff || player.kickoff) <= Date.now(),
      value: Number(projection.projection || 0) / Math.max(1, player.salary) * 1000 });
  }
  return { ...slate, contextGeneratedAt: context?.generatedAt, modelGeneratedAt: context?.modelGeneratedAt,
    modelVersion: context?.modelVersion, modelBuildId: context?.modelBuildId, season: context?.season, week: context?.week, players, unmatched, matchupMismatches };
}

export function salaryFor(player, slot) {
  return Number(player.salaryBySlot?.[slot] ?? (slot === "CPT" ? Math.round(Number(player.salary || 0) * 1.5) : player.salary));
}
export function eligibleFor(player, slot, format) {
  if (!player?.available) return false;
  if (format === "showdown") return player.rosterPositions.includes(slot) || player.rosterPositions.includes("FLEX") || slot === "CPT";
  if (slot === "FLEX") return ["RB", "WR", "TE"].includes(player.position);
  return player.position === slot || (slot === "DST" && player.position === "DST");
}

export function validateDfsLineup(lineup, format) {
  const rules = DK_RULES[format];
  const errors = [];
  if (!rules || lineup.length !== rules.slots.length) errors.push(`A ${format} lineup needs ${rules?.slots.length || 0} players.`);
  if (new Set(lineup.map((row) => row.player.dkId)).size !== lineup.length) errors.push("A player cannot appear twice.");
  const salary = lineup.reduce((sum, row) => sum + salaryFor(row.player, row.slot), 0);
  if (salary > rules.salaryCap) errors.push(`Salary is $${(salary - rules.salaryCap).toLocaleString()} over the cap.`);
  lineup.forEach((row) => { if (!eligibleFor(row.player, row.slot, format)) errors.push(`${row.player.name} is not eligible at ${row.slot}.`); });
  if (format === "showdown" && new Set(lineup.map((row) => row.player.team)).size < 2) errors.push("Showdown requires players from both teams.");
  if (format === "classic" && new Set(lineup.map((row) => row.player.gameKey)).size < 2) errors.push("Classic requires players from at least two games.");
  return { valid: !errors.length, errors, salary, remaining: rules.salaryCap - salary };
}

export function lineupCsv(lineups, format) {
  const slots = DK_RULES[format].slots;
  const quote = (value) => `"${String(value || "").replace(/"/g, '""')}"`;
  return [slots.join(","), ...lineups.map((lineup) => lineup.map((row) => quote(row.player.nameIdBySlot?.[row.slot] || row.player.nameId || `${row.player.name} (${row.player.dkId})`)).join(","))].join("\r\n");
}

