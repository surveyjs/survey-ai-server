import path from "node:path";
// @ts-ignore: a plain .mjs script
import { buildBundle, writeBundle } from "../scripts/build-bundle.mjs";
import { bundleDir, pkgRoot } from "./helpers.js";

// every run tests the bundle the sources make now
export default async function setup(): Promise<void> {
  writeBundle(bundleDir, await buildBundle({ srcDir: path.join(pkgRoot, "prompts") }));
}
