#!/usr/bin/env node
// npx swiftmap-core skills <install|uninstall|list|path> -- install swiftmap's free,
// MIT-licensed agent skills into a coding agent. The JS twin of
// `python -m swiftmap.skills`: same flags, same agent table (skills/agents.json),
// same `.swiftmap-skill` marker, so either installer can update what the other wrote.
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync,
         writeFileSync } from "fs";
import { homedir } from "os";
import { dirname, join, resolve } from "path";
import { fileURLToPath } from "url";

const HERE = dirname(fileURLToPath(import.meta.url));
// The staged npm package keeps skills/ beside bin/; in the repo they live in the
// Python package, so the same script runs from a checkout too.
const ROOT = [join(HERE, "..", "skills"), join(HERE, "..", "swiftmap", "skills")]
    .find((p) => existsSync(join(p, "agents.json")));
const MARKER = ".swiftmap-skill";

function fail(msg) {
    console.error(`error: ${msg}`);
    process.exit(2);
}

if (!ROOT) fail("packaged skills not found next to this script");

const agents = Object.fromEntries(
    Object.entries(JSON.parse(readFileSync(join(ROOT, "agents.json"), "utf8")))
        .filter(([k]) => !k.startsWith("_")));
const available = readdirSync(ROOT, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(ROOT, d.name, "SKILL.md")))
    .map((d) => d.name).sort();
const version = JSON.parse(readFileSync(join(HERE, "..", "package.json"), "utf8")).version;

const USAGE = `usage: npx swiftmap-core skills <install|uninstall|list|path> [options] [SKILL...]

Install swiftmap's official agent skills (free, MIT) into a coding agent.

options:
  --agent NAME     ${Object.keys(agents).join(", ")} (default: claude)
  --project [DIR]  install into a project (default: current directory)
                   instead of your user-wide directory
  --dir PATH       install into this exact skills directory
  --force          also replace same-named skills swiftmap did not install`;

function parse(argv) {
    const o = { agent: "claude", project: null, dest: null, force: false, skills: [] };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--agent") o.agent = argv[++i];
        else if (a.startsWith("--agent=")) o.agent = a.slice(8);
        else if (a === "--project") {
            o.project = argv[i + 1] && !argv[i + 1].startsWith("-") ? argv[++i] : ".";
        } else if (a.startsWith("--project=")) o.project = a.slice(10);
        else if (a === "--dir") o.dest = argv[++i];
        else if (a.startsWith("--dir=")) o.dest = a.slice(6);
        else if (a === "--force") o.force = true;
        else if (a === "-h" || a === "--help") { console.log(USAGE); process.exit(0); }
        else if (a.startsWith("-")) fail(`unknown option ${a}\n\n${USAGE}`);
        else o.skills.push(a);
    }
    if (o.dest === undefined) fail("--dir needs a path");
    if (!(o.agent in agents)) fail(`unknown agent '${o.agent}'; choose one of: ${Object.keys(agents).join(", ")}`);
    return o;
}

const expand = (p) => (p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p);

function targetDir(o) {
    if (o.dest) return resolve(expand(o.dest));
    const spec = agents[o.agent];
    if (o.project !== null) return resolve(expand(o.project), spec.project);
    if (spec.user_env && process.env[spec.user_env]) {
        return resolve(expand(process.env[spec.user_env]), "skills");
    }
    return join(homedir(), spec.user);
}

function names(o) {
    if (!o.skills.length) return available;
    const unknown = o.skills.filter((n) => !available.includes(n));
    if (unknown.length) fail(`no such skill: ${unknown.join(", ")}; shipped: ${available.join(", ")}`);
    return o.skills;
}

const exists = (p) => { try { lstatSync(p); return true; } catch { return false; } };

function install(o) {
    const target = targetDir(o);
    mkdirSync(target, { recursive: true });
    const out = {};
    for (const name of names(o)) {
        const dst = join(target, name);
        let outcome = "installed";
        if (exists(dst)) {
            if (!existsSync(join(dst, MARKER)) && !o.force) { out[name] = "skipped"; continue; }
            rmSync(dst, { recursive: true, force: true });
            outcome = "updated";
        }
        cpSync(join(ROOT, name), dst, {
            recursive: true,
            filter: (p) => !/__pycache__|\.pyc$/.test(p),
        });
        writeFileSync(join(dst, MARKER),
            `Installed by swiftmap-core ${version} (npx swiftmap-core skills).\n` +
            "Reinstalling replaces this directory; delete this file to keep local edits.\n");
        out[name] = outcome;
    }
    return [target, out];
}

function uninstall(o) {
    const target = targetDir(o);
    const out = {};
    for (const name of names(o)) {
        const dst = join(target, name);
        if (!exists(dst)) out[name] = "absent";
        else if (existsSync(join(dst, MARKER))) {
            rmSync(dst, { recursive: true, force: true });
            out[name] = "removed";
        } else out[name] = "kept (not installed by swiftmap)";
    }
    return [target, out];
}

const [group, cmd, ...rest] = process.argv.slice(2);
if (group !== "skills") {
    console.log(group === "-h" || group === "--help" || !group ? USAGE : `unknown command '${group}'\n\n${USAGE}`);
    process.exit(group && group !== "-h" && group !== "--help" ? 2 : 0);
}
if (!cmd || cmd === "list") {
    console.log("skills shipped with swiftmap-core:");
    for (const n of available) console.log(`  ${n}`);
    console.log("\nagents (--agent):");
    for (const [k, s] of Object.entries(agents)) {
        console.log(`  ${k.padEnd(8)} ${s.label}: ~/${s.user} (user), ./${s.project} (--project)`);
    }
    process.exit(0);
}
if (cmd === "path") { console.log(ROOT); process.exit(0); }
if (cmd === "-h" || cmd === "--help") { console.log(USAGE); process.exit(0); }
if (cmd !== "install" && cmd !== "uninstall") fail(`unknown command '${cmd}'\n\n${USAGE}`);

const opts = parse(rest);
const [target, result] = cmd === "install" ? install(opts) : uninstall(opts);
console.log(`${target}:`);
for (const [n, r] of Object.entries(result)) console.log(`  ${n}: ${r}`);
if (Object.values(result).includes("skipped")) {
    console.error("skipped skills already exist and were not installed by swiftmap; " +
                  "rerun with --force to replace them");
}
