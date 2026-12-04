import("./jarvis/scripts/account-oauth.mjs").then(({ authorize }) => authorize("Spotify")).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
