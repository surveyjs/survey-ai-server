// The container's entry (Dockerfile CMD, npm start): the server of start.ts from the process environment. A stop
// (SIGTERM, SIGINT) lets the running steps finish; a second one ends the process at once.
import { start } from "./start.js";

start(process.env).then(server => {
  let stopping = false;
  const stop = () => {
    if (stopping) process.exit(1);
    stopping = true;
    server.close().then(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}, (e: any) => {
  console.error(e?.message || e);
  process.exit(1);
});
