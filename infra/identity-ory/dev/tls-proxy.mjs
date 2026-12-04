// Local TLS termination for Hydra, which does not accept its TLS settings in this image.
// Not used in production; Railway terminates TLS there.
import https from "node:https";
import http from "node:http";
import { readFileSync } from "node:fs";

const cert = readFileSync(process.env.TLS_CERT_PATH ?? "/tmp/ory-spike/cert.pem");
const key = readFileSync(process.env.TLS_KEY_PATH ?? "/tmp/ory-spike/key.pem");
const routes = new Map([[4444, 14444], [4445, 14445]]);
for (const [front, back] of routes) {
  https.createServer({ cert, key }, (request, response) => {
    const upstream = http.request({
      host: "127.0.0.1", port: back, path: request.url, method: request.method,
      headers: { ...request.headers, host: `127.0.0.1:${back}` },
    }, result => {
      response.writeHead(result.statusCode ?? 502, result.headers);
      result.pipe(response);
    });
    request.pipe(upstream);
    upstream.on("error", () => { response.writeHead(502); response.end(); });
  }).listen(front, "127.0.0.1");
  console.log(JSON.stringify({ event: "proxy.ready", front, back }));
}
