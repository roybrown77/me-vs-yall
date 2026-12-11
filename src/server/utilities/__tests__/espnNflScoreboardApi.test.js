const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildApiCurrentTime,
  buildEspnKickoffByGameId,
  enrichScrapedResultsWithEspnKickoffs,
  parseEspnScoreboardEventToResult,
  parseEspnScoreboardEvents,
} = require('../espnNflScoreboardApi');

const kcTeam = { _id: 'kc-id', shortLocation: 'KC', location: 'Kansas City', name: 'Chiefs' };
const larTeam = { _id: 'lar-id', shortLocation: 'LAR', location: 'Los Angeles', name: 'Rams' };

const resolveNflTeam = ({ initial }) => {
  if (initial === 'KC') {
    return kcTeam;
  }

  if (initial === 'LAR') {
    return larTeam;
  }

  return null;
};

test('parseEspnScoreboardEvents maps event id and kickoff', () => {
  const events = parseEspnScoreboardEvents({
    events: [
      {
        id: '401873022',
        shortName: 'KC @ SEA',
        date: '2026-10-26T00:20:00.000Z',
      },
    ],
  });

  assert.equal(events.length, 1);
  assert.equal(events[0].espnGameId, '401873022');
  assert.equal(events[0].startDateTime.toISOString(), '2026-10-26T00:20:00.000Z');
});

test('enrichScrapedResultsWithEspnKickoffs attaches apiKickoff by espn game id', () => {
  const kickoffByGameId = buildEspnKickoffByGameId([
    {
      espnGameId: '401873022',
      startDateTime: new Date('2026-10-26T00:20:00.000Z'),
    },
  ]);

  const [enriched] = enrichScrapedResultsWithEspnKickoffs(
    [{ espnGameId: '401873022', kickoffTime: '' }],
    kickoffByGameId
  );

  assert.equal(enriched.apiKickoff.toISOString(), '2026-10-26T00:20:00.000Z');
});

test('parseEspnScoreboardEventToResult maps scores, spread, and live clock', () => {
  const result = parseEspnScoreboardEventToResult(
    {
      id: '401873096',
      date: '2026-12-04T01:15:00.000Z',
      competitions: [
        {
          status: {
            displayClock: '10:55',
            period: 4,
            type: { state: 'in', name: 'STATUS_IN_PROGRESS' },
          },
          situation: {
            downDistanceText: '2nd & 1 at LAR 5',
            possession: '12',
            lastPlay: { text: 'K.Walker left end for 5 yards, TOUCHDOWN.' },
          },
          odds: [{ details: 'KC -2.5', overUnder: 45.5 }],
          competitors: [
            {
              homeAway: 'home',
              score: '10',
              linescores: [{ value: '0' }, { value: '7' }],
              team: { id: '14', abbreviation: 'LAR', displayName: 'Los Angeles Rams' },
            },
            {
              homeAway: 'away',
              score: '17',
              linescores: [{ value: '0' }, { value: '9' }],
              team: { id: '12', abbreviation: 'KC', displayName: 'Kansas City Chiefs' },
            },
          ],
        },
      ],
    },
    resolveNflTeam
  );

  assert.equal(result.espnGameId, '401873096');
  assert.equal(result.spread, 'Spread: KC -2.5');
  assert.equal(result.currentTime, '10:55 - 4th');
  assert.equal(result.down, '2nd & 1 at LAR 5');
  assert.equal(result.possession, 'KC');
  assert.equal(result.game[0].score, '17');
  assert.equal(result.game[1].score, '10');
});

test('buildApiCurrentTime returns Final for completed games', () => {
  const clock = buildApiCurrentTime({
    type: { state: 'post', detail: 'Final' },
  });

  assert.equal(clock, 'Final');
});
