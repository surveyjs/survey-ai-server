// Packs the builds of survey-core and survey-creator-core into vendor/survey-core.tgz and vendor/survey-creator-core.tgz
// for the container image (Dockerfile: ARG SURVEY_CORE, SURVEY_CREATOR_CORE) while their ai entries are not on npm.
// The builds are the file: paths of devDependencies, or: node scripts/pack-vendor.mjs --core <dir> --creator <dir>
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const args = process.argv.slice(2);
// npm run takes --core and --creator for itself unless they follow --, and hands over only the directories
for (let i = 0; i < args.length; i += 2) {
  if (args[i] !== "--core" && args[i] !== "--creator") {
    fail(`unknown argument ${args[i]}: use --core <dir> --creator <dir>, with npm: npm run pack:vendor -- --core <dir> --creator <dir>`);
  }
}
const option = name => { const i = args.indexOf(name); return i >= 0 ? path.resolve(args[i + 1] || "") : undefined; };
const devPath = name => {
  const spec = pkg.devDependencies?.[name] || "";
  return spec.startsWith("file:") ? path.resolve(root, spec.slice("file:".length)) : undefined;
};
const vendor = path.join(root, "vendor");

for (const [name, dir, entry] of [
  ["survey-core", option("--core") ?? devPath("survey-core"), "./ai/prompts"],
  ["survey-creator-core", option("--creator") ?? devPath("survey-creator-core"), "./ai/prompts"],
]) {
  const manifest = dir && path.join(dir, "package.json");
  if (!manifest || !fs.existsSync(manifest)) fail(`${name}: no build at ${dir}`);
  const built = JSON.parse(fs.readFileSync(manifest, "utf8"));
  if (built.name !== name) fail(`${name}: ${dir} holds ${built.name}`);
  if (!built.exports?.[entry]) fail(`${name}: the build at ${dir} has no ${name}/${entry.slice(2)} entry; build a branch with the ai entries`);
  // one command line through the shell: npm is npm.cmd on Windows
  const out = execSync(`npm pack ${JSON.stringify(dir)} --ignore-scripts --json --pack-destination ${JSON.stringify(vendor)}`, { encoding: "utf8" });
  const packed = JSON.parse(out)[0].filename;
  fs.renameSync(path.join(vendor, packed), path.join(vendor, name + ".tgz"));
  console.log(`vendor/${name}.tgz: ${name}@${built.version} from ${dir}`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
