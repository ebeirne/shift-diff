// Shift Diff: serves one page on 127.0.0.1 and three JSON endpoints.
//   GET  /api/mode                                         -> which readers can be used right now
//   POST /api/extract  {text, mode}                       -> shifts read from one pasted schedule
//        mode is "rules" (no AI), "local" (a model on this computer, through Ollama)
//        or "claude" (the Claude API; "ai" is the older name for it)
//   POST /api/compare  {before, after, weekStart, toldDate} -> the changes and what they owe
// The API key stays on this server. It is never sent to the browser.
// Run:  node server.js        (then open the address it prints)
import http from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { extractSchedule, modeReport } from "./src/extract.js";
import { compareSchedules } from "./src/diff.js";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const FILES = {
  "/": ["public/index.html", "text/html; charset=utf-8"],
  "/app.js": ["public/app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["public/style.css", "text/css; charset=utf-8"],
  "/samples/before.txt": ["samples/before.txt", "text/plain; charset=utf-8"],
  "/samples/after.txt": ["samples/after.txt", "text/plain; charset=utf-8"],
  "/samples/after-es.txt": ["samples/after-es.txt", "text/plain; charset=utf-8"],
  "/samples/after-messy.txt": ["samples/after-messy.txt", "text/plain; charset=utf-8"],
  "/samples/after-injected.txt": ["samples/after-injected.txt", "text/plain; charset=utf-8"],
};
const MAX_BODY = 100_000;

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Build the server. `options.model` is passed to the Claude call, `options.local` to the
 * local model call and check, and `options.forceAi` offers the Claude reader with no key
 * set. All three are for tests only.
 */
export function createServer(options = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    try {
      if (req.method === "GET" && FILES[url.pathname]) {
        const [file, type] = FILES[url.pathname];
        res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
        res.end(await readFile(path.join(ROOT, file)));
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/mode") {
        sendJson(res, 200, await modeReport({ forceAi: options.forceAi, local: options.local }));
        return;
      }
      if (req.method === "POST" && (url.pathname === "/api/extract" || url.pathname === "/api/compare")) {
        let body;
        try {
          body = await readJson(req);
        } catch {
          sendJson(res, 400, { ok: false, reason: "Send a JSON body under 100 KB." });
          return;
        }
        if (url.pathname === "/api/compare") {
          const result = compareSchedules(body);
          sendJson(res, result.ok ? 200 : 400, result);
          return;
        }
        const result = await extractSchedule(body?.text, { mode: body?.mode, model: options.model, local: options.local });
        sendJson(res, result.ok ? 200 : (result.mode === "ai" ? 502 : 400), result);
        return;
      }
      sendJson(res, 404, { ok: false, reason: "Not found." });
    } catch (error) {
      console.error(error);
      sendJson(res, 500, { ok: false, reason: "The server hit an error." });
    }
  });
}

// Start only when run directly, not when a test imports this file.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8123);
  const server = createServer();
  server.listen(port, "127.0.0.1", async () => {
    console.log(`Shift Diff is on http://127.0.0.1:${server.address().port}/`);
    const { readers } = await modeReport();
    for (const reader of [readers.rules, readers.local, readers.claude]) {
      console.log(`  ${reader.available ? "ready      " : "not offered"}  ${reader.label}${reader.available ? "" : `. ${reader.reason}`}`);
    }
  });
}
