const { inferSeasonType } = require('./rankings');

const parseRegularSeasonWeekNumber = (week = {}) => {
  const labels = [week.description, week.name, week.displayName]
    .map((value) => String(value || '').trim())
    .filter(Boolean);

  for (const label of labels) {
    const match = label.match(/\bweek\s*(\d+)\b/i);
    if (match) {
      const weekNumber = parseInt(match[1], 10);
      if (Number.isFinite(weekNumber) && weekNumber > 0) {
        return weekNumber;
      }
    }
  }

  return null;
};

const minExpectedGamesPlayed = (regularSeasonWeekNumber) => {
  if (!regularSeasonWeekNumber || regularSeasonWeekNumber < 2) {
    return 0;
  }

  return Math.max(0, regularSeasonWeekNumber - 2);
};

const assessStandingsRecordIntegrity = ({
  currentWeek,
  weeks = [],
  rankings = [],
  isNflLeague = false,
}) => {
  const seasonType = inferSeasonType(currentWeek);
  const weekNumber = parseRegularSeasonWeekNumber(currentWeek);
  const minExpectedGames = minExpectedGamesPlayed(weekNumber);

  const baseline = {
    networkIssue: false,
    minExpectedGames,
    regularSeasonWeekNumber: weekNumber,
  };

  if (!isNflLeague || seasonType !== 2 || !weekNumber || minExpectedGames < 1) {
    return baseline;
  }

  if (!rankings.length) {
    return baseline;
  }

  const shortTeams = rankings.filter(
    (entry) => (entry.gamesPlayed || 0) < minExpectedGames
  );

  return {
    ...baseline,
    networkIssue: shortTeams.length > 0,
    shortTeamCount: shortTeams.length,
    shortTeams: shortTeams.map((entry) => ({
      teamId: entry.teamId,
      shortLocation: entry.shortLocation,
      gamesPlayed: entry.gamesPlayed,
    })),
  };
};

module.exports = {
  parseRegularSeasonWeekNumber,
  minExpectedGamesPlayed,
  assessStandingsRecordIntegrity,
};