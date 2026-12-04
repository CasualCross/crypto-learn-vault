import http from "node:http";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as esbuild from "esbuild";
import { deployTokenAndVault } from "./deploy.js";

const PUBLIC_DIR = path.resolve(process.cwd(), "frontend/public");
const RPC_TARGET = process.env.HARDHAT_RPC_URL ?? "http://127.0.0.1:8545";
const UI_PORT = Number(process.env.UI_PORT ?? 3000);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

async function bundleFrontend(): Promise<void> {
  await esbuild.build({
    entryPoints: [path.resolve(process.cwd(), "frontend/src/main.ts")],
    bundle: true,
    format: "esm",
    target: "es2022",
    sourcemap: true,
    outfile: path.join(PUBLIC_DIR, "bundle.js"),
  });
  console.log("Frontend bundled -> frontend/public/bundle.js");
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function startServer(port: number): Promise<http.Server> {
  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0];

    try {
      if (req.method === "POST" && urlPath === "/rpc") {
        const body = await readBody(req);
        const upstream = await fetch(RPC_TARGET, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        });
        const text = await upstream.text();
        res.writeHead(upstream.status, { "content-type": "application/json" });
        res.end(text);
        return;
      }

      if (req.method === "POST" && urlPath === "/api/deployment") {
        const body = await readBody(req);
        const parsed = JSON.parse(body) as Record<string, unknown>;
        await writeFile(
          path.join(PUBLIC_DIR, "deployment.json"),
          JSON.stringify(parsed, null, 2),
          "utf8",
        );
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      const safePath = urlPath === "/" ? "/index.html" : urlPath;
      const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
      if (!resolved.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }

      const content = await readFile(resolved);
      const ext = path.extname(resolved);
      res.writeHead(200, { "content-type": MIME_TYPES[ext] ?? "application/octet-stream" });
      res.end(content);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

async function main() {
  await bundleFrontend();

  try {
    await deployTokenAndVault("100000");
  } catch (error) {
    console.error("\nCould not deploy to local Hardhat node at http://127.0.0.1:8545.");
    console.error("Make sure Terminal 1 is running:  npm run node\n");
    throw error;
  }

  let port = UI_PORT;
  let server: http.Server | undefined;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      server = await startServer(port);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") {
        port += 1;
      } else {
        throw err;
      }
    }
  }

  if (!server) {
    throw new Error("Unable to bind UI HTTP server");
  }

  console.log(`\nVestingVault UI running at: http://127.0.0.1:${port}`);
  console.log("Press Ctrl+C to stop the UI server.\n");

  // Keep process alive while HTTP server runs.
  await new Promise<void>((resolve) => {
    process.on("SIGINT", () => {
      server.close(() => resolve());
    });
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
