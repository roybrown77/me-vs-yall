const test = require('node:test');
const assert = require('node:assert/strict');

const { getPlayHistory } = require('../utilities');
const {
  ESPN_PBP_PLAY_HISTORY_LIMIT,
  deriveLiveFieldFromPlays,
  isHistoryEligiblePlay,
  mergePlayHistoryFromEspnPlays,
  parseEspnNflSummaryForPlayByPlay,
} = require('../espnNflPlayByPlay');

const NFL_LEAGUE_ID = '59723313734d1d6202a85f10';

test('parseEspnNflSummaryForPlayByPlay derives down and possession from latest scrimmage play', () => {
  const parsed = parseEspnNflSummaryForPlayByPlay({
    header: {
      competitions: [
        {
          competitors: [
            { team: { id: '12', abbreviation: 'KC' }, homeAway: 'away' },
            { team: { id: '14', abbreviation: 'LAR' }, homeAway: 'home' },
          ],
        },
      ],
    },
    drives: {
      previous: [
        {
          plays: [
            {
              text: 'P.Mahomes kneels to LA 20 for -1 yards.',
              period: { number: 4 },
              clock: { displayValue: '0:38' },
              start: {
                down: 2,
                distance: 11,
                downDistanceText: '2nd & 11 at LAR 19',
                team: { id: '12' },
              },
            },
            { text: 'END GAME', period: { number: 4 }, clock: { displayValue: '0:00' } },
          ],
        },
      ],
    },
  });

  assert.equal(parsed.liveField.down, '2nd & 11 at LAR 19');
  assert.equal(parsed.liveField.possession, 'KC');
  assert.equal(parsed.liveField.currentTime, '0:38 - 4th');
});

test('isHistoryEligiblePlay filters end-of-game and timeout rows', () => {
  assert.equal(isHistoryEligiblePlay({ text: 'Touchdown run' }), true);
  assert.equal(isHistoryEligiblePlay({ text: 'END GAME' }), false);
  assert.equal(isHistoryEligiblePlay({ text: 'Official Timeout at 13:05.' }), false);
});

test('mergePlayHistoryFromEspnPlays accumulates eligible plays without duplicates', () => {
  const plays = [
    {
      text: '(Shotgun) P.Mahomes pass short left to J.Downs.',
      period: { number: 4 },
      clock: { displayValue: '14:18' },
    },
    {
      text: '(Shotgun) P.Mahomes pass short left to J.Downs.',
      period: { number: 4 },
      clock: { displayValue: '14:18' },
    },
    {
      text: 'K.Walker left end for 5 yards, TOUCHDOWN.',
      period: { number: 4 },
      clock: { displayValue: '10:55' },
    },
  ];

  const playHistory = mergePlayHistoryFromEspnPlays({
    plays,
    leagueId: NFL_LEAGUE_ID,
    existingPlayHistory: [],
    getPlayHistory,
  });

  assert.equal(playHistory.length, 2);
  assert.equal(
    playHistory.some((entry) => entry.lastPlay.includes('TOUCHDOWN')),
    true
  );
});

test('mergePlayHistoryFromEspnPlays only processes and stores the most recent plays from the feed', () => {
  const plays = [];
  const feedPlayCount = ESPN_PBP_PLAY_HISTORY_LIMIT + 20;

  for (let index = 0; index < feedPlayCount; index += 1) {
    plays.push({
      text: `Play number ${index} completes.`,
      period: { number: 4 },
      clock: {
        displayValue: `${String(14 - Math.floor(index / 10)).padStart(2, '0')}:${String(
          59 - (index % 60)
        ).padStart(2, '0')}`,
      },
    });
  }

  const playHistory = mergePlayHistoryFromEspnPlays({
    plays,
    leagueId: NFL_LEAGUE_ID,
    existingPlayHistory: [],
    getPlayHistory,
  });

  const lastPlayIndex = feedPlayCount - 1;
  const droppedPlayIndex = feedPlayCount - ESPN_PBP_PLAY_HISTORY_LIMIT - 1;

  assert.equal(playHistory.length, ESPN_PBP_PLAY_HISTORY_LIMIT);
  assert.equal(
    playHistory.some(
      (entry) => entry.lastPlay === `Play number ${lastPlayIndex} completes.`
    ),
    true
  );
  assert.equal(
    playHistory.some((entry) => entry.lastPlay === 'Play number 0 completes.'),
    false
  );
  assert.equal(
    playHistory.some(
      (entry) => entry.lastPlay === `Play number ${droppedPlayIndex} completes.`
    ),
    false
  );
});