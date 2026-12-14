const mongoose = require('mongoose');
const moment = require('moment-timezone');

const gameRepository = require('../databaseRepositories/GameRepository');
const gameWeekRepository = require('../databaseRepositories/GameWeekRepository');
const { playHistoryCount } = require('../../../../config');
const {
  nbaTeams,
  premierLeagueTeams,
  ncaaTeams,
  mlbTeams,
  boxingCompetitors,
  ufcCompetitors,
  mlsTeams,
  nba2kCompetitors,
  wnbaTeams,
} = require('../../utilities/teams');
const { nflTeams } = require('../../utilities/teams/nfl');

const teamsByLeagueId = {
  '59723313734d1d6202a85f10': nflTeams,
  '59723313734d1d6202a85f15': ncaaTeams,
  '59723313734d1d6202a85f17': premierLeagueTeams,
  '59723313734d1d6202a85f29': mlsTeams,
  '59723313734d1d6202a85f27': ufcCompetitors,
  '59723313734d1d6202a85f25': boxingCompetitors,
  '59723313734d1d6202a85f21': mlbTeams,
  '59723313734d1d6202a85f19': nbaTeams,
  '59723313734d1d6202a85f37': wnbaTeams,
  '59723313734d1d6202a85f33': ncaaTeams,
  '59723313734d1d6202a85f31': ncaaTeams,
  '59723313734d1d6202a85f35': nba2kCompetitors,
};

const {
  areRankingsAvailableForWeek,
  getRankingsSeasonBeginDateTime,
  getEarliestPlayoffWeekBegin,
  getLatestPlayoffWeekEnd,
  isFirstRegularSeasonWeek,
  resolveRankingSnapshots,
  buildTeamRankings,
  attachRankMovement,
} = require('./rankings');
const {
  buildPlayoffBracket,
  buildPlayoffRaceStatusByTeamId,
} = require('./playoffSeeds');
const { assessStandingsRecordIntegrity } = require('./recordIntegrity');

const NFL_LEAGUE_ID = '59723313734d1d6202a85f10';

const limitPlayHistoryForResponse = (game) => {
  if (!Array.isArray(game?.playHistory)) {
    return;
  }

  const limit = Number(playHistoryCount) || 10;
  if (game.playHistory.length > limit) {
    game.playHistory = game.playHistory.slice(0, limit);
  }
};

const normalizeRankingGame = (game) => {
  limitPlayHistoryForResponse(game);
  if (!game.isGameOver && game.finalStatusDueAt) {
    game.isGameOver = true;
  }
  return game;
};

const fetchRankingGames = async ({
  leagueId,
  year,
  beginDateTime,
  endDateTime,
}) => {
  const seasonStart = moment(String(year) + '0601');
  const leagueObjectId = new mongoose.Types.ObjectId(leagueId);

  const rankingsSearch = {
    leagueId: leagueObjectId,
    year,
    isHidden: { $ne: true },
    $or: [{ isGameOver: true }, { finalStatusDueAt: { $ne: null } }],
    startDateTime: {
      $gt: new Date(
        !beginDateTime || beginDateTime === '-1'
          ? seasonStart
          : moment(beginDateTime)
      ),
      $lt: new Date(moment(endDateTime)),
    },
  };

  const rankingsFields = {
    competitors: 1,
    startDateTime: 1,
    year: 1,
    isGameOver: 1,
    playHistory: 1,
    currentTime: 1,
    finalStatusDueAt: 1,
  };

  const rankingGames = await gameRepository
    .find(rankingsSearch, rankingsFields, {})
    .lean()
    .exec();

  return rankingGames.map(normalizeRankingGame);
};

const findWeekById = (weeks, weekId) =>
  weeks.find((week) => String(week._id) === String(weekId));

const buildStandingsPayload = async ({
  leagueId,
  year,
  weekId,
  endDateTime,
}) => {
  const leagueObjectId = new mongoose.Types.ObjectId(leagueId);
  const weeks = await gameWeekRepository.find({
    leagueId: leagueObjectId,
    year,
  });
  const currentWeek = findWeekById(weeks, weekId);

  if (!currentWeek || !endDateTime) {
    return {
      rankingsAvailable: false,
      usesPriorPlayoffs: false,
      rankings: [],
      playoffBracket: { hasResults: false, conferences: [] },
      playoffRace: { hasResults: false, statusByTeamId: {} },
      seasonGames: [],
      teams: [],
      recordIntegrity: { networkIssue: false, minExpectedGames: 0 },
    };
  }

  const rankingsAvailable = areRankingsAvailableForWeek(currentWeek, weeks);
  const isNflLeague = String(leagueId) === NFL_LEAGUE_ID;
  const teams = teamsByLeagueId[String(leagueId)] || [];

  const seasonBeginDateTime =
    getRankingsSeasonBeginDateTime(weeks) ?? '-1';
  const seasonGames = rankingsAvailable
    ? await fetchRankingGames({
        leagueId,
        year,
        beginDateTime: seasonBeginDateTime,
        endDateTime,
      })
    : [];

  let priorYearWeeks = [];
  let priorYearGames = [];

  if (
    rankingsAvailable &&
    isFirstRegularSeasonWeek(currentWeek, weeks)
  ) {
    const priorYear = Number(year) - 1;
    priorYearWeeks = await gameWeekRepository.find({
      leagueId: leagueObjectId,
      year: priorYear,
    });

    const priorPlayoffBeginDateTime = getEarliestPlayoffWeekBegin(
      priorYearWeeks
    );
    const priorPlayoffEndDateTime = getLatestPlayoffWeekEnd(priorYearWeeks);

    if (priorPlayoffBeginDateTime && priorPlayoffEndDateTime) {
      priorYearGames = await fetchRankingGames({
        leagueId,
        year: priorYear,
        beginDateTime: priorPlayoffBeginDateTime,
        endDateTime: priorPlayoffEndDateTime,
      });
    }
  }

  const snapshots = resolveRankingSnapshots({
    currentYear: year,
    currentWeek,
    weeks,
    seasonGames,
    priorYearGames,
    priorYearWeeks,
    endDateTime,
  });

  const currentRankings = buildTeamRankings({
    games: snapshots.current,
    teams,
  });
  const previousRankings = buildTeamRankings({
    games: snapshots.previous,
    teams,
  });
  const rankings = attachRankMovement(currentRankings, previousRankings);

  const playoffBracket =
    isNflLeague && snapshots.rankingsAvailable
      ? buildPlayoffBracket({
          teams,
          seasonGames,
          liveGames: [],
          weeks,
        })
      : { hasResults: false, conferences: [] };

  const playoffRace =
    isNflLeague && snapshots.rankingsAvailable
      ? buildPlayoffRaceStatusByTeamId({
          teams,
          seasonGames,
          liveGames: [],
          weeks,
        })
      : { hasResults: false, statusByTeamId: {} };

  const recordIntegrity = assessStandingsRecordIntegrity({
    currentWeek,
    weeks,
    rankings,
    isNflLeague,
  });

  return {
    rankingsAvailable: snapshots.rankingsAvailable,
    usesPriorPlayoffs: snapshots.usesPriorPlayoffs,
    rankings,
    playoffBracket,
    playoffRace,
    seasonGames,
    priorYearWeeks,
    priorYearGames,
    teams,
    recordIntegrity,
  };
};

module.exports = {
  buildStandingsPayload,
  fetchRankingGames,
};