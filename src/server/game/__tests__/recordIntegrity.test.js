const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  minExpectedGamesPlayed,
  assessStandingsRecordIntegrity,
} = require('../standings/recordIntegrity');

test('minExpectedGamesPlayed matches regular-season week depth', () => {
  assert.equal(minExpectedGamesPlayed(10), 8);
  assert.equal(minExpectedGamesPlayed(2), 0);
  assert.equal(minExpectedGamesPlayed(null), 0);
});

test('assessStandingsRecordIntegrity flags network issue when records lag week', () => {
  const currentWeek = { description: 'Week 10' };
  const rankings = [
    {
      teamId: 'a',
      shortLocation: 'KC',
      gamesPlayed: 9,
    },
    {
      teamId: 'b',
      shortLocation: 'NYJ',
      gamesPlayed: 7,
    },
  ];

  const ok = assessStandingsRecordIntegrity({
    currentWeek,
    weeks: [currentWeek],
    rankings: [rankings[0]],
    isNflLeague: true,
  });
  assert.equal(ok.networkIssue, false);

  const bad = assessStandingsRecordIntegrity({
    currentWeek,
    weeks: [currentWeek],
    rankings,
    isNflLeague: true,
  });
  assert.equal(bad.networkIssue, true);
  assert.equal(bad.minExpectedGames, 8);
});