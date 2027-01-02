// The release check called nightly, reminders and mcp up to date while the
// app's own code they carry had changed, and counted one function's deploy
// for all of them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { createServer } from "node:http";
import { oldAddressProblems } from "../../../tools/old-addresses.mjs";
import { BUNDLED, CODE, deployable, importsIn, lastDeploys, pathsOf } from "../../../tools/function-sources.mjs";

const root = new URL("../../../", import.meta.url);
const grepped = [
  'abc:apps/web/src/nightly-run.ts:1:import { a } from "./ai.js";',
  'abc:apps/web/src/nightly-run.ts:2:import type { B } from "./only-types.js";',
  'abc:apps/web/src/nightly-run.ts:9:} from "@nzosa/core";',
  'abc:apps/web/src/ai.ts:1:const later = await import("./daily/bank.js");',
  'abc:apps/web/src/daily/bank.ts:1:import { s } from "../state.js";',
  'abc:apps/web/src/other.ts:1:import { s } from "./state.js";',
  'abc:packages/core/src/index.ts:4:export * from "./money.js";',
  'abc:supabase/functions/akahu/index.ts:1:import { cors } from "../_shared/cors.ts";',
  'abc:supabase/functions/akahu/index.ts:2:import { x } from "npm:somebody-else";',
].join("\n");

test("a bundled function is made of every file its code reaches, and no others", () => {
  const paths = pathsOf("nightly", importsIn(grepped));
  for (const path of ["supabase/functions/nightly/", "tools/build-nightly-function.mjs", "apps/web/src/nightly-run.ts", "apps/web/src/ai.ts", "apps/web/src/daily/bank.ts", "apps/web/src/state.ts", "packages/core/src/index.ts", "packages/core/src/money.ts"])
    assert.ok(paths.includes(path), path);
  assert.equal(paths.some((p) => /only-types|other\.ts/.test(p)), false);
});

test("any other function is its folder and the shared code it uses", () => {
  assert.deepEqual(pathsOf("akahu", importsIn(grepped)), ["supabase/functions/akahu/", "supabase/functions/_shared/cors.ts"]);
});

test("each function is dated by its own deploy, or by one of all of them", () => {
  const runs = [
    { id: 4, displayTitle: "Deploy function: mcp" },
    { id: 3, displayTitle: "Deploy Supabase functions" },
    { id: 2, displayTitle: "Deploy function: all" },
    { id: 1, displayTitle: "Deploy Supabase functions" },
  ];
  const read = [];
  const found = lastDeploys(["mcp", "nightly", "akahu"], runs, (r) => {
    read.push(r.id);
    return "deploy\tDeploy\t2026-12-17T01:44:30.1Z Deploying nightly\r\n";
  });
  assert.deepEqual([found.get("mcp").id, found.get("nightly").id, found.get("akahu").id], [4, 3, 2]);
  assert.deepEqual(read, [3], "a log is read only where the title does not say, and no further than needed");
  assert.equal(lastDeploys(["wise"], [runs[0]], () => "").has("wise"), false, "never found is not up to date");
});

test("what it knows of this repository is still so", () => {
  const workflow = readFileSync(new URL(".github/workflows/deploy-functions.yml", root), "utf8");
  const names = deployable(workflow);
  assert.ok(names.length >= 12);
  assert.match(workflow, /run-name: "Deploy function: \$\{\{ inputs\.function \}\}"/);
  for (const [name, { entry, tool }] of Object.entries(BUNDLED)) {
    assert.ok(names.includes(name), name);
    assert.ok(existsSync(new URL(entry, root)), entry);
    assert.ok(readFileSync(new URL(tool, root), "utf8").includes(`"${name}"`), `${tool} bundles ${name}`);
  }
  // A new bundled function has to be listed in BUNDLED: each tool's outputs are all there.
  const outputs = readdirSync(new URL("tools/", root)).filter((f) => /^build-.*-function\.mjs$/.test(f))
    .flatMap((f) => [...readFileSync(new URL(`tools/${f}`, root), "utf8").matchAll(/"supabase", "functions", "([\w-]+)"/g)].map((m) => m[1]));
  assert.deepEqual([...new Set(outputs)].sort(), Object.keys(BUNDLED).sort());
});

test("in this repository, each bundled function is followed into the core and its modules", () => {
  const lines = execFileSync("git", ["grep", "--untracked", "-nE", '(from|import) *\\(? *"(\\.|@nzosa/)', "--", ...CODE], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 });
  const imports = importsIn(lines.split("\n").map((l) => `here:${l}`).join("\n"));
  for (const name of Object.keys(BUNDLED)) {
    const paths = pathsOf(name, imports);
    for (const path of ["packages/core/src/index.ts", "packages/core/src/posting.ts", "packages/core/src/money.ts"]) assert.ok(paths.includes(path), `${name}: ${path}`);
    for (const path of paths.filter((p) => p.endsWith(".ts"))) assert.ok(existsSync(new URL(path, root)), path);
  }
});

test("the old addresses: nothing said while all four work, and each one named when it does not", async () => {
  let broken = false;
  let base = "";
  const server = createServer((request, response) => {
    const path = new URL(request.url, base).pathname;
    const to = { "/nzosa/": `${base}/osabooks/`, "/osabooks_demo/": "https://demo.osabooks.app/", "/nzosa_demo/": broken ? "https://example.test/" : `${base}/osabooks_demo/` }[path];
    if (to !== undefined && !(broken && path !== "/nzosa_demo/")) response.writeHead(301, { Location: to }).end();
    else response.writeHead(200).end(broken ? "<html>Checking your browser</html>" : "OsaBooks has moved to osabooks.app");
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.deepEqual(await oldAddressProblems(base), []);
    broken = true;
    const said = await oldAddressProblems(base);
    assert.equal(said.length, 4);
    assert.match(said[0], /\/osabooks\/ not the moved copy/);
    assert.match(said[1], /\/nzosa\/ answered 200/);
    assert.match(said[2], /\/osabooks_demo\/ answered 200/);
    assert.match(said[3], /\/nzosa_demo\/ goes to https:\/\/example\.test\//);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
