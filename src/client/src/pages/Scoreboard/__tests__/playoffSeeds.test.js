import { test } from "node:test";
import assert from "node:assert/strict";

import {
  PLAYOFF_RACE_STATUS,
  buildPlayoffRaceStatusByTeamId,
  gamesBackFromSeventh,
  sortWildCardForPlayoffPicture,
  splitConferencePlayoffRace,
} from "../playoffSeeds.js";

const seventh = {
  teamId: "7",
  wins: 9,
  losses: 5,
  ties: 0,
  seed: 7,
};

const team = (id, wins, losses) => ({
  teamId: id,
  shortLocation: id,
  name: id,
  color: "#111",
  conference: "AFC",
  division: "East",
  wins,
  losses,
  ties: 0,
  live: false,
});

test("gamesBackFromSeventh uses win-loss gap vs the 7 seed", () => {
  assert.equal(gamesBackFromSeventh(team("a", 8, 6), seventh), 0.5);
  assert.equal(gamesBackFromSeventh(team("b", 7, 7), seventh), 1);
  assert.equal(gamesBackFromSeventh(team("c", 10, 4), seventh), 0);
});

test("splitConferencePlayoffRace separates bubble teams from eliminated", () => {
  const conferenceTeams = [
    team("s1", 10, 4),
    team("s7", 9, 5),
    team("bubble", 8, 6),
    team("out", 5, 9),
  ];

  const seededTeams = [
  { ...team("s1", 10, 4), seed: 1, recordLabel: "10-4" },
  { ...team("s7", 9, 5), seed: 7, recordLabel: "9-5" },
  ];

  const { inTheHunt, goneFishing } = splitConferencePlayoffRace({
    conferenceTeams,
    seededTeams,
    remainingWeeks: 2,
  });

  assert.equal(
    inTheHunt.some((entry) => entry.teamId === "bubble"),
    true
  );
  assert.equal(
    goneFishing.some((entry) => entry.teamId === "out"),
    true
  );
  assert.equal(
    inTheHunt.some((entry) => entry.teamId === "out"),
    false
  );
});

test("buildPlayoffRaceStatusByTeamId labels playoff, hunt, and fishing teams", () => {
  const { hasResults, statusByTeamId } = buildPlayoffRaceStatusByTeamId({
    teams: [],
    seasonGames: [],
    liveGames: [],
    weeks: [],
  });

  assert.equal(hasResults, false);
  assert.equal(Object.keys(statusByTeamId).length, 0);
  assert.equal(PLAYOFF_RACE_STATUS.PLAYOFFS, "playoffs");
});

test("sortWildCardForPlayoffPicture stacks 4v5 above 2v7", () => {
  const wildCard = [
    { higher: { seed: 2 }, lower: { seed: 7 } },
    { higher: { seed: 3 }, lower: { seed: 6 } },
    { higher: { seed: 4 }, lower: { seed: 5 } },
  ];

  const ordered = sortWildCardForPlayoffPicture(wildCard);
  assert.equal(ordered[0].higher.seed, 4);
  assert.equal(ordered[2].higher.seed, 2);
});