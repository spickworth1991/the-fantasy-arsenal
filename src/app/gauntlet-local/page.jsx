import { readFile } from "node:fs/promises";
import Papa from "papaparse";
import { notFound } from "next/navigation";

// Production prerenders the not-found branch, keeping the Node-only local
// dashboard out of Cloudflare's dynamic routes.
export const dynamic = "force-static";
export const runtime = "nodejs";

const sheetUrl = "https://docs.google.com/spreadsheets/d/167I0A7RcXSwUZ0eHbJs5PF6mcke7ZnrKoCu-J37-Z7k/export?format=csv&gid=1677147952";
const directory = "C:/Users/spick/Projects/DiscordBot/data/private";
const key = (value) => String(value || "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
const points = (value) => Number(value || 0).toFixed(2);

export default async function GauntletLocalPage() {
  if (process.env.NODE_ENV !== "development") notFound();
  let teams = [], error = "", updated = "";
  try {
    const [saved, field, response] = await Promise.all([
      readFile(`${directory}/leaderboards_2026.json`, "utf8").then(JSON.parse),
      readFile(`${directory}/gauntlet-2026.json`, "utf8").then(JSON.parse),
      fetch(sheetUrl, { cache: "no-store", signal: AbortSignal.timeout(15000) }),
    ]);
    if (!response.ok) throw new Error(`Wager sheet returned ${response.status}`);
    const rows = Papa.parse(await response.text()).data;
    const leagues = field.tabs.find((tab) => key(tab.name) === "v1").leagues;
    const owners = JSON.parse(saved.raw)["2026"].gauntlet.owners;
    updated = saved.date;
    let league = null;
    for (const row of rows.slice(3)) {
      const name = String(row[1] || "").trim();
      const knownLeague = leagues.find((item) => key(item.name) === key(name));
      if (knownLeague && !String(row[0] || "").trim()) { league = knownLeague.name; continue; }
      if (!league || !name || !String(row[0] || "").trim()) continue;
      const matches = owners.filter((owner) => key(owner.username || owner.ownerName) === key(name) && key(owner.leagueName).replace(/^god/, "") === key(league));
      teams.push({ league, name, bank: row[2], main: row[3], side1: row[4], side2: row[5], owner: matches.length === 1 ? matches[0] : null });
      league = null;
    }
    teams.sort((a, b) => Number(b.owner?.total || 0) - Number(a.owner?.total || 0));
  } catch (cause) { error = cause.message; }

  return <main style={{ maxWidth: 1400, margin: "auto", padding: 28, color: "#e5edf8", fontFamily: "system-ui" }}>
    <h1>Gauntlet wager comparison</h1>
    <p>Local view · 2026 season · leaderboard saved {updated ? new Date(updated).toLocaleString() : "unavailable"}</p>
    {error && <p>Unable to load data: {error}</p>}
    <p>Totals are the published season totals. Weekly scores reflect changing rosters and scoring stages; zeros may represent elimination or unplayed weeks. Wager coins are shown as recorded in the live sheet.</p>
    <div style={{ overflowX: "auto" }}><table style={{ borderCollapse: "collapse", width: "100%", minWidth: 1100, textAlign: "right" }}><thead><tr>{["League", "Manager", "Bank", "Main", "Side 1", "Side 2", "Total", ...Array.from({ length: 16 }, (_, i) => `W${i + 1}`)].map((label) => <th key={label} style={{ padding: 8, borderBottom: "1px solid #475569" }}>{label}</th>)}</tr></thead><tbody>{teams.map((team) => <tr key={team.league} style={{ background: key(team.name) === "stickypicky" ? "#164e63" : "transparent" }}>{[team.league, team.name, team.bank || "—", team.main || "—", team.side1 || "—", team.side2 || "—", team.owner ? points(team.owner.total) : "Unmatched", ...Array.from({ length: 16 }, (_, i) => team.owner ? points(team.owner.weekly?.[i + 1]) : "—")].map((value, i) => <td key={i} style={{ padding: 8, borderBottom: "1px solid #263449", whiteSpace: "nowrap" }}>{value}</td>)}</tr>)}</tbody></table></div>
    <p>StickyPicky’s Anubis entry is highlighted. The sheet currently records its decision in the bank column. Season totals alone cannot establish a Week 17 win probability or expected value.</p>
  </main>;
}
