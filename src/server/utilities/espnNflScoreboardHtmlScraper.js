/**
 * ESPN NFL scoreboard HTML scraper (Puppeteer).
 *
 * Not used by default — game-updater loads scoreboard via ESPN API.
 * To switch back: set env ESPN_NFL_SCOREBOARD_SOURCE=html (or "scrape").
 *
 * Play-by-play accuracy still uses espnNflPlayByPlay.js (summary API).
 */

const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
const {
  buildEspnKickoffByGameId,
  enrichScrapedResultsWithEspnKickoffs,
  fetchEspnNflScoreboardEvents,
} = require('./espnNflScoreboardApi');

puppeteer.use(StealthPlugin());

const LOG_PREFIX = '[ESPN_HTML_SCOREBOARD]';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';
const VIEWPORT = { width: 2500, height: 1500 };
const PAGE_LOAD_TIMEOUT_MS = 45000;
const BROWSER_SESSION_LIMIT = 30;

let sharedBrowser = null;
let browserSessionUses = 0;

const closeEspnNflScoreboardBrowser = async () => {
  if (!sharedBrowser) {
    return;
  }

  try {
    await sharedBrowser.close();
  } catch (error) {
    console.log(`${LOG_PREFIX} browser close error:`, error.message);
  }

  sharedBrowser = null;
  browserSessionUses = 0;
};

const getSharedBrowser = async () => {
  if (sharedBrowser?.connected && browserSessionUses < BROWSER_SESSION_LIMIT) {
    return sharedBrowser;
  }

  await closeEspnNflScoreboardBrowser();

  sharedBrowser = await puppeteer.launch({
    pipe: true,
    ignoreHTTPSErrors: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });

  sharedBrowser.on('disconnected', () => {
    sharedBrowser = null;
    browserSessionUses = 0;
  });

  browserSessionUses = 0;
  return sharedBrowser;
};

const withEspnScoreboardPage = async (url, callback) => {
  const browser = await getSharedBrowser();
  const page = await browser.newPage();

  try {
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const resourceType = request.resourceType();
      if (['image', 'stylesheet', 'font', 'media'].includes(resourceType)) {
        request.abort();
        return;
      }

      request.continue();
    });

    await page.setViewport(VIEWPORT);
    await page.setUserAgent(USER_AGENT);
    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: PAGE_LOAD_TIMEOUT_MS,
    });
    await page.waitForSelector('.Scoreboard', { timeout: 15000 }).catch(() => {});
    await page.evaluate(async () => {
      await new Promise((resolve) => {
        let scrolled = 0;
        const step = 900;
        const timer = setInterval(() => {
          window.scrollBy(0, step);
          scrolled += step;
          if (scrolled >= document.body.scrollHeight) {
            clearInterval(timer);
            window.scrollTo(0, 0);
            resolve();
          }
        }, 80);
      });
    });
    await page
      .waitForFunction(
        () => {
          const scoreboards = Array.from(document.querySelectorAll('.Scoreboard'));
          if (!scoreboards.length) {
            return false;
          }

          return scoreboards.every((gameElement) => {
            const teams = gameElement.querySelectorAll('.ScoreboardScoreCell__Competitors > li');
            if (teams.length < 2) {
              return false;
            }

            const timeText =
              gameElement
                .querySelector('.ScoreboardScoreCell__Overview .ScoreCell__Time')
                ?.textContent?.trim() ||
              gameElement
                .querySelector('.ScoreCell__Time.ScoreboardScoreCell__Time')
                ?.textContent?.trim() ||
              gameElement.querySelector('.ScoreCell__Time')?.textContent?.trim() ||
              '';

            return Boolean(timeText);
          });
        },
        { timeout: 30000 }
      )
      .catch(() => {});

    return await callback(page);
  } finally {
    page.removeAllListeners('request');
    await page.close().catch(() => {});
    browserSessionUses += 1;

    if (browserSessionUses >= BROWSER_SESSION_LIMIT) {
      await closeEspnNflScoreboardBrowser();
    }
  }
};

const scrapeGameInformationFromPage = async (page, resolveNflTeam) => {
  if (typeof resolveNflTeam !== 'function') {
    throw new Error('scrapeGameInformationFromPage requires resolveNflTeam');
  }

  try {
    const results = await page.evaluate(() => {
      const results = [];
      const scoreboards = document.querySelectorAll('.Scoreboard');

      scoreboards.forEach((gameElement) => {
        const cardEl = gameElement.closest('.Card');
        const cardHeader =
          cardEl?.querySelector('.Card__Header__Title')?.textContent?.trim() ||
          cardEl?.querySelector('header')?.getAttribute('aria-label')?.trim() ||
          '';
        const competitors = gameElement.querySelectorAll('.ScoreboardScoreCell__Competitors > li');
        const gameScores = [];

        competitors.forEach((teamElement) => {
          const teamNameEl = teamElement.querySelector('.ScoreCell__TeamName--shortDisplayName');
          const teamName = teamNameEl?.textContent?.trim() || '';

          let teamInitial = '';
          const teamAnchor = teamElement.querySelector('a.AnchorLink')?.getAttribute('href') || '';
          const teamAnchorMatch = teamAnchor.match(/\/name\/([A-Za-z0-9]+)\//);

          if (teamAnchorMatch && teamAnchorMatch[1]) {
            teamInitial = teamAnchorMatch[1].toUpperCase();
          } else if (teamName) {
            teamInitial = teamName.replace(/[^A-Za-z]/g, '').toUpperCase();
          }

          const scoreEl = teamElement.querySelector('.ScoreCell__Score');
          const score = scoreEl?.textContent?.trim() || '0';

          const linescoreContainer = teamElement.querySelector('.ScoreboardScoreCell_Linescores');
          const linescores = linescoreContainer
            ? [...linescoreContainer.querySelectorAll('.ScoreboardScoreCell__Value')].map((el) => {
                const parsed = parseInt(String(el.textContent || '').trim(), 10);
                return Number.isFinite(parsed) ? parsed : 0;
              })
            : [];

          gameScores.push({
            initial: teamInitial,
            teamName,
            score,
            linescores,
          });
        });

        const lastPlayText =
          gameElement.querySelector('.DriveChart2D__PlayText')?.textContent?.trim() ||
          gameElement.querySelector('.DriveChart2D__PlayTextContainer')?.textContent?.trim() ||
          '';
        const lastPlay = lastPlayText.replace(/^Last\s*Play:\s*/i, '').trim();

        const spread =
          gameElement.querySelector('.OddsStripWrapper li:nth-child(1) .rIczU')?.textContent?.trim() ||
          '';
        const total =
          gameElement.querySelector('.OddsStripWrapper li:nth-child(2) .rIczU')?.textContent?.trim() ||
          '';

        const scoreCellEl = gameElement.querySelector('.ScoreboardScoreCell');
        const isPreGame = scoreCellEl?.classList.contains('ScoreboardScoreCell--pre') ?? false;
        const isPostGame = scoreCellEl?.classList.contains('ScoreboardScoreCell--post') ?? false;
        const kickoffTimeEl =
          gameElement.querySelector('.ScoreboardScoreCell__Overview .ScoreCell__Time') ||
          gameElement.querySelector('.ScoreCell__Time.ScoreboardScoreCell__Time.ScoreCell__Time--default') ||
          gameElement.querySelector('.ScoreCell__Time.ScoreboardScoreCell__Time') ||
          gameElement.querySelector('.ScoreCell__Time');
        const kickoffTime = kickoffTimeEl?.textContent?.trim() || '';
        const gameStatusText = kickoffTime;
        const isGameOver =
          isPostGame || /^(final(\/ot)?|f\/ot)$/i.test(gameStatusText);

        const down =
          gameElement.querySelector('.DriveChart2D__DownAndDistance')?.textContent?.trim() || null;

        const possessionHref =
          gameElement.querySelector('.ScoreboardScoreCell__Item--poss .AnchorLink')?.getAttribute('href') ||
          '';
        const possessionMatch = possessionHref.match(/\/name\/([A-Za-z0-9]+)\//);
        const possession =
          possessionMatch && possessionMatch[1] ? possessionMatch[1].toUpperCase() : null;

        const weatherTempEl = gameElement.querySelector('.Weather__Temp--showDegrees');
        const weatherIconEl = gameElement.querySelector('.icon__accuweather');
        let weather = weatherTempEl ? weatherTempEl.textContent?.trim() : null;

        if (weatherIconEl) {
          const weatherIconStyle = weatherIconEl.style.backgroundImage;
          const weatherIconMap = {
            '01.png': 'Sunny',
            '02.png': 'Mostly Sunny',
            '03.png': 'Partly Sunny',
            '04.png': 'Intermittent Clouds',
            '05.png': 'Hazy Sunshine',
            '06.png': 'Mostly Cloudy',
            '07.png': 'Cloudy',
            '08.png': 'Dreary (Overcast)',
            '11.png': 'Fog',
            '12.png': 'Showers',
            '13.png': 'Mostly Cloudy w/ Showers',
            '14.png': 'Partly Sunny w/ Showers',
            '15.png': 'T-Storms',
            '16.png': 'Mostly Cloudy w/ T-Storms',
            '17.png': 'Partly Sunny w/ T-Storms',
            '18.png': 'Rain',
            '19.png': 'Flurries',
            '20.png': 'Mostly Cloudy w/ Flurries',
            '21.png': 'Partly Sunny w/ Flurries',
            '22.png': 'Snow',
            '23.png': 'Mostly Cloudy w/ Snow',
            '24.png': 'Ice',
            '25.png': 'Sleet',
            '26.png': 'Freezing Rain',
            '29.png': 'Rain and Snow',
            '30.png': 'Hot',
            '31.png': 'Cold',
            '32.png': 'Windy',
            '33.png': 'Clear',
            '34.png': 'Mostly Clear',
            '35.png': 'Partly Cloudy',
            '36.png': 'Intermittent Clouds (Night)',
            '37.png': 'Hazy Moonlight',
            '38.png': 'Mostly Cloudy (Night)',
            '39.png': 'Partly Cloudy w/ Showers',
            '40.png': 'Mostly Cloudy w/ Showers (Night)',
            '41.png': 'Partly Cloudy w/ T-Storms',
            '42.png': 'Mostly Cloudy w/ T-Storms (Night)',
            '43.png': 'Mostly Cloudy w/ Flurries (Night)',
            '44.png': 'Mostly Cloudy w/ Snow (Night)',
          };

          if (weatherIconStyle) {
            const iconMatch = weatherIconStyle.match(/(\d+\.png)/);
            if (iconMatch && iconMatch[1] && weatherIconMap[iconMatch[1]]) {
              weather = `${weather || ''}${weather ? ',' : ''}${weatherIconMap[iconMatch[1]]}`;
            }
          }
        }

        if (gameScores.length > 0) {
          results.push({
            card: cardHeader,
            espnGameId: gameElement.id || null,
            isPreGame,
            kickoffTime: kickoffTime || null,
            game: gameScores,
            spread,
            total,
            currentTime: gameStatusText || null,
            lastPlay,
            down,
            possession,
            weather,
            isGameOver,
          });
        }
      });

      return results;
    });

    return results
      .map((result) => {
        const updatedGames = result.game
          .map((game) => {
            const teamData = resolveNflTeam({ initial: game.initial, teamName: game.teamName });
            return teamData ? { ...game, teamDetails: teamData } : null;
          })
          .filter(Boolean);

        if (updatedGames.length !== 2) {
          const labels = (result.game || [])
            .map((team) => team.teamName || team.initial)
            .join(' vs ');
          console.log(
            `${LOG_PREFIX} Dropping scrape with unresolved teams (${updatedGames.length}/2): ${labels}`
          );
          return null;
        }

        return { ...result, game: updatedGames };
      })
      .filter(Boolean);
  } catch (error) {
    console.error(`${LOG_PREFIX} scrape error:`, error.message);
    return [];
  }
};

const loadScrapedNflScoreboardResults = async ({
  scoreboardUrl,
  year,
  seasonType,
  weekNumber,
  resolveNflTeam,
}) => {
  let results = [];

  await withEspnScoreboardPage(scoreboardUrl, async (page) => {
    results = await scrapeGameInformationFromPage(page, resolveNflTeam);
  });

  if (results.length === 0) {
    console.log(`${LOG_PREFIX} No scoreboard games found on ESPN page.`);
  } else {
    console.log(`${LOG_PREFIX} Loaded ${results.length} scoreboard games from HTML.`);
  }

  let events = [];

  try {
    events = await fetchEspnNflScoreboardEvents({ year, seasonType, weekNumber });
    results = enrichScrapedResultsWithEspnKickoffs(results, buildEspnKickoffByGameId(events));
    console.log(`${LOG_PREFIX} Enriched ${events.length} ESPN API events for kickoff fallback.`);
  } catch (error) {
    console.log(`${LOG_PREFIX} ESPN API kickoff enrich failed:`, error.message);
  }

  return { results, events };
};

module.exports = {
  closeEspnNflScoreboardBrowser,
  loadScrapedNflScoreboardResults,
  scrapeGameInformationFromPage,
  withEspnScoreboardPage,
};