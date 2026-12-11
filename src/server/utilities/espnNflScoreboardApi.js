const moment = require('moment-timezone');

const NFL_TIMEZONE = 'America/New_York';

const buildEspnNflScoreboardApiUrl = ({ year, seasonType, weekNumber }) => {
  const params = new URLSearchParams({
    seasontype: String(seasonType),
    week: String(weekNumber),
    year: String(year),
  });
  return `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?${params.toString()}`;
};

const parseEspnScoreboardEvents = (payload = {}) =>
  (payload.events || []).map((event) => ({
    espnGameId: event.id ? String(event.id) : null,
    startDateTime: event.date ? new Date(event.date) : null,
    shortName: event.shortName || null,
  }));

const fetchEspnNflScoreboardEvents = async ({ year, seasonType, weekNumber }) => {
  const url = buildEspnNflScoreboardApiUrl({ year, seasonType, weekNumber });
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`ESPN scoreboard API ${response.status} for ${url}`);
  }

  const payload = await response.json();
  return parseEspnScoreboardEvents(payload);
};

const buildEspnKickoffByGameId = (events = []) => {
  const kickoffByGameId = {};

  events.forEach((event) => {
    if (!event?.espnGameId || !event?.startDateTime) {
      return;
    }

    kickoffByGameId[event.espnGameId] = event.startDateTime;
  });

  return kickoffByGameId;
};

const formatPeriodSuffix = (periodNumber) => {
  if (!periodNumber || periodNumber < 1) {
    return '';
  }

  if (periodNumber <= 4) {
    return `${periodNumber}${['', 'st', 'nd', 'rd', 'th'][periodNumber] || 'th'}`;
  }

  if (periodNumber === 5) {
    return 'OT';
  }

  return `${periodNumber - 4}OT`;
};

const buildApiCurrentTime = (status = {}) => {
  const type = status.type || {};
  const state = type.state;

  if (state === 'pre') {
    return type.shortDetail || type.detail || '';
  }

  if (state === 'post') {
    return type.detail || type.shortDetail || 'Final';
  }

  const typeName = String(type.name || '');
  const typeDetail = String(type.detail || '');

  if (/halftime/i.test(typeName) || /halftime/i.test(typeDetail)) {
    return 'Halftime';
  }

  const clock = status.displayClock;
  const suffix = formatPeriodSuffix(status.period);

  if (clock && suffix) {
    return `${clock} - ${suffix}`;
  }

  return typeDetail || type.shortDetail || '';
};

const formatSpreadFromOdds = (odds = {}) => {
  const details = String(odds.details || '').trim();

  if (details) {
    return `Spread: ${details}`;
  }

  return '';
};

const formatWeatherFromCompetition = (weather) => {
  if (!weather || weather.temperature == null) {
    return null;
  }

  const condition = weather.displayValue || null;

  return condition ? `${weather.temperature},${condition}` : String(weather.temperature);
};

const resolveDownDistanceText = (situation = {}) => {
  if (situation?.downDistanceText) {
    return situation.downDistanceText;
  }

  const short = situation?.shortDownDistanceText;
  const possessionText = situation?.possessionText;

  if (short && possessionText) {
    return `${short} at ${possessionText}`;
  }

  return null;
};

const resolvePossessionAbbrev = (situation = {}, competitors = []) => {
  const possessionToken = situation?.possession;

  if (possessionToken == null || possessionToken === '') {
    return null;
  }

  const token = String(possessionToken);
  const matchById = competitors.find((entry) => String(entry?.team?.id) === token);

  if (matchById?.team?.abbreviation) {
    return String(matchById.team.abbreviation).toUpperCase();
  }

  if (/^[A-Za-z]{2,5}$/.test(token)) {
    return token.toUpperCase();
  }

  return null;
};

const parseEspnScoreboardEventToResult = (event = {}, resolveNflTeam) => {
  const competition = event?.competitions?.[0];

  if (!competition || typeof resolveNflTeam !== 'function') {
    return null;
  }

  const status = competition.status || event?.status || {};
  const state = status?.type?.state;
  const competitors = [...(competition.competitors || [])].sort((a, b) => {
    if (a.homeAway === 'away') {
      return -1;
    }

    if (b.homeAway === 'away') {
      return 1;
    }

    return 0;
  });

  const gameScores = competitors
    .map((entry) => {
      const team = entry.team || {};
      const initial = String(team.abbreviation || '').toUpperCase();
      const teamName = team.shortDisplayName || team.displayName || team.name || '';
      const score = String(entry.score ?? '0');
      const linescores = (entry.linescores || []).map((line) => {
        const parsed = parseInt(String(line?.value ?? line), 10);
        return Number.isFinite(parsed) ? parsed : 0;
      });
      const teamDetails = resolveNflTeam({ initial, teamName });

      if (!teamDetails) {
        return null;
      }

      return { initial, teamName, score, linescores, teamDetails };
    })
    .filter(Boolean);

  if (gameScores.length !== 2) {
    return null;
  }

  const situation = competition.situation || {};
  const odds = competition.odds?.[0] || {};
  const currentTime = buildApiCurrentTime(status);
  const apiKickoff = event.date ? new Date(event.date) : null;
  const card = apiKickoff
    ? moment(apiKickoff).tz(NFL_TIMEZONE).format('dddd, MMMM D, YYYY')
    : '';
  const lastPlayRaw = situation?.lastPlay;

  return {
    card,
    espnGameId: event.id ? String(event.id) : null,
    apiKickoff,
    isPreGame: state === 'pre',
    kickoffTime:
      state === 'pre' ? status.type?.shortDetail || status.type?.detail || '' : currentTime,
    game: gameScores,
    spread: formatSpreadFromOdds(odds),
    total: odds.overUnder != null ? String(odds.overUnder) : '',
    currentTime,
    lastPlay:
      typeof lastPlayRaw === 'string'
        ? lastPlayRaw.trim()
        : String(lastPlayRaw?.text || '').trim(),
    down: resolveDownDistanceText(situation),
    possession: resolvePossessionAbbrev(situation, competitors),
    weather: formatWeatherFromCompetition(competition.weather),
    isGameOver: state === 'post' || status?.type?.completed === true,
  };
};

const parseEspnScoreboardToGameResults = (payload = {}, resolveNflTeam) => {
  if (typeof resolveNflTeam !== 'function') {
    return [];
  }

  return (payload.events || [])
    .map((event) => parseEspnScoreboardEventToResult(event, resolveNflTeam))
    .filter(Boolean);
};

const fetchEspnNflScoreboard = async ({ year, seasonType, weekNumber }) => {
  const url = buildEspnNflScoreboardApiUrl({ year, seasonType, weekNumber });
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`ESPN scoreboard API ${response.status} for ${url}`);
  }

  return response.json();
};

const enrichScrapedResultsWithEspnKickoffs = (results = [], kickoffByGameId = {}) =>
  results.map((result) => {
    const espnGameId = result?.espnGameId ? String(result.espnGameId) : null;
    const apiKickoff = espnGameId ? kickoffByGameId[espnGameId] : null;

    if (!apiKickoff) {
      return result;
    }

    return {
      ...result,
      apiKickoff,
    };
  });

module.exports = {
  buildApiCurrentTime,
  buildEspnKickoffByGameId,
  buildEspnNflScoreboardApiUrl,
  enrichScrapedResultsWithEspnKickoffs,
  fetchEspnNflScoreboard,
  fetchEspnNflScoreboardEvents,
  parseEspnScoreboardEvents,
  parseEspnScoreboardEventToResult,
  parseEspnScoreboardToGameResults,
};
