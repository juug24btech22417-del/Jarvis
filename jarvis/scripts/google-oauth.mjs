import { authorize } from "./account-oauth.mjs";
authorize("Google").catch(error => { console.error(error.message); process.exitCode = 1; });
