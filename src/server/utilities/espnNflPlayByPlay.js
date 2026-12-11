/** Max plays taken from each ESPN summary response and max rows stored on the game. */
const ESPN_PBP_PLAY_HISTORY_LIMIT = 100;

const buildEspnNflSummaryUrl = (gameId) => {
  const id = String(gameId || '').trim();
  return `https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=${encodeURIComponent(id)}`;
};

const parseEspnTeamAbbrevMap = (payload = {}) => {
  const competitors = payload?.header?.competitions?.[0]?.competitors || [];
  const map = {};

  competitors.forEach((entry) => {
    const teamId = entry?.team?.id;
    const abbrev = entry?.team?.abbreviation;
    if (teamId != null && abbrev) {
      map[String(teamId)] = String(abbrev).toUpperCase();
    }
  });

  return map;
};

const collectDriveList = (drivesRoot = {}) => {
  const drives = [];

  if (Array.isArray(drivesRoot.previous)) {
    drives.push(...drivesRoot.previous);
  }

  if (drivesRoot.current && typeof drivesRoot.current === 'object') {
    drives.push(drivesRoot.current);
  }

  return drives;
};

const collectPlaysFromSummary = (payload = {}) => {
  const drives = collectDriveList(payload.drives);
  const plays = [];

  drives.forEach((drive) => {
    (drive?.plays || []).forEach((play) => {
      plays.push(play);
    });
  });

  return plays;
};

const parseClockToTimeNumber = (displayValue = '') => {
  const match = String(displayValue).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) {
    return undefined;
  }

  const minutes = parseInt(match[1], 10);
  const seconds = parseInt(match[2], 10);
  if (!Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return undefined;
  }

  return minutes * 100 + seconds;
};

const isHistoryEligiblePlay = (play = {}) => {
  const text = String(play?.text || '').trim();
  if (!text) {
    return false;
  }

  const lowered = text.toLowerCase();
  if (lowered === 'end game' || lowered.startsWith('end quarter')) {
    return false;
  }

  if (/^official timeout\b/i.test(text) || /^timeout #/i.test(text)) {
    return false;
  }

  if (/^two-minute warning$/i.test(lowered)) {
    return false;
  }

  return true;
};

const buildScoreboardStyleClock = (play = {}) => {
  const periodNumber = play?.period?.number;
  const clock = play?.clock?.displayValue;

  if (!periodNumber || !clock) {
    return '';
  }

  const quarterLabel =
    periodNumber <= 4
      ? `${periodNumber}${['', 'st', 'nd', 'rd', 'th'][periodNumber] || 'th'}`
      : periodNumber === 5
        ? 'OT'
        : `${periodNumber - 4}OT`;

  return `${clock} - ${quarterLabel}`;
};

const findLastLiveFieldPlay = (plays = []) => {
  for (let index = plays.length - 1; index >= 0; index -= 1) {
    const play = plays[index];
    const start = play?.start;

    if (start?.down > 0 && start?.downDistanceText) {
      return play;
    }
  }

  return null;
};

const deriveLiveFieldFromPlays = (plays = [], abbrevMap = {}) => {
  const livePlay = findLastLiveFieldPlay(plays);

  if (!livePlay) {
    return null;
  }

  const start = livePlay.start;
  const offenseTeamId = start?.team?.id != null ? String(start.team.id) : '';
  const possession = offenseTeamId ? abbrevMap[offenseTeamId] || null : null;

  return {
    down: start.downDistanceText,
    possession,
    lastPlay: String(livePlay.text || '').trim(),
    currentTime: buildScoreboardStyleClock(livePlay),
  };
};

const mergePlayHistoryFromEspnPlays = ({
  plays = [],
  leagueId,
  message = 'espn-pbp',
  existingPlayHistory = [],
  getPlayHistory,
  recentPlayLimit = ESPN_PBP_PLAY_HISTORY_LIMIT,
  historyEntryLimit = ESPN_PBP_PLAY_HISTORY_LIMIT,
}) => {
  if (typeof getPlayHistory !== 'function') {
    throw new Error('mergePlayHistoryFromEspnPlays requires getPlayHistory');
  }

  const feedLimit = Math.max(1, Number(recentPlayLimit) || ESPN_PBP_PLAY_HISTORY_LIMIT);
  const historyLimit = Math.max(1, Number(historyEntryLimit) || ESPN_PBP_PLAY_HISTORY_LIMIT);
  const recentPlays = Array.isArray(plays) ? plays.slice(-feedLimit) : [];

  let playHistory = Array.isArray(existingPlayHistory) ? [...existingPlayHistory] : [];

  recentPlays.forEach((play) => {
    if (!isHistoryEligiblePlay(play)) {
      return;
    }

    const lastPlay = String(play.text || '').trim();
    const currentTime = buildScoreboardStyleClock(play);

    playHistory = getPlayHistory({
      message,
      leagueId,
      playHistory,
      lastPlay,
      currentTime,
    });
  });

  return playHistory.slice(0, historyLimit);
};

const parseEspnNflSummaryForPlayByPlay = (payload = {}) => {
  const abbrevMap = parseEspnTeamAbbrevMap(payload);
  const plays = collectPlaysFromSummary(payload);
  const liveField = deriveLiveFieldFromPlays(plays, abbrevMap);

  return {
    abbrevMap,
    plays,
    liveField,
  };
};

const fetchEspnNflGameSummary = async (gameId) => {
  const url = buildEspnNflSummaryUrl(gameId);
  const response = await fetch(url);

  if (!response.ok) {
    throw new Error(`ESPN summary API ${response.status} for game ${gameId}`);
  }

  const payload = await response.json();
  return parseEspnNflSummaryForPlayByPlay(payload);
};

module.exports = {
  ESPN_PBP_PLAY_HISTORY_LIMIT,
  buildEspnNflSummaryUrl,
  buildScoreboardStyleClock,
  collectPlaysFromSummary,
  deriveLiveFieldFromPlays,
  fetchEspnNflGameSummary,
  isHistoryEligiblePlay,
  mergePlayHistoryFromEspnPlays,
  parseClockToTimeNumber,
  parseEspnNflSummaryForPlayByPlay,
  parseEspnTeamAbbrevMap,
};