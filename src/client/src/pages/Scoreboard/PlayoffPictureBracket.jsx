import PropTypes from "prop-types";

import { sortWildCardForPlayoffPicture } from "./playoffSeeds";

const teamShape = {
  seed: PropTypes.number,
  color: PropTypes.string,
  shortLocation: PropTypes.string,
  live: PropTypes.bool,
};

/** @param {"team" | "pair" | "round"} size */
const PictureEmptySlot = ({ size = "team" }) => (
  <div
    className={`playoff-picture-slot playoff-picture-slot--empty playoff-picture-slot--empty-${size}`}
    aria-hidden="true"
  />
);

const PictureTeamSlot = ({ team }) => {
  if (!team) {
    return <PictureEmptySlot size="team" />;
  }

  return (
    <div
      className="playoff-picture-slot playoff-picture-slot--team"
      style={{ backgroundColor: team.color || "#1e293b" }}
      title={`${team.seed}. ${team.shortLocation}`}
    >
      <span className="playoff-picture-seed">{team.seed}</span>
      <span className="playoff-picture-abbr">{team.shortLocation}</span>
      {team.live ? <span className="playoff-picture-live">LIVE</span> : null}
    </div>
  );
};

PictureTeamSlot.propTypes = {
  team: PropTypes.shape(teamShape),
};

const ConferencePicture = ({ conference, side }) => {
  const wildCard = sortWildCardForPlayoffPicture(conference.wildCard);
  const bye = conference.bye;

  return (
    <div
      className={`playoff-picture-conference playoff-picture-conference--${side}`}
      aria-label={`${conference.conference} playoff tree`}
    >
      <div className="playoff-picture-conference-label">{conference.conference}</div>
      <div className="playoff-picture-conference-body">
        {side === "right" ? (
          <div className="playoff-picture-out-bridge" aria-hidden="true" />
        ) : null}
        <div className="playoff-picture-tree">
        {wildCard.map((match, index) => {
          const bridgeClass =
            index === 0
              ? "playoff-picture-bridge playoff-picture-bridge--top"
              : index === wildCard.length - 1
                ? "playoff-picture-bridge playoff-picture-bridge--bottom"
                : "playoff-picture-bridge";

          const divCell =
            index === 0 ? (
              <div className="playoff-picture-div-slot playoff-picture-div-slot--split">
                {bye ? <PictureTeamSlot team={bye} /> : <PictureEmptySlot size="team" />}
                <PictureEmptySlot size="team" />
              </div>
            ) : (
              <div className="playoff-picture-div-slot">
                <PictureEmptySlot size="pair" />
              </div>
            );

          const wildPair = (
            <div className="playoff-picture-wild-pair">
              <PictureTeamSlot team={match.higher} />
              <PictureTeamSlot team={match.lower} />
            </div>
          );

          return (
            <div
              className="playoff-picture-feeder"
              key={`${match.higher?.teamId}-${match.lower?.teamId}`}
            >
              {side === "right" ? (
                <>
                  {divCell}
                  <div className={bridgeClass} aria-hidden="true" />
                  {wildPair}
                </>
              ) : (
                <>
                  {wildPair}
                  <div className={bridgeClass} aria-hidden="true" />
                  {divCell}
                </>
              )}
            </div>
          );
        })}
        </div>
        {side === "left" ? (
          <div className="playoff-picture-out-bridge" aria-hidden="true" />
        ) : null}
      </div>
    </div>
  );
};

ConferencePicture.propTypes = {
  conference: PropTypes.shape({
    conference: PropTypes.string,
    bye: PropTypes.shape(teamShape),
    wildCard: PropTypes.array,
  }).isRequired,
  side: PropTypes.oneOf(["left", "right"]).isRequired,
};

const PlayoffPictureBracket = ({ bracket }) => {
  if (!bracket?.hasResults || !bracket?.conferences?.length) {
    return (
      <div className="playoff-picture playoff-picture--placeholder">
        <p className="playoff-picture-heading">Current playoff picture</p>
        <p className="playoff-picture-placeholder-text">
          The bracket fills in once results count toward seeding.
        </p>
      </div>
    );
  }

  const afc = bracket.conferences.find((row) => row.conference === "AFC");
  const nfc = bracket.conferences.find((row) => row.conference === "NFC");

  if (!afc || !nfc) {
    return null;
  }

  return (
    <section className="playoff-picture" aria-label="Current NFL playoff picture">
      <div className="playoff-picture-scroll">
        <p className="playoff-picture-heading">Current playoff picture</p>
        <p className="playoff-picture-subheading">
          1 seed on the inside · Wild Card is 4v5, 3v6, and 2v7
        </p>
        <p className="playoff-picture-swipe-hint">Swipe for full bracket</p>
        <div className="playoff-picture-board">
          <ConferencePicture conference={afc} side="left" />
          <div className="playoff-picture-center" aria-hidden="true">
            <div className="playoff-picture-center-slot playoff-picture-center-slot--afc">
              <span className="playoff-picture-round-tag">AFC</span>
              <div className="playoff-picture-championship-stack">
                <PictureEmptySlot size="team" />
                <PictureEmptySlot size="team" />
              </div>
            </div>
            <div className="playoff-picture-super-bowl">
              <PictureEmptySlot size="round" />
              <PictureEmptySlot size="round" />
            </div>
            <div className="playoff-picture-center-slot playoff-picture-center-slot--nfc">
              <span className="playoff-picture-round-tag">NFC</span>
              <div className="playoff-picture-championship-stack">
                <PictureEmptySlot size="team" />
                <PictureEmptySlot size="team" />
              </div>
            </div>
          </div>
          <ConferencePicture conference={nfc} side="right" />
        </div>
        <ul className="playoff-picture-rounds" aria-label="Playoff rounds">
          <li>
            <span className="playoff-picture-round-name">Wild Card</span>
          </li>
          <li>
            <span className="playoff-picture-round-name">Divisional</span>
          </li>
          <li>
            <span className="playoff-picture-round-name">Conference</span>
          </li>
          <li>
            <span className="playoff-picture-round-name">Super Bowl</span>
          </li>
        </ul>
      </div>
    </section>
  );
};

PlayoffPictureBracket.propTypes = {
  bracket: PropTypes.shape({
    hasResults: PropTypes.bool,
    conferences: PropTypes.array,
  }),
};

export default PlayoffPictureBracket;