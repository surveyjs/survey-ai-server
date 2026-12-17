import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { pkgRoot } from "./helpers.js";

const pkg = (): any => JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));

// The package has no prompts of its own (PROTOCOL.md §8.5): the host passes survey-core's and Survey Creator's, and
// the step core is survey-core/ai's.
describe("the package", () => {
  test("its entry exports the handler only", async () => {
    expect(Object.keys(await import("../src/index.js")).sort()).toEqual(["createAIHandler"]);
  });
  test("survey-core is a peer dependency; no runtime dependency on the libraries, no bundle script", () => {
    const p = pkg();
    expect([p.peerDependencies?.["survey-core"], p.dependencies?.["survey-core"], p.dependencies?.["survey-creator-core"], p.scripts["build:bundle"]])
      .toEqual([">=3.3.1", undefined, undefined, undefined]);
    expect(p.scripts.build).toBe("node scripts/clean.mjs && tsc -p tsconfig.json");
  });
  test("no prompt files, bundle script or schema checker of its own", () => {
    ["prompts", "scripts/build-bundle.mjs", "src/schema.ts", "tests/global-setup.ts"].forEach(rel => expect(fs.existsSync(path.join(pkgRoot, rel)), rel).toBe(false));
  });
});

// npm run pack:vendor --core <dir> hands the script only "<dir>": npm takes the flag for itself
describe("scripts/pack-vendor.mjs", () => {
  test("refuses an argument it does not know instead of packing the default builds", () => {
    const r = spawnSync(process.execPath, [path.join(pkgRoot, "scripts/pack-vendor.mjs"), "../a", "../b"], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("unknown argument ../a");
    expect(r.stderr).toContain("npm run pack:vendor -- --core");
  });
});
