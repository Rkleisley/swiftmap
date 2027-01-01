// The release script's decisions: published versions can't be reused, so what counts
// as a new version, and where the number is written, are pinned here.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { decide, nextVersion, readVersion, writeVersion } from "../scripts/release.mjs";

const FILES = ["package.json", "package-lock.json", "pyproject.toml", "docs/index.html", "docs/vs/index.html"];

function copyRepo(t) {
    const dir = mkdtempSync(join(tmpdir(), "swiftmap-release-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    for (const file of FILES) cpSync(file, join(dir, file));
    return dir;
}

test("bumps count up and explicit versions must be newer", () => {
    assert.equal(nextVersion("0.8.9", "patch"), "0.8.10");
    assert.equal(nextVersion("0.8.9", "minor"), "0.9.0");
    assert.equal(nextVersion("0.8.9", "major"), "1.0.0");
    assert.equal(nextVersion("0.8.9", "0.10.0"), "0.10.0");
    for (const bad of ["0.8.9", "0.8.8", "0.9", "v0.9.0", "0.9.0-rc1", undefined]) {
        assert.throws(() => nextVersion("0.8.9", bad));
    }
});

test("the repo states one version", () => {
    assert.equal(readVersion(), JSON.parse(readFileSync("package.json", "utf8")).version);
});

test("a bump changes the version everywhere and nothing else", (t) => {
    const dir = copyRepo(t);
    const old = readVersion();
    writeVersion("98.7.6", dir);
    assert.equal(readVersion(dir), "98.7.6");
    assert.equal(JSON.parse(readFileSync(join(dir, "package-lock.json"), "utf8")).packages[""].version, "98.7.6");
    writeVersion(old, dir);
    for (const file of FILES) assert.ok(readFileSync(join(dir, file)).equals(readFileSync(file)), file);
});

test("files that disagree are refused", (t) => {
    const dir = copyRepo(t);
    const file = join(dir, "pyproject.toml");
    writeFileSync(file, readFileSync(file, "utf8").replace(/^version = .*$/m, 'version = "98.7.6"'));
    assert.throws(() => readVersion(dir), /disagree/);
});

test("only what a registry lacks is published", () => {
    const at = (onPypi, onNpm, tagged = null) => {
        const { pypi, npm, unfinished = false } = decide({ onPypi, onNpm, tagged, sha: "abc" });
        return [pypi, npm, unfinished];
    };
    assert.deepEqual(at(true, true), [false, false, false]);
    assert.deepEqual(at(false, false), [true, true, false]);
    assert.deepEqual(at(false, true), [true, false, false]);
    assert.deepEqual(at(true, false, "abc"), [false, true, false]);
    // A later commit must not finish another commit's release.
    assert.deepEqual(at(true, false, "def"), [false, false, true]);
    assert.deepEqual(at(true, true, "def"), [false, false, false]);
});
