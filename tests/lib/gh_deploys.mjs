// GitHub's GraphQL answer to ship-times.mjs's deployment listing (`gh api graphql` with its `env` and
// `after` variables), over deployments written as the REST API gives them: [{id, sha, environment,
// created_at, creator?, statuses: [oldest first]}]. Shaped as the answers recorded from a real repo
// (fixtures/github-deployments): a bot's login without REST's `[bot]`, states in upper case, one link a
// status, statuses newest first and no more than `statusPage` of them, and `per` deployments a page.
export function graphqlDeploys(args, deployments, { per = 100, statusPage = 10 } = {}) {
  const v = Object.fromEntries(args.filter((a) => /^(env|after)=/.test(a)).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
  const list = deployments.filter((d) => d.environment === v.env).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const from = Number(v.after ?? 0);
  const login = (d) => String(d.creator?.login ?? 'octocat');
  return JSON.stringify({ data: { repository: { deployments: {
    pageInfo: { hasNextPage: from + per < list.length, endCursor: list.length > from ? String(from + per) : null },
    nodes: list.slice(from, from + per).map((d) => ({
      databaseId: d.id, createdAt: d.created_at, environment: d.environment, commitOid: d.sha,
      creator: login(d).endsWith('[bot]') ? { __typename: 'Bot', login: login(d).slice(0, -5) } : { __typename: 'User', login: login(d) },
      statuses: { totalCount: d.statuses.length, nodes: [...d.statuses].reverse().slice(0, statusPage)
        .map((s) => ({ state: s.state.toUpperCase(), createdAt: s.created_at, logUrl: s.log_url || s.target_url || null })) },
    })),
  } } } });
}
