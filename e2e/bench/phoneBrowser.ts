// The benchmark's Phone browser (scripts/bench-direct-link.sh), run inside
// the Phone's network namespace. A Phone's mic needs a secure context, so
// the Phone opens the server as `http://localhost:<port>`: a forwarder here
// passes each connection on to the server across the veth (10.9.0.1), so
// the WebSocket's TCP connection is the one that crosses the impaired hop.
// Launches Chromium with a fake mic that plays the WAV given and prints the
// endpoint the benchmark connects to.
// Usage: node phoneBrowser.ts <wav> <server port> <browser port>
import { connect, createServer } from "node:net";

import { chromium } from "@playwright/test";

const [wav, serverPort, browserPort] = process.argv.slice(2);
if (wav === undefined || serverPort === undefined || browserPort === undefined)
  throw new Error("usage: phoneBrowser.ts <wav> <server port> <browser port>");

createServer((local) => {
  const remote = connect(Number(serverPort), "10.9.0.1");
  remote.setNoDelay(true);
  local.setNoDelay(true);
  local.pipe(remote).pipe(local);
  const close = () => {
    local.destroy();
    remote.destroy();
  };
  local.on("error", close);
  remote.on("error", close);
}).listen(Number(serverPort), "127.0.0.1");

const server = await chromium.launchServer({
  host: "0.0.0.0",
  port: Number(browserPort),
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
    `--use-file-for-fake-audio-capture=${wav}`,
  ],
});
console.log(server.wsEndpoint());
