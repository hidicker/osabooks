// The old addresses on nbparagliding.nz still take people to OsaBooks where it
// is now. Asked by tools/release-check.mjs, from the owner's computer.
//
// Not by the check after a deploy, which runs on GitHub: every one of its
// failures from 20 December 2026 to 2 January 2027 was these four, the old
// host answering GitHub's computers with a page of its own (200) while they
// worked from anywhere else. A deploy does not change them either.
const OLD = "https://nbparagliding.nz";
const DEMO = "https://demo.osabooks.app";

/** What is wrong with each old address, as "address -- what it did"; empty when all four work. */
export async function oldAddressProblems(old = OLD) {
  const checks = [
    // The old app address holds the moved copy (moved.ts), not a forward: it
    // offers books kept in a browser there as a backup first.
    ["/osabooks/", "/osabooks/app.js", async (response) => {
      if (response.status !== 200) return `answered ${response.status}`;
      return (await response.text()).includes("OsaBooks has moved to") ? null : "not the moved copy";
    }],
    ["/nzosa/", "/nzosa/", sendsTo(`${old}/osabooks/`)],
    ["/osabooks_demo/", "/osabooks_demo/", sendsTo(`${DEMO}/`)],
    // Two steps: the oldest name forwards to the old demo, which forwards on.
    ["/nzosa_demo/", "/nzosa_demo/", sendsTo(`${old}/osabooks_demo/`)],
  ];
  const problems = await Promise.all(checks.map(async ([name, path, judge]) => {
    let problem;
    try {
      problem = await judge(await get(`${old}${path}`));
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    return problem === null ? null : `${old}${name} ${problem}`;
  }));
  return problems.filter((problem) => problem !== null);
}

export const OLD_ADDRESSES = 4;

function sendsTo(to) {
  return (response) => {
    if (response.status < 300 || response.status > 308) return `answered ${response.status}, not sending on to ${to}`;
    const where = response.headers.get("location") ?? "";
    return where.startsWith(to) ? null : `goes to ${where}, not ${to}`;
  };
}

/** Asked fresh, with a few tries: the host can be slow for a moment. */
async function get(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fetch(`${url}?check=${Date.now()}`, {
        redirect: "manual",
        headers: { "Cache-Control": "no-cache", "User-Agent": "OsaBooks release check" },
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (attempt === 3) throw error;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
