// The npm package ships swiftmap's free agent skills and an installer for them:
// stage the real package, check `npm pack` would publish the skills, and drive
// `swiftmap-core skills` from the staged copy the way `npx` would.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "child_process";
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync,
         writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const ROOT = new URL("..", import.meta.url).pathname;
const SRC = join(ROOT, "swiftmap", "skills");
const shipped = readdirSync(SRC, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(SRC, d.name, "SKILL.md")))
    .map((d) => d.name).sort();
const installed = (dir) => readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, "SKILL.md")))
    .map((d) => d.name).sort();

const hasDist = existsSync(join(ROOT, "dist", "index.js"));
const work = mkdtempSync(join(tmpdir(), "swiftmap-skills-"));
const staged = join(work, "npmpkg");
if (hasDist) {
    execFileSync("node", ["scripts/stage-npm.mjs", staged], { cwd: ROOT, stdio: "pipe" });
}
const cli = (args, env = {}) => execFileSync(
    "node", [join(staged, "bin", "swiftmap-core.mjs"), "skills", ...args],
    { encoding: "utf8", env: { ...process.env, ...env } });

test.after(() => rmSync(work, { recursive: true, force: true }));

test("the repo has skills to ship", () => {
    assert.ok(shipped.length > 0, "no swiftmap/skills/*/SKILL.md");
});

test("staged package carries the skills and the bin", { skip: !hasDist && "run npm run build" }, () => {
    const pkg = JSON.parse(readFileSync(join(staged, "package.json"), "utf8"));
    assert.equal(pkg.bin["swiftmap-core"], "./bin/swiftmap-core.mjs");
    assert.deepEqual(installed(join(staged, "skills")), shipped);
    assert.ok(existsSync(join(staged, "skills", "agents.json")));
    // The Python installer stays in the wheel.
    assert.ok(!existsSync(join(staged, "skills", "__init__.py")));
    assert.ok(!existsSync(join(staged, "skills", "__main__.py")));

    const [report] = JSON.parse(execFileSync("npm", ["pack", "--dry-run", "--json"],
        { cwd: staged, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
    const files = new Set(report.files.map((f) => f.path));
    assert.ok(files.has("bin/swiftmap-core.mjs"));
    assert.ok(files.has("skills/agents.json"));
    for (const name of shipped) assert.ok(files.has(`skills/${name}/SKILL.md`), name);
});

test("npx swiftmap-core skills installs, updates and uninstalls", { skip: !hasDist && "run npm run build" }, () => {
    const home = join(work, "home");
    mkdirSync(home, { recursive: true });
    const env = { HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: "" };
    assert.match(cli(["install"], env), /installed/);
    const user = join(home, ".claude", "skills");
    assert.deepEqual(installed(user), shipped);
    for (const n of shipped) {
        assert.equal(readFileSync(join(user, n, "SKILL.md"), "utf8"),
                     readFileSync(join(SRC, n, "SKILL.md"), "utf8"));
        assert.ok(existsSync(join(user, n, ".swiftmap-skill")));
    }
    assert.match(cli(["install"], env), /updated/);

    const proj = join(work, "proj");
    cli(["install", "--agent", "codex", "--project", proj]);
    assert.deepEqual(installed(join(proj, ".agents", "skills")), shipped);

    // A same-named skill the user wrote is left alone unless --force.
    const mine = join(work, "mine");
    mkdirSync(join(mine, shipped[0]), { recursive: true });
    writeFileSync(join(mine, shipped[0], "SKILL.md"), "my own");
    assert.match(cli(["install", "--dir", mine]), /skipped/);
    assert.equal(readFileSync(join(mine, shipped[0], "SKILL.md"), "utf8"), "my own");
    assert.match(cli(["uninstall", "--dir", mine]), /kept/);

    assert.match(cli(["uninstall"], env), /removed/);
    assert.deepEqual(installed(user), []);
    assert.throws(() => cli(["install", "--agent", "nope"], env));
});
