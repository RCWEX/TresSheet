import { defineConfig, Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import fs from "node:fs";
import path from "node:path";

const host = process.env.TAURI_DEV_HOST;

/** Dev-only read-only fixture bridge for browser UI verification (never bundled in production) */
function devFixturesPlugin(): Plugin {
  const fixtureRoot = path.resolve(__dirname, "tests/fixtures/sample_project");
  return {
    name: "tressheet-dev-fixtures",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__dev_fixtures__", (_req, res) => {
        const gdFiles: { resPath: string; absPath: string; content: string; mtimeMs: number }[] = [];
        const uidMap: Record<string, string> = {};
        const projectFiles: string[] = [];
        const tresHeaders: { resPath: string; absPath: string; firstLine: string; mtimeMs: number }[] = [];
        const csvFiles: { resPath: string; absPath: string; content: string; mtimeMs: number }[] = [];
        const registeredTranslations: string[] = [];
        const tresFiles: {
          resPath: string;
          absPath: string;
          relToDir: string;
          fileName: string;
          content: string;
          mtimeMs: number;
        }[] = [];

        function walk(dir: string) {
          if (!fs.existsSync(dir)) return;
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              walk(full);
            } else {
              const rel = path.relative(fixtureRoot, full).replace(/\\/g, "/");
              const resPath = `res://${rel}`;
              if (entry.name.endsWith(".uid")) {
                const txt = fs.readFileSync(full, "utf8");
                const m = /uid:\/\/[a-zA-Z0-9]+/.exec(txt);
                if (m) uidMap[resPath.slice(0, -4)] = m[0];
              } else {
                projectFiles.push(resPath);
                const stat = fs.statSync(full);
                if (entry.name.endsWith(".gd")) {
                  gdFiles.push({
                    resPath,
                    absPath: full,
                    content: fs.readFileSync(full, "utf8"),
                    mtimeMs: Math.floor(stat.mtimeMs),
                  });
                } else if (entry.name.endsWith(".tres")) {
                  const content = fs.readFileSync(full, "utf8");
                  const firstLine = content.split(/\r?\n/)[0] ?? "";
                  const m = /uid:\/\/[a-zA-Z0-9]+/.exec(firstLine);
                  if (m) uidMap[resPath] = m[0];
                  tresHeaders.push({
                    resPath,
                    absPath: full,
                    firstLine,
                    mtimeMs: Math.floor(stat.mtimeMs),
                  });
                  tresFiles.push({
                    resPath,
                    absPath: full,
                    relToDir: rel,
                    fileName: entry.name,
                    content,
                    mtimeMs: Math.floor(stat.mtimeMs),
                  });
                } else if (entry.name.toLowerCase().endsWith(".csv")) {
                  csvFiles.push({
                    resPath,
                    absPath: full,
                    content: fs.readFileSync(full, "utf8"),
                    mtimeMs: Math.floor(stat.mtimeMs),
                  });
                }
              }
            }
          }
        }
        walk(fixtureRoot);
        const projectGodotPath = path.join(fixtureRoot, "project.godot");
        if (fs.existsSync(projectGodotPath)) {
          const pgText = fs.readFileSync(projectGodotPath, "utf8");
          let inI18n = false;
          for (const rawLine of pgText.split(/\r?\n/)) {
            const trimmed = rawLine.trim();
            if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
              inI18n = trimmed === "[internationalization]";
              continue;
            }
            if (!inI18n) continue;
            const eq = trimmed.indexOf("=");
            if (eq < 0) continue;
            const key = trimmed.slice(0, eq).trim();
            if (key !== "locale/translations" && key !== "translations") continue;
            for (const m of trimmed.slice(eq + 1).matchAll(/"(res:\/\/[^"]+)"/g)) {
              if (!registeredTranslations.includes(m[1])) {
                registeredTranslations.push(m[1]);
              }
            }
          }
        }
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            projectRoot: fixtureRoot,
            projectName: "Sample Project (Fixtures)",
            gdFiles,
            uidMap,
            projectFiles,
            tresHeaders,
            csvFiles,
            registeredTranslations,
            tresFiles,
          })
        );
      });

      server.middlewares.use("/__dev_image__", (req, res) => {
        const url = new URL(req.url ?? "", "http://localhost");
        const resPath = url.searchParams.get("resPath") ?? "";
        const rel = resPath.replace(/^res:\/\//, "").replace(/^\/+/, "");
        const full = path.resolve(fixtureRoot, rel);
        if (!full.startsWith(fixtureRoot) || !fs.existsSync(full)) {
          res.statusCode = 404;
          res.end(JSON.stringify({ error: "not found" }));
          return;
        }
        const ext = path.extname(full).toLowerCase();
        const mimeMap: Record<string, string> = {
          ".png": "image/png",
          ".svg": "image/svg+xml",
          ".webp": "image/webp",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
        };
        const mime = mimeMap[ext];
        if (!mime) {
          res.statusCode = 415;
          res.end(JSON.stringify({ error: "unsupported" }));
          return;
        }
        const b64 = fs.readFileSync(full).toString("base64");
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ dataUrl: `data:${mime};base64,${b64}` }));
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), devFixturesPlugin()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
