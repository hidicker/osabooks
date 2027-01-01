// What each Supabase function is made of, and when each was last deployed:
// the two questions tools/release-check.mjs asks about them.
//
// Three functions run the app's own code, bundled into their folders as they
// are deployed (build-nightly-function.mjs, build-mcp-function.mjs). Their
// folders alone said nothing had changed when all the code they run had.

/** The bundled functions: the app file each starts from, and the script that bundles it. */
export const BUNDLED = {
  nightly: { entry: "apps/web/src/nightly-run.ts", tool: "tools/build-nightly-function.mjs" },
  reminders: { entry: "apps/web/src/reminders-run.ts", tool: "tools/build-nightly-function.mjs" },
  mcp: { entry: "packages/mcp/src/hosted.ts", tool: "tools/build-mcp-function.mjs" },
};

// Where the code is, for `git grep`. Whole folders: a pattern with a star in it has to match a whole path, so it finds no file.
export const CODE = ["apps/web/src", "packages", "supabase/functions"];

/**
 * Which files each file imports, from `git grep -n` of a commit's import
 * lines ("<commit>:<path>:<line>:<text>"). Types alone are left out, as they
 * are of a bundle; one written over several lines counts, which can only ask
 * for a deploy that was not needed, never miss one that was.
 */
export function importsIn(grepped) {
  const out = new Map();
  for (const line of grepped.split("\n")) {
    const [, path, text] = /^[^:]+:([^:]+):\d+:(.*)$/.exec(line.trimEnd()) ?? [];
    if (path === undefined || /^\s*(import|export) type\b/.test(text)) continue;
    for (const [, said] of text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*"([^"]+)"/g)) {
      const to = target(path, said);
      if (to !== null) out.set(path, [...(out.get(path) ?? []), to]);
    }
  }
  return out;
}

/** The repository file an import means, or null for a package of somebody else's. */
function target(from, said) {
  const ours = /^@nzosa\/([\w-]+)$/.exec(said);
  if (ours !== null) return `packages/${ours[1]}/src/index.ts`;
  if (!said.startsWith(".")) return null;
  const parts = from.split("/").slice(0, -1);
  for (const part of said.split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  // The source is .ts where the import says .js.
  return parts.join("/").replace(/\.js$/, ".ts");
}

/** Every path whose change makes a deployed function out of date: its folder, and all the code it runs. */
export function pathsOf(name, imports) {
  const folder = `supabase/functions/${name}/`;
  const bundled = BUNDLED[name];
  const reached = new Set();
  const queue = [...imports.keys()].filter((path) => path.startsWith(folder));
  if (bundled !== undefined) queue.push(bundled.entry);
  while (queue.length > 0) {
    const path = queue.pop();
    if (reached.has(path)) continue;
    reached.add(path);
    queue.push(...(imports.get(path) ?? []));
  }
  return [folder, ...(bundled !== undefined ? [bundled.tool] : []), ...[...reached].filter((path) => !path.startsWith(folder))];
}

/** The functions the deploy workflow puts up when asked for "all". */
export function deployable(workflow) {
  return /\ball\) names="([^"]+)"/.exec(workflow)?.[1].split(" ") ?? [];
}

/**
 * The run that last deployed each function. `runs` are the successful ones,
 * newest first; `logOf` is asked only about a run whose title does not name
 * its function (those before the workflow's run-name), and only until every
 * function is accounted for.
 */
export function lastDeploys(names, runs, logOf) {
  const found = new Map();
  for (const run of runs) {
    if (found.size === names.length) break;
    const titled = /^Deploy function: (\S+)$/.exec(run.displayTitle)?.[1];
    const deployed =
      titled === "all" ? names : titled !== undefined ? [titled] : [...logOf(run).matchAll(/Z Deploying ([\w-]+)\s*$/gm)].map((m) => m[1]);
    for (const name of deployed) if (names.includes(name) && !found.has(name)) found.set(name, run);
  }
  return found;
}
