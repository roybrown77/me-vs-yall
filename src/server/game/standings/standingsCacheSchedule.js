const RANKINGS_DAILY_REFRESH_HOUR = 7;
const RANKINGS_DAILY_REFRESH_SLOT = { hour: 7, minute: 0 };
const RANKINGS_GAME_DAY_REFRESH_SLOTS = [
  { hour: 7, minute: 0 },
  { hour: 13, minute: 0 },
  { hour: 17, minute: 0 },
  { hour: 20, minute: 0 },
  { hour: 23, minute: 59 },
];

const isSameLocalCalendarDay = (dateA, dateB) =>
  dateA.getFullYear() === dateB.getFullYear() &&
  dateA.getMonth() === dateB.getMonth() &&
  dateA.getDate() === dateB.getDate();

const isRankingsGameDay = (games = [], referenceDate = new Date()) => {
  if (!Array.isArray(games) || !games.length) {
    return false;
  }

  const refDate =
    referenceDate instanceof Date ? referenceDate : new Date(referenceDate);
  const refMs = refDate.getTime();
  if (Number.isNaN(refMs)) {
    return false;
  }

  return games.some((game) => {
    if (!game?.startDateTime) {
      return false;
    }
    const startDate = new Date(game.startDateTime);
    const startMs = startDate.getTime();
    if (Number.isNaN(startMs)) {
      return false;
    }
    if (isSameLocalCalendarDay(startDate, refDate)) {
      return true;
    }
    return startMs <= refMs + 5000 && !game.isGameOver;
  });
};

const getRankingsCacheRefreshSlots = (isGameDay = false) =>
  isGameDay ? RANKINGS_GAME_DAY_REFRESH_SLOTS : [RANKINGS_DAILY_REFRESH_SLOT];

const getNextRankingsCacheRefreshAt = (fromDate = new Date(), isGameDay = false) => {
  const fromMs = fromDate.getTime();
  const slots = getRankingsCacheRefreshSlots(isGameDay);

  for (let dayOffset = 0; dayOffset < 366; dayOffset += 1) {
    const dayStart = new Date(fromDate);
    dayStart.setHours(0, 0, 0, 0);
    dayStart.setDate(dayStart.getDate() + dayOffset);

    for (const { hour, minute = 0 } of slots) {
      const slot = new Date(dayStart);
      slot.setHours(hour, minute, 0, 0);
      if (slot.getTime() > fromMs) {
        return slot.getTime();
      }
    }
  }

  const fallback = new Date(fromDate);
  fallback.setDate(fallback.getDate() + 1);
  fallback.setHours(RANKINGS_DAILY_REFRESH_HOUR, 0, 0, 0);
  return fallback.getTime();
};

const getStandingsCacheExpiryMs = (
  fromDate = new Date(),
  { isGameDay = false, gamesInProgress = false } = {}
) => getNextRankingsCacheRefreshAt(fromDate, Boolean(isGameDay || gamesInProgress));

const hasGamesInProgress = (games = []) =>
  games.some((game) => {
    if (!game?.startDateTime || game.isGameOver) {
      return false;
    }
    const startMs = new Date(game.startDateTime).getTime();
    return Number.isFinite(startMs) && startMs <= Date.now() + 5000;
  });

const isStandingsCacheEntryExpired = (
  entry,
  { now = Date.now(), seasonGames = [] } = {}
) => {
  if (!entry?.expiresAt) {
    return true;
  }

  const isGameDay = isRankingsGameDay(seasonGames, new Date(now));
  const gamesInProgress = hasGamesInProgress(seasonGames);

  if (now >= entry.expiresAt) {
    return true;
  }

  const activeGameDay = Boolean(isGameDay || gamesInProgress);
  if (activeGameDay && entry.cachedAt) {
    const gameDayExpiry = getStandingsCacheExpiryMs(new Date(entry.cachedAt), {
      isGameDay: true,
    });
    if (now >= gameDayExpiry) {
      return true;
    }
  }

  return false;
};

module.exports = {
  getNextRankingsCacheRefreshAt,
  getStandingsCacheExpiryMs,
  isRankingsGameDay,
  isStandingsCacheEntryExpired,
  hasGamesInProgress,
};