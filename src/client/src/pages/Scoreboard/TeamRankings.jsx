import { useMemo } from "react";
import PropTypes from "prop-types";

import {
  attachRankMovement,
  buildTeamRankings,
} from "./rankings";
import {
  PLAYOFF_RACE_EMOJI,
  buildPlayoffRaceStatusByTeamId,
} from "./playoffSeeds";

const movementLabel = (entry) => {
  if (entry.movement === "up") {
    return { symbol: "↑", color: "#0B6E4F", title: `Up ${entry.rankDelta}` };
  }
  if (entry.movement === "down") {
    return {
      symbol: "↓",
      color: "#C62828",
      title: `Down ${Math.abs(entry.rankDelta)}`,
    };
  }
  if (entry.movement === "new") {
    return { symbol: "•", color: "#666", title: "New to rankings window" };
  }
  return { symbol: "→", color: "#666", title: "No change since last week" };
};

const TeamRankings = ({
  leagueId,
  seasonGamesCurrent = [],
  seasonGamesPrevious = [],
  seasonGames = [],
  liveGames = [],
  weeks = [],
  teams = [],
  usesPriorPlayoffs = false,
  rankingsAvailable = true,
  showPlayoffRaceEmoji = false,
}) => {
  const playoffRace = useMemo(() => {
    if (!showPlayoffRaceEmoji || !rankingsAvailable) {
      return { hasResults: false, statusByTeamId: {} };
    }

    return buildPlayoffRaceStatusByTeamId({
      teams,
      seasonGames,
      liveGames,
      weeks,
    });
  }, [liveGames, rankingsAvailable, seasonGames, showPlayoffRaceEmoji, teams, weeks]);

  if (!rankingsAvailable) {
    return (
      <div style={styles.note}>
        Team rankings begin at regular season week 2. Preseason and week 1 are
        not included.
      </div>
    );
  }

  const currentRankings = buildTeamRankings({
    games: seasonGamesCurrent,
    teams,
  });
  const previousRankings = buildTeamRankings({
    games: seasonGamesPrevious,
    teams,
  });
  const rankings = attachRankMovement(currentRankings, previousRankings);

  if (rankings.length === 0) {
    return (
      <div style={styles.note}>
        Rankings will appear once completed games are on the board for this
        season.
      </div>
    );
  }

  return (
    <div style={styles.wrapper}>
      <p style={styles.note}>
        Rankings blend season results, point differential, and recent play
        history from the last few games. Each team shows an arrow for movement
        versus
        last week&apos;s snapshot.
        {usesPriorPlayoffs
          ? " Week 1 also folds in last season's playoff games; every later week uses this season only."
          : " All games in the table use the current season (regular season and playoffs)."}
      </p>
      {showPlayoffRaceEmoji && playoffRace.hasResults ? (
        <ul style={styles.playoffRaceKey} aria-label="Playoff race emoji key">
          <li style={styles.playoffRaceKeyItem}>
            <span title="Projected top seven in the conference">
              {PLAYOFF_RACE_EMOJI.playoffs} In the playoffs
            </span>
          </li>
          <li style={styles.playoffRaceKeyItem}>
            <span title="Still within reach of the 7 seed">
              {PLAYOFF_RACE_EMOJI.hunt} In the hunt
            </span>
          </li>
          <li style={styles.playoffRaceKeyItem}>
            <span title="Outside the playoff race">
              {PLAYOFF_RACE_EMOJI.fishing} Gone fishing
            </span>
          </li>
        </ul>
      ) : null}
      <div style={styles.tableWrap}>
        <table style={styles.table}>
          <thead>
            <tr>
              <th style={styles.th}>#</th>
              <th style={styles.th}>Move</th>
              <th style={styles.thLeft}>Team</th>
              <th style={styles.th}>Record</th>
              <th style={styles.th}>Diff</th>
            </tr>
          </thead>
          <tbody>
            {rankings.map((entry) => {
              const move = movementLabel(entry);
              const raceStatus = playoffRace.statusByTeamId[String(entry.teamId)];
              const raceEmoji = raceStatus
                ? PLAYOFF_RACE_EMOJI[raceStatus]
                : null;
              return (
                <tr key={entry.teamId} style={styles.row}>
                  <td style={styles.td}>{entry.rank}</td>
                  <td style={{ ...styles.td, color: move.color, fontWeight: 700 }}>
                    <span title={move.title}>{move.symbol}</span>
                  </td>
                  <td style={styles.tdLeft}>
                    {raceEmoji ? (
                      <span className="team-rankings-race-emoji" aria-hidden="true">
                        {raceEmoji}{" "}
                      </span>
                    ) : null}
                    {entry.shortLocation}
                  </td>
                  <td style={styles.td}>
                    {entry.wins}-{entry.losses}
                    {entry.ties > 0 ? `-${entry.ties}` : ""}
                  </td>
                  <td style={styles.td}>
                    {entry.pointDifferential > 0 ? "+" : ""}
                    {entry.pointDifferential}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

const styles = {
  wrapper: {
    padding: "0 0.5rem 1rem",
  },
  note: {
    margin: "0.75rem auto 1rem",
    maxWidth: "44rem",
    padding: "8px 12px",
    color: "#475569",
    fontFamily: "'Courier New', Courier, monospace",
    fontSize: "0.8rem",
    fontWeight: 600,
    lineHeight: 1.45,
    textAlign: "center",
  },
  playoffRaceKey: {
    listStyle: "none",
    margin: "0 auto 0.75rem",
    padding: "0 0.5rem",
    maxWidth: "44rem",
    color: "#334155",
    fontFamily: "'Courier New', Courier, monospace",
    fontSize: "0.78rem",
    fontWeight: 600,
    lineHeight: 1.45,
    textAlign: "left",
  },
  playoffRaceKeyItem: {
    marginBottom: "0.3rem",
  },
  tableWrap: {
    overflowX: "auto",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontFamily: "monospace",
    fontSize: "0.85rem",
  },
  th: {
    padding: "10px 8px",
    borderBottom: "2px solid #111",
    textAlign: "center",
    whiteSpace: "nowrap",
  },
  thLeft: {
    padding: "10px 8px",
    borderBottom: "2px solid #111",
    textAlign: "left",
  },
  td: {
    padding: "10px 8px",
    borderBottom: "1px solid #ddd",
    textAlign: "center",
    whiteSpace: "nowrap",
  },
  tdLeft: {
    padding: "10px 8px",
    borderBottom: "1px solid #ddd",
    textAlign: "left",
    fontWeight: 700,
  },
  row: {
    backgroundColor: "#fff",
  },
};

TeamRankings.propTypes = {
  leagueId: PropTypes.string,
  seasonGamesCurrent: PropTypes.array,
  seasonGamesPrevious: PropTypes.array,
  seasonGames: PropTypes.array,
  liveGames: PropTypes.array,
  weeks: PropTypes.array,
  teams: PropTypes.array,
  usesPriorPlayoffs: PropTypes.bool,
  rankingsAvailable: PropTypes.bool,
  showPlayoffRaceEmoji: PropTypes.bool,
};

export default TeamRankings;
