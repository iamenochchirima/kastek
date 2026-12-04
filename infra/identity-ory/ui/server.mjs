#!/usr/bin/env node
/**
 * Static server for the shared auth UI.
 *
 * HTTPS when TLS_CERT_PATH and TLS_KEY_PATH are set; plain HTTP otherwise.
 * KRATOS_PUBLIC_URL and DEFAULT_RETURN_URL are exposed to the browser through
 * /config.json so the same files work locally and in production.
 */
import http from "node:http";
import https from "node:https";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const kratosPublicUrl = process.env.KRATOS_PUBLIC_URL ?? "https://127.0.0.1:4433";
const defaultReturnUrl = process.env.DEFAULT_RETURN_URL ?? "/signed-in";

const types = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function handler(request, response) {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (url.pathname === "/config.json") {
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify({ kratosPublicUrl, defaultReturnUrl }));
    return;
  }
  const appRoutes = new Set(["/", "/login", "/registration", "/recovery", "/settings", "/verification", "/signed-in"]);
  const requested = appRoutes.has(url.pathname) ? "index.html" : url.pathname.slice(1);
  const target = resolve(join(root, normalize(requested)));
  if (!target.startsWith(resolve(root) + "/") && target !== resolve(root)) {
    response.writeHead(404).end("Not found");
    return;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error("not a file");
    const body = await readFile(target);
    response.writeHead(200, {
      "content-type": types[extname(target)] ?? "application/octet-stream",
      "cache-control": extname(target) === ".html" ? "no-store" : "public, max-age=300",
    });
    response.end(body);
  } catch {
    response.writeHead(404).end("Not found");
  }
}

const certPath = process.env.TLS_CERT_PATH;
const keyPath = process.env.TLS_KEY_PATH;
const server = certPath && keyPath
  ? https.createServer({ cert: await readFile(certPath), key: await readFile(keyPath) }, handler)
  : http.createServer(handler);
server.listen(port, host, () => console.log(JSON.stringify({ event: "auth_ui.ready", port, tls: Boolean(certPath) })));
