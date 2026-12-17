// Reads public GitHub data for the profile cards and saves it to profile/data/github.json.
// Needs GITHUB_TOKEN. Without one it prints a message and exits cleanly, and the
// cards fall back to clearly labelled sample data.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('fetch: no GITHUB_TOKEN set, skipping. Cards will use sample data.');
  process.exit(0);
}

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      authorization: `bearer ${token}`,
      'content-type': 'application/json',
      'user-agent': `${config.username}-profile-cards`,
    },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.errors) {
    throw new Error(`GitHub API ${res.status}: ${JSON.stringify(body.errors ?? body).slice(0, 500)}`);
  }
  return body.data;
}

const USER = `
query ($login: String!) {
  user(login: $login) {
    login
    name
    followers { totalCount }
    pullRequests { totalCount }
    issues { totalCount }
    repositories(ownerAffiliations: OWNER, privacy: PUBLIC) { totalCount }
    contributionsCollection {
      totalCommitContributions
      restrictedContributionsCount
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount } }
      }
    }
  }
}`;

const REPOS = `
query ($login: String!, $after: String) {
  user(login: $login) {
    repositories(ownerAffiliations: OWNER, privacy: PUBLIC, first: 100, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        name
        isFork
        stargazerCount
        primaryLanguage { name color }
        languages(first: 20, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
      }
    }
  }
}`;

try {
  const { user } = await gql(USER, { login: config.username });
  if (!user) throw new Error(`No GitHub user called ${config.username}`);

  const repos = [];
  let after = null;
  do {
    const data = await gql(REPOS, { login: config.username, after });
    const page = data.user.repositories;
    repos.push(...page.nodes);
    after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  } while (after);

  const languages = {};
  for (const repo of repos) {
    if (repo.isFork) continue;
    for (const edge of repo.languages.edges) {
      const l = (languages[edge.node.name] ??= { size: 0, color: edge.node.color });
      l.size += edge.size;
    }
  }

  const cc = user.contributionsCollection;
  const out = {
    fetchedFor: user.login,
    stats: {
      commits: cc.totalCommitContributions + cc.restrictedContributionsCount,
      prs: user.pullRequests.totalCount,
      issues: user.issues.totalCount,
      stars: repos.reduce((sum, r) => sum + r.stargazerCount, 0),
      repos: user.repositories.totalCount,
      followers: user.followers.totalCount,
    },
    calendar: cc.contributionCalendar.weeks.flatMap((w) =>
      w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount })),
    ),
    totalContributions: cc.contributionCalendar.totalContributions,
    languages,
    repos: Object.fromEntries(
      repos.map((r) => [
        r.name.toLowerCase(),
        { stars: r.stargazerCount, language: r.primaryLanguage?.name ?? null, color: r.primaryLanguage?.color ?? null },
      ]),
    ),
  };

  await mkdir(join(here, 'data'), { recursive: true });
  await writeFile(join(here, 'data', 'github.json'), JSON.stringify(out, null, 2));
  console.log(
    `fetch: saved data for ${user.login}: ${out.totalContributions} contributions, ${repos.length} repos, ${Object.keys(languages).length} languages`,
  );
} catch (err) {
  console.error(`fetch: failed. ${err.message}`);
  process.exit(1);
}
