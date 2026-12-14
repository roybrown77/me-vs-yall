const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  getNextRankingsCacheRefreshAt,
  isStandingsCacheEntryExpired,
} = require('../standings/standingsCacheSchedule');
const {
  getCachedStandingsPayload,
  clearStandingsCache,
  setStandingsPayloadComputerForTests,
} = require('../standings/standingsCache');

const localDate = (year, month, day, hour, minute = 0) =>
  new Date(year, month - 1, day, hour, minute, 0, 0);

test('getNextRankingsCacheRefreshAt uses 7 a.m. on non-game days', () => {
  const atSixAm = localDate(2026, 3, 15, 6, 30);
  assert.equal(
    getNextRankingsCacheRefreshAt(atSixAm, false),
    localDate(2026, 3, 15, 7).getTime()
  );
});

test('isStandingsCacheEntryExpired respects expiresAt', () => {
  const now = localDate(2026, 3, 15, 12).getTime();
  assert.equal(
    isStandingsCacheEntryExpired(
      { expiresAt: now + 60_000, cachedAt: now },
      { now, seasonGames: [] }
    ),
    false
  );
  assert.equal(
    isStandingsCacheEntryExpired(
      { expiresAt: now - 1, cachedAt: now },
      { now, seasonGames: [] }
    ),
    true
  );
});

test('getCachedStandingsPayload serves cache and coalesces in-flight builds', async () => {
  clearStandingsCache();

  let buildCount = 0;
  setStandingsPayloadComputerForTests(async () => {
    buildCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 25));
    return {
      rankingsAvailable: true,
      rankings: [{ teamId: 'a', gamesPlayed: 9 }],
      seasonGames: [],
    };
  });

  const params = {
    leagueId: '59723313734d1d6202a85f10',
    year: '2026',
    weekId: 'week-a',
    endDateTime: '2026-10-01T00:00:00.000Z',
  };

  try {
    const [first, second] = await Promise.all([
      getCachedStandingsPayload(params),
      getCachedStandingsPayload(params),
    ]);

    assert.equal(buildCount, 1);
    assert.equal(first.rankings[0].teamId, 'a');
    assert.equal(second.rankings[0].teamId, 'a');

    const third = await getCachedStandingsPayload(params);
    assert.equal(buildCount, 1);
    assert.equal(third.rankings[0].teamId, 'a');
  } finally {
    setStandingsPayloadComputerForTests(null);
    clearStandingsCache();
  }
});