// Every 15 min (cron) asks Twitch if the channel is live and writes twitch.json to the repo's "status" branch.
// The app reads that file from GitHub only, so app users never hit this Worker (the free plan's 100k/day is account-wide).
// Dashboard secrets: TWITCH_CLIENT_ID, TWITCH_CLIENT_SECRET, GITHUB_TOKEN (fine-grained, Contents read/write on one repo).

const DEFAULT_CHANNEL = 'zahduk';
const DEFAULT_REPO = 'zahduk/guia-do-exilado';
const STATUS_BRANCH = 'status';
const STATUS_FILE = 'twitch.json';

let token = { value: '', expires: 0 };

async function getToken(env) {
  if (token.value && Date.now() < token.expires) return token.value;
  const res = await fetch('https://id.twitch.tv/oauth2/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.TWITCH_CLIENT_ID,
      client_secret: env.TWITCH_CLIENT_SECRET,
      grant_type: 'client_credentials',
    }),
  });
  if (!res.ok) throw new Error('token HTTP ' + res.status);
  const data = await res.json();
  if (!data.access_token) throw new Error('token sem access_token');
  token = { value: data.access_token, expires: Date.now() + Math.max(60, (data.expires_in || 3600) - 300) * 1000 };
  return token.value;
}

async function queryStatus(env) {
  const channel = (env.TWITCH_CHANNEL || DEFAULT_CHANNEL).toLowerCase().replace(/[^a-z0-9_]/g, '');
  const url = 'https://api.twitch.tv/helix/streams?user_login=' + encodeURIComponent(channel) + '&first=1';
  let res = await fetch(url, { headers: { 'Client-Id': env.TWITCH_CLIENT_ID, Authorization: 'Bearer ' + (await getToken(env)) } });
  if (res.status === 401) {
    token = { value: '', expires: 0 };
    res = await fetch(url, { headers: { 'Client-Id': env.TWITCH_CLIENT_ID, Authorization: 'Bearer ' + (await getToken(env)) } });
  }
  if (!res.ok) throw new Error('streams HTTP ' + res.status);
  const data = await res.json();
  const s = (data.data || []).find((x) => x && x.type === 'live');
  return {
    live: !!s,
    title: s ? String(s.title || '').slice(0, 140) : '',
    game: s ? String(s.game_name || '').slice(0, 80) : '',
    viewers: s ? Number(s.viewer_count) || 0 : 0,
    updated: new Date().toISOString(),
  };
}

async function github(env, method, path, body) {
  const repo = env.GITHUB_REPO || DEFAULT_REPO;
  const res = await fetch(`https://api.github.com/repos/${repo}${path}`, {
    method,
    headers: {
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'guia-twitch-status',
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`github ${method} ${path} HTTP ${res.status}`);
  return res.json();
}

// One parentless commit, force-pushed: the branch never grows a history.
async function publish(env, status) {
  const tree = await github(env, 'POST', '/git/trees', {
    tree: [{ path: STATUS_FILE, mode: '100644', type: 'blob', content: JSON.stringify(status) + '\n' }],
  });
  const commit = await github(env, 'POST', '/git/commits', { message: 'Twitch status', tree: tree.sha, parents: [] });
  await github(env, 'PATCH', `/git/refs/heads/${STATUS_BRANCH}`, { sha: commit.sha, force: true });
}

export default {
  // The public URL is switched off; answer nothing so re-enabling it can't become a per-user poll again.
  async fetch() {
    return new Response('Not found', { status: 404 });
  },

  async scheduled(event, env) {
    if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET || !env.GITHUB_TOKEN) throw new Error('segredos nao configurados');
    await publish(env, await queryStatus(env));
  },
};

export { queryStatus };
