import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";

const [major, minor] = process.versions.node.split(".").map(Number);
const tests = readdirSync("test").filter(file => file.endsWith(".test.ts"));

function run(args) {
  const result = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (major === 20) {
  // Node 20.0 rejects --test with coverage and cannot register tsx via --import.
  // Load the compiled suites together so node:test reports aggregate coverage.
  run(["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"]);
  const [main, ...preloads] = tests.map(file => "./dist/test/" + file.replace(/\.ts$/, ".js"));
  // On 20.6 V8 can loop in finalizer cleanup after printing the coverage report.
  const gc = minor === 6 ? ["--single-threaded-gc"] : [];
  run([...gc, "--experimental-test-coverage", ...preloads.flatMap(file => ["--import", file]), main]);
} else {
  const include = major > 22 || (major === 22 && minor >= 5) ? ["--test-coverage-include=src/**/*.ts"] : [];
  run(["--test", "--experimental-test-coverage", ...include, "--import", "tsx", ...tests.map(file => "test/" + file)]);
}
