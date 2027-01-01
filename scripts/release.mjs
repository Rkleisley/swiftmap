// Cuts a release, and decides whether a push to main is one.
//
//   npm run release -- patch "What changed"     0.8.0 -> 0.8.1 (or minor, major, X.Y.Z)
//       bumps the version everywhere it is written, commits "X.Y.Z: What changed" and
//       pushes main. .github/workflows/release.yml does the rest. --no-push stops
//       after the commit.
//   node scripts/release.mjs plan
//       what release.yml runs on every push: is main's version on PyPI and npm yet?
//
// A push that leaves the version alone never publishes anything.
import { execFileSync } from "child_process";
import { appendFileSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { pathToFileURL } from "url";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

// Every place the version is written. Each pattern captures (before)(version)(after).
const PLACES = [
    ["package.json", /(^  "version": ")([^"]+)(")/m],
    ["package-lock.json", /(^  "version": ")([^"]+)(")/m],
    ["package-lock.json", /(^    "": \{\n      "name": "swiftmap-core",\n      "version": ")([^"]+)(")/m],
    ["pyproject.toml", /(^version = ")([^"]+)(")/m],
    // The demo site is generated; this is the stamp build_demos.py writes.
    ["docs/index.html", /(<span class="pill">v)(\d[^<]*)(<\/span>)/],
    ["docs/vs/index.html", /(<span class="pill">v)(\d[^<]*)(<\/span>)/],
];

// Line endings are matched as \n and written back as found (a Windows checkout).
function readPlace(root, file) {
    const raw = readFileSync(join(root, file), "utf8");
    return { text: raw.replace(/\r\n/g, "\n"), crlf: raw.includes("\r\n") };
}

export function nextVersion(current, bump) {
    const now = SEMVER.exec(current);
    if (!now) throw new Error(`current version ${current} is not X.Y.Z`);
    const [major, minor, patch] = now.slice(1).map(Number);
    if (bump === "major") return `${major + 1}.0.0`;
    if (bump === "minor") return `${major}.${minor + 1}.0`;
    if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
    const want = SEMVER.exec(bump || "");
    if (!want) throw new Error(`expected patch, minor, major or X.Y.Z, got ${bump}`);
    const [a, b, c] = want.slice(1).map(Number);
    if ((a - major || b - minor || c - patch) <= 0) {
        throw new Error(`${bump} is not newer than ${current}`);
    }
    return `${a}.${b}.${c}`;
}

/** The one version the repo states; throws when two files disagree. */
export function readVersion(root = ".") {
    const found = PLACES.map(([file, re]) => {
        const match = re.exec(readPlace(root, file).text);
        if (!match) throw new Error(`no version found in ${file}`);
        return [file, match[2]];
    });
    if (new Set(found.map(([, v]) => v)).size !== 1) {
        throw new Error("versions disagree: " + found.map(([f, v]) => `${f} ${v}`).join(", "));
    }
    if (!SEMVER.test(found[0][1])) throw new Error(`version ${found[0][1]} is not X.Y.Z`);
    return found[0][1];
}

export function writeVersion(version, root = ".") {
    for (const [file, re] of PLACES) {
        const { text, crlf } = readPlace(root, file);
        const out = text.replace(re, (_, before, old, after) => before + version + after);
        writeFileSync(join(root, file), crlf ? out.replace(/\n/g, "\r\n") : out);
    }
}

/**
 * What a push should publish. `tagged` is the commit vX.Y.Z points at, or null.
 * The tag is made just before the first upload, so it pins the commit both packages
 * come from: a half-finished release is finished by re-running its own workflow run,
 * never from a later commit that happens to carry the same version.
 */
export function decide({ onPypi, onNpm, tagged, sha }) {
    if (onPypi && onNpm) return { pypi: false, npm: false, why: "already on PyPI and npm" };
    if (tagged && tagged !== sha) {
        return {
            pypi: false, npm: false, unfinished: true,
            why: `not on ${[!onPypi && "PyPI", !onNpm && "npm"].filter(Boolean).join(" or ")}, `
                + `but already tagged at ${tagged.slice(0, 7)}: re-run the failed jobs of that `
                + "commit's Release run, or release a new version",
        };
    }
    return { pypi: !onPypi, npm: !onNpm, why: "new version" };
}

// Only a 404 means "not published": an outage must not read as a new version.
async function published(url) {
    const res = await fetch(url, { headers: { "cache-control": "no-cache" } });
    if (res.status === 404) return false;
    if (res.ok) return true;
    throw new Error(`${url} answered ${res.status}`);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

async function plan() {
    const version = readVersion();
    const [onPypi, onNpm] = await Promise.all([
        published(`https://pypi.org/pypi/swiftmap/${version}/json`),
        published(`https://registry.npmjs.org/swiftmap-core/${version}`),
    ]);
    const ref = git("ls-remote", "origin", `refs/tags/v${version}`, `refs/tags/v${version}^{}`);
    // An annotated tag lists its commit last, on the ^{} line.
    const tagged = ref ? ref.split("\n").pop().split(/\s/)[0] : null;
    const { pypi, npm, unfinished, why } = decide({ onPypi, onNpm, tagged, sha: git("rev-parse", "HEAD") });
    console.log(`${unfinished ? "::warning::" : ""}${version}: ${why} (publish to PyPI: ${pypi}, npm: ${npm})`);
    if (process.env.GITHUB_OUTPUT) {
        appendFileSync(process.env.GITHUB_OUTPUT,
            `version=${version}\npypi=${pypi}\nnpm=${npm}\nrelease=${pypi || npm}\n`);
    }
}

function cut(args) {
    const push = !args.includes("--no-push");
    const [bump, summary] = args.filter((a) => a !== "--no-push");
    if (!bump || !summary) {
        throw new Error('usage: npm run release -- patch|minor|major|X.Y.Z "What changed" [--no-push]');
    }
    const version = nextVersion(readVersion(), bump);
    if (git("status", "--porcelain")) throw new Error("commit or stash your changes first");
    git("fetch", "origin", "main");
    if (git("rev-list", "--count", "HEAD..FETCH_HEAD") !== "0") {
        throw new Error("origin/main has commits you don't: pull first");
    }
    writeVersion(version);
    git("commit", "-am", `${version}: ${summary}`);
    if (!push) return console.log(`committed ${version}; pushing it to main releases it`);
    git("push", "origin", "HEAD:main");
    console.log(`pushed ${version}: https://github.com/Rkleisley/swiftmap/actions/workflows/release.yml`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const args = process.argv.slice(2);
    try {
        await (args[0] === "plan" ? plan() : cut(args));
    } catch (error) {
        console.error(`release: ${error.message}`);
        process.exit(1);
    }
}
