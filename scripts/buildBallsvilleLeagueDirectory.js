const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const dataDir = path.join(root, "public", "data");
const files = fs.readdirSync(dataDir).filter((name) => /^ballsville-stats-\d{4}\.json$/.test(name));

for (const file of files) {
  const source = JSON.parse(fs.readFileSync(path.join(dataDir, file), "utf8"));
  const season = Number(source.season || file.match(/(\d{4})/)?.[1]);
  const outputFile = path.join(dataDir, `ballsville-leagues-${season}.json`);
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(outputFile, "utf8")); } catch {}
  const leagueIds = [...new Set([
    ...(source.scorecards || []).map((row) => String(row.leagueId || "")),
    ...(source.teams || []).map((row) => String(row.leagueId || "")),
  ].filter(Boolean))].sort();
  const managerUsernames = [...new Set([
    ...(source.scorecards || []).map((row) => String(row.owner?.username || row.owner?.name || "").trim().toLowerCase()),
    ...(source.teams || []).map((row) => String(row.owner?.username || row.owner?.name || "").trim().toLowerCase()),
  ].filter(Boolean))].sort();
  const output = {
    schemaVersion: 1,
    season,
    generatedAt: source.generatedAt || new Date().toISOString(),
    source: file,
    leagueIds,
    managerUsernames,
    managerRecords: source.managerRecords?.length ? source.managerRecords : existing.managerRecords || [],
  };
  if (!source.managerRecords?.length && existing.managerRecords?.length) output.generatedAt = existing.generatedAt || output.generatedAt;
  fs.writeFileSync(outputFile, `${JSON.stringify(output)}\n`);
  console.log(`Saved ${leagueIds.length} Ballsville league IDs and ${managerUsernames.length} managers for ${season}.`);
}
