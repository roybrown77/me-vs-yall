const moment = require('moment-timezone');

const hasGameStarted = (startDateTime) =>
  moment(startDateTime).diff(moment(), 'seconds') < 5;

module.exports = { hasGameStarted };