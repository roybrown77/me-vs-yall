const {
  getStandingsCacheExpiryMs,
  isRankingsGameDay,
  isStandingsCacheEntryExpired,
  hasGamesInProgress,
} = require('./standingsCacheSchedule');

const defaultComputeStandingsPayload = async (params) => {
  const { buildStandingsPayload } = require('./standingsService');
  return buildStandingsPayload(params);
};

let computeStandingsPayload = defaultComputeStandingsPayload;

const cache = new Map();
const inflight = new Map();
const MAX_ENTRIES = 32;

const getStandingsCacheKey = ({ leagueId, year, weekId, endDateTime }) =>
  `${String(leagueId)}|${String(year)}|${String(weekId)}|${String(endDateTime)}`;

const pruneCache = () => {
  if (cache.size <= MAX_ENTRIES) {
    return;
  }

  const oldestKey = [...cache.entries()].sort((a, b) => a[1].cachedAt - b[1].cachedAt)[0]
    ?.[0];
  if (oldestKey) {
    cache.delete(oldestKey);
  }
};

const writeCacheEntry = (key, payload) => {
  const cachedAt = Date.now();
  const seasonGames = payload?.seasonGames || [];
  const isGameDay = isRankingsGameDay(seasonGames, new Date(cachedAt));
  const gamesInProgress = hasGamesInProgress(seasonGames);
  const expiresAt = getStandingsCacheExpiryMs(new Date(cachedAt), {
    isGameDay,
    gamesInProgress,
  });

  cache.set(key, {
    payload,
    cachedAt,
    expiresAt,
  });
  pruneCache();
};

const getCachedStandingsPayload = async ({
  leagueId,
  year,
  weekId,
  endDateTime,
  bypassCache = false,
}) => {
  const key = getStandingsCacheKey({ leagueId, year, weekId, endDateTime });

  if (!bypassCache) {
    const hit = cache.get(key);
    if (
      hit &&
      !isStandingsCacheEntryExpired(hit, {
        seasonGames: hit.payload?.seasonGames,
      })
    ) {
      return hit.payload;
    }
  } else {
    cache.delete(key);
  }

  const existing = inflight.get(key);
  if (existing) {
    return existing;
  }

  const compute = computeStandingsPayload({
    leagueId,
    year,
    weekId,
    endDateTime,
  })
    .then((payload) => {
      writeCacheEntry(key, payload);
      inflight.delete(key);
      return payload;
    })
    .catch((error) => {
      inflight.delete(key);
      throw error;
    });

  inflight.set(key, compute);
  return compute;
};

const clearStandingsCache = () => {
  cache.clear();
  inflight.clear();
};

const setStandingsPayloadComputerForTests = (computer) => {
  computeStandingsPayload = computer || defaultComputeStandingsPayload;
};

module.exports = {
  getStandingsCacheKey,
  getCachedStandingsPayload,
  clearStandingsCache,
  setStandingsPayloadComputerForTests,
};