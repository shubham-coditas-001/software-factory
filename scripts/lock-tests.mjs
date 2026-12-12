// Station 5 (deterministic): commit the tester's acceptance tests and record their hashes.
// The gate later rejects any round where the builder changed or deleted a locked test.
import { existsSync } from "node:fs";
import { readStdinJson, git, commitAll, sha256File, writeJson, readJson, f, handoff, setStation, log } from "./lib.mjs";

readStdinJson();
setStation("lock_tests");

const before = git(["rev-parse", "HEAD"]).out;
// Files the tester touched = everything uncommitted now (planning docs + tests).
const changed = git(["status", "--porcelain", "--untracked-files=all"]).out
  .split("\n")
  .filter(Boolean)
  .map((l) => l.slice(3).trim().replace(/^"|"$/g, ""))
  .map((p) => (p.includes(" -> ") ? p.split(" -> ")[1] : p));

const isTest = (p) =>
  !p.startsWith(".factory/") &&
  /(^|\/)(tests?|__tests__|spec|e2e|cypress|playwright)(\/|$)|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(py|go)$|Test\.java$/i.test(p);

const lock = readJson(f("tests-lock.json"), { files: {} }); // merge with earlier runs (change requests)
for (const p of changed.filter(isTest)) {
  if (existsSync(p)) lock.files[p] = sha256File(p);
}
lock.lockedAt = new Date().toISOString();
writeJson(f("tests-lock.json"), lock);

commitAll("test(factory): acceptance tests from spec (locked)");
const count = Object.keys(lock.files).length;
log(`locked ${count} test files (base ${before.slice(0, 8)})`);
handoff(`lock_tests -> builder: ${count} test files locked by hash`);
process.stdout.write("null");
