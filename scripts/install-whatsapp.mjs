import { spawnSync } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Execute este instalador com npm run whatsapp:install.");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const result = spawnSync(process.execPath, [npm, "install", "--prefix", resolve(root, "bridge", "whatsapp"), "--no-audit", "--no-fund"], {
  stdio: "inherit", env: { ...process.env, PUPPETEER_SKIP_DOWNLOAD: "true" },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
