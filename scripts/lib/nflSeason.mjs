// The NFL season is named for the year in which its regular season starts.
// January and February games belong to the preceding season; in March the
// upcoming season becomes the default for offseason and draft preparation.
export function nflSeasonForDate(date = new Date()) {
  const year = date.getUTCFullYear();
  return date.getUTCMonth() < 2 ? year - 1 : year;
}
