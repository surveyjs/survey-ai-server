import path from "node:path";
import { fileURLToPath } from "node:url";

export const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// the bundle the tests run on: tests/global-setup.ts rebuilds it from prompts/ before every run
export const bundleDir = path.join(pkgRoot, "dist", "bundle");
