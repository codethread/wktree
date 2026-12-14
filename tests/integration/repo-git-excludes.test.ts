import { EXIT_CODES, dispatch } from "../../src/index";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createWorktree, deps, initRepo, restoreTestEnv, setTestEnv } from "./support.ts";
// Integration fixtures exercise real filesystem and process boundaries.
// oxlint-disable-next-line import/no-nodejs-modules
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
// Integration fixtures exercise real filesystem and process boundaries.
// oxlint-disable-next-line import/no-nodejs-modules
import { join } from "node:path";
// Integration fixtures exercise real filesystem and process boundaries.
// oxlint-disable-next-line import/no-nodejs-modules
import { tmpdir } from "node:os";

const USER_LINES = "# my own excludes\n*.log\n";
const COPY_FENCE = "# wktree-start\n.env\n# wktree-end\n";
const LOCATION_FENCE = "# wktree-location-start\n/.worktrees/\n/.wktree/\n# wktree-location-end\n";
const WIP_FENCE = "# wktree-excludes-start\n.wip/\n# wktree-excludes-end\n";
// oxlint-disable-next-line unicorn/no-null -- Assert the explicit-null JSON protocol contract.
const NO_SOURCE = null;

let tmp = "";

beforeEach(async () => {
	const created = await mkdtemp(join(tmpdir(), "wktree-excludes-test-"));
	tmp = await realpath(created);
	setTestEnv("HOME", tmp);
	setTestEnv("XDG_STATE_HOME", join(tmp, "state"));
	setTestEnv("GIT_CONFIG_NOSYSTEM", "1");
	setTestEnv("GIT_CONFIG_GLOBAL", join(tmp, "gitconfig"));
	setTestEnv("XDG_CONFIG_HOME", join(tmp, "config"));
});

afterEach(async () => {
	restoreTestEnv();
	await rm(tmp, { force: true, recursive: true });
});

async function initExcludeRepo(): Promise<string> {
	const root = join(tmp, "repo");
	await initRepo(root);
	return root;
}

async function writeGlobalConfig(content: string): Promise<void> {
	await mkdir(join(tmp, "config"), { recursive: true });
	await writeFile(join(tmp, "config", "wktree.toml"), content);
}

function excludePath(root: string): string {
	return join(root, ".git", "info", "exclude");
}

async function writeExclude(root: string, content: string): Promise<void> {
	await mkdir(join(root, ".git", "info"), { recursive: true });
	await writeFile(excludePath(root), content);
}

async function explain(root: string) {
	const result = await dispatch("config", ["explain", "--cwd", root, "--json"], deps);
	expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
	return JSON.parse(result.stdout ?? "{}");
}

async function resolvePath(cwd: string): Promise<void> {
	const result = await dispatch("path", ["--cwd", cwd, "--branch", "feature/x"], deps);
	expect(result.exitCode).toBe(EXIT_CODES.SUCCESS);
}

const TOP_LEVEL = `repo_git_excludes = [".wip/"]\n`;

function ruleToml(): string {
	return `[[rule]]\nroot_glob = "${tmp}/**"\nrepo_git_excludes = [".wip/", ".rule/"]\n`;
}

function projectToml(root: string): string {
	return `[[project]]\nroot = "${root}"\nrepo_git_excludes = [".project/"]\n`;
}

test("config explain reports no excludes when no layer sets them", async () => {
	const root = await initExcludeRepo();

	const payload = await explain(root);

	expect(payload.repo_git_excludes).toEqual({ source: NO_SOURCE, value: [] });
});

test("config explain resolves top-level repo_git_excludes", async () => {
	const root = await initExcludeRepo();
	await writeGlobalConfig(TOP_LEVEL);

	const payload = await explain(root);

	expect(payload.repo_git_excludes).toEqual({ source: "top_level", value: [".wip/"] });
});

test("a matching rule replaces top-level repo_git_excludes", async () => {
	const root = await initExcludeRepo();
	await writeGlobalConfig(TOP_LEVEL + ruleToml());

	const payload = await explain(root);

	expect(payload.repo_git_excludes).toEqual({
		source: `rule:${tmp}/**`,
		value: [".wip/", ".rule/"],
	});
});

test("a project replaces rule repo_git_excludes", async () => {
	const root = await initExcludeRepo();
	await writeGlobalConfig(TOP_LEVEL + ruleToml() + projectToml(root));

	const payload = await explain(root);

	expect(payload.repo_git_excludes).toEqual({
		source: `project:${root}`,
		value: [".project/"],
	});
});

test("repository-local config replaces project repo_git_excludes in JSON and text", async () => {
	const root = await initExcludeRepo();
	await writeGlobalConfig(TOP_LEVEL + ruleToml() + projectToml(root));
	await writeFile(join(root, ".wktree.toml"), "repo_git_excludes = []\n");

	const payload = await explain(root);
	const text = await dispatch("config", ["explain", "--cwd", root], deps);

	expect(payload.repo_git_excludes).toEqual({ source: `local:${root}/.wktree.toml`, value: [] });
	expect(payload.local_config.settings.repo_git_excludes).toEqual([]);
	expect(text.stdout).toContain(
		`repo_git_excludes: []\nrepo_git_excludes.source: local:${root}/.wktree.toml\n`,
	);
});

test("a fresh repository gets the fence when a command resolves its config", async () => {
	const root = await initExcludeRepo();
	await writeGlobalConfig(`repo_git_excludes = [".wip/", ".scratch/", ".wip/"]\n`);

	await resolvePath(root);

	expect(await readFile(excludePath(root), "utf8")).toBe(
		"# wktree-excludes-start\n.scratch/\n.wip/\n# wktree-excludes-end\n",
	);
});

test("an identical hand-written fence is adopted without a rewrite or duplicate block", async () => {
	const root = await initExcludeRepo();
	const handWritten = `${USER_LINES}${WIP_FENCE}trailing-user-line\n`;
	await writeExclude(root, handWritten);
	await writeGlobalConfig(`repo_git_excludes = [".wip/"]\n`);
	const before = await stat(excludePath(root));

	await resolvePath(root);
	await explain(root);

	expect(await readFile(excludePath(root), "utf8")).toBe(handWritten);
	const after = await stat(excludePath(root));
	expect({ ino: after.ino, mtimeMs: after.mtimeMs }).toEqual({
		ino: before.ino,
		mtimeMs: before.mtimeMs,
	});
});

test("changing the config rewrites the fence in place and preserves other fences", async () => {
	const root = await initExcludeRepo();
	await writeExclude(root, `${USER_LINES}${COPY_FENCE}${WIP_FENCE}${LOCATION_FENCE}tail\n`);
	await writeGlobalConfig(`repo_git_excludes = [".wip/", "tmp/"]\n`);

	await resolvePath(root);

	expect(await readFile(excludePath(root), "utf8")).toBe(
		`${USER_LINES}${COPY_FENCE}` +
			"# wktree-excludes-start\n.wip/\ntmp/\n# wktree-excludes-end\n" +
			`${LOCATION_FENCE}tail\n`,
	);
});

test("an empty effective list removes the fence and keeps everything else", async () => {
	const root = await initExcludeRepo();
	await writeExclude(root, `${USER_LINES}${COPY_FENCE}${WIP_FENCE}${LOCATION_FENCE}`);
	await writeGlobalConfig(
		`repo_git_excludes = [".wip/"]\n[[project]]\nroot = "${root}"\nrepo_git_excludes = []\n`,
	);

	await resolvePath(root);

	expect(await readFile(excludePath(root), "utf8")).toBe(
		`${USER_LINES}${COPY_FENCE}${LOCATION_FENCE}`,
	);
});

test("an empty list leaves a missing exclude file absent", async () => {
	const root = await initExcludeRepo();
	await rm(excludePath(root));

	await resolvePath(root);

	expect(await Bun.file(excludePath(root)).exists()).toBe(false);
});

test("linked worktrees sync the shared repository exclude", async () => {
	const root = await initExcludeRepo();
	const linked = join(tmp, "linked");
	await createWorktree({ branch: "feature/linked", path: linked, root });
	await writeGlobalConfig(`repo_git_excludes = [".wip/"]\n`);

	await resolvePath(linked);

	expect(await readFile(excludePath(root), "utf8")).toBe(WIP_FENCE);
});

test.each([
	["a pattern spanning lines", `repo_git_excludes = ["a\\nb"]\n`],
	["a pattern that forges a fence marker", `repo_git_excludes = ["# wktree-excludes-end"]\n`],
])("config rejects %s", async (_name, toml) => {
	const root = await initExcludeRepo();
	await writeGlobalConfig(toml);

	const result = await dispatch("config", ["explain", "--cwd", root, "--json"], deps);

	expect(result.exitCode).toBe(EXIT_CODES.USAGE);
	expect(JSON.parse(result.stdout ?? "{}")).toMatchObject({ ok: false, reason: "config" });
});
