import { buildPropBoard } from "./propLabModel.js";
import { nflSeasonForDate } from "./lib/nflSeason.mjs";

const season = Number(process.argv.find((arg) => arg.startsWith("--season="))?.split("=")[1]) || nflSeasonForDate();
const board = buildPropBoard({ season, archive: !process.argv.includes("--no-archive") });
console.log(`Built Prop Lab board with ${board.predictionCount} scored offers (${board.rejectedCount} rejected).`);

