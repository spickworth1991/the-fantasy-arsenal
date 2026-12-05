import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const clean = (value) => String(value ?? "").trim();
const num = (value) => Number(value || 0);
const requestedSeason = Number(process.argv.find((arg) => arg.startsWith("--season="))?.split("=")[1]);

async function resolveSeason() {
  if (Number.isInteger(requestedSeason) && requestedSeason >= 2000) return requestedSeason;
  const response = await fetch("https://api.sleeper.app/v1/state/nfl");
  if (!response.ok) throw new Error(`Sleeper NFL state returned ${response.status}.`);
  const season = Number((await response.json())?.season);
  if (!Number.isInteger(season)) throw new Error("Sleeper did not return a valid NFL season.");
  return season;
}

async function getRosters(leagueId) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`https://api.sleeper.app/v1/league/${leagueId}/rosters`);
      if (response.ok) return await response.json();
      lastError = new Error(`Sleeper ${response.status} for league ${leagueId}.`);
      if (response.status !== 429 && response.status < 500) break;
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
  }
  throw lastError || new Error(`Sleeper roster request failed for ${leagueId}.`);
}

async function mapLimit(rows, limit, worker) {
  const output = new Array(rows.length); let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(limit, rows.length) }, async () => {
    while (cursor < rows.length) { const index = cursor++; output[index] = await worker(rows[index], index); }
  }));
  return output;
}

const season = await resolveSeason();
const sourceFile = path.join(root, "public", "data", `ballsville-stats-${season}.json`);
if (!fs.existsSync(sourceFile)) throw new Error(`Missing ${path.relative(root, sourceFile)}.`);
const source = JSON.parse(fs.readFileSync(sourceFile, "utf8"));
const seatManagers = new Map();
for (const row of [...(source.scorecards || []), ...(source.teams || [])]) {
  const leagueId = clean(row.leagueId), rosterId = clean(row.rosterId);
  const username = clean(row.owner?.username || row.owner?.name).toLowerCase();
  if (!leagueId || !rosterId || !username) continue;
  const key = `${leagueId}:${rosterId}`;
  if (!seatManagers.has(key)) seatManagers.set(key, new Set());
  seatManagers.get(key).add(username);
}
const leagueIds = [...new Set([...seatManagers.keys()].map((key) => key.split(":")[0]))].sort();
const failures = [];
const leagueRosters = await mapLimit(leagueIds, 6, async (leagueId) => {
  try { return { leagueId, rosters: await getRosters(leagueId) }; }
  catch (error) { failures.push({ leagueId, error: error.message }); return null; }
});
const successful = leagueRosters.filter(Boolean);
if (successful.length < Math.ceil(leagueIds.length * 0.9)) throw new Error(`Only ${successful.length}/${leagueIds.length} Ballsville leagues refreshed; previous index preserved.`);

const records = new Map();
for (const { leagueId, rosters } of successful) for (const roster of rosters || []) {
  const usernames = seatManagers.get(`${leagueId}:${clean(roster.roster_id)}`) || [];
  for (const username of usernames) {
    const settings = roster.settings || {};
    const record = records.get(username) || { username, wins: 0, losses: 0, ties: 0, pointsFor: 0, leagues: 0 };
    record.wins += num(settings.wins); record.losses += num(settings.losses); record.ties += num(settings.ties);
    record.pointsFor += num(settings.fpts) + num(settings.fpts_decimal) / 100; record.leagues += 1;
    records.set(username, record);
  }
}
const output = {
  schemaVersion: 2, season, generatedAt: new Date().toISOString(), source: path.basename(sourceFile),
  coverage: { requestedLeagues: leagueIds.length, refreshedLeagues: successful.length, failedLeagues: failures },
  leagueIds, managerUsernames: [...new Set([...seatManagers.values()].flatMap((set) => [...set]))].sort(),
  managerRecords: [...records.values()].sort((a, b) => a.username.localeCompare(b.username)),
};
const outputFile = path.join(root, "public", "data", `ballsville-leagues-${season}.json`);
fs.writeFileSync(outputFile, `${JSON.stringify(output)}\n`);
console.log(`Saved ${output.managerRecords.length} Ballsville manager records from ${successful.length}/${leagueIds.length} leagues.`);
