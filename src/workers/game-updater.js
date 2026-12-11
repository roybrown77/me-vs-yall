const mongoose = require('mongoose');
const moment = require('moment-timezone');
const gameRepository = require('../server/game/databaseRepositories/GameRepository');
const gameWeekRepository = require('../server/game/databaseRepositories/GameWeekRepository');
const { findGameWeekForEspnWeek } = require('../server/game/gameWeekNavigation');
const { dbConnectionString } = require('../../config');
const { nflTeams } = require('../server/utilities/teams/nfl');
const { getNflGameDataSource } = require('../server/utilities/getGameDataSource');
const {
    fetchEspnNflScoreboard,
    parseEspnScoreboardEvents,
    parseEspnScoreboardToGameResults,
} = require('../server/utilities/espnNflScoreboardApi');
const {
    closeEspnNflScoreboardBrowser,
    loadScrapedNflScoreboardResults,
} = require('../server/utilities/espnNflScoreboardHtmlScraper');
const {
    fetchEspnNflGameSummary,
    mergePlayHistoryFromEspnPlays,
} = require('../server/utilities/espnNflPlayByPlay');
const {
    getDbGameMatchKey,
    getScrapedGameMatchKey,
    hasSameGameMatch,
} = require('../server/game/espnGameMatch');
const { getPlayHistory } = require('../server/utilities/utilities');
const {
    upsertSpreadHistory,
    upsertOverUnderHistory,
} = require('../server/game/spreadLineHistory');
const { reconcileScoreboardGameCounts } = require('../server/game/scoreboardGameCountCheck');
const {
    FINAL_STATUS_DELAY_MS,
    resolveFinalStatus,
} = require('../server/game/gameFinalStatus');

/* =============================================================================
   DATABASE SETUP
   ============================================================================= */

if (!dbConnectionString) {
    console.log('[ENV_VARIABLE] - missing db connection string');
    process.exit(1);
}

mongoose.connection.on("connected", function(ref) {
    console.log("[MONGODB] - Connected!");
});

mongoose.connection.on("error", function(err) {
    console.error('[MONGODB] - failed to connect on startup: ', err);
});

mongoose.connection.on('disconnected', function () {
    console.log('[MONGODB] - Disconnected.');
});

try {
    console.log('[MONGODB] - Connecting...');
    const options = {
        autoIndex: false,
        serverSelectionTimeoutMS: 5000,
        socketTimeoutMS: 45000,
        family: 4,
    };
    mongoose.connect(dbConnectionString, options).catch((err) => {
        console.error('[MONGODB] - failed to connect on startup: ', err);
    });
} catch (err) {
    console.log("[MONGODB] - initialization failed: ", err.message);
}

/* =============================================================================
   CONSTANTS
   ============================================================================= */

/*
    Update game information every 10 seconds
*/

const leagueId = '59723313734d1d6202a85f10';
const UPDATE_INTERVAL_MS = 10000;
const ESPN_NFL_SCOREBOARD_SOURCE = String(process.env.ESPN_NFL_SCOREBOARD_SOURCE || 'api')
    .trim()
    .toLowerCase();
const USE_HTML_SCOREBOARD =
    ESPN_NFL_SCOREBOARD_SOURCE === 'html' || ESPN_NFL_SCOREBOARD_SOURCE === 'scrape';

let isShuttingDown = false;
let updateLoopSleep = null;

/* =============================================================================
   TEAM MATCHING HELPERS
   ============================================================================= */

const normalizeKey = (value = '') => value.toString().trim().toLowerCase().replace(/[^a-z0-9]/g, '');

const espnAbbreviationAliasMap = {
    was: 'wsh',
    jac: 'jax',
};

const resolveNflTeam = ({ initial = '', teamName = '' }) => {
    const initialKey = normalizeKey(initial);
    const initialAlias = espnAbbreviationAliasMap[initialKey] || initialKey;
    const teamNameKey = normalizeKey(teamName);

    return nflTeams.find((team) => {
        const shortLocationKey = normalizeKey(team.shortLocation);
        const nameKey = normalizeKey(team.name);
        const locationKey = normalizeKey(team.location);
        const fullNameKey = normalizeKey(`${team.location}${team.name}`);

        return shortLocationKey === initialAlias ||
            nameKey === teamNameKey ||
            locationKey === teamNameKey ||
            fullNameKey === teamNameKey;
    }) || null;
};

/* =============================================================================
   LOGGING HELPERS
   ============================================================================= */

const getGameLabel = (game) => {
    const away = game.competitors?.[0]?.name || 'Away';
    const home = game.competitors?.[1]?.name || 'Home';
    return `${away} vs ${home} (${game._id?.toString()})`;
};

const logGameUpdate = ({ game, updateType, details, updateResult }) => {
    const gameLabel = getGameLabel(game);
    const modifiedCount = updateResult?.modifiedCount ?? 0;
    const matchedCount = updateResult?.matchedCount ?? 0;

    if (matchedCount === 0) {
        console.log(`[GAME_UPDATER] Update failed to match game: ${gameLabel}`);
        return;
    }

    const changeNote = modifiedCount === 0 ? ' (matched, no field changes)' : '';
    console.log(`[GAME_UPDATER] Updated ${updateType} for ${gameLabel}${changeNote}: ${details}`);
};

const logGameCreate = ({ gameDoc }) => {
    const away = gameDoc.competitors?.[0]?.name || 'Away';
    const home = gameDoc.competitors?.[1]?.name || 'Home';
    console.log(`[GAME_UPDATER] Created game ${away} vs ${home} (${gameDoc.startDateTime?.toISOString?.() || gameDoc.startDateTime})`);
};

const RED = '\x1b[31m';
const RESET = '\x1b[0m';

const logGameUpdaterError = (message) => {
    console.error(`${RED}[GAME_UPDATER] ${message}${RESET}`);
};

const shutdownGameUpdater = async (reason) => {
    isShuttingDown = true;

    if (updateLoopSleep) {
        clearTimeout(updateLoopSleep);
    }

    logGameUpdaterError(reason);
    logGameUpdaterError('Check that all games are accounted for (ESPN scoreboard vs database).');

    process.exit(1);
};

const sleep = (ms) => new Promise((resolve) => {
    if (ms <= 0) {
        setImmediate(resolve);
        return;
    }
    updateLoopSleep = setTimeout(() => {
        updateLoopSleep = null;
        resolve();
    }, ms);
});

/* =============================================================================
   SHARED GAME FIELD HELPERS - used by create + update paths
   ============================================================================= */

const calculateSpread = (mergedGame) => {
    const spreadText = (mergedGame.spread || '').trim();
    const spreadMatch = spreadText.match(/(?:Spread:\s*)?([A-Za-z]{2,5})\s*([+-]?\d+(?:\.\d+)?)/i);
    const spreadTeamInitial = spreadMatch && spreadMatch[1] ? spreadMatch[1].toUpperCase() : '';
    const spreadAmount = spreadMatch && spreadMatch[2] ? parseFloat(spreadMatch[2]) : 0;
    const spreadTeam = mergedGame.game.find((team) => team.teamDetails.shortLocation === spreadTeamInitial);

    return {
        teamId: spreadTeam ? spreadTeam.teamDetails._id : null,
        amount: spreadAmount || 0,
        spreadDateTime: new Date(),
    };
};

const buildLineHistoryFields = (game, spread, overUnder) => ({
    spreadHistory: upsertSpreadHistory(game.spreadHistory, spread),
    overUnderHistory: upsertOverUnderHistory(game.overUnderHistory, overUnder),
});

/* =============================================================================
   GAME CREATION - ported from utilities.js (formatGames + createGames)
   ============================================================================= */

const getCompetitorHash = (competitors = []) => {
    const hashCompetitors = competitors.map((competitor) => ({
        _id: competitor._id,
        name: competitor.name,
        startDateTime: competitor.startDateTime,
    }));

    return JSON.stringify(hashCompetitors);
};

const NFL_TIMEZONE = 'America/New_York';

const normalizeStatusText = (statusText) => String(statusText ?? '').trim().replace(/\u00a0/g, ' ');

const isLiveGameStatus = (statusText = '') => {
    const status = normalizeStatusText(statusText);
    if (!status || /^final/i.test(status)) {
        return false;
    }

    if (/halftime/i.test(status)) {
        return true;
    }

    if (/\b(1st|2nd|3rd|4th|OT)\b/i.test(status)) {
        return true;
    }

    if (/^\d{1,2}:\d{2}\s*-/.test(status)) {
        return true;
    }

    return false;
};

const isScheduledKickoffStatus = (statusText = '') => {
    const status = normalizeStatusText(statusText);
    return /^(\d{1,2}:\d{2}\s*(?:A\.?\s*M\.?|P\.?\s*M\.?))$/i.test(status);
};

const parseCardDate = (cardDateText = '') => {
    const cardDate = normalizeStatusText(cardDateText);
    if (!cardDate) {
        return null;
    }

    const formats = ['dddd, MMMM D, YYYY', 'dddd, MMMM DD, YYYY'];

    for (const format of formats) {
        const parsed = moment.tz(cardDate, format, true, NFL_TIMEZONE);
        if (parsed.isValid()) {
            return parsed;
        }
    }

    return null;
};

const parseKickoffFromCardAndTime = ({ cardDateText, timeText }) => {
    const status = normalizeStatusText(timeText);
    const cardMoment = parseCardDate(cardDateText);

    if (!cardMoment || !status) {
        return null;
    }

    const timeMatch = status.match(/^(\d{1,2}:\d{2})\s*(A\.?\s*M\.?|P\.?\s*M\.?)\.?$/i);
    if (!timeMatch) {
        return null;
    }

    const meridiem = timeMatch[2].replace(/\./g, '').replace(/\s/g, '').toUpperCase();
    const kickoff = moment.tz(
        `${cardMoment.format('YYYY-MM-DD')} ${timeMatch[1]} ${meridiem}`,
        'YYYY-MM-DD h:mm A',
        true,
        NFL_TIMEZONE
    );

    return kickoff.isValid() ? kickoff.toDate() : null;
};

const resolveScrapedKickoff = (scrapedGame = {}) => {
    const parsed = parseScheduledKickoff({
        cardDateText: scrapedGame.card,
        statusText: scrapedGame.kickoffTime,
        isPreGame: scrapedGame.isPreGame === true,
    });

    if (parsed) {
        return parsed;
    }

    if (scrapedGame.apiKickoff) {
        return new Date(scrapedGame.apiKickoff);
    }

    return null;
};

const parseScheduledKickoff = ({ cardDateText, statusText, isPreGame = false }) => {
    const status = normalizeStatusText(statusText);
    if (!status) {
        return null;
    }

    if (isPreGame || isScheduledKickoffStatus(status)) {
        return parseKickoffFromCardAndTime({ cardDateText, timeText: status });
    }

    if (/^final/i.test(status) || isLiveGameStatus(status)) {
        return null;
    }

    return parseKickoffFromCardAndTime({ cardDateText, timeText: status });
};

const formatKickoffForLog = (kickoff) => moment(kickoff).tz(NFL_TIMEZONE).format('ddd MMM D YYYY h:mm A z');

const buildSharedGameMatchKeys = (results = []) =>
    new Set(
        results
            .map((result) => getScrapedGameMatchKey(result, resolveScrapedKickoff(result)))
            .filter((key) => key.includes('@'))
    );

const findScrapedGameForDbGame = (results, dbGame) =>
    results.find((result) =>
        hasSameGameMatch({
            dbGame,
            scrapedGame: result,
            scrapedKickoff: resolveScrapedKickoff(result),
        })
    );

const applyStartDateTimeToCompetitors = ({ scrapedGame, competitors = [] }) => {
    const kickoff = resolveScrapedKickoff(scrapedGame);

    if (!kickoff || competitors.length === 0) {
        return {
            competitors,
            startDateTimeFields: {},
            kickoffLog: null,
        };
    }

    const nextCompetitors = competitors.map((competitor) => ({
        ...competitor,
        startDateTime: kickoff,
    }));

    return {
        competitors: nextCompetitors,
        startDateTimeFields: {
            startDateTime: kickoff,
            hashCompetitors: getCompetitorHash(nextCompetitors),
        },
        kickoffLog: formatKickoffForLog(kickoff),
    };
};

const buildGameFromScrapedResult = (scrapedGame, { leagueId, year }) => {
    const teams = scrapedGame.game || [];
    if (teams.length !== 2 || !teams[0]?.teamDetails || !teams[1]?.teamDetails) {
        return null;
    }

    const startDateTime = resolveScrapedKickoff(scrapedGame);

    if (!startDateTime) {
        console.log('[GAME_UPDATER] Skipping create; could not parse scheduled kickoff:', {
            espnGameId: scrapedGame.espnGameId,
            card: scrapedGame.card,
            kickoffTime: scrapedGame.kickoffTime,
            status: scrapedGame.currentTime,
            isPreGame: scrapedGame.isPreGame,
        });
        return null;
    }

    const competitors = [
        {
            _id: new mongoose.Types.ObjectId(teams[0].teamDetails._id),
            name: `${teams[0].teamDetails.location} ${teams[0].teamDetails.name}`,
            startDateTime,
        },
        {
            _id: new mongoose.Types.ObjectId(teams[1].teamDetails._id),
            name: `${teams[1].teamDetails.location} ${teams[1].teamDetails.name}`,
            startDateTime,
        },
    ];

    const spread = calculateSpread(scrapedGame);
    const overUnder = parseInt(scrapedGame.total, 10) || undefined;
    const emptyGame = { spreadHistory: [], overUnderHistory: [] };
    const lineHistories = buildLineHistoryFields(emptyGame, spread, overUnder);

    return {
        leagueId: new mongoose.Types.ObjectId(leagueId),
        year,
        startDateTime,
        competitors,
        hashCompetitors: getCompetitorHash(competitors),
        spread: spread?.teamId ? spread : null,
        overUnder,
        spreadHistory: lineHistories.spreadHistory,
        overUnderHistory: lineHistories.overUnderHistory,
        weather: scrapedGame.weather || '57',
        isGameOver: scrapedGame.isGameOver === true,
        playCollectionUntil: scrapedGame.isGameOver === true
            ? new Date(Date.now() + FINAL_STATUS_DELAY_MS)
            : null,
        finalStatusDueAt: null,
        currentTime: scrapedGame.currentTime || null,
    };
};

const createMissingGamesFromScrape = async ({ results, year, leagueId }) => {
    const leagueObjectId = new mongoose.Types.ObjectId(leagueId);
    const existingGames = await gameRepository.find({ leagueId: leagueObjectId, year });
    const existingHashes = new Set(
        existingGames.map((game) => game.hashCompetitors).filter(Boolean)
    );
    const existingMatchKeys = new Set(
        existingGames.map(getDbGameMatchKey).filter((key) => key.includes('@'))
    );

    let createdCount = 0;

    for (const scrapedGame of results) {
        const gameDoc = buildGameFromScrapedResult(scrapedGame, { leagueId, year });
        if (!gameDoc) {
            continue;
        }

        const scrapedMatchKey = getScrapedGameMatchKey(scrapedGame, gameDoc.startDateTime);
        if (existingHashes.has(gameDoc.hashCompetitors)) {
            continue;
        }

        if (scrapedMatchKey && existingMatchKeys.has(scrapedMatchKey)) {
            continue;
        }

        try {
            await gameRepository.create(gameDoc);
            existingHashes.add(gameDoc.hashCompetitors);
            if (scrapedMatchKey) {
                existingMatchKeys.add(scrapedMatchKey);
            }
            createdCount += 1;
            logGameCreate({ gameDoc });
        } catch (error) {
            console.error('[GAME_UPDATER] create game error:', error.message);
        }
    }

    if (createdCount === 0) {
        console.log('[GAME_UPDATER] No new games to create.');
    } else {
        console.log(`[GAME_UPDATER] Created ${createdCount} new game(s).`);
    }

    return createdCount;
};

/* =============================================================================
   GAME UPDATES - spread, score, live status
   ============================================================================= */

const buildGameSearch = ({ year, includeAllActive = false }) => {
    const leagueObjectId = new mongoose.Types.ObjectId(leagueId);
    const base = {
        leagueId: leagueObjectId,
        year,
        $or: [
            { isGameOver: { $ne: true } },
            { playCollectionUntil: { $gt: new Date() } },
            { finalStatusDueAt: { $gt: new Date() } },
        ],
    };

    if (includeAllActive) {
        return base;
    }

    return {
        ...base,
        startDateTime: { $lte: new Date(Date.now() + 30 * 60 * 1000) },
    };
};

const loadEspnScoreboardResults = async ({ year, seasonType, weekNumber }) => {
    const payload = await fetchEspnNflScoreboard({ year, seasonType, weekNumber });
    const events = parseEspnScoreboardEvents(payload);
    const results = parseEspnScoreboardToGameResults(payload, resolveNflTeam);

    if (results.length === 0) {
        console.log('[GAME_UPDATER] No scoreboard games returned from ESPN API.');
    } else {
        console.log(`[GAME_UPDATER] Loaded ${results.length} scoreboard games from ESPN API.`);
    }

    return {
        results,
        events,
        sharedGameKeys: buildSharedGameMatchKeys(results),
    };
};

const loadScoreboardResults = async ({ url, year, seasonType, weekNumber }) => {
    if (USE_HTML_SCOREBOARD) {
        if (!url) {
            throw new Error('HTML scoreboard source requires scoreboard URL from getNflGameDataSource');
        }

        console.log('[GAME_UPDATER] Scoreboard source: HTML (ESPN_NFL_SCOREBOARD_SOURCE=html)');

        const { results, events } = await loadScrapedNflScoreboardResults({
            scoreboardUrl: url,
            year,
            seasonType,
            weekNumber,
            resolveNflTeam,
        });

        return {
            results,
            events,
            sharedGameKeys: buildSharedGameMatchKeys(results),
        };
    }

    return loadEspnScoreboardResults({ year, seasonType, weekNumber });
};

const shouldFetchFullPlayByPlay = ({ game, mergedGame }) => {
    if (!mergedGame?.espnGameId) {
        return false;
    }

    const collectingPlays =
        game?.playCollectionUntil && new Date(game.playCollectionUntil) > new Date();

    if (collectingPlays) {
        return true;
    }

    if (mergedGame.isGameOver) {
        return false;
    }

    return isLiveGameStatus(mergedGame.currentTime);
};

const resolvePlayByPlayFields = async ({ game, mergedGame }) => {
    if (!shouldFetchFullPlayByPlay({ game, mergedGame })) {
        return {
            down: mergedGame.down || null,
            possession: mergedGame.possession || null,
            playHistory: getPlayHistory({
                message: 'game-updater',
                leagueId,
                playHistory: game.playHistory || [],
                lastPlay: mergedGame.lastPlay || '',
                currentTime: mergedGame.currentTime || '',
            }),
            playByPlayPlayCount: 0,
        };
    }

    const { plays, liveField } = await fetchEspnNflGameSummary(mergedGame.espnGameId);
    const playHistory = mergePlayHistoryFromEspnPlays({
        plays,
        leagueId,
        message: 'game-updater-pbp',
        existingPlayHistory: game.playHistory || [],
        getPlayHistory,
    });

    return {
        down: liveField?.down || mergedGame.down || null,
        possession: liveField?.possession || mergedGame.possession || null,
        playHistory,
        playByPlayPlayCount: plays.length,
    };
};

const buildScoreboardReconciliation = async ({ results, events, year, seasonType, weekNumber }) => {
    const leagueObjectId = new mongoose.Types.ObjectId(leagueId);
    const dbGames = await gameRepository.find({ leagueId: leagueObjectId, year });
    const gameWeeks = await gameWeekRepository.find({ leagueId: leagueObjectId, year });
    const gameWeek = findGameWeekForEspnWeek(gameWeeks, { seasonType, weekNumber });

    if (!gameWeek) {
        console.log(
            `[GAME_UPDATER] No Game_Week row for ESPN week ${weekNumber} (seasonType ${seasonType}); using kickoff window fallback for reconcile.`,
        );
    }

    return reconcileScoreboardGameCounts({
        results,
        dbGames,
        events,
        gameWeek,
        resolveScrapedKickoff,
    });
};

const logScoreboardReconciliation = (reconciliation) => {
    const summary =
        `Scoreboard games: ${reconciliation.scrapedCount} ESPN / ${reconciliation.dbCount} DB (this week)`;

    if (reconciliation.ok) {
        console.log(`[GAME_UPDATER] ${summary} — all accounted for.`);
        return false;
    }

    console.log(`[GAME_UPDATER] ${summary} — MISMATCH.`);
    console.log('[GAME_UPDATER] Check that all games are accounted for (ESPN scoreboard vs database).');

    if (!reconciliation.countsMatch) {
        const countMessage =
            `Scoreboard game count mismatch: ${reconciliation.scrapedCount} found on ESPN, ${reconciliation.dbCount} in DB for this week.`;
        console.log(`[GAME_UPDATER] ${countMessage}`);
        logGameUpdaterError(countMessage);
    } else {
        const lineupMessage =
            `Scoreboard game count matches (${reconciliation.scrapedCount}) but matchups do not line up.`;
        console.log(`[GAME_UPDATER] ${lineupMessage}`);
        logGameUpdaterError(lineupMessage);
    }

    if (reconciliation.missingInDb.length) {
        const missingMessage = `On ESPN but missing in DB: ${reconciliation.missingInDb.join('; ')}`;
        console.log(`[GAME_UPDATER] ${missingMessage}`);
        logGameUpdaterError(missingMessage);
    }

    if (reconciliation.extraInDb.length) {
        const extraMessage = `In DB but not on ESPN scoreboard: ${reconciliation.extraInDb.join('; ')}`;
        console.log(`[GAME_UPDATER] ${extraMessage}`);
        logGameUpdaterError(extraMessage);
    }

    return true;
};

const updateGameSpread = async ({ game, mergedGame }) => {
    const spread = calculateSpread(mergedGame);
    const overUnder = parseInt(mergedGame.total, 10);
    const lineHistories = buildLineHistoryFields(game, spread, overUnder);
    const {
        competitors: competitorsWithKickoff,
        startDateTimeFields,
        kickoffLog,
    } = applyStartDateTimeToCompetitors({
        scrapedGame: mergedGame,
        competitors: game.competitors || [],
    });

    const updateResult = await gameRepository.updateOne(
        { _id: game._id },
        {
            $set: {
                spread: spread,
                overUnder,
                spreadHistory: lineHistories.spreadHistory,
                overUnderHistory: lineHistories.overUnderHistory,
                weather: (mergedGame.weather || game.weather) || '57',
                competitors: competitorsWithKickoff,
                ...startDateTimeFields,
            }
        }
    );

    logGameUpdate({
        game,
        updateType: 'spread',
        details: `spread ${spread.amount}, O/U ${overUnder || 'N/A'}${kickoffLog ? `, kickoff ${kickoffLog}` : ''}`,
        updateResult,
    });

    return updateResult;
};

const updateGameScore = async ({ game, mergedGame }) => {
    const resolveLinescores = (scrapedTeam, existingCompetitor) => {
        const scraped = scrapedTeam?.linescores;
        if (Array.isArray(scraped) && scraped.length > 0) {
            return scraped;
        }

        return existingCompetitor?.linescores;
    };

    const updatedCompetitors = [
        {
            ...game.competitors[0],
            score: parseInt(mergedGame.game[0].score, 10),
            linescores: resolveLinescores(mergedGame.game[0], game.competitors[0]),
        },
        {
            ...game.competitors[1],
            score: parseInt(mergedGame.game[1].score, 10),
            linescores: resolveLinescores(mergedGame.game[1], game.competitors[1]),
        }
    ];

    const {
        competitors: competitorsWithKickoff,
        startDateTimeFields,
        kickoffLog,
    } = applyStartDateTimeToCompetitors({
        scrapedGame: mergedGame,
        competitors: updatedCompetitors,
    });

    const { isGameOver, playCollectionUntil, finalStatusDueAt } = resolveFinalStatus({
        game,
        scrapedIsGameOver: mergedGame.isGameOver === true,
    });

    let playByPlayFields;

    try {
        playByPlayFields = await resolvePlayByPlayFields({ game, mergedGame });
    } catch (error) {
        console.error(
            `[GAME_UPDATER] Play-by-play fetch failed for ESPN game ${mergedGame.espnGameId}:`,
            error.message
        );
        playByPlayFields = {
            down: mergedGame.down || null,
            possession: mergedGame.possession || null,
            playHistory: getPlayHistory({
                message: 'game-updater',
                leagueId,
                playHistory: game.playHistory || [],
                lastPlay: mergedGame.lastPlay || '',
                currentTime: mergedGame.currentTime || '',
            }),
            playByPlayPlayCount: 0,
        };
    }

    const updateResult = await gameRepository.updateOne(
        { _id: game._id },
        {
            $set: {
                competitors: competitorsWithKickoff,
                down: playByPlayFields.down,
                possession: playByPlayFields.possession,
                currentTime: mergedGame.currentTime,
                isGameOver,
                playCollectionUntil,
                finalStatusDueAt,
                playHistory: playByPlayFields.playHistory,
                ...startDateTimeFields,
            }
        }
    );

    const finalNote = playCollectionUntil
        ? `, collecting plays until ${playCollectionUntil.toISOString()}`
        : '';
    const pbpNote = playByPlayFields.playByPlayPlayCount
        ? `, ESPN PBP ${playByPlayFields.playByPlayPlayCount} plays`
        : '';

    logGameUpdate({
        game,
        updateType: 'score',
        details: `${competitorsWithKickoff[0].score}-${competitorsWithKickoff[1].score}, clock ${mergedGame.currentTime || 'N/A'}, isGameOver ${isGameOver}, playHistory ${playByPlayFields.playHistory.length}${pbpNote}${finalNote}${kickoffLog ? `, kickoff ${kickoffLog}` : ''}`,
        updateResult,
    });

    return updateResult;
};

const runGameUpdate = async () => {
    try {
        const { year, seasonType, weekNumber, url } = getNflGameDataSource();

        console.log("🏈 Update Game Information:");
        if (!USE_HTML_SCOREBOARD) {
            console.log('[GAME_UPDATER] Scoreboard source: API (default)');
        }

        const memoryUsage = process.memoryUsage();
        const usedMemoryMB = memoryUsage.heapUsed / 1024 / 1024;
        const memoryStatus = (() => {
            if (usedMemoryMB < 200) return 'Great! 🌞';
            if (usedMemoryMB < 400) return 'Suspect 😐';
            if (usedMemoryMB < 600) return 'Poor 😟';
            return 'Bad 😞';
        })();

        console.log(`Memory Usage: ${Math.round(usedMemoryMB)} MB at ${new Date().toISOString()}`);
        console.log(`Memory Status: ${memoryStatus}`);

        const search = buildGameSearch({ year });

        let games = await gameRepository.find(search);

        const { results, events, sharedGameKeys } = await loadScoreboardResults({
            url,
            year,
            seasonType,
            weekNumber,
        });

        if (sharedGameKeys.size === 0) {
            console.log('[GAME_UPDATER] Scoreboard games: 0 ESPN — skipping update run.');
            console.log('No ESPN scoreboard games available; skipping update run.');
            console.log('------------------------');
            return;
        }

        await createMissingGamesFromScrape({ results, year, leagueId });

        const reconciliation = await buildScoreboardReconciliation({
            results,
            events,
            year,
            seasonType,
            weekNumber,
        });
        const shouldShutdown = logScoreboardReconciliation(reconciliation);

        if (shouldShutdown) {
            await shutdownGameUpdater('Stopping game updater until all games are accounted for.');
        }

        {
            if (!games.length) {
                console.log(`All scores updated or no games close to starting.`);

                const now = new Date();
                const eastCoastDate = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
                const eastCoastHour = eastCoastDate.getHours();
                const minutes = eastCoastDate.getMinutes();

                console.log('Current East Coast Hour:', eastCoastHour);

                if ((eastCoastHour === 2 && minutes < 30) || (eastCoastHour === 12 && minutes < 30)) {
                    games = await gameRepository.find(buildGameSearch({ year, includeAllActive: true }));
                }

                if (!games.length) {
                    console.log(`Not time to update spread.`);
                    console.log('------------------------');
                    return;
                }

                await Promise.all(
                    games.map(async (game) => {
                        const mergedGame = findScrapedGameForDbGame(results, game);

                        if (!mergedGame) {
                            console.log('mergedGame not found for game:', game._id?.toString());
                            return;
                        }

                        await updateGameSpread({ game, mergedGame });
                    })
                );

                console.log('------------------------');
                return;
            }

            games = await gameRepository.find(search);

            await Promise.all(
                games.map(async (game) => {
                    const dbGameKey = getDbGameMatchKey(game);

                    if (!sharedGameKeys.has(dbGameKey)) {
                        console.log('Skipping db game not present on ESPN scoreboard:', game._id?.toString());
                        return;
                    }

                    const mergedGame = findScrapedGameForDbGame(results, game);

                    if (!mergedGame) {
                        console.log('mergedGame not found for game:', game._id?.toString());
                        return;
                    }

                    const spreadUpdateTime = new Date(game.startDateTime.getTime() - 5 * 60 * 1000);
                    const currentTime = new Date();

                    if (currentTime < spreadUpdateTime) {
                        await updateGameSpread({ game, mergedGame });
                    } else {
                        await updateGameScore({ game, mergedGame });
                    }
                })
            );

            console.log('------------------------');
        }
    } catch (error) {
        console.error('Error updating game information:', error);
    }
};

/* =============================================================================
   MAIN UPDATE LOOP
   ============================================================================= */

const startGameUpdateLoop = async () => {
    while (!isShuttingDown) {
        const cycleStartTime = Date.now();
        await runGameUpdate();

        if (isShuttingDown) {
            break;
        }

        const elapsedMs = Date.now() - cycleStartTime;
        const delayMs = Math.max(0, UPDATE_INTERVAL_MS - elapsedMs);

        await sleep(delayMs);
    }
};

startGameUpdateLoop();

const shutdownWorker = async () => {
    if (USE_HTML_SCOREBOARD) {
        await closeEspnNflScoreboardBrowser();
    }
    process.exit(0);
};

process.on('SIGINT', async () => {
    isShuttingDown = true;
    if (updateLoopSleep) {
        clearTimeout(updateLoopSleep);
    }
    await shutdownWorker();
});

process.on('SIGTERM', async () => {
    isShuttingDown = true;
    if (updateLoopSleep) {
        clearTimeout(updateLoopSleep);
    }
    await shutdownWorker();
});
