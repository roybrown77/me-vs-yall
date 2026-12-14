import Alert from "@mui/material/Alert";
import Typography from "@mui/material/Typography";

const StandingsNetworkNotice = ({
  networkIssue = false,
  minExpectedGames = 0,
}) => {
  if (!networkIssue) {
    return null;
  }

  return (
    <Alert severity="warning" sx={{ mb: 1.5 }}>
      <Typography component="p" variant="body2">
        Some team records look incomplete for this week
        {minExpectedGames > 0
          ? ` (expected about ${minExpectedGames} games played by now)`
          : ""}
        . Check your connection and try refreshing — scores may not have fully
        synced.
      </Typography>
    </Alert>
  );
};

export default StandingsNetworkNotice;