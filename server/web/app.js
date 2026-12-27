// The dashboard: it holds no data and no rules of its own, and calls the same /v1 API as
// the wisdom server commands. Every value from the server goes through esc() before it is shown.
const $ = (q, from = document) => from.querySelector(q);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const enc = encodeURIComponent;
const plural = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;
const HARNESS = { 'claude-code': 'Claude Code', codex: 'Codex', pi: 'Pi' };

const state = { me: null, mine: [], shared: [], commits: [], cited: [], groups: [], tab: 'mine', group: '', tag: '', find: '', picked: null, team: [], repos: [], removed: [], handoffs: [], connected: [], project: localStorage.getItem('project') ?? '', branch: '', pulls: 'open', search: '', page: 1, on: '', per: Number(localStorage.getItem('per')) || 25, sel: null, panel: '', view: '', counts: {}, decisions: { tab: '', folder: null } };
const projects = () => state.connected.filter(r => r.reads);
const repoName = id => state.connected.find(r => r.repo === id)?.name ?? id;

class SignedOut extends Error {}
// What the page on screen was made from, to see whether it changed (see Live updates). Not the turns of
// a session, which are long, and whose every reading is written down; nor a search, for the same reason.
let onScreen = new Map();
const UNWATCHED = /^\/v1\/(search|links)\?|\/turns(\/|$)|^\/v1\/repos\/[^/]+\/sessions\/|\/ready$|\/available$|^\/v1\/sign-in/;
async function api(method, path, json) {
  let res;
  try {
    res = await fetch(path, { method, headers: { 'x-wisdom-dashboard': '1', ...(json ? { 'content-type': 'application/json' } : {}) }, body: json && JSON.stringify(json) });
  } catch { throw new Error('The server cannot be reached.'); }
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) throw new SignedOut(body.error);
  if (!res.ok) throw new Error(body.error ?? `The server answered ${res.status}.`);
  if (method === 'GET' && !UNWATCHED.test(path) && !$('#dialog').open) onScreen.set(path, JSON.stringify(body));
  return body;
}

// ---------- Text ----------
const when = iso => {
  const ms = Date.now() - Date.parse(iso);
  if (!(ms >= 0)) return iso ? new Date(iso).toLocaleDateString() : '';
  if (ms < 60e3) return 'just now';
  if (ms < 3600e3) return `${Math.floor(ms / 60e3)} min ago`;
  if (ms < 86400e3) return `${plural(Math.floor(ms / 3600e3), 'hour')} ago`;
  if (ms < 7 * 86400e3) return `${plural(Math.floor(ms / 86400e3), 'day')} ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};
const inline = t => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
const cellsOf = line => line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => inline(c.trim().replaceAll('\\|', '|')));
const isRule = line => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line ?? '') && line.includes('|');
/** The little Markdown that requests, replies and intents use: headings, lists, tables, code, bold. */
function rich(text) {
  return String(text ?? '').split(/^```.*$/m).map((part, i) => {
    if (i % 2) return `<pre><code>${esc(part.replace(/^\n|\n$/g, ''))}</code></pre>`;
    return part.split(/\n{2,}/).filter(p => p.trim()).map(block => {
      const out = [];
      let list, para = [];
      const flush = () => { if (para.length) out.push(`<p>${para.join('<br>')}</p>`); para = []; if (list) out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`); list = undefined; };
      const lines = block.split('\n');
      for (let n = 0; n < lines.length; n++) {
        const line = lines[n];
        if (line.includes('|') && isRule(lines[n + 1])) {
          flush();
          const rows = [];
          for (n += 2; n < lines.length && lines[n].includes('|'); n++) rows.push(cellsOf(lines[n]));
          n--;
          out.push(`<div class="wide-table"><table><thead><tr>${cellsOf(line).map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
          continue;
        }
        const head = /^#{1,6}\s+(.*)/.exec(line), item = /^\s*(?:([-*])|\d+\.)\s+(.*)/.exec(line);
        if (head) { flush(); out.push(`<h3>${inline(head[1])}</h3>`); }
        else if (item) { const tag = item[1] ? 'ul' : 'ol'; if (para.length || (list && list.tag !== tag)) flush(); (list ??= { tag, items: [] }).items.push(`<li>${inline(item[2])}</li>`); }
        else { if (list) flush(); if (line.trim()) para.push(inline(line)); }
      }
      flush();
      return out.join('');
    }).join('');
  }).join('');
}
const diff = text => esc(text).split('\n').map(l => /^\+/.test(l) ? `<span class="add">${l}</span>` : /^-/.test(l) ? `<span class="del">${l}</span>` : l).join('\n');
const face = name => `<span class="face" aria-hidden="true">${esc(name.slice(0, 2).toUpperCase())}</span>`;

let hiding;
function toast(text) { const t = $('#toast'); t.textContent = text; t.hidden = false; clearTimeout(hiding); hiding = setTimeout(() => { t.hidden = true; }, 4000); }

// ---------- Theme ----------
// Until one is picked, it follows the computer.
const THEMES = ['light', 'dark', 'night'];
const dark = matchMedia('(prefers-color-scheme: dark)');
const theme = () => THEMES.find(t => t === localStorage.getItem('theme')) ?? (dark.matches ? 'dark' : 'light');
const paint = () => { document.documentElement.dataset.theme = theme(); };
dark.addEventListener('change', paint);
paint();

// ---------- Pages ----------
/** What GitHub's way back says when it did not end signed in (host-sign-in.ts). */
const REFUSED = {
  'not-on-team': login => `${login ? `The GitHub account ${login}` : 'That GitHub account'} is not on this team. Ask an Admin to add it.`,
  taken: login => `${login ? `The GitHub account ${login}` : 'That GitHub account'} already belongs to someone on this team.`,
  cancelled: () => 'Signing in with GitHub was cancelled.',
  unreachable: () => 'GitHub cannot be reached now. Try again soon.',
  again: () => 'That sign-in did not finish. Try again.',
};
const cameBack = new URLSearchParams(location.search);
let refusal = cameBack.has('refused') ? (Object.hasOwn(REFUSED, cameBack.get('refused')) ? REFUSED[cameBack.get('refused')] : REFUSED.again)(cameBack.get('login')) : '';
// GitHub's way back drops the page someone was opening, so it is kept here meanwhile.
if (!refusal && !location.hash && sessionStorage.getItem('after')) history.replaceState(null, '', `/${sessionStorage.getItem('after')}`);
else if (cameBack.size) history.replaceState(null, '', `/${location.hash}`);
if (!refusal) sessionStorage.removeItem('after');

async function signInPage(message = '') {
  document.title = 'Sign in · Wisdom Server';
  const { host } = await api('GET', '/v1/sign-in').catch(() => ({}));
  const said = message || refusal;
  refusal = '';
  const token = `<form id="sign-in"><label class="up">Your token<input class="field" id="token" type="password" autocomplete="off" required></label>
    <div class="row"><button class="btn ${host ? '' : 'main-btn'}">Sign in</button></div><p class="error" role="alert"></p></form>`;
  $('#app').innerHTML = `<div class="door"><div class="brand">wisdom</div><div class="card">${said ? `<p class="error said" role="alert">${esc(said)}</p>` : ''}
    ${host ? `<a class="btn main-btn big" data-host href="/v1/sign-in/host">Sign in with ${esc(host)}</a><details class="quiet"><summary>Use a token</summary>${token}</details>` : token}</div>
    ${host ? '' : '<p class="small dim">An Admin gives you the token. The same one signs in the <code>wisdom server</code> commands.</p>'}</div>`;
  if (!host) $('#token').focus();
}
$('#app').addEventListener('click', e => { if (e.target.closest('[data-host]') && location.hash) sessionStorage.setItem('after', location.hash); });
$('#app').addEventListener('submit', async e => {
  if (e.target.id !== 'sign-in') return;
  e.preventDefault();
  try { state.me = await api('POST', '/v1/sign-in', { token: $('#token').value.trim() }); await show(); }
  catch (error) { $('.error', e.target).textContent = error instanceof SignedOut ? 'That token is not valid on this server.' : error.message; }
});

const ICONS = {
  branch: '<circle cx="4.5" cy="3.5" r="1.8"/><circle cx="4.5" cy="12.5" r="1.8"/><circle cx="11.5" cy="5.5" r="1.8"/><path d="M4.5 5.3v5.4M11.5 7.3c0 2.2-3 2.4-5.4 3.8"/>',
  pull: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="12.5" r="1.8"/><path d="M4 5.3v5.4M12 10.7V6.5a2 2 0 0 0-2-2H7.5m2-2-2 2 2 2"/>',
  merged: '<circle cx="4" cy="3.5" r="1.8"/><circle cx="4" cy="12.5" r="1.8"/><circle cx="12" cy="8.5" r="1.8"/><path d="M4 5.3v5.4M4 5.3c.6 2.2 3 3.2 6.2 3.2"/>',
  commit: '<circle cx="8" cy="8" r="2.5"/><path d="M1 8h4.5M10.5 8H15"/>',
  eye: '<path d="M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="1.7"/>',
  file: '<path d="M9 1.8H4.3a1 1 0 0 0-1 1v10.4a1 1 0 0 0 1 1h7.4a1 1 0 0 0 1-1V5.5zM9 1.8v3.7h3.7M8 7.5v4M6 9.5h4"/>',
  note: '<path d="M2.5 3h11v7.5H7l-3 2.7v-2.700H2.5z"/>',
};
const icon = (name, kind = '') => `<svg class="ic ${kind}" viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;

const help = (kick, title, ...text) => `<p class="kick">${kick}</p><h2>${title}</h2>${text.map(t => `<p class="small dim">${t}</p>`).join('')}`;
const HELP = {
  home: () => help('Home', 'Diagram, then list', 'The diagram shows each commit with the sessions behind it. Click one to read it here.', 'In the list, a pill like <code>last point t3 · d4e1a7c0</code> opens that session where it stood when the commit was made. Everything before it is the commit\'s history.'),
  projects: () => help('Projects', 'One per repository', 'These are the connected repositories you can read. Open one to see its commits, pull requests and branches.'),
  pulls: () => help('Pull requests', `As on ${esc(state.me.host)}`, 'The pill on the right is what Wisdom adds: whether recorded sessions explain the work.'),
  branches: () => help('Branches', 'Compared with the main one', 'Open a branch to see its commits and the sessions behind them.'),
  decisions: () => help('Decisions', 'What holds now', 'Each one answers a question in points, and every point leads back to the turn where it was said.', 'A proposal is not decided. It holds once an owner of its folder approves it.', '<b>For you</b> has what waits for you in every project: proposals to approve or turn down, and questions about your own.', 'To find one by its words, use the search box at the top.'),
  sessions: () => help('Sessions', 'Click a card', 'It opens here. Its full page has share and edit.', 'Yours are private until you share them. Sessions on a laptop never show here.', '<b>Select</b> takes several, or all that a group, tag or search shows, to share or stop sharing at once.', '<b>Send a copy</b> gives someone the session up to a turn, as their own. Unlike sharing, it cannot be taken back.', '<b>In your commits</b> has the ones that went with code you pushed. They are read only, and the project\'s readers can read them.', '<b>In your decisions</b> has the ones that decisions cite, private or not. A session goes with a decision up to the last turn cited: that much everyone in the project can read.'),
  handoffs: () => help('Handoffs', 'The work, not a summary', 'The new owner reads every turn, and can sort the work into sections of their own.', 'Who recorded each session never changes.'),
  search: () => help('Search', 'Click a result', 'It opens here, with your words marked. Ctrl+click opens its full page in a new tab.', 'Results are what was recorded, never written by a model. You find only what you can read.', 'Put words in quotes to find them side by side. <code>#8</code>, a commit or a session named outright comes first.'),
  team: () => help('Team', 'Two roles', '<b>Admin</b> adds and removes people. <b>Member</b> pushes, shares and reads.', 'Nobody opens a private session its owner did not share. When a person leaves, their sessions get a new owner.'),
};

/** The menu's numbers, asked for apart from the page, so that no page waits for them. */
async function countUp() {
  const of = state.project, get = path => fetch(path, { headers: { 'x-wisdom-dashboard': '1' } }).then(res => res.ok ? res.json() : undefined).catch(() => undefined);
  const work = of && state.me.host ? [get(`${PROJECT()}/pulls?state=open&per=10`), get(`${PROJECT()}/branch-names`)] : [undefined, undefined];
  const [pulls, branches, mine, shared, team, decided] = await Promise.all([...work, get('/v1/sessions'), get('/v1/sessions?scope=shared'), get('/v1/team'), of && get(`${PROJECT()}/decisions`)]);
  if (of !== state.project || !state.me) return;
  state.counts = { projects: projects().length, pulls: pulls?.counts.open, branches: branches?.names.length, sessions: mine && shared && mine.sessions.length + shared.sessions.length, team: team?.team.length, decisions: decided?.decisions.length };
  for (const n of document.querySelectorAll('[data-count]')) n.textContent = state.counts[n.dataset.count]?.toLocaleString() ?? '';
}

function shell(main, page = 'sessions', panel = HELP[page]?.() ?? '') {
  const waiting = { handoffs: state.me.handoffsWaiting, decisions: state.me.decisionsWaiting }, host = state.me.host, wide = !!$('.shell.wide');
  const link = (id, name) => `<a href="#${id}" ${id === page ? 'class="on" aria-current="page"' : ''}><span class="grow">${name}</span>${waiting[id] || id === 'handoffs' ? `<span class="n">${waiting[id] ? `${waiting[id]} for you` : ''}</span>` : `<span class="n" data-count="${id}">${state.counts[id]?.toLocaleString() ?? ''}</span>`}</a>`;
  $('#app').innerHTML = `<div class="shell ${wide ? 'wide' : ''}"><header class="top"><span class="brand">wisdom</span>${projects().length ? `<select class="field project" id="project" aria-label="Project">${projects().map(r => `<option value="${esc(r.repo)}" ${r.repo === state.project ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>` : ''}${state.me.shutOut ? '' : `<form id="seek" role="search"><input class="field" id="q" type="search" placeholder="Search all recorded work" aria-label="Search all recorded work" aria-keyshortcuts="/" autocomplete="off" value="${esc(asked().q ?? '')}"><kbd aria-hidden="true">/</kbd></form>`}<span class="grow"></span>
      <span class="small"><span class="dim">Signed in as</span> ${face(state.me.name)}${esc(state.me.name)}${state.me.admin ? ' <span class="dim">Admin</span>' : ''}</span>
      <span class="pick" role="radiogroup" aria-label="Theme">${THEMES.map(t => `<button role="radio" aria-checked="${t === theme()}" data-theme-pick="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</span><a class="link" href="https://github.com/wisdomlayer/wisdom-server" target="_blank" rel="noreferrer">Source</a><button class="link" data-sign-out>Sign out</button></header>
    <nav class="side" aria-label="Pages">${host ? `${link('home', 'Home')}${link('projects', 'Projects')}${state.project ? `<div class="of">${esc(repoName(state.project).split('/').at(-1))}</div>` : ''}${link('pulls', 'Pull requests')}${link('branches', 'Branches')}${link('decisions', 'Decisions')}` : ''}<div class="of">Session control</div>${link('sessions', 'Sessions')}${link('handoffs', 'Handoffs')}${link('team', 'Team')}</nav>
    <main class="main" id="main">${state.me.leaving ? '<div class="card note"><b>You are leaving the team</b><p>Hand off your work and delete what nobody needs. When an Admin removes you, the rest get a new owner, who can read all of it.</p><p><a class="link" href="#handoff-new">Hand off work</a></p></div>' : ''}${host && !state.me.github ? `<div class="card note"><b>Connect your ${esc(host)} account</b><p>It says which repositories you can read here. From then on you sign in with it.</p>${refusal ? `<p class="error">${esc(refusal)}</p>` : ''}<p><a class="link" data-host href="/v1/sign-in/host">Connect ${esc(host)}</a></p></div>` : ''}${main}</main>
    <div class="edge" id="edge" title="Drag to resize, double-click to reset"></div>
    <aside class="panel" aria-label="Details"><div class="tools"><button class="link" data-widen>${wide ? 'Restore' : 'Expand'}</button></div><div id="panel">${panel}</div></aside></div>`;
  Object.assign(state, { sel: null, panel });
  sizePanel();
  for (const map of document.querySelectorAll('.map')) mountMap(map);
  countUp();
}

// ---------- The panel on the right ----------
const sizePanel = () => {
  const box = $('.shell'), kept = Number(localStorage.getItem('panel'));
  if (box.classList.contains('wide')) box.style.setProperty('--panel', 'min(760px, 50vw)');
  else if (kept) box.style.setProperty('--panel', `${kept}px`);
  else box.style.removeProperty('--panel');
};
$('#app').addEventListener('pointerdown', e => {
  if (e.target.id !== 'edge') return;
  e.preventDefault();
  e.target.classList.add('held');
  const move = m => {
    localStorage.setItem('panel', Math.round(Math.min(innerWidth * .6, Math.max(280, innerWidth - m.clientX))));
    $('.shell').classList.remove('wide');
    $('[data-widen]').textContent = 'Expand';
    sizePanel();
  };
  const end = () => { $('#edge')?.classList.remove('held'); removeEventListener('pointermove', move); removeEventListener('pointerup', end); };
  addEventListener('pointermove', move);
  addEventListener('pointerup', end);
});
$('#app').addEventListener('dblclick', e => { if (e.target.id === 'edge') { localStorage.removeItem('panel'); sizePanel(); } });

const CLOSE = '<p><button class="link" data-unpick>× Close</button></p>';
/** Shows something in the panel; the same again, or nothing, brings back what was there. */
function aside(key, html) {
  state.sel = key && state.sel !== key ? key : null;
  $('#panel').innerHTML = state.sel ? CLOSE + html : state.panel;
  for (const x of document.querySelectorAll('#main [data-key]')) x.classList.toggle('sel', x.dataset.key === state.sel);
  if (state.sel && innerWidth <= 1150) $('.panel').scrollIntoView({ block: 'start' });
  return !!state.sel;
}
const turnList = (turns, point, to, repo) => `<h2>Turns <span class="small dim">${turns.length}</span></h2><div class="box">${turns.map(t => `<a class="turn-line ${t.n === point ? 'made' : ''}" href="${to(t)}"><span class="mono dim">t${t.n}</span><span class="one">${esc(t.request)}</span>${t.n === point ? '<span class="tag blue">◆ last point</span>' : ''}${endTags(t, repo, false)}</a>`).join('')}</div>`;
/**
 * The commits whose last point a turn is, as tags: each named as it is now, after a squash or
 * a rebase, with the commit it was recorded as in its title. `links`: tags that open the commit.
 */
const endTags = (t, repo, links = true) => (t.ends ?? []).map(e => {
  const now = e.became?.[0] ?? e.sha, more = (e.became?.length ?? 1) - 1;
  const title = `Last point of ${e.subject ? `“${e.subject}” ` : ''}${e.sha.slice(0, 7)}${e.became?.length ? `, now ${e.became.map(x => x.slice(0, 7)).join(', ')}` : ''}`;
  const name = `◆ ${now.slice(0, 7)}${more > 0 ? ` +${more}` : ''}`;
  return links && repo ? `<a class="tag mono" href="#p/${enc(repo)}/c/${now}" title="${esc(title)}">${esc(name)}</a>` : `<span class="tag mono" title="${esc(title)}">${esc(name)}</span>`;
}).join('');

async function loadSessions() {
  // Those that went with commits need a code host, where their commits are.
  const [mine, shared, groups, commits, cited] = await Promise.all([api('GET', '/v1/sessions'), api('GET', '/v1/sessions?scope=shared'), api('GET', '/v1/groups'), state.me.host ? api('GET', '/v1/sessions?scope=commits') : { sessions: [] }, api('GET', '/v1/sessions?scope=decisions')]);
  const newest = (a, b) => String(b.latest?.at).localeCompare(String(a.latest?.at));
  Object.assign(state, { mine: mine.sessions.sort(newest), shared: shared.sessions.sort(newest), commits: commits.sessions, cited: cited.sessions, groups: groups.groups });
  if (state.group && state.group !== 'none' && !state.groups.some(g => g.id === state.group)) state.group = '';
}

// Several of one's own at once: `state.picked` holds their ids while choosing, else null.
const choosing = () => state.tab === 'mine' && !!state.picked;
const pickedOnes = () => state.mine.filter(s => state.picked?.has(s.id));
function pickBar() {
  const n = pickedOnes().length, shared = pickedOnes().some(s => s.sharedWith.length), shown = listed(), all = shown.length > 0 && shown.every(s => state.picked.has(s.id));
  return `<b role="status">${n} selected</b><button class="link" data-pick-shown ${shown.length ? '' : 'disabled'}>${all ? 'Unselect' : 'Select'} the ${shown.length} shown</button><span class="grow"></span>
    <button class="btn" data-unshare-picked ${shared ? '' : 'disabled'}>Stop sharing</button><button class="btn" data-copy-picked ${n ? '' : 'disabled'}>Send a copy</button><button class="btn main-btn" data-share-picked ${n ? '' : 'disabled'}>Share</button><button class="btn" data-choose>Done</button>`;
}
const redrawCards = () => { $('#cards').innerHTML = cardsHTML(); if (choosing()) $('#picked').innerHTML = pickBar(); };
const card = s => {
  const group = state.groups.find(g => g.id === s.group);
  // While choosing several, a card is a checkbox; otherwise it is a link.
  const [open, close] = choosing() ? [`<label class="scard ${state.picked.has(s.id) ? 'sel' : ''}"><span class="row"><input type="checkbox" data-pick="${esc(s.id)}" ${state.picked.has(s.id) ? 'checked' : ''}><span class="small dim">Select</span></span>`, '</label>']
    : [`<a class="scard" data-key="s/${esc(s.owner)}/${esc(s.id)}" data-session="${esc(s.id)}" href="#s/${enc(s.owner)}/${enc(s.id)}">`, '</a>'];
  return `${open}<span class="row small"><span class="dim">${when(s.latest?.at)}</span><span class="grow"></span><span class="tag ${s.sharedWith.length ? 'blue' : ''}">${state.tab === 'shared' ? `from ${esc(s.owner)}` : s.copied && !s.sharedWith.length ? `Copy from ${esc(s.copied.from)}` : s.sharedWith.length ? `Shared · ${s.sharedWith.length}` : 'Private'}</span></span>
    <span class="nm">${esc(s.name)}</span>
    <span class="small dim">${esc(HARNESS[s.recorded.harness] ?? s.recorded.harness ?? '')} · ${plural(s.recorded.turns ?? 0, 'turn')}${s.recordedBy !== s.owner ? ` · recorded by ${esc(s.recordedBy)}` : ''}</span>
    ${s.tags.length || group ? `<span class="row">${group ? `<span class="small dim">In ${esc(group.name)}</span>` : ''}${s.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</span>` : ''}${close}`;
};
// Sessions that went with commits: the team's copies, so read-only, with no groups, tags or shares.
const committedKey = s => `${s.repo}/${s.recorder}/${s.id}`;
const committedLink = s => `#k/${enc(s.repo)}/${enc(s.recorder)}/${enc(s.id)}`;
const isNow = c => (c.became?.[0] ?? c.sha).slice(0, 7);
const committedCard = s => `<a class="scard" data-key="k/${esc(committedKey(s))}" data-committed="${esc(committedKey(s))}" href="${committedLink(s)}"><span class="row small"><span class="dim">${when(s.pushedAt)}</span><span class="grow"></span><span class="tag">Read only</span></span>
    <span class="nm">${esc(s.name)}</span>
    <span class="small dim">${[s.repoName, HARNESS[s.recorded.harness] ?? s.recorded.harness, plural(s.recorded.turns ?? 0, 'turn')].filter(Boolean).map(esc).join(' · ')}</span>
    ${s.commits.length ? `<span class="row">${s.commits.slice(0, 3).map(c => `<span class="tag mono" title="${esc(c.subject)}">◆ ${isNow(c)}</span>`).join('')}${s.commits.length > 3 ? `<span class="small dim">+${s.commits.length - 3}</span>` : ''}</span>` : ''}</a>`;
// Sessions that decisions rest on: private ones and those that went with commits, together.
const citedAt = s => s.open.owner ? `#s/${enc(s.open.owner)}/${enc(s.open.id)}` : committedLink(s.open);
const citedName = d => d.proposal ? `P-${d.proposal}` : `D-${d.number}`;
const citedCard = s => `<a class="scard" data-key="q/${esc(s.id)}" data-cited="${esc(s.id)}" href="${citedAt(s)}"><span class="row small"><span class="dim">${when(s.at)}</span><span class="grow"></span>${s.opened ? `<span class="tag blue" title="Everyone who can read the project can read it up to there">Open up to t${s.opened.turn}</span>` : s.open.owner ? '<span class="tag">Private</span>' : '<span class="tag">Read only</span>'}</span>
    <span class="nm">${esc(s.name)}</span>
    <span class="small dim">${[s.repoName, HARNESS[s.recorded.harness] ?? s.recorded.harness, plural(s.recorded.turns ?? 0, 'turn')].filter(Boolean).map(esc).join(' · ')}</span>
    <span class="row">${s.decisions.slice(0, 4).map(d => `<span class="tag ${d.proposal ? 'amber' : ''}" title="${esc(d.title)}${d.proposal ? ' (only proposed)' : ''}">${citedName(d)}</span>`).join('')}${s.decisions.length > 4 ? `<span class="small dim">+${s.decisions.length - 4}</span>` : ''}</span></a>`;
/** One of them in the panel, with what rests on it. */
async function peekCited(id) {
  const s = state.cited.find(x => x.id === id), key = `q/${id}`, at = citedAt(s), cites = new Set(s.decisions.flatMap(d => d.turns));
  const about = turns => `<p class="kick">Session · in your decisions · ${esc(HARNESS[s.recorded.harness] ?? s.recorded.harness ?? '')}</p><h2>${esc(s.name)}</h2><p class="small dim">${s.opened ? `Everyone in the project can read it up to t${s.opened.turn}` : s.open.owner ? 'Private' : 'Read only'}${s.repoName ? ` · ${esc(s.repoName)}` : ''}${s.at ? ` · ${when(s.at)}` : ''}</p>
    <p class="kick">Decisions that rest on it</p><div class="box">${s.decisions.map(d => `<a class="turn-line" href="${decisionLink(d.repo, d.proposal ? `P-${d.proposal}` : d.number)}"><code>${citedName(d)}</code><span>${esc(d.title)}${d.proposal ? ' <span class="small amber">only proposed</span>' : ''}<br><span class="small dim">${d.turns.map(t => `t${t}`).join(', ')}</span></span></a>`).join('')}</div>${turns}<p><a class="btn" href="${at}">Open the full page ›</a></p>`;
  if (!aside(key, about('<p class="small dim">Loading its turns…</p>'))) return;
  const { turns } = await api('GET', s.open.owner ? `/v1/sessions/${enc(s.open.owner)}/${enc(s.open.id)}/turns` : `/v1/repos/${enc(s.open.repo)}/sessions/${enc(s.open.recorder)}/${enc(s.open.id)}`);
  if (state.sel === key) $('#panel').innerHTML = CLOSE + about(turnList(turns.filter(t => cites.has(t.n)), undefined, t => `${at}/t${t.n}`, s.repo).replace('Turns ', 'Turns they cite '));
}
function listed() {
  const q = state.find.trim().toLowerCase();
  if (state.tab === 'cited') return state.cited.filter(s => !q || [s.name, s.id, s.repoName, s.recorded.firstRequest, ...s.decisions.flatMap(d => [d.title, citedName(d), `D-${d.number}`, d.repoName])].some(v => v?.toLowerCase().includes(q)));
  if (state.tab === 'commits') return state.commits.filter(s => !q || [s.name, s.id, s.repoName, s.recorded.firstRequest, ...s.commits.flatMap(c => [c.subject, c.sha, ...c.became ?? []])].some(v => v?.toLowerCase().includes(q)));
  return state[state.tab].filter(s => (state.tab !== 'mine' || !state.group || (state.group === 'none' ? !s.group : s.group === state.group))
    && (!state.tag || s.tags.some(t => t.toLowerCase() === state.tag))
    && (!q || [s.name, s.id, s.owner, s.intent?.text, s.recorded.firstRequest, ...s.tags].some(v => v?.toLowerCase().includes(q))));
}
function cardsHTML() {
  const list = listed();
  if (list.length) return `<div class="cards">${list.map(state.tab === 'commits' ? committedCard : state.tab === 'cited' ? citedCard : card).join('')}</div>`;
  if (state[state.tab].length) return `<div class="card empty"><b>No session here matches</b>${state.find.trim() && !state.me.shutOut ? `<a class="link big" href="${esc(searchLink({ q: state.find.trim() }))}">Search everything for “${esc(state.find.trim())}” ›</a>` : ''}</div>`;
  if (state.tab === 'commits') return '<div class="card empty"><b>None of your sessions went with a commit yet</b>In a repository in Wisdom team mode, a session goes with the commits it made when you push them.</div>';
  if (state.tab === 'cited') return '<div class="card empty"><b>No decision rests on a session of yours yet</b>When you propose a decision, the sessions it cites go with it, and are listed here.</div>';
  return state.tab === 'mine' ? '<div class="card empty"><b>You have no sessions here yet</b>Sessions stay on your laptop until you push one: <code>wisdom server push &lt;session&gt;</code></div>'
    : '<div class="card empty"><b>Nothing is shared with you</b></div>';
}
function sessionsPage() {
  document.title = 'Sessions · Wisdom Server';
  const tags = [...new Set(state[state.tab].flatMap(s => (s.tags ?? []).map(t => t.toLowerCase())))].sort();
  if (!tags.includes(state.tag)) state.tag = '';
  const group = state.groups.find(g => g.id === state.group);
  if (state.picked) state.picked = new Set(pickedOnes().map(s => s.id));  // one may be gone since
  const chip = (id, name, n) => `<button class="chip" aria-pressed="${state.group === id}" data-group="${esc(id)}">${esc(name)} ${n}</button>`;
  shell(`<div class="row bar"><span class="pick" role="radiogroup" aria-label="Which sessions">${[['mine', 'Yours'], ...(state.me.host ? [['commits', 'In your commits']] : []), ['cited', 'In your decisions'], ['shared', 'Shared with you']].map(([k, l]) => `<button role="radio" aria-checked="${k === state.tab}" data-tab="${k}">${l} ${state[k].length}</button>`).join('')}</span>
      <input class="field find" id="find" type="search" placeholder="Filter these sessions" title="By ${state.tab === 'commits' ? 'name, commit or project' : state.tab === 'cited' ? 'name, decision or project' : 'name, tag or intent'}" aria-label="Filter these sessions" value="${esc(state.find)}">
      ${tags.length ? `<select class="field" id="tag" aria-label="Tag"><option value="">Any tag</option>${tags.map(t => `<option ${t === state.tag ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>` : ''}${state.tab === 'mine' && state.mine.length && !choosing() ? '<button class="btn" data-choose>Select</button>' : ''}</div>
    ${state.tab === 'mine' && state.mine.length ? `<div class="row bar" role="group" aria-label="Your groups">${chip('', 'All', state.mine.length)}${chip('none', 'Ungrouped', state.mine.filter(s => !s.group).length)}${state.groups.map(g => chip(g.id, g.name, g.sessions)).join('')}
      <button class="link" data-new-group>New group</button>${group ? '<button class="link" data-edit-group>Rename</button><button class="link red" data-delete-group>Delete group</button>' : ''}<span class="grow"></span><span class="small dim">Only you see your groups</span></div>${group?.about ? `<p class="small dim">${esc(group.about)}</p>` : ''}` : ''}
    ${choosing() ? `<div class="row bar picking" id="picked">${pickBar()}</div>` : ''}<div id="cards">${cardsHTML()}</div>`);
}
/** A session of one's own, or shared with one, in the panel. */
async function peekMine(id) {
  const s = state[state.tab].find(x => x.id === id), key = `s/${s.owner}/${s.id}`, at = `#s/${enc(s.owner)}/${enc(s.id)}`;
  const about = turns => `<p class="kick">Session · ${s.owner === state.me.name ? 'yours' : `from ${esc(s.owner)}`} · ${esc(HARNESS[s.recorded.harness] ?? s.recorded.harness ?? '')}</p><h2>${esc(s.name)}</h2><p class="small dim">${s.sharedWith.length ? `Shared with ${esc(s.sharedWith.join(', '))}` : 'Private'} · ${when(s.latest?.at)}</p>
    ${s.tags.length ? `<p class="row">${s.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</p>` : ''}${s.intent ? `<details class="card"><summary><b>Intent</b></summary><div class="text">${rich(s.intent.text)}</div></details>` : ''}${turns}<p><a class="btn" href="${at}">Open the full page ›</a></p>`;
  if (!aside(key, about('<p class="small dim">Loading its turns…</p>'))) return;
  const { turns } = await api('GET', `/v1/sessions/${enc(s.owner)}/${enc(s.id)}/turns`);
  if (state.sel === key) $('#panel').innerHTML = CLOSE + about(turnList(turns, undefined, () => at, s.repo));
}

/** One that went with commits, in the panel. */
async function peekCommitted(key) {
  const s = state.commits.find(x => committedKey(x) === key), at = committedLink(s);
  const about = turns => `<p class="kick">Session · in your commits · ${esc(HARNESS[s.recorded.harness] ?? s.recorded.harness ?? '')}</p><h2>${esc(s.name)}</h2><p class="small dim">Read only · ${esc(s.repoName)}${s.pushedAt ? ` · ${when(s.pushedAt)}` : ''}</p>
    ${s.commits.length ? `<p class="kick">Its commits</p><div class="box">${s.commits.map(c => `<a class="turn-line" href="#p/${enc(s.repo)}/c/${c.became?.[0] ?? c.sha}"><code>${isNow(c)}</code><span class="one">${esc(c.subject || 'Commit')}</span><span class="small dim">t${c.turn}</span></a>`).join('')}</div>` : ''}
    ${s.yours ? `<p><a class="link big" href="#s/${enc(state.me.name)}/${enc(s.yours)}">Your private copy ›</a></p>` : ''}${turns}<p><a class="btn" href="${at}">Open the full page ›</a></p>`;
  if (!aside(`k/${key}`, about('<p class="small dim">Loading its turns…</p>'))) return;
  const { turns } = await api('GET', `/v1/repos/${enc(s.repo)}/sessions/${enc(s.recorder)}/${enc(s.id)}`);
  if (state.sel === `k/${key}`) $('#panel').innerHTML = CLOSE + about(turnList(turns, undefined, () => at, s.repo));
}
async function committedPage(repo, recorder, id, still, turn, place) {
  const at = `/v1/repos/${enc(repo)}/sessions/${enc(recorder)}/${enc(id)}`, s = await api('GET', at);
  if (!still()) return;
  open = { turns: s.turns, at, link: `#k/${enc(repo)}/${enc(recorder)}/${enc(id)}` };
  const name = cutTo(s.turns[0]?.request.split('\n')[0] || 'Session', 120);
  document.title = `${name} · Wisdom Server`;
  shell(`${crumbs('#sessions', 'Sessions', cutTo(name, 60))}
    <div class="card"><span class="small dim">Went with commits in ${esc(repoName(repo))} · read only</span><h1>${esc(name)}</h1><p class="small dim">${[HARNESS[s.harness] ?? s.harness, s.by, plural(s.turns.length, 'turn'), s.pushedAt && `pushed ${when(s.pushedAt)}`].filter(Boolean).map(esc).join(' · ')} · <code>${esc(id)}</code></p>
      ${s.yours ? `<p class="small"><a class="link big" href="#s/${enc(state.me.name)}/${enc(s.yours)}">Your private copy ›</a></p>` : ''}</div>
    ${turnsCard(s.turns, undefined, '', repo)}`, 'sessions', help('Session', 'As it went with the code', 'Everyone who can read the repository can read this. It changes only when more of the session goes with a commit.', 'A tag such as <code>◆ 587a502</code> names a commit whose last point that turn is. Click it to open the commit.'));
  if (turn) await landOn(turn, place);
}

let open = null;  // the session on screen: { s, turns }
/** The top of a session's page. */
function aboutSession(s, turns) {
  const own = s.owner === state.me.name, group = state.groups.find(g => g.id === s.group);
  const facts = [HARNESS[s.recorded.harness] ?? s.recorded.harness, plural(turns.length, 'turn'), `version ${s.versions}, ${when(s.latest.at)}`].filter(Boolean).map(esc).join(' · ');
  return `<span class="small dim">${s.copied ? `${own ? 'Your copy' : `${esc(s.owner)}'s copy, shared with you`} · from ${esc(s.copied.from)}, ${s.copied.whole ? 'all of it then' : 'up to'} t${s.copied.turn}, sent ${when(s.copied.at)}` : own ? 'Your session' : s.opened && !s.sharedWith.includes(state.me.name) ? `${esc(s.owner)}'s session, up to t${s.opened.turn}: a decision cites it` : `${esc(s.owner)}'s session, shared with you`}${s.recordedBy !== s.owner && s.recordedBy !== s.copied?.from ? ` · recorded by ${esc(s.recordedBy)}` : ''}</span>
      <h1>${esc(s.name)}</h1><p class="small dim">${facts} · <code>${esc(s.id)}</code></p>
      ${s.tags.length || group ? `<div class="row">${group ? `<span class="small dim">In ${esc(group.name)}</span>` : ''}${s.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
      ${own ? '<div class="row foot"><button class="btn bad" data-delete>Delete</button><span class="grow"></span><button class="btn" data-edit>Edit</button><button class="btn" data-send-copy>Send a copy</button><button class="btn main-btn" data-share>Share</button></div>' : ''}`;
}
/**
 * The session on screen was pushed again: its new turns are added below, and what someone has open stays
 * as it is. False when that does not tell all of it: a turn they have open changed, or turns are gone.
 */
async function growSession(s) {
  const was = open, { turns } = await api('GET', `${was.at}/turns`), more = turns.length - was.turns.length;
  if (was !== open) return true;
  if (more < 0) return false;
  let all = true;
  $('#about').innerHTML = aboutSession(s, turns);
  for (const t of turns) {
    if (JSON.stringify(t) === JSON.stringify(open.turns[t.n - 1])) continue;
    const row = $(`#main [data-turn="${t.n}"]`), html = turnRow(t, undefined, '', s.repo);
    if (!row) { $('#main .turns .dim:only-child')?.remove(); $('#main .turns').insertAdjacentHTML('beforeend', html); } else if (row.open) all = false; else row.outerHTML = html;
  }
  Object.assign(open, { s, turns });
  if (more) toast(`${plural(more, 'new turn')} below.`);
  return all;
}
async function sessionPage(owner, id, still, turn, place) {
  const [s, turns] = await Promise.all([api('GET', `/v1/sessions/${enc(owner)}/${enc(id)}`), api('GET', `/v1/sessions/${enc(owner)}/${enc(id)}/turns`), state.groups.length ? null : api('GET', '/v1/groups').then(g => { state.groups = g.groups; })]);
  if (!still()) return;
  open = { s, turns: turns.turns, at: `/v1/sessions/${enc(owner)}/${enc(id)}`, link: `#s/${enc(owner)}/${enc(id)}` };
  document.title = `${s.name} · Wisdom Server`;
  const own = s.owner === state.me.name;
  shell(`${crumbs('#sessions', 'Sessions', cutTo(s.name, 60))}
    <div class="card" id="about">${aboutSession(s, turns.turns)}</div>
    ${s.inCommits ? `<p class="small dim">It also went with your commits, where the project's readers can read it: <a class="link big" href="${committedLink(s.inCommits)}">that copy ›</a></p>` : ''}
    ${s.intent ? `<div class="card"><h2>Intent</h2><div class="text">${rich(s.intent.text)}</div></div>` : ''}
    <div class="card"><h2>Who can read it</h2><table><tbody><tr><td>${face(s.owner)}${esc(s.owner)}</td><td class="small dim">Owner</td><td></td></tr>
      ${s.opened ? `<tr><td>Everyone in ${esc(repoName(s.repo))}</td><td class="small dim">Reads it up to t${s.opened.turn}, because a decision cites it, ${when(s.opened.at)}</td><td></td></tr>` : ''}
      ${s.sharedWith.map(n => `<tr><td>${face(n)}${esc(n)}</td><td class="small dim">Reads every version</td><td class="right">${own ? `<button class="link red" data-unshare="${esc(n)}">Stop sharing</button>` : ''}</td></tr>`).join('')}
      ${(s.sent ?? []).map(c => `<tr><td>${face(c.to)}${esc(c.to)}</td><td class="small dim">Was sent a copy up to t${c.turn}, ${when(c.at)}</td><td class="right small dim">Theirs for good</td></tr>`).join('')}</tbody></table></div>
    ${turnsCard(turns.turns, undefined, '', s.repo)}`);
  if (turn) await landOn(turn, place);
}
/** Opens a turn of the session on screen, and the step in it that the address names. */
async function landOn(turn, place) {
  const box = $(`#main [data-turn="${Number(turn)}"]`);
  if (!box) { toast(`Turn ${turn} is not in this session.`); return; }
  box.open = true;
  await openTurn(box);  // first, or the page is still too short to scroll there
  box.scrollIntoView({ block: 'start' });
  if (!place) return;
  // What the step changed says more than the call that did it, so that is what is scrolled to.
  const steps = [...box.querySelectorAll('[data-place]')].filter(x => x.dataset.place === (place[0] === 'c' ? `t${Number(turn)}/${place}` : place));
  for (const x of steps) { x.open = true; x.classList.add('here'); }
  (steps.find(x => x.dataset.changed !== undefined) ?? steps[0])?.scrollIntoView({ block: 'center' });
}
const turnRow = (t, point, tag, repo) => `<details data-turn="${t.n}"><summary><span class="num mono">t${t.n}</span><span class="one">${esc(t.request)}</span><span class="small dim">${t.n === point ? `<span class="tag blue">◆ last point ${tag}</span> ` : ''}${endTags(t, repo)} ${t.tools ? plural(t.tools, 'step') : ''}${t.failed ? ` <span class="red">${t.failed} failed</span>` : ''}</span></summary><div class="turn"></div></details>`;
const turnsCard = (turns, point, tag = '', repo) => `<div class="card"><h2>Turns</h2><div class="turns">${turns.map(t => turnRow(t, point, tag, repo)).join('') || '<p class="dim">No turns recorded.</p>'}</div></div>`;
async function openTurn(box) {
  const into = $('.turn', box), t = open.turns[box.dataset.turn - 1];
  if (into.innerHTML) return;
  const steps = t.tools || t.changes;
  into.innerHTML = `<div class="asked text">${rich(t.request)}</div>${steps ? '<div class="did small dim">Loading steps…</div>' : ''}<div class="text">${t.reply ? rich(t.reply) : '<p class="dim">No reply recorded.</p>'}</div>${open.link ? `<p><a class="link" href="${open.link}/t${t.n}">Link to this turn</a></p>` : ''}`;
  if (!steps) return;
  try {
    const { tools, changes } = await api('GET', `${open.at}/turns/${t.n}`);
    $('.did', into).outerHTML = `<div class="did">${tools.map(x => `<details data-place="${esc(x.position)}"><summary><b>${esc(x.name)}</b><span class="one mono dim">${esc(target(x.input))}</span>${x.failed ? '<span class="small red">failed</span>' : ''}</summary>${x.input ? `<pre>${esc(x.input)}</pre>` : ''}<pre>${esc(x.output ?? 'No output recorded.')}</pre></details>`).join('')}
      ${changes.map(c => `<details data-place="${esc(c.position)}" data-changed><summary><span class="small dim">${esc(c.operation)}</span><span class="one mono">${esc(c.path)}</span></summary><pre>${c.patch ? diff(c.patch) : 'No patch recorded.'}</pre></details>`).join('')}</div>`;
  } catch (error) { if (error instanceof SignedOut) return failed(error); $('.did', into).textContent = error.message; }
}
const target = input => { try { const i = JSON.parse(input); return String(i.description ?? i.file_path ?? i.path ?? i.command ?? i.pattern ?? ''); } catch { return ''; } };

// ---------- A project's commits and pull requests ----------
const PROJECT = () => `/v1/repos/${enc(state.project)}`;
// What the work is behind: `c/<sha>` for a commit, `r/<number>` for a pull request, `b/<name>` for a branch.
const workLink = (from, t) => `#p/${enc(state.project)}/${from}${t ? `/${enc(t.recorder)}/${enc(t.session)}/${t.turn}` : ''}`;
const HOW = { amend: 'Amended from', rebase: 'Rebased from', 'squash-merge': 'Squashed from', 'rebase-merge': 'Rebased from', merge: 'Merges' };
const plain = word => ({ modified: '', added: 'new', removed: 'deleted', renamed: 'renamed' })[word] ?? word;
const PULL = { open: ['green', 'open'], merged: ['blue', 'merged'], closed: ['', 'closed'] };
const CHECKS = { passed: ['green', 'checks passed'], failed: ['red', 'checks failed'], running: ['amber', 'checks running'] };
const checksTag = p => p.checks && typeof p.checks === 'string' ? `<span class="small ${CHECKS[p.checks][0]}">${CHECKS[p.checks][1]}</span>` : '';
const onHost = url => /^https?:/.test(url) ? ` · <a class="link" href="${esc(url)}" target="_blank" rel="noreferrer">Open on ${esc(state.me.host)}</a>` : '';
const noProject = (title, page) => shell(`<div class="row bar"><h1>${title}</h1></div><div class="card empty"><b>No project yet</b>${state.me.admin ? 'Connect a repository on the <a class="link big" href="#team">Team</a> page.' : 'None of the connected repositories is one you can read.'}</div>`, page);
const cutTo = (text, n) => text.length > n ? `${text.slice(0, n - 1)}…` : text;
/** Where this page is: `to` is the list it belongs to, with the list's name. */
const crumbs = (to, name, here) => `<div class="crumbs"><button class="btn" data-back="${to}">‹ Back</button><a class="link" href="${to}">${esc(name)}</a> › <span>${esc(here)}</span></div>`;
const pagerOf = (found, what = '') => `<div class="row pager"><span class="small dim">${what}</span><span class="grow"></span><label class="small dim">Per page <select class="field slim" data-per aria-label="Per page">${[10, 25, 50, 100].map(n => `<option ${n === state.per ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
    <button class="link" data-to-page="${found.page - 1}" ${found.page <= 1 ? 'disabled' : ''}>‹ Previous</button><span class="small">Page ${found.page} of ${found.pages}</span><button class="link" data-to-page="${found.page + 1}" ${found.page >= found.pages ? 'disabled' : ''}>Next ›</button></div>`;

// ---------- What is recorded behind a commit ----------
/** Where a session stood when the work was made: everything before it is the work's history. */
const pointOf = s => s.lastPoint ? `last point t${s.lastPoint}` : 'no turn';
const colour = x => !x.recorded ? '' : x.partly ? 'amber' : 'green';
const STANDS = {
  '': ['none', 'no record', 'Wisdom has no record of how this was made'],
  amber: ['amber', 'look closer', 'No recorded step explains part of this change'],
  green: ['green', 'all recorded', 'Recorded steps explain every change'],
};
/** Whether recorded sessions explain the work. It says nothing about whether the work is right. */
const standing = x => x.newer && !x.recorded ? '<span class="pill amber" title="Recorded by a newer Wisdom than this server reads">newer record</span>'
  : `<span class="pill ${STANDS[colour(x)][0]}" title="${STANDS[colour(x)][2]}">${STANDS[colour(x)][1]}</span>`;
const commitPill = c => !c.behind?.length ? standing(c) : `<button class="pill ${colour(c)}" data-peek="${c.sha}" title="${STANDS[colour(c)][2]}">${c.behind.length === 1 ? `${pointOf(c.behind[0])} · ${esc(c.behind[0].id.slice(0, 8))}` : plural(c.behind.length, 'session')}</button>`;
const tookFrom = c => c.from?.length ? ` · ${(HOW[c.how] ?? 'Made from').toLowerCase()} ${c.from.length > 1 ? plural(c.from.length, 'commit') : `<code>${esc(c.from[0].slice(0, 7))}</code>`}` : '';
const rows = new Map();  // commits shown on this page, for the panel
const commitRow = c => {
  rows.set(c.sha, c);
  const to = workLink(`c/${c.sha}`);
  return `<div class="item" data-key="c/${c.sha}" data-open="${to}"><span class="grow"><a class="name" href="${to}">${esc(c.subject)}</a><br><span class="small dim">${face(c.author || '?')}${esc(c.author)} committed ${when(c.at)}${c.pr ? ` · <a class="link" href="${workLink(`r/${c.pr}`)}">#${c.pr}</a>` : ''}${tookFrom(c)}</span></span>${commitPill(c)}<code class="sha">${esc(c.sha.slice(0, 7))}</code></div>`;
};
/** Commits under the day they were made, in the order given. */
function byDay(commits) {
  const days = [];
  for (const c of commits) {
    const day = c.at ? new Date(c.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'an unknown day';
    if (days.at(-1)?.day !== day) days.push({ day, rows: [] });
    days.at(-1).rows.push(commitRow(c));
  }
  return `<div class="days">${days.map(d => `<div class="day">${icon('commit')}Commits on ${d.day}</div><div class="box">${d.rows.join('')}</div>`).join('')}</div>`;
}

const turnsOf = (s, work) => esc(JSON.stringify({ recorder: s.recorder, id: s.id, lastPoint: s.lastPoint, work }));
/** A session behind some work, as a card that opens its turns in the panel. */
const behindCard = (s, work) => `<button class="behind" data-turns-of="${turnsOf(s, work)}" ${s.here ? '' : 'disabled title="Its session is not on the server"'}><b>${esc(HARNESS[s.harness] ?? s.harness)} <code>${esc(s.id.slice(0, 8))}</code></b><span class="small dim">${s.by ? `${esc(s.by)} · ` : ''}${pointOf(s)}${s.here ? '' : ' · not on the server'}</span></button>`;
function peekCommit(sha) {
  const c = rows.get(sha), work = `c/${sha}`;
  aside(work, `<p class="kick">Commit <code>${esc(sha.slice(0, 7))}</code></p><h2>${esc(c.subject)}</h2><p class="small dim">${esc(c.author)} · ${when(c.at)}${c.pr ? ` · #${c.pr}` : ''}</p><p>${standing(c)}</p>
    ${c.behind?.length ? `<p class="kick">Sessions behind it</p>${c.behind.map(s => behindCard(s, work)).join('')}` : ''}<p class="under"><a class="btn" href="${workLink(work)}">Open the commit ›</a></p>`);
}
async function peekSession({ recorder, id, lastPoint: point, work }) {
  const key = `w/${recorder}/${id}/${work}`;
  if (!aside(key, '<p class="small dim">Loading its turns…</p>')) return;
  const s = await api('GET', `${PROJECT()}/sessions/${enc(recorder)}/${enc(id)}`);
  if (state.sel !== key) return;
  const to = t => workLink(work, { recorder, session: id, turn: t.n });
  $('#panel').innerHTML = `${CLOSE}<p class="kick">Session${s.by ? ` · ${esc(s.by)}` : ''} · ${esc(HARNESS[s.harness] ?? s.harness)}</p><h2>${esc(cutTo(s.turns[0]?.request.split('\n')[0] ?? 'Session', 120))}</h2>
    <p class="small dim">${s.pushedAt ? `pushed ${when(s.pushedAt)} · ` : ''}<code>${esc(id.slice(0, 8))}</code></p><p class="small dim">${point ? `Its last point is t${point}: where this session stood when the work was made. Everything before it is the work's history, so start there and read back.` : 'No turn of this session is named in the record.'}</p>${turnList(s.turns, point, to, state.project)}<p><a class="btn" href="${to({ n: point ?? 1 })}">Open the full page ›</a></p>`;
}

// ---------- The diagram: commits left to right, oldest first, and the sessions behind them ----------
const cameras = new Map();
/**
 * `lanes`: each session has a line of its own, with its last point under each commit. Otherwise
 * its name stands under each commit it is behind. `sessions`: who recorded each, where that is known.
 */
function diagram(key, commits, { lanes, label = '', sessions = [] } = {}) {
  const W = 136, STEP = 164, TOP = 92, LOW = TOP + 40, left = lanes ? 190 : 24, under = lanes ? 190 : 182;
  const width = left + commits.length * STEP + 40, idOf = s => `${s.recorder}/${s.id}`;
  const text = (x, y, t, kind = '') => `<text x="${x}" y="${y}" class="${kind}">${esc(t)}</text>`;
  const plate = (x, y, w, h) => `<rect class="plate" x="${x}" y="${y}" width="${w}" height="${h}" rx="5"/>`;
  const part = (kind, data, name, inside) => `<g data-node="${kind}" ${data} tabindex="0" role="button" aria-label="${esc(name)}">${inside}</g>`;
  const back = [`<path class="rail ${lanes ? 'branch' : ''}" d="M${lanes ? 24 : 0} ${TOP + 20}H${width - 46}"/>`, text(width - 40, TOP + 24, label, 'id low')], front = [];
  let lowest = under;

  const laneAt = new Map();
  if (lanes) {
    for (const s of new Map(commits.flatMap(c => c.behind ?? []).map(s => [idOf(s), s])).values()) {
      const y = under + 16 + laneAt.size * 40, known = sessions.find(x => idOf(x) === idOf(s)) ?? s;
      laneAt.set(idOf(s), y);
      back.push(`<path class="rail" d="M24 ${y}H${width - 46}"/>`);
      front.push(part('session', `data-turns-of="${turnsOf(known, key.startsWith('home') ? '' : key)}" data-here="${s.here ? 1 : ''}"`, `Session ${s.id.slice(0, 8)}`, plate(24, y - 13, 150, 26) + text(33, y + 4, s.id.slice(0, 8), 'id') + text(100, y + 4, cutTo(known.by ?? '', 10), 'low')));
      lowest = y + 24;
    }
  }
  commits.forEach((c, i) => {
    const x = left + i * STEP, mid = x + W / 2, from = (c.from ?? []).slice(0, 4), behind = c.behind ?? [], work = `c/${c.sha}`;
    from.forEach((sha, n) => {
      const at = mid + (n - (from.length - 1) / 2) * 34;
      back.push(`<path class="wire lost ${c.weak ? 'weak' : ''}" d="M${at} 38V62H${mid}V${TOP}"/>`);
      front.push(part('open', `data-open="${workLink(`c/${sha}`)}"`, `Commit ${sha.slice(0, 7)}, replaced by ${c.sha.slice(0, 7)}`, `<title>${sha.slice(0, 7)}, replaced by ${c.sha.slice(0, 7)}</title><circle class="ring" cx="${at}" cy="32" r="6"/>${from.length === 1 ? text(at - 22, 18, sha.slice(0, 7), 'id low') : ''}`));
    });
    if (lanes && behind.length) {
      back.push(`<path class="wire" d="M${mid} ${LOW}V${Math.max(...behind.map(s => laneAt.get(idOf(s))))}"/>`);
      for (const s of behind) {
        const y = laneAt.get(idOf(s)), t = s.lastPoint;
        if (!t) continue;
        front.push(part(s.here ? 'open' : 'away', s.here ? `data-open="${workLink(work, { recorder: s.recorder, session: s.id, turn: t })}"` : '', `Last point t${t}`, `<title>last point t${t}: everything before it is this commit's history${s.here ? '' : ', its session is not on the server'}</title><rect class="turn point ${s.here ? '' : 'away'}" x="${mid - 7}" y="${y - 7}" width="14" height="14" rx="3" transform="rotate(45 ${mid} ${y})"/>${text(mid + 13, y + 4, `t${t}`, 'low')}`));
      }
    } else if (behind.length) {
      back.push(`<path class="wire" d="M${mid} ${LOW}V${under}"/>`);
      behind.slice(0, 3).forEach((s, n) => {
        const y = under + n * 32;
        front.push(part('session', `data-turns-of="${turnsOf(s, work)}" data-here="${s.here ? 1 : ''}"`, `Session ${s.id.slice(0, 8)}, ${pointOf(s)}`, plate(x, y, W, 26) + text(x + 9, y + 17, s.id.slice(0, 8), 'id') + text(x + 74, y + 17, s.lastPoint ? `◆ t${s.lastPoint}` : 'no turn', 'low')));
        lowest = Math.max(lowest, y + 40);
      });
      if (behind.length > 3) { front.push(text(x + 9, under + 112, `and ${behind.length - 3} more`, 'low')); lowest = under + 120; }
    }
    const about = lanes ? c.recorded ? plural(c.sessions, 'session') : 'no record' : c.pr ? `#${c.pr} ${cutTo(c.subject, 14)}` : cutTo(c.subject, 20);
    front.push(part('commit', `data-key="${work}" data-peek="${c.sha}"`, `Commit ${c.sha.slice(0, 7)}, ${c.subject}`, `<title>${esc(c.subject)}</title>${plate(x, TOP, W, 40)}<circle class="st ${colour(c)}" cx="${x + 12}" cy="${TOP + 14}" r="3.5"/>${text(x + 21, TOP + 18, c.sha.slice(0, 7), 'id')}${text(x + 9, TOP + 32, about, 'low')}`));
    rows.set(c.sha, c);
  });
  const replaced = commits.some(c => c.from?.length);
  return `<div class="map" data-map="${esc(key)}" data-w="${width}" data-h="${lowest + 10}"><svg><g class="view">${back.join('')}${front.join('')}</g></svg><div class="hint">Drag or scroll to move · Ctrl + scroll to zoom</div>
      <div class="zoom"><button data-zoom="1.2" aria-label="Zoom in" title="Zoom in">+</button><button data-zoom="0.8" aria-label="Zoom out" title="Zoom out">−</button><button data-zoom="0" aria-label="Show all of it" title="Show all of it">⤢</button></div></div>
    <div class="keys"><span><i class="spot green"></i>all recorded</span><span><i class="spot amber"></i>look closer</span><span><i class="spot"></i>no record</span>${lanes && laneAt.size ? '<span><i class="k-turn"></i>a session\'s last point: everything before it is the commit\'s history</span>' : ''}${replaced ? `<span><i class="k-ring"></i>a commit another one replaced</span><span><i class="k-line"></i>git or ${esc(state.me.host)} said so</span><span><i class="k-weak"></i>matched by its content or place</span>` : ''}</div>`;
}
/** Makes a diagram move: dragged, scrolled and zoomed. It starts at the newest commit. */
function mountMap(box) {
  const view = $('.view', box), w = Number(box.dataset.w), h = Number(box.dataset.h), key = box.dataset.map;
  box.style.height = `${Math.max(250, Math.min(520, h + 40))}px`;
  const size = () => box.getBoundingClientRect();
  const cam = cameras.get(key) ?? { x: Math.min(0, size().width - w), y: 0, k: 1 };
  cameras.set(key, cam);
  const draw = () => view.setAttribute('transform', `translate(${cam.x} ${cam.y}) scale(${cam.k})`);
  const zoom = (by, x, y) => {
    const k = Math.min(2.5, Math.max(.2, cam.k * by));
    Object.assign(cam, { x: x - (x - cam.x) * k / cam.k, y: y - (y - cam.y) * k / cam.k, k });
    draw();
  };
  draw();
  box.addEventListener('wheel', e => {
    const at = size();
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) { zoom(e.deltaY < 0 ? 1.1 : .9, e.clientX - at.left, e.clientY - at.top); return; }
    // With nothing more above or below, a plain wheel goes along the commits.
    if (e.shiftKey || (!e.deltaX && h * cam.k <= at.height)) cam.x -= e.deltaX + e.deltaY;
    else { cam.x -= e.deltaX; cam.y -= e.deltaY; }
    draw();
  }, { passive: false });
  let moved = false;
  box.addEventListener('pointerdown', e => {
    moved = false;
    if (e.button || e.target.closest('.zoom')) return;
    const x = e.clientX, y = e.clientY, was = { ...cam };
    const move = m => {
      if (!moved && Math.hypot(m.clientX - x, m.clientY - y) < 5) return;
      moved = true;
      box.classList.add('held');
      Object.assign(cam, { x: was.x + m.clientX - x, y: was.y + m.clientY - y });
      draw();
    };
    const end = () => { box.classList.remove('held'); removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', end);
    addEventListener('pointercancel', end);
  });
  box.addEventListener('click', e => {
    if (moved) { moved = false; e.stopPropagation(); return; }  // the end of a drag, not a click
    const by = e.target.closest('[data-zoom]')?.dataset.zoom, at = size();
    if (by === '0') { const k = Math.min(1, at.width / w, at.height / h); Object.assign(cam, { k, x: (at.width - w * k) / 2, y: (at.height - h * k) / 2 }); draw(); }
    else if (by) zoom(Number(by), at.width / 2, at.height / 2);
  });
}
const mapCard = (title, sub, map) => `<div class="card"><div class="row bar"><h2>${title}</h2><span class="small dim">${sub}</span></div>${map}</div>`;

// ---------- Lists ----------
const pullIcon = p => icon(p.state === 'merged' ? 'merged' : 'pull', p.draft && p.state === 'open' ? 'draft' : p.state);
const pullRow = p => `<div class="item" data-open="${workLink(`r/${p.number}`)}">${pullIcon(p)}<span class="grow"><a class="name" href="${workLink(`r/${p.number}`)}">${esc(p.title)}</a><br><span class="small dim">#${p.number} by ${esc(p.author || 'a deleted account')} · ${p.state === 'open' ? 'opened' : p.state} ${when(p.at)} · ${plural(p.count, 'commit')}${p.draft ? ' · Draft' : ''}${typeof p.checks === 'string' ? ` · ${checksTag(p)}` : ''}</span></span>${standing(p)}</div>`;
const apart = b => b.ahead === undefined ? '' : `${b.ahead ? `${plural(b.ahead, 'commit')} ahead` : 'nothing new'}${b.behind ? `, ${b.behind} behind` : ''}`;
const branchRow = b => `<tr><td><a class="ref" href="${workLink(`b/${enc(b.name)}`)}">${esc(b.name)}</a></td><td class="small dim">${face(b.author || '?')}${b.at ? when(b.at) : ''}</td><td>${b.ahead === undefined ? '' : `<span class="apart"><span>${b.behind}</span><span>${b.ahead}</span></span>`}</td>
  <td>${b.pull ? `<a class="pill" href="${workLink(`r/${b.pull.number}`)}" title="${esc(b.pull.title)}">${pullIcon(b.pull)}#${b.pull.number}</a>` : '<span class="dim">—</span>'}</td><td>${b.ahead ? standing(b) : ''}</td></tr>`;

/** Home: how each change reached a branch, then its commits. */
async function homePage(still) {
  document.title = 'Home · Wisdom Server';
  if (!state.project) return noProject('Home', 'home');
  const branches = await api('GET', `${PROJECT()}/branch-names`);
  if (!branches.names.includes(state.branch)) state.branch = branches.main ?? '';
  const found = await api('GET', `${PROJECT()}/commits?${new URLSearchParams({ branch: state.branch, page: state.page, per: state.per })}`);
  if (!still()) return;
  const key = `home/${state.project}/${state.branch}/${state.page}/${state.per}/${found.commits[0]?.sha}`;
  shell(`<h1>Home</h1><div class="row under"><label class="picker">${icon('branch')}<select id="branch" aria-label="Branch">${branches.names.map(b => `<option ${b === state.branch ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label></div>
    ${found.commits.length ? mapCard('How each change landed', 'Oldest on the left, its sessions below · click anything', diagram(key, [...found.commits].reverse(), { label: state.page === 1 ? 'HEAD' : '' })) : ''}
    ${pagerOf(found, found.pages === 1 ? plural(found.commits.length, 'commit') : `Commits on <code>${esc(state.branch)}</code>`)}
    ${found.commits.length ? byDay(found.commits) : '<div class="card empty"><b>No commits here</b></div>'}`, 'home');
}

function projectsPage() {
  document.title = 'Projects · Wisdom Server';
  if (!projects().length) return noProject('Projects', 'projects');
  shell(`<div class="row bar"><h1>Projects</h1></div><div class="box">${projects().map(r => `<div class="item" data-project="${esc(r.repo)}"><span class="grow"><button class="link name" data-project="${esc(r.repo)}">${esc(r.name)}</button><br><span class="small dim">Connected by ${esc(r.by)} ${when(r.at)}</span></span>${r.repo === state.project ? '<span class="pill">open now</span>' : ''}</div>`).join('')}</div>`, 'projects');
}

async function branchesPage(still) {
  document.title = 'Branches · Wisdom Server';
  if (!state.project) return noProject('Branches', 'branches');
  const found = await api('GET', `${PROJECT()}/branches?${new URLSearchParams({ search: state.search, page: state.page, per: state.per })}`);
  if (!still()) return;
  const first = found.main && found.page === 1 && !state.search;
  shell(`<h1>Branches</h1><div class="row under"><input class="field" id="branch-search" type="search" placeholder="Find a branch" aria-label="Find a branch" value="${esc(state.search)}"></div>
    ${pagerOf(found, `${found.total.toLocaleString()} besides ${found.main ? `<code>${esc(found.main)}</code>` : 'the main one'}`)}
    <div class="box wide-table"><table class="sheet"><thead><tr><th>Branch</th><th>Updated</th><th><span class="apart"><span>Behind</span><span>Ahead</span></span></th><th>Pull request</th><th>Record</th></tr></thead><tbody>
      ${first ? `<tr class="sort"><td colspan="5">Default</td></tr><tr><td colspan="5"><button class="ref as-link" data-see-branch="${esc(found.main)}">${esc(found.main)}</button></td></tr>` : ''}
      <tr class="sort"><td colspan="5">${state.search ? 'Found' : 'Last worked on first'}</td></tr>${found.branches.map(branchRow).join('') || `<tr><td colspan="5" class="dim">${state.search ? 'No branch has that in its name.' : 'No other branches.'}</td></tr>`}</tbody></table></div>`, 'branches');
}

async function pullsPage(still) {
  document.title = 'Pull requests · Wisdom Server';
  if (!state.project) return noProject('Pull requests', 'pulls');
  const found = await api('GET', `${PROJECT()}/pulls?${new URLSearchParams({ state: state.pulls, page: state.page, per: state.per })}`);
  if (!still()) return;
  shell(`<div class="row bar"><h1>Pull requests</h1></div>
    <div class="box"><div class="head" role="tablist">${Object.keys(PULL).map(s => `<button class="tab" role="tab" data-pulls="${s}" aria-selected="${s === state.pulls}">${s[0].toUpperCase() + s.slice(1)} <span class="n">${found.counts[s]}</span></button>`).join('')}</div>
      ${found.pulls.map(pullRow).join('') || `<div class="empty">No ${state.pulls} pull requests.</div>`}</div>${pagerOf(found)}`, 'pulls');
}

// ---------- One commit, pull request or branch ----------
/** A guide's [t4 1a2b3c4d] and [t4/c2 1a2b3c4d] lead to the turns they cite. */
const cited = (html, x) => html.replace(/\[t(\d+)(\/c\d+)? ([0-9a-f]{8})\]/g, (text, turn, step, start) => {
  const s = x.sessions.find(y => y.here && y.id.startsWith(start));
  return s ? `<a class="link" href="${workLink(x.work, { recorder: s.recorder, session: s.id, turn })}">${text}</a>` : text;
});
const turnChips = (x, turns, why = '') => turns.map(t => {
  const s = x.sessions.find(y => y.id === t.session && y.recorder === t.recorder);
  return s?.here ? `<a class="tag blue mono" href="${workLink(x.work, t)}">${why}t${t.turn}</a>` : `<span class="tag mono" title="Its session is not on the server">t${t.turn}</span>`;
}).join('');
const madeIn = (x, what) => `<div class="card">${!x.recorded ? `<p class="dim">Wisdom has no record of how this ${what} was made.</p>`
  : x.sessions.map(s => `<div class="work"><span class="grow"><b>${esc(HARNESS[s.harness] ?? s.harness)}</b> <span class="small dim">${s.by ? `${esc(s.by)} · ` : ''}<code>${esc(s.id.slice(0, 8))}</code>${s.here ? '' : ' · not on the server'}</span></span><span class="row end-wrap">${s.lastPoint ? turnChips(x, [{ recorder: s.recorder, session: s.id, turn: s.lastPoint }], '◆ last point ') : '<span class="small dim">no turn</span>'}</span></div>`).join('') || '<p class="dim">No recorded session.</p>'}</div>`;
const newerNote = x => x.newer ? '<p class="amber small">Part of its record was written by a newer Wisdom than this server can read. Update the server to see it.</p>' : '';
const plusMinus = (added, removed) => `<span class="small mono"><span class="green">+${added}</span> <span class="red">−${removed}</span></span>`;
const sumUp = x => `<span class="grow"></span>${plusMinus(x.files.reduce((n, f) => n + f.added, 0), x.files.reduce((n, f) => n + f.removed, 0))}`;
// The first files are open; each draws its lines when it opens (see toggle).
const filesPart = x => `${x.files.map((f, i) => `<details class="file" data-file="${i}" ${i < 15 && f.patch && f.patch.length < 60_000 ? 'open' : ''}><summary><span class="mono">${f.previous ? `${esc(f.previous)} → ` : ''}${esc(f.path)}</span><span class="small dim">${esc(plain(f.status))}</span>${x.recorded && f.unexplained ? `<span class="pill amber" title="No recorded step made ${f.unexplained} of ${f.pieces}">${f.unexplained === f.pieces ? 'not recorded' : 'partly recorded'}</span>` : ''}<span class="grow"></span>${f.turns.length ? `<span class="row">${turnChips(x, f.turns, 'Why? ')}</span>` : ''}${plusMinus(f.added, f.removed)}</summary><div class="patch"></div></details>`).join('') || '<div class="card"><p class="dim">It changes no file.</p></div>'}
  ${x.moreFiles ? `<p class="small dim">There are more files than are listed here. See the rest on ${esc(state.me.host)}.</p>` : ''}`;
/** A patch with its line numbers, before and after. */
function linesOf(patch) {
  let before = 0, after = 0;
  return `<div class="lines">${patch.split('\n').map(line => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line), sign = line[0], text = esc(line.slice(1));
    if (hunk) { before = Number(hunk[1]); after = Number(hunk[2]); return `<div class="hunk">${esc(line)}</div>`; }
    if (sign === '+') return `<div class="plus"><i></i><i>${after++}</i><b>+</b><span>${text}</span></div>`;
    if (sign === '-') return `<div class="minus"><i>${before++}</i><i></i><b>−</b><span>${text}</span></div>`;
    if (sign === '\\') return `<div><i></i><i></i><b></b><span class="dim">${esc(line)}</span></div>`;
    return `<div><i>${before++}</i><i>${after++}</i><b></b><span>${text}</span></div>`;
  }).join('')}</div>`;
}
/** The tabs of one page, { id, name, icon, count, body }: changing one asks the server nothing. */
let parts = null;
function tabs(list, after) {
  parts = { list, after };
  if (!list.some(x => x.id === state.view)) state.view = list[0].id;
  return `<div id="tabs">${tabsHTML()}</div>`;
}
const tabsHTML = () => `<div class="tabs" role="tablist">${parts.list.map(x => `<button class="tab" role="tab" data-view="${x.id}" aria-selected="${x.id === state.view}">${icon(x.icon)}${x.name}${x.count === undefined ? '' : ` <span class="n">${x.count}</span>`}</button>`).join('')}${parts.after}</div>${parts.list.find(x => x.id === state.view).body()}`;
const sessionsPart = x => x.sessions.length ? `<div class="part"><p class="kick">Sessions behind it</p>${x.sessions.map(s => behindCard(s, x.work)).join('')}</div>` : '';

async function commitPage(sha, still) {
  const c = await api('GET', `${PROJECT()}/commits/${enc(sha)}`);
  if (!still()) return;
  c.work = `c/${c.sha}`;
  open = { files: c.files };
  document.title = `${c.subject} · Wisdom Server`;
  const body = c.message.split('\n').slice(1).join('\n').trim(), from = c.cameFrom;
  // The same commit as the lists have it, for the diagram.
  const one = { ...c, behind: c.sessions, sessions: c.sessions.length, partly: c.files.some(f => f.unexplained), ...(from ? { from: from.from, weak: from.weak } : {}) };
  shell(`${crumbs('#home', 'Home', `commit ${c.sha.slice(0, 7)}`)}
    <div class="card"><p class="kick">Commit <code>${esc(c.sha.slice(0, 10))}</code>${c.pull ? ` in <a class="link" href="${workLink(`r/${c.pull.number}`)}">#${c.pull.number} ${esc(c.pull.title)}</a>` : ''}</p><h1>${esc(c.subject)}</h1>
      <p class="row small">${face(c.author || '?')}<b>${esc(c.author)}</b><span class="dim">committed ${when(c.at)}${onHost(c.url)}</span><span class="grow"></span>${standing(one)}</p>
      ${body ? `<div class="text said">${rich(body)}</div>` : ''}
      ${from ? `<p class="small dim">${HOW[from.how] ?? 'Made from'} ${from.from.slice(0, 8).map(x => `<a class="link" href="${workLink(`c/${x}`)}"><code>${esc(x.slice(0, 7))}</code></a>`).join(', ')}${from.from.length > 8 ? ` and ${from.from.length - 8} more` : ''}${from.pr && !c.pull ? `, pull request #${from.pr}` : ''}${from.weak ? ', matched by its content' : ''}</p>` : ''}
      ${c.became ? `<p class="small dim">Became ${c.became.map(x => `<a class="link" href="${workLink(`c/${x}`)}"><code>${esc(x.slice(0, 7))}</code></a>`).join(', ')}</p>` : ''}
      ${newerNote(c)}</div>
    ${c.sessions.length ? mapCard('Where it came from', 'This commit, and where each session stood when it was made · click anything', diagram(c.work, [one], { lanes: true, sessions: c.sessions })) : ''}
    ${tabs([
      { id: 'files', name: 'Files changed', icon: 'file', count: c.files.length, body: () => filesPart(c) },
      { id: 'sessions', name: 'Sessions', icon: 'eye', count: c.sessions.length, body: () => madeIn(c, 'commit') },
      ...c.guides.length ? [{ id: 'guide', name: 'Guide', icon: 'note', body: () => c.guides.map(g => `<div class="card">${g.of === c.sha ? '' : `<h2>Of ${esc(g.subject)}</h2>`}<div class="text">${cited(rich(g.text), c)}</div><p class="small dim">Written by ${esc(g.writer || 'Wisdom')}${g.problems.length ? ` · <span class="amber">its check found ${plural(g.problems.length, 'problem')}</span>` : ''}</p></div>`).join('') }] : [],
    ], sumUp(c))}`, 'home', sessionsPart(c) || help('Commit', 'No session to open here', 'Wisdom has no record of how this commit was made.'));
}

/** A PR intent's [t2–t8 74387cab] lead to that session, opened at the first of those turns. */
const citedRanges = (html, x) => html.replace(/\[t(\d+)(?:\s*[–-]\s*t?(\d+))?\s+([A-Za-z0-9][\w.-]{3,})\]/g, (text, from, to, start) => {
  const found = x.sessions.filter(y => y.here && y.id.startsWith(start));
  return new Set(found.map(y => y.id)).size === 1 ? `<a class="link" href="${workLink(x.work, { recorder: found[0].recorder, session: found[0].id, turn: from })}">${text}</a>` : text;
});
/** The pull request's intent, read first; its author and reviewers add or change it. */
const prIntentCard = p => p.intent ? `<div class="card"><h2>Intent</h2><div class="text">${citedRanges(rich(p.intent.text), p)}</div>
    <p class="row small"><span class="dim">Accepted by ${esc(p.intent.by)} ${when(p.intent.at)}${p.intent.head ? ` at <code>${esc(p.intent.head.slice(0, 7))}</code>` : ''}</span>${p.intent.after ? `<span class="amber">${plural(p.intent.after, 'commit')} came after</span>` : p.intent.after === null ? '<span class="amber">The pull request no longer has the commit it was written at</span>' : ''}<span class="grow"></span>${p.mayAcceptIntent ? '<button class="btn" data-pr-intent>Edit</button>' : ''}</p></div>`
  : p.mayAcceptIntent && p.sessions.length ? `<div class="card"><p class="row"><span class="dim grow">No intent yet: what the whole pull request was for, citing the sessions behind it.</span><button class="btn main-btn" data-pr-intent>Add an intent</button></p></div>` : '';
/** Anyone may draft it (the pr-intent skill does); the author or a reviewer saves it here. */
function prIntentDialog() {
  const p = open.pull, example = p.sessions[0]?.id.slice(0, 8) ?? '74387cab';
  dialog(p.intent ? 'Edit the intent' : 'Add an intent', `<p class="small dim">What the whole pull request was for and what happened, in a session intent's sections. Each step cites a session and its turns, up to that session's last point: <code>[t2–t8 ${esc(example)}]</code>. Empty removes it.</p>
    <textarea class="field" id="pi-text" placeholder="## Goal&#10;…&#10;&#10;## What happened&#10;1. … [t1–t4 ${esc(example)}]&#10;&#10;## Outcome&#10;…">${esc(p.intent?.text ?? '')}</textarea>`, 'Save', async d => {
    const { intent } = await api('PUT', `${PROJECT()}/pulls/${p.number}/intent`, { text: $('#pi-text', d).value.trim() });
    return intent ? 'Intent saved.' : 'Intent removed.';
  }, { wide: true });
}

async function pullPage(number, still) {
  const [p, decided] = await Promise.all([api('GET', `${PROJECT()}/pulls/${number}`), decidedFor(number)]);
  if (!still()) return;
  p.work = `r/${p.number}`;
  open = { files: p.files, pull: p };
  document.title = `#${p.number} ${p.title} · Wisdom Server`;
  const shown = p.draft && p.state === 'open' ? 'draft' : p.state, known = p.commits.filter(c => c.recorded).length;
  shell(`${crumbs('#pulls', 'Pull requests', `#${p.number}`)}
    <h1 class="title">${esc(p.title)} <span class="dim">#${p.number}</span></h1>
    <div class="row under"><span class="standing ${shown}">${icon(p.state === 'merged' ? 'merged' : 'pull')}${shown[0].toUpperCase() + shown.slice(1)}</span><span><b>${esc(p.author || 'a deleted account')}</b> ${{ open: 'wants to merge', merged: 'merged', closed: 'wanted to merge' }[p.state]} ${plural(p.commits.length, 'commit')} into <span class="ref">${esc(p.into)}</span> from <span class="ref">${esc(p.from)}</span></span><span class="small dim">${when(p.at)}${onHost(p.url)}</span></div>
    ${tabs([
      { id: 'overview', name: 'Overview', icon: 'eye', body: () => `${prIntentCard(p)}<div class="card">${p.body.trim() ? `<div class="text">${rich(p.body)}</div>` : '<p class="dim">No description.</p>'}<p class="row small">${standing({ ...p, partly: p.commits.some(c => c.partly) })}<span class="dim">${known} of ${plural(p.commits.length, 'commit')} recorded</span></p>${newerNote(p)}</div>${p.commits.length ? mapCard('Commits and sessions', 'Each commit, and where each session stood when it was made · click anything', diagram(p.work, p.commits, { lanes: true, sessions: p.sessions })) : ''}` },
      { id: 'commits', name: 'Commits', icon: 'commit', count: p.commits.length, body: () => byDay(p.commits) },
      { id: 'files', name: 'Files changed', icon: 'file', count: p.files.length, body: () => filesPart(p) },
    ], sumUp(p))}`, 'pulls', `${sessionsPart(p)}${decided.length ? `<div class="part"><p class="kick">Decisions it carries out</p><div class="box">${decided.map(d => `<a class="turn-line" href="${decisionLink(state.project, d.ref)}"><code>${d.name}</code><span>${esc(d.title)}${d.open ? ' <span class="small amber">only proposed</span>' : ''}</span></a>`).join('')}</div>${p.state === 'open' && decided.some(d => d.open) ? '<p class="small dim">An owner who approves this code approves what is proposed with it, once this merges.</p>' : ''}</div>` : ''}
    ${p.checks ? `<div class="part"><p class="kick">Checks</p>${p.checks.map(c => `<div class="work"><span class="grow">${/^https?:/.test(c.url ?? '') ? `<a class="link" href="${esc(c.url)}" target="_blank" rel="noreferrer">${esc(c.name)}</a>` : esc(c.name)}</span><span class="small ${CHECKS[c.state][0]}">${c.state}</span></div>`).join('')}</div>` : ''}
    <div class="part"><p class="kick">Branch</p><span class="ref">${esc(p.from)}</span> → <span class="ref">${esc(p.into)}</span></div>`);
}

async function branchPage(name, still) {
  const b = await api('GET', `${PROJECT()}/branches/${enc(name)}`);
  if (!still()) return;
  b.work = `b/${enc(b.name)}`;
  open = { files: b.files };
  document.title = `${b.name} · Wisdom Server`;
  shell(`${crumbs('#branches', 'Branches', b.name)}
    <h1 class="title">${esc(b.name)}</h1>
    <div class="row under">${face(b.author || '?')}<b>${esc(b.author)}</b><span class="dim">updated ${when(b.at)} · ${apart(b)}, compared with <code>${esc(b.main)}</code></span><span class="grow"></span>${b.pull ? `<a class="pill" href="${workLink(`r/${b.pull.number}`)}">${pullIcon(b.pull)}#${b.pull.number} ${esc(cutTo(b.pull.title, 50))} ›</a>` : ''}</div>${newerNote(b)}
    ${b.commits.length ? `${mapCard('Commits and sessions', 'Each commit, and where each session stood when it was made · click anything', diagram(b.work, b.commits, { lanes: true, sessions: b.sessions }))}
      ${tabs([
        { id: 'commits', name: 'Commits', icon: 'commit', count: b.commits.length, body: () => byDay([...b.commits].reverse()) },
        { id: 'files', name: 'Files changed', icon: 'file', count: b.files.length, body: () => filesPart(b) },
        { id: 'sessions', name: 'Sessions', icon: 'eye', count: b.sessions.length, body: () => madeIn(b, 'branch') },
      ], sumUp(b))}` : `<div class="card"><p class="dim">Everything on it is on <code>${esc(b.main)}</code> too.</p></div>`}`, 'branches',
  `<p class="kick">Branch · ${esc(b.author)} · ${when(b.at)}</p>${b.commits.length ? `<p>${standing({ ...b, partly: b.commits.some(c => c.partly) })}</p>` : ''}${sessionsPart(b)}`);
}

const KINDS = {
  c: { path: 'commits', page: 'home', title: c => c.subject, tag: 'of this commit' },
  r: { path: 'pulls', page: 'pulls', title: p => `#${p.number} ${p.title}`, tag: 'of this pull request' },
  b: { path: 'branches', page: 'branches', title: b => b.name, tag: 'of this branch' },
};
/** A session behind a commit, a pull request or a branch, opened at one turn. */
async function workSessionPage(kind, id, recorder, session, turn, still) {
  const at = `${PROJECT()}/sessions/${enc(recorder)}/${enc(session)}`, of = KINDS[kind];
  const [x, s] = await Promise.all([api('GET', `${PROJECT()}/${of.path}/${enc(id)}`), api('GET', at)]);
  if (!still()) return;
  const title = of.title(x);
  open = { turns: s.turns, at };
  document.title = `Session behind ${title} · Wisdom Server`;
  const point = x.sessions.find(y => y.id === session && y.recorder === recorder)?.lastPoint;
  shell(`${crumbs(workLink(`${kind}/${enc(id)}`), cutTo(title, 50), `session ${session.slice(0, 8)}`)}
    <div class="card"><h1>${esc(s.turns[0]?.request.split('\n')[0].slice(0, 120) ?? 'Session')}</h1><p class="small dim">${[HARNESS[s.harness] ?? s.harness, s.by, plural(s.turns.length, 'turn'), s.pushedAt && `pushed ${when(s.pushedAt)}`].filter(Boolean).map(esc).join(' · ')} · <code>${esc(session)}</code></p></div>
    ${turnsCard(s.turns, point, of.tag, state.project)}`, of.page, help('Session', 'Request, steps, reply', 'Each turn opens to what was asked, the steps the agent took, and what it answered.', `<b>◆ last point ${of.tag}</b> is where this session stood when the work was made. Everything before it is its history: start there and read back. A tag such as <code>◆ 587a502</code> names a commit whose last point that turn is.`));
  const box = $(`[data-turn="${Number(turn)}"]`);
  if (box) { box.open = true; box.scrollIntoView({ block: 'start' }); }
}

// ---------- Search ----------
// What is asked is in the address, so a link to a search can be sent; whoever opens it finds what they may read.
const LEVELS = [['', 'All'], ['decision', 'Decisions'], ['pull', 'Pull requests'], ['commit', 'Commits'], ['session', 'Sessions'], ['turn', 'Turns'], ['change', 'Changes']];
const SINCE = [['', 'Any time'], ['7', 'Past week'], ['30', 'Past month'], ['90', 'Past 3 months'], ['365', 'Past year']];
const onSearch = () => /^#search(\?|$)/.test(location.hash);
const asked = () => onSearch() ? Object.fromEntries(new URLSearchParams(location.hash.slice(8))) : {};
const searchLink = of => `#search?${new URLSearchParams(Object.entries(of).filter(([, v]) => v))}`;
const seek = of => { const to = searchLink(of); if (to === location.hash) return show(); location.hash = to; };
let found = [], words = [];  // the results on screen, and the words that found them, as they are written there
let left = null;             // where the results stood when something was last clicked, for coming back
const hasPanel = () => innerWidth > 1150;

/** Where in its session a change was made, as Wisdom numbers it: t3/c2, a1/c2, t3 or outside. */
const placeIn = x => /\/([at]\d+(?:\/c\d+)?|outside)$/.exec(x.ref.slice(0, -(x.path.length + 1)))?.[1];
const turnOf = x => x.level === 'turn' ? /\/t(\d+)$/.exec(x.ref)?.[1] : x.turn;
/** The page of a session someone can open: their own or a shared one, or a copy that went with commits. */
const sessionAt = o => 'owner' in o ? `#s/${enc(o.owner)}/${enc(o.id)}` : `#k/${enc(o.repo)}/${enc(o.recorder)}/${enc(o.id)}`;
/** The page a result opens, at the place its words are; '' when there is none. */
function landing(x) {
  if (x.level === 'decision') return projects().some(r => r.repo === x.repo) ? decisionLink(x.repo, x.proposal ? `P-${x.proposal}` : x.ref.slice(2)) : '';
  if (x.level === 'pull' || x.level === 'commit') {
    if (!projects().some(r => r.repo === x.repo)) return '';
    return `#p/${enc(x.repo)}/${x.level === 'pull' ? `r/${x.ref.slice(1)}` : `c/${x.ref}${x.snippet?.where === 'guide' ? '/guide' : ''}`}`;
  }
  if (!x.open) return '';
  const at = sessionAt(x.open);
  const turn = x.level === 'session' ? undefined : turnOf(x), call = x.level === 'change' && /^(?:t\d+\/)?((?:a\d+\/)?c\d+)$/.exec(placeIn(x) ?? '')?.[1];
  return `${at}${turn ? `/t${turn}${call ? `/${call}` : ''}` : ''}`;
}
/** Where the API has the session a result is in. */
const readAt = ({ open: o }) => 'owner' in o ? `/v1/sessions/${enc(o.owner)}/${enc(o.id)}` : `/v1/repos/${enc(o.repo)}/sessions/${enc(o.recorder)}/${enc(o.id)}`;

const markedAt = (text, marks) => { let out = '', at = 0; for (const [from, to] of marks) if (from >= at) { out += `${esc(text.slice(at, from))}<mark>${esc(text.slice(from, to))}</mark>`; at = to; } return out + esc(text.slice(at)); };
// A short word counts only whole: `pr` is not in `private`.
const wordsPattern = () => words.length ? new RegExp(`(?<![\\p{L}\\p{N}])(${words.map(w => w.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&') + (w.length < 4 ? '(?![\\p{L}\\p{N}])' : '')).join('|')})`, 'giu') : /(?!)/g;
const marksIn = text => [...text.matchAll(wordsPattern())].map(m => [m.index, m.index + m[0].length]);
/** Marks the words in what is already drawn. */
function markIn(box) {
  const walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), texts = [];
  while (walk.nextNode()) texts.push(walk.currentNode);
  for (const node of texts) { const marks = marksIn(node.data); if (marks.length) { const span = document.createElement('span'); span.innerHTML = markedAt(node.data, marks); node.replaceWith(...span.childNodes); } }
}

const KIND = { decision: x => `Decision ${esc(x.ref)}`, pull: x => `Pull request ${esc(x.ref)}`, commit: x => `Commit <code>${esc(x.ref.slice(0, 7))}</code>`, session: () => 'Session', turn: x => `Turn ${esc(turnOf(x))}`, change: () => 'Change' };
const about = x => [x.level === 'pull' && x.state, x.level === 'decision' && (x.proposal ? `only proposed, in P-${x.proposal}` : x.state), x.level === 'session' && x.turns && plural(x.turns, 'turn'), x.level === 'change' && x.added !== undefined && `+${x.added} −${x.removed}`, x.git && `came in with git ${x.git}`,
  x.level === 'commit' && x.became && `now ${x.became.at(-1).slice(0, 7)}`, x.by, when(x.at), projects().length > 1 && x.repoName].filter(Boolean).map(esc).join(' · ');
const TITLES = ['title', 'subject', 'name', 'request', 'path'];
/** One result, or a match inside one. */
function hit(x, inside) {
  const to = landing(x), n = found.push(x) - 1, s = x.snippet, inTitle = s && TITLES.includes(s.where) && s.marks.every(([a, b]) => x.title.toLowerCase().includes(s.text.slice(a, b).toLowerCase()));
  const [open, close] = to ? [`<a class="hit ${inside ? 'in' : ''}" data-found="${n}" data-key="${esc(keyOf(x))}" href="${esc(to)}">`, '</a>'] : [`<div class="hit ${inside ? 'in' : ''}">`, '</div>'];
  return `${open}<span class="small dim"><b>${KIND[x.level](x)}</b> · ${about(x)}${to ? '' : ` · <span class="amber">${x.here === false ? 'not on the server' : 'cannot be opened here'}</span>`}</span>
    <span class="what ${x.level === 'change' ? 'mono' : ''}">${markedAt(x.title, marksIn(x.title))}</span>
    ${s && !inTitle ? `<span class="said-in small"><span class="dim">${esc(s.where)}:</span> <span class="${['code', 'command'].includes(s.where) ? 'mono' : ''}">${markedAt(s.text, s.marks)}</span></span>` : ''}
    ${x.without ? `<span class="small dim">Without: ${esc(x.without.join(', '))}</span>` : ''}${close}`;
}
const keyOf = x => `f/${x.level}/${x.repo ?? ''}/${x.ref}`;
const shortRef = ref => /^[0-9a-f]{40,}$/.test(ref) ? ref.slice(0, 7) : ref;
function group(x, q) {
  const inner = x.inside ?? [], more = !q.in && x.matches > inner.length + (x.snippet ? 1 : 0);
  return `<div class="box found">${hit(x)}${inner.map(y => hit(y, true)).join('')}${more ? `<p class="small dim more">${x.matches} matches · <a class="link" href="${esc(searchLink({ ...q, level: '', page: '', in: x.ref, repo: x.repo }))}">Search only in this ${{ pull: 'pull request', commit: 'commit', session: 'session', turn: 'turn' }[x.level]}</a></p>` : ''}</div>`;
}
async function searchPage(still) {
  const q = asked(), text = q.q?.trim() ?? '', page = Number(q.page) || 1, any = [text, q.in, q.file, q.by, q.since].some(Boolean);
  let answer, wrong = '';
  if (any) {
    const since = Number(q.since) > 0 ? new Date(Date.now() - Number(q.since) * 86400e3).toISOString() : '';
    const query = Object.entries({ q: text, in: q.in, repo: q.repo, file: q.file, by: q.by, level: q.level, since, page, per: 25 }).filter(([, v]) => v);
    try { answer = await api('GET', `/v1/search?${new URLSearchParams(query)}`); } catch (error) { if (error instanceof SignedOut) throw error; wrong = error.message; }
  }
  if (!still()) return;
  document.title = `${text || 'Search'} · Wisdom Server`;
  found = [];
  const items = answer?.items ?? [];
  words = [...new Set(items.flatMap(x => [x, ...x.inside ?? []]).flatMap(x => x.snippet?.marks.map(([a, b]) => x.snippet.text.slice(a, b).toLowerCase()) ?? []))].filter(w => w.length > 1).sort((a, b) => b.length - a.length);
  const narrowed = [q.in, q.repo, q.file, q.by, q.since, q.level].some(Boolean), go = (to, name, can) => can ? `<a class="link" href="${esc(searchLink({ ...q, page: String(to) }))}">${name}</a>` : `<span class="small dim">${name}</span>`;
  shell(`<div class="row bar"><h1>${text ? `Results for “${esc(cutTo(text, 120))}”` : 'Search'}</h1><span class="grow"></span><span class="small dim" role="status">${answer ? plural(answer.total, 'result') : ''}</span></div>
    <nav class="row bar" aria-label="Kind of result">${LEVELS.map(([k, name]) => `<a class="chip" ${(q.level ?? '') === k ? 'aria-current="true"' : ''} href="${esc(searchLink({ ...q, level: k, page: '' }))}">${name}</a>`).join('')}</nav>
    <div class="row bar" role="group" aria-label="Filters">
      <select class="field slim" data-seek="repo" aria-label="Project"><option value="">All projects</option>${projects().map(r => `<option value="${esc(r.repo)}" ${r.repo === q.repo ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
      <select class="field slim" data-seek="since" aria-label="Since">${SINCE.map(([v, name]) => `<option value="${v}" ${v === (q.since ?? '') ? 'selected' : ''}>${name}</option>`).join('')}</select>
      <input class="field slim" data-seek="by" placeholder="Anyone" aria-label="Who made it" value="${esc(q.by ?? '')}"><input class="field slim" data-seek="file" placeholder="Any file or folder" aria-label="File or folder" value="${esc(q.file ?? '')}">
      ${q.in ? `<span class="tag blue">Only in ${esc(shortRef(q.in))} <a class="link" href="${esc(searchLink({ ...q, in: '', page: '' }))}" aria-label="Search everywhere">×</a></span>` : ''}${narrowed ? `<a class="link" href="${esc(searchLink({ q: text }))}">Clear filters</a>` : ''}</div>
    ${answer?.silent ? `<p class="small amber">Some pull requests may be missing: ${esc(answer.silent)}</p>` : ''}
    ${items.length && answer.nowhere ? `<p class="small dim">In nothing you can read: ${esc(answer.nowhere.join(', '))}</p>` : ''}
    ${wrong ? `<div class="card empty"><b>Cannot search for that</b>${esc(wrong)}</div>`
    : !any ? '<div class="card empty"><b>Search everything you can read here</b>Pull requests, commits, sessions, turns and code changes, all at once.</div>'
    : items.length ? items.map(x => group(x, q)).join('')
    : `<div class="card empty"><b>Nothing you can read matches</b><p>${narrowed ? 'Try other words, or clear the filters.' : 'Try other words.'}</p>${text ? `<p class="small">Work that was not pushed is only on the computer it was done on. Search yours there:</p><p><code>wisdom glance --search "${esc(text.replace(/["`$\\]/g, ' ').trim())}"</code></p>` : ''}</div>`}
    ${answer?.pages > 1 ? `<div class="row pager"><span class="grow"></span>${go(page - 1, '‹ Previous', page > 1)}<span class="small">Page ${answer.page} of ${answer.pages}</span>${go(page + 1, 'Next ›', page < answer.pages)}</div>` : ''}`, 'search');
  // Back from a page a result opened: at the same place, with the same one open.
  if (left?.hash !== location.hash) return;
  const { key, top, scrolled } = left, n = key ? found.findIndex(x => keyOf(x) === key) : -1;
  $('#main').scrollTop = top;
  if (!hasPanel()) scrollTo(0, scrolled); else if (n >= 0) await peekFound(n);
}

/** A result in the panel, with its words marked. */
async function peekFound(n) {
  const x = found[n], key = keyOf(x), to = landing(x), where = x.snippet?.where;
  const top = `<p class="kick">${KIND[x.level](x)} · ${about(x)}</p><h2 class="${x.level === 'change' ? 'mono' : ''}">${esc(x.title)}</h2>`, full = `<p><a class="btn" href="${esc(to)}">Open the full page ›</a></p>`;
  if (!aside(key, `${top}${full}<p class="small dim">Loading…</p>`)) return;
  let body;
  try { body = await PEEKS[x.level](x, to); } catch (error) { if (error instanceof SignedOut) throw error; body = `<p class="error">${esc(error.message)}</p>`; }
  if (state.sel !== key) return;
  $('#panel').innerHTML = `${CLOSE}${top}${full}<div id="peek">${body}</div>`;
  markIn($('#peek'));
  const first = $(`#peek [data-where="${where}"] mark`) ?? $('#peek mark');
  const end = first && Math.min(innerHeight - 40, first.closest('pre')?.getBoundingClientRect().bottom ?? Infinity);
  if (first && first.getBoundingClientRect().bottom > end) first.scrollIntoView({ block: 'center' });
}
const partOf = (where, name, html) => html ? `<div class="part" data-where="${where}"><p class="kick">${name}</p><div class="text">${html}</div></div>` : '';
const commitLine = (repo, sha, subject, more = '') => `<a class="turn-line" href="#p/${enc(repo)}/c/${esc(sha)}"><code>${esc(sha.slice(0, 7))}</code><span class="one">${esc(subject)}</span>${more}</a>`;
/** The commits something went into, named as they are now. Without them the rest still shows. */
async function wentInto(x) {
  try {
    const { up } = await api('GET', `/v1/links?${new URLSearchParams({ of: x.ref, ...(x.repo ? { repo: x.repo } : {}) })}`), commits = up.items.filter(c => c.level === 'commit' && landing(c));
    return commits.length ? `<div class="part"><p class="kick">Went into</p><div class="box">${commits.map(c => commitLine(c.repo, c.became?.at(-1) ?? c.ref, c.title)).join('')}</div></div>` : '';
  } catch (error) { if (error instanceof SignedOut) throw error; return ''; }
}
const PEEKS = {
  async decision(x) {
    const d = await api('GET', `/v1/repos/${enc(x.repo)}/${x.proposal ? `proposals/${x.proposal}` : `decisions/${x.ref.slice(2)}`}`), text = x.proposal ? d.proposals.find(p => p.number === x.proposal).drafts.at(-1) : d.versions.at(-1) ?? d.proposals.at(-1).drafts.at(-1);
    return `<div class="part">${x.proposal ? '<p class="small amber">Only proposed: an owner has not approved it.</p>' : ''}${pointsOf(text, d.turns ?? [], x.repo)}${alsoSaid(text)}</div>`;
  },
  async pull(x) {
    const p = await api('GET', `/v1/repos/${enc(x.repo)}/pulls/${enc(x.ref.slice(1))}`);
    return `${partOf('intent', 'Intent', p.intent && rich(p.intent.text))}${partOf('description', 'Description', p.body.trim() && rich(p.body))}<div class="part"><p class="kick">${plural(p.commits.length, 'commit')}</p><div class="box">${p.commits.map(c => commitLine(x.repo, c.sha, c.subject)).join('')}</div></div>`;
  },
  async commit(x) {
    const c = await api('GET', `/v1/repos/${enc(x.repo)}/commits/${enc(x.ref)}`), rest = c.message.split('\n').slice(1).join('\n').trim();
    return `${c.became ? `<p class="small dim">Became ${c.became.map(s => `<a class="link" href="#p/${enc(x.repo)}/c/${esc(s)}"><code>${esc(s.slice(0, 7))}</code></a>`).join(', ')}</p>` : ''}${c.pull ? `<p><a class="link big" href="#p/${enc(x.repo)}/r/${c.pull.number}">#${c.pull.number} ${esc(c.pull.title)} ›</a></p>` : ''}
      ${partOf('message', 'Message', rest && rich(rest))}${c.guides.map(g => partOf('guide', 'Guide', rich(g.text))).join('')}
      ${c.sessions.length ? `<div class="part"><p class="kick">Sessions behind it</p><div class="box">${c.sessions.map(s => { const line = `<span class="one">${esc(HARNESS[s.harness] ?? s.harness)} <code>${esc(s.id.slice(0, 8))}</code></span><span class="small dim">${pointOf(s)}</span>`; return s.here ? `<a class="turn-line" href="#k/${enc(x.repo)}/${enc(s.recorder)}/${enc(s.id)}${s.lastPoint ? `/t${s.lastPoint}` : ''}">${line}</a>` : `<span class="turn-line">${line}<span class="small dim">not on the server</span></span>`; }).join('')}</div></div>` : ''}`;
  },
  async session(x, to) {
    const at = readAt(x), own = 'owner' in x.open, [s, { turns }] = await Promise.all([own ? api('GET', at) : undefined, api('GET', own ? `${at}/turns` : at)]);
    return `${partOf('intent', 'Intent', s?.intent && rich(s.intent.text))}<div class="part">${turnList(turns, undefined, t => `${to}/t${t.n}`, x.repo)}</div>`;
  },
  async turn(x) {
    const [t, into] = await Promise.all([api('GET', `${readAt(x)}/turns/${turnOf(x)}`), wentInto(x)]);
    return `${partOf('request', 'Request', rich(t.request))}${x.snippet?.where === 'command' ? partOf('command', 'Command', `<pre>${esc(x.snippet.text)}</pre>`) : ''}${partOf('reply', 'Reply', t.reply ? rich(t.reply) : '<p class="dim">No reply recorded.</p>')}${into}`;
  },
  async change(x) {
    const turn = turnOf(x), [t, into] = await Promise.all([turn ? api('GET', `${readAt(x)}/turns/${turn}`) : undefined, wentInto(x)]), place = placeIn(x), made = t?.changes.filter(c => c.path === x.path && c.position === place) ?? [];
    return `${partOf('code', 'What changed', made.map(c => `<pre>${c.patch ? diff(c.patch) : 'No patch recorded.'}</pre>`).join('') || '<p class="dim">Made outside any turn, so there is no request to show.</p>')}${partOf('request', `Asked in turn ${esc(turn)}`, t && rich(t.request))}${into}
      <div class="part"><a class="link" href="${esc(searchLink({ file: x.path, repo: x.repo }))}">Every recorded change of this file ›</a></div>`;
  },
};
$('#app').addEventListener('click', () => { if (onSearch()) left = { hash: location.hash, key: state.sel, top: $('#main')?.scrollTop ?? 0, scrolled: scrollY }; }, true);
$('#app').addEventListener('submit', e => { if (e.target.id !== 'seek') return; e.preventDefault(); const q = $('#q').value.trim(); if (q || onSearch()) seek({ ...asked(), q, page: '' }); });
document.addEventListener('keydown', e => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || $('#dialog').open || e.target.closest?.('input, textarea, select, [contenteditable]') || !$('#q')) return;
  e.preventDefault();
  $('#q').select();
});

// ---------- Decisions: read here, written and discussed by each person's own coding agent ----------
const decisionLink = (repo, ref) => `#p/${enc(repo)}/d/${ref}`;
const inFolder = name => name || 'no folder';
/** Who approves in a folder: those named for it, else those of the top. */
const ownersOf = (folders, name) => folders[name]?.length ? folders[name] : folders[''] ?? [];
const ownedBy = owners => owners.length ? `owned by ${owners.map(esc).join(', ')}` : '<span class="amber">nobody approves here yet</span>';
const DECIDED = { current: ['green', 'current'], proposed: ['amber', 'only proposed'], replaced: ['', 'replaced'], never: ['', 'never approved'] };
const decidedPill = d => `<span class="pill ${DECIDED[d.state][0]}">${DECIDED[d.state][1]}</span>`;
const promptButton = (prompt, name = 'Copy a prompt for my agent') => `<button class="btn" data-prompt="${esc(prompt)}">${name}</button>`;
const whatChanges = ({ title, added, changed, removed, replaces = [], restores = [] }) => [title && 'the question', added.length && `${plural(added.length, 'point')} added`, changed.length && `${plural(changed.length, 'point')} changed`, removed.length && `${plural(removed.length, 'point')} removed`, replaces.length && `replaces ${replaces.join(', ')}`, restores.length && `no longer replaces ${restores.join(', ')}`].filter(Boolean).join(', ') || 'nothing in its points';

const DECISION_TABS = { waiting: 'For you', current: 'Current', proposed: 'Proposed', past: 'Past' };
const importLink = (repo, id) => `#p/${enc(repo)}/i/${id}`;
const importRow = (repo, i) => `<div class="item" data-open="${importLink(repo, i.id)}"><span class="grow"><a class="name" href="${importLink(repo, i.id)}">${plural(i.decisions, 'decision')} to bring in</a><br><span class="small dim">${esc(i.by)}, ${when(i.at)} · draft ${i.draft}${i.state === 'approving' ? ' · <span class="amber">half approved</span>' : ''}</span></span>${i.mayApprove ? '<span class="pill amber">to approve</span>' : ''}</div>`;
/** A proposal in a list. `holds`: the version that holds now, 0 for none. */
function proposalRow(repo, p, decision, holds, mayApprove) {
  const to = decisionLink(repo, `P-${p.number}`), notes = [!holds && p.difference.replaces && `replaces ${p.difference.replaces.join(', ')}`, holds > p.base && 'needs a new draft', p.unanswered && (p.by === state.me.name ? `${plural(p.unanswered, 'question')} for you to answer` : `${plural(p.unanswered, 'question')} unanswered`)].filter(Boolean);
  return `<div class="item" data-open="${to}"><code class="num">P-${p.number}</code><span class="grow"><a class="name" href="${to}">${esc(p.title)}</a><br><span class="small dim">${holds ? `changes D-${decision}: ${esc(whatChanges(p.difference))}` : 'new'} · ${esc(p.by)}, ${when(p.at)}${notes.map(n => ` · <span class="amber">${n}</span>`).join('')}</span></span>${mayApprove && holds <= p.base ? '<span class="pill amber">to approve</span>' : ''}</div>`;
}
async function decisionsPage(still) {
  document.title = 'Decisions · Wisdom Server';
  if (!state.project) return noProject('Decisions', 'decisions');
  const [{ decisions }, { folders }, { imports }, { waiting }] = await Promise.all([api('GET', `${PROJECT()}/decisions?state=all`), api('GET', `${PROJECT()}/decision-folders`), api('GET', `${PROJECT()}/decision-imports`), api('GET', '/v1/decisions-waiting')]);
  if (!still()) return;
  const brought = imports.filter(i => i.state !== 'approved'), forYou = waiting.reduce((n, w) => n + w.proposals.length + w.imports.length, 0);
  state.decisions.tab ||= forYou ? 'waiting' : 'current';
  const all = {
    current: decisions.filter(d => d.state === 'current').map(d => ({ d })),
    proposed: decisions.flatMap(d => d.open.map(p => ({ d, p }))),
    past: decisions.filter(d => d.state === 'replaced' || d.state === 'never').map(d => ({ d })),
  };
  const names = [...new Set([...Object.keys(folders), ...decisions.map(d => d.folder)])].sort((a, b) => !a - !b || a.localeCompare(b));
  const { tab } = state.decisions, folder = names.includes(state.decisions.folder) ? state.decisions.folder : null;
  const shown = tab === 'waiting' ? [] : all[tab].filter(({ d }) => folder === null || d.folder === folder), count = { waiting: forYou, ...Object.fromEntries(Object.entries(all).map(([k, list]) => [k, list.length])) };
  count.proposed += brought.length;
  const row = ({ d, p }) => {
    if (p) return proposalRow(state.project, p, d.number, d.version?.n ?? 0, d.mayApprove);
    const to = decisionLink(state.project, d.number), v = d.version;
    return `<div class="item" data-open="${to}"><code class="num">D-${d.number}</code><span class="grow"><a class="name" href="${to}">${esc(v?.title ?? d.ended.at(-1)?.title ?? 'Never approved')}</a><br><span class="small dim">${
      v ? `${plural(v.points.length, 'point')} · version ${v.n}, approved by ${esc(v.approvedBy)} ${when(v.at)}${d.replacedBy ? ` · replaced by ${esc(d.replacedBy)}` : ''}` : d.ended.map(p => `P-${p.number} by ${esc(p.by)} was ${p.state === 'turned-down' ? 'turned down' : 'taken back'} ${when(p.at)}`).join(' · ') || 'Never approved'}</span></span>${d.open.length ? '<span class="pill amber">change proposed</span>' : ''}</div>`;
  };
  const box = (name, more, rows) => `<div class="box"><div class="head"><b>${esc(name)}</b><span class="small dim">${more}</span></div>${rows.join('')}</div>`;
  const boxes = tab === 'waiting' ? waiting.map(w => box(w.repoName, '', [...w.imports.map(i => importRow(w.repo, i)), ...w.proposals.map(p => proposalRow(w.repo, p, p.decision, p.version, p.mayApprove))]))
    : [...(tab === 'proposed' && brought.length ? [box('Brought in from elsewhere', 'approved all at once', brought.map(i => importRow(state.project, i)))] : []),
      ...names.map(n => [n, shown.filter(({ d }) => d.folder === n)]).filter(([, of]) => of.length).map(([n, of]) => box(inFolder(n), ownedBy(ownersOf(folders, n)), of.map(row)))];
  shell(`<div class="row bar"><h1>Decisions</h1><span class="grow"></span>${promptButton('Use the wisdom-decisions skill to propose a decision for this project. What we decided, and why: ', 'Copy a prompt to propose one')}</div>
    <div class="row bar"><div role="tablist">${Object.entries(DECISION_TABS).map(([k, name]) => `<button class="tab" role="tab" data-decided="${k}" aria-selected="${k === tab}">${name} <span class="n">${count[k]}</span></button>`).join('')}</div><span class="grow"></span>
      ${names.length > 1 && tab !== 'waiting' ? `<label class="small dim">Folder <select class="field slim" id="decision-folder"><option value="*">All</option>${names.map(n => `<option value="${esc(n)}" ${n === folder ? 'selected' : ''}>${esc(inFolder(n))}</option>`).join('')}</select></label>` : ''}</div>
    ${boxes.join('') || `<div class="card empty">${{ waiting: '<b>Nothing waits for you</b>Proposals you may approve show here, from every project you can read, and questions about your own.', proposed: '<b>Nothing is proposed</b>A proposal shows here until an owner approves it or turns it down.', past: '<b>Nothing here</b>Decisions that were replaced, or never approved, show here.', current: '<b>Nothing decided yet</b>Ask your coding agent to propose the first one, or to bring in the rules you have already.' }[tab]}</div>`}`, 'decisions');
}

let cites = [];  // the turns that sources on this page lead to
/** Where a point comes from. A turn this person cannot open says so, and nothing more of it. */
function sourceChip(source, turns, repo) {
  if ('note' in source) return `<span class="small dim">${esc(source.note)}</span>`;
  if ('proposal' in source) return `<a class="tag blue" href="${decisionLink(repo, `P-${source.proposal}`)}">an answer in P-${source.proposal}</a>`;
  const name = `t${source.turn} ${esc(source.session.slice(0, 8))}`, turn = turns.find(t => t.session === source.session && t.turn === source.turn);
  if (!turn) return `<span class="tag mono" title="You cannot open this session, or it is not on the server any more">${name}</span> <span class="small dim">not open to you</span>`;
  return `<a class="tag blue mono" data-cite="${cites.push(turn) - 1}" data-key="${esc(citeKey(turn))}" href="${esc(citeLink(turn))}">${name}</a>`;
}
const citeKey = t => `t/${t.session}/${t.turn}`;
const citeLink = t => `${sessionAt(t.open)}/t${t.turn}`;
const pointsOf = (text, turns, repo, marks = {}) => `<ol class="points">${text.points.map(p => `<li value="${p.id}">${marks[p.id] ? `<span class="tag ${marks[p.id][0]}">${marks[p.id][1]}</span> ` : ''}<span>${inline(p.text)}</span>
    <p class="small"><span class="dim">Why:</span> ${p.why ? inline(p.why) : '<span class="dim">no reason recorded</span>'}</p>
    <p class="row small">${p.sources.map(s => sourceChip(s, turns, repo)).join('') || '<span class="dim">No source</span>'}</p></li>`).join('')}</ol>`;
const alsoSaid = text => `${text.turnedDown?.length ? `<h3>Turned down</h3><ul class="text">${text.turnedDown.map(x => `<li>${inline(x)}</li>`).join('')}</ul>` : ''}${text.alsoKnownAs?.length ? `<p class="small dim">Also known as: ${esc(text.alsoKnownAs.join(', '))}</p>` : ''}`;
const RELATES = { replaces: ['Replaces', 'Replaced by'], 'relies-on': ['Relies on', 'Relied on by'], 'conflicts-with': ['Conflicts with', 'Conflicts with'] };

/** The pull requests a proposal goes with: those the version under it does not name. `over`: why one did not approve it. */
function withPulls(p, d) {
  const draft = p.drafts.at(-1), of = text => (text?.links ?? []).filter(l => l.type === 'carried-out-by').map(l => Number(l.to.slice(1))), before = of(d.versions[draft.base - 1]);
  return of(draft).filter(n => !before.includes(n)).map(n => ({ n, over: p.unmoved?.find(u => u.pull === n && u.draft === p.drafts.length) }));
}

/** `ref`: a decision's number, or `P-7` for a proposal, which opens the decision it is about. */
async function decisionPage(ref, still) {
  const repo = state.project, asked = /^P-/.test(ref) ? Number(ref.slice(2)) : 0;
  const [d, { folders }] = await Promise.all([api('GET', `${PROJECT()}/${asked ? `proposals/${asked}` : `decisions/${ref}`}`), api('GET', `${PROJECT()}/decision-folders`)]);
  const now = d.versions.at(-1), proposals = d.proposals.filter(p => p.state === 'open'), ended = d.proposals.filter(p => p.state === 'turned-down' || p.state === 'taken-back');
  const text = now ?? d.proposals.at(-1).drafts.at(-1), links = text.links.filter(l => l.type !== 'carried-out-by'), pulls = text.links.filter(l => l.type === 'carried-out-by');
  // Only the names of what it links to: without them the numbers still lead there.
  const named = links.length || d.replacedBy || proposals.some(p => p.difference.replaces || p.difference.restores) ? Object.fromEntries((await api('GET', `${PROJECT()}/decisions?state=all`)).decisions.map(x => [`D-${x.number}`, x.version?.title ?? x.open[0]?.title])) : {};
  if (!still()) return;
  cites = [];
  document.title = `D-${d.number} ${text.title} · Wisdom Server`;
  const turns = d.turns ?? [], other = (label, to, title, more = '') => `<div class="work"><span class="small dim relation">${label}</span><span class="grow"><a class="link big" href="${decisionLink(repo, to.replace(/^D-/, ''))}">${esc(to)}${title ? ` ${esc(title)}` : ''}</a>${more}</span></div>`;
  const related = [...links.map(l => other(RELATES[l.type][0], l.to, named[l.to])),
    ...d.linkedFrom.map(l => other(RELATES[l.type][1], l.proposal ? `P-${l.proposal}` : l.from, l.title, l.proposal ? ` <span class="small amber">only proposed, for ${esc(l.from)}</span>` : '')),
    ...pulls.map(l => `<div class="work"><span class="small dim relation">Carried out by</span><span class="grow"><a class="link big" href="#p/${enc(repo)}/r/${esc(l.to.slice(1))}">Pull request ${esc(l.to)}</a></span></div>`)];
  const said = q => `<li><b>${esc(q.by)}</b> <span class="small dim">asked ${when(q.at)}</span><div class="text">${rich(q.text)}</div>${q.answer ? `<div class="asked text"><span class="small dim">${esc(q.answer.by)} answered ${when(q.answer.at)}</span>${rich(q.answer.text)}</div>` : '<p class="small amber">No answer yet</p>'}</li>`;
  const proposal = p => {
    const draft = p.drafts.at(-1), was = now ? p.difference : undefined, marks = !was ? {} : Object.fromEntries([...was.added.map(n => [n, ['green', 'new']]), ...was.changed.map(n => [n, ['amber', 'changed']])]);
    const gone = was?.removed.map(n => now.points.find(x => x.id === n)).filter(Boolean) ?? [];
    return `<div class="card note" id="P-${p.number}"><div class="row"><h2>P-${p.number} ${now ? 'would change this' : 'proposes this'}</h2><span class="grow"></span><span class="small dim">${esc(p.by)}, ${when(p.at)} · draft ${p.drafts.length}</span></div>
      ${now ? `<p class="small">Not decided. It would change: ${esc(whatChanges(p.difference))}.</p>` : '<p class="small">Not decided: nothing here holds until an owner approves it.</p>'}
      ${withPulls(p, d).map(({ n, over }) => `<p class="small"><a class="link big" href="#p/${enc(repo)}/r/${n}">Pull request #${n}</a> ${over ? `<span class="amber">${esc(over.why)}, so this waits for an owner.</span>` : 'carries it out: when that merges, an owner who approved the code has approved this too.'}</p>`).join('')}
      ${warned((p.difference.replaces ?? []).map(x => `Once approved, <a class="link" href="${decisionLink(repo, x.slice(2))}">${esc(x)}${named[x] ? ` ${esc(named[x])}` : ''}</a> does not hold any more. Read it before you decide.`))}
      ${draft.considered.filter(c => c.why).map(c => `<p class="small ${c.as === 'conflicts-with' ? 'amber' : 'dim'}">${c.as === 'unrelated' ? 'Close to, but unrelated:' : RELATES[c.as][0]} <a class="link" href="${decisionLink(repo, c.decision)}">D-${c.decision}</a>: ${inline(c.why)}</p>`).join('')}
      ${draft.title !== text.title ? `<h3>${esc(draft.title)}</h3>` : ''}${pointsOf(draft, turns, repo, marks)}
      ${gone.length ? `<h3>Removed</h3><ul class="text">${gone.map(x => `<li><s>${inline(x.text)}</s></li>`).join('')}</ul>` : ''}${alsoSaid(draft)}
      ${p.questions.length ? `<h3>Questions</h3><ul class="questions">${p.questions.map(said).join('')}</ul>` : ''}${acting(p, draft)}</div>`;
  };
  // What this person can do about it. The server decides again when they press.
  const acting = (p, draft) => {
    const behind = (now?.n ?? 0) > draft.base, asks = p.questions.some(q => !q.answer), own = p.by === state.me.name;
    if (d.mayApprove) judged.set(p.number, { d, p, draft, turns, named, folder: inFolder(d.folder) });
    return `${behind ? `<p class="small amber">It was written on version ${draft.base}, and version ${now.n} holds now. It cannot be approved until ${own ? 'you send' : `${esc(p.by)} sends`} a new draft. Since then: ${esc(d.versions.slice(draft.base).map(v => `version ${v.n}, ${whatChanges(v.difference)}`).join('; '))}.</p>` : ''}
      ${d.mayApprove || (own && asks) ? `<div class="foot">${own && asks ? promptButton(`Use the wisdom-decisions skill on P-${p.number} ("${draft.title}"). Read the questions on it and answer them with me. What I think: `, 'Copy a prompt to answer') : ''}${d.mayApprove ? `<button class="btn" data-turn-down="${p.number}">Turn down…</button>${behind ? '' : `<button class="btn main-btn" data-approve="${p.number}">Approve…</button>`}` : ''}</div>` : ''}`;
  };
  judged.clear();
  shell(`${crumbs('#decisions', 'Decisions', `D-${d.number}`)}
    <h1 class="title">${esc(text.title)} <span class="dim whole">D-${d.number}</span></h1>
    <div class="row under">${decidedPill(d)}<span class="small dim">${now ? `version ${now.n}, by ${esc(now.by)}, approved by ${esc(now.approvedBy)}${now.pull ? ` with pull request #${now.pull}` : ''} ${when(now.at)}${now.unanswered ? ` with ${plural(now.unanswered, 'question')} unanswered` : ''} · ` : ''}${esc(inFolder(d.folder))}, ${ownedBy(ownersOf(folders, d.folder))}</span></div>
    ${d.replacedBy ? `<div class="card note"><b>This does not hold any more</b><p>Replaced by <a class="link big" href="${decisionLink(repo, d.replacedBy.slice(2))}">${esc(d.replacedBy)} ${esc(named[d.replacedBy] ?? '')} ›</a></p></div>` : ''}
    ${now && proposals.length ? `<p class="small amber">${proposals.length === 1 ? 'A change is' : `${proposals.length} changes are`} proposed, <button class="link" data-see="P-${proposals[0].number}">shown below</button></p>` : ''}
    ${now ? `<div class="card">${pointsOf(now, turns, repo)}${alsoSaid(now)}</div>` : ''}
    ${proposals.map(proposal).join('')}
    ${related.length ? `<div class="card"><h2>Related</h2>${related.join('')}</div>` : ''}
    ${d.versions.length || ended.length ? `<div class="card"><h2>History</h2>${[...d.versions].reverse().map(v => `<details><summary><span class="num mono">v${v.n}</span><span class="one">${v.n === 1 ? (v.import ? 'Brought in from elsewhere' : 'First decided') : `Changed: ${esc(whatChanges(v.difference))}`}</span><span class="small dim">${esc(v.approvedBy)}${v.pull ? ` with #${v.pull}` : ''}, ${when(v.at)}</span></summary><div class="turn"><b>${esc(v.title)}</b>${pointsOf(v, turns, repo)}</div></details>`).join('')}
      ${ended.map(p => `<details id="P-${p.number}"><summary><span class="num mono">P-${p.number}</span><span class="one">${p.state === 'turned-down' ? 'Turned down' : 'Taken back'}${p.ended?.reason ? `: ${esc(p.ended.reason)}` : ''}</span><span class="small dim">${esc(p.ended?.by ?? p.by)}, ${when(p.ended?.at ?? p.at)}</span></summary><div class="turn"><b>${esc(p.drafts.at(-1).title)}</b>${pointsOf(p.drafts.at(-1), turns, repo)}</div></details>`).join('')}</div>` : ''}`, 'decisions',
  `<p class="kick">Decision D-${d.number}</p><h2>Check it at its source</h2><p class="small dim">Hover a turn such as <code>t30 d49ef98a</code> to see who said it. Click it to read the turn here.</p>
    <div class="part"><p class="small dim">To discuss or change it, use your own coding agent.</p>${promptButton(`Use the wisdom-decisions skill on D-${d.number} ("${text.title}"). Read it with its sources first. What I want to discuss or change: `)}</div>`);
  if (asked) $(`#P-${asked}`)?.scrollIntoView({ block: 'start' });
}

const judged = new Map();  // the open proposals on screen that this person may approve, as they read them
/** What to know before approving these points: turns that this person cannot open, and points that name no source. */
function unchecked(points, turns) {
  const opens = new Set(turns.map(citeKey)), shut = points.filter(p => p.sources.some(s => 'session' in s && !opens.has(citeKey(s)))).length, bare = points.filter(p => !p.sources.length).length, are = n => `${plural(n, 'point')} ${n === 1 ? 'cites' : 'cite'}`;
  return [shut && `${are(shut)} a turn you cannot open.`, bare && `${are(bare)} no source.`].filter(Boolean);
}
const warned = list => list.map(w => `<p class="amber">${w}</p>`).join('');
function approveDialog(number) {
  const { d, p, draft, turns, named, folder } = judged.get(Number(number)), next = d.versions.length + 1, ends = p.difference.replaces ?? [], back = p.difference.restores ?? [], open = p.questions.filter(q => !q.answer).length, name = x => `<b>${esc(x)}</b>${named[x] ? ` ${esc(named[x])}` : ''}`;
  dialog(`Approve P-${p.number}?`, `<p><b>${esc(draft.title)}</b></p><p>${next > 1 ? `Version ${next} of D-${d.number} holds from now on.` : `It becomes a decision, D-${d.number}, and holds from now on.`} Your name stays on it as who approved.</p>${warned([
    ...ends.map(x => `${name(x)} is replaced: it does not hold any more.`), ...back.map(x => `${name(x)} holds again.`),
    ...(open ? [`${plural(open, 'question')} ${open === 1 ? 'has' : 'have'} no answer yet. The version will say so.`] : []), ...unchecked(draft.points, turns)])}
    <p class="small dim">Draft ${p.drafts.length}, in ${esc(folder)}. If a newer one was sent meanwhile, nothing is approved.</p>`, 'Approve', async () => {
    const done = await api('POST', `${PROJECT()}/proposals/${p.number}/approve`, { draft: p.drafts.length });
    return `Approved. D-${done.number} is at version ${done.versions.length}.`;
  });
}
const turnDownDialog = number => {
  const { p, draft } = judged.get(Number(number));
  dialog(`Turn down P-${p.number}?`, `<p><b>${esc(draft.title)}</b></p><label class="up">Why<textarea class="field few" id="t-why" rows="3" maxlength="2000" required></textarea></label><p class="small dim">The reason is kept in the history, for whoever proposes this again.</p>`, 'Turn it down', async box => {
    await api('POST', `${PROJECT()}/proposals/${p.number}/turn-down`, { reason: $('#t-why', box).value });
    return `P-${p.number} is turned down.`;
  }, { bad: true });
};

let brought = null;  // the import on screen, as this person reads it
/** What a team had decided already, read whole and approved at once. */
async function importPage(id, still) {
  const repo = state.project, i = await api('GET', `${PROJECT()}/decision-imports/${enc(id)}`);
  if (!still()) return;
  cites = [];
  brought = i;
  const turns = i.turns ?? [], many = plural(i.decisions.length || i.made?.length || 0, 'decision'), folders = [...new Set(i.decisions.map(d => d.folder))], fresh = i.decisions.filter(d => !d.already).length;
  document.title = `${many} to bring in · Wisdom Server`;
  const near = c => `Close to ${c.to ? `<a class="link" href="${decisionLink(repo, c.to.slice(2))}">${esc(c.to)}</a>` : `<button class="link" data-see="I-${c.item}">number ${c.item} here</button>`}, ${esc(c.title)}: compare ${c.points.length === 1 ? 'point' : 'points'} ${c.points.join(', ')}.`;
  const one = (d, n) => `<div class="card" id="I-${n}"><div class="row"><h2><span class="dim">${n}.</span> ${esc(d.title)}</h2><span class="grow"></span><span class="small dim">${esc(inFolder(d.folder))}</span></div>
    ${d.already ? `<p class="small dim">Here already, word for word, as <a class="link" href="${decisionLink(repo, d.already.slice(2))}">${esc(d.already)}</a>. It is not made again.</p>` : ''}${d.close.map(c => `<p class="small amber">${near(c)}</p>`).join('')}
    ${pointsOf(d, turns, repo)}${alsoSaid(d)}${d.links.map(l => `<p class="small dim">Carried out by <a class="link" href="#p/${enc(repo)}/r/${esc(l.to.slice(1))}">pull request ${esc(l.to)}</a></p>`).join('')}</div>`;
  const button = i.mayApprove ? `<button class="btn main-btn" data-approve-import>${i.state === 'approving' ? 'Finish approving' : 'Approve all…'}</button>` : '';
  shell(`${crumbs('#decisions', 'Decisions', i.id)}<h1 class="title">${many} ${i.state === 'approved' ? 'brought in' : 'to bring in'}</h1>
    <div class="row under"><span class="pill ${i.state === 'approved' ? 'green' : 'amber'}">${{ open: 'only proposed', approving: 'half approved', approved: 'approved' }[i.state]}</span><span class="small dim">sent by ${esc(i.by)} ${when(i.at)}, draft ${i.draft}${i.approved ? ` · approved by ${esc(i.approved.by)} ${when(i.approved.at)}` : ''}</span></div>
    ${i.state === 'approved' ? `<div class="card"><p>Each one is a decision of its own now, with its own history.</p><p class="row">${(i.made ?? []).map(x => `<a class="tag blue" href="${decisionLink(repo, x.slice(2))}">${esc(x)}</a>`).join('') || '<span class="dim">All of them were here already.</span>'}</p></div>`
      : `<div class="card note"><div class="row"><span class="grow">${i.state === 'approving' ? '<b>Approving this stopped halfway</b><p>Approve it again to finish. Nothing is made twice.</p>' : `<b>Nothing here holds yet</b><p>${i.mayApprove ? 'Read all of it: one approval covers every decision below.' : 'Someone who owns every folder in it approves it, all at once.'}${fresh < i.decisions.length ? ` ${fresh} ${fresh === 1 ? 'is' : 'are'} new.` : ''}</p>`}</span>${button}</div></div>`}
    ${folders.map(f => i.decisions.map((d, n) => d.folder === f ? one(d, n + 1) : '').join('')).join('')}
    ${i.leftOut.length ? `<div class="card"><h2>Left out</h2><p class="small dim">What was in the files and is not brought in, and why.</p><ul class="text">${i.leftOut.map(x => `<li>${inline(x.text)} <span class="small dim">${inline(x.why)}</span></li>`).join('')}</ul></div>` : ''}
    ${button && i.decisions.length > 3 ? `<div class="row foot">${button}</div>` : ''}`, 'decisions',
  `<p class="kick">Bringing in</p><h2>What is in it</h2>${folders.map(f => `<div class="part"><p class="kick">${esc(inFolder(f))}</p>${i.decisions.map((d, n) => d.folder === f ? `<p class="small"><button class="link big" data-see="I-${n + 1}">${n + 1}. ${esc(d.title)}</button>${d.close.length ? ' <span class="amber">close to another</span>' : ''}</p>` : '').join('')}</div>`).join('')}
    ${i.state === 'open' ? `<div class="part"><p class="small dim">To group or word it otherwise, use your own coding agent.</p>${promptButton(`Use the wisdom-decisions skill on the import ${i.id}. Read it whole first. What I want to change in it: `)}</div>` : ''}`);
}
function approveImportDialog() {
  const i = brought, again = i.decisions.filter(d => d.already).length, close = i.decisions.filter(d => d.close.length).length, fresh = i.decisions.filter(d => !d.already);
  dialog(`Approve all ${i.decisions.length}?`, `<p>${plural(fresh.length, 'decision')} ${fresh.length === 1 ? 'holds' : 'hold'} from now on. Your name stays on each as who approved.</p>${again ? `<p>${again} ${again === 1 ? 'is' : 'are'} here already and not made again.</p>` : ''}
    ${warned([...(close ? [`${plural(close, 'decision')} ${close === 1 ? 'is' : 'are'} close to another one. If two disagree, settle that first.`] : []), ...unchecked(fresh.flatMap(d => d.points), i.turns ?? [])])}
    <p class="small dim">Draft ${i.draft}. If a newer one was sent meanwhile, nothing is approved.</p>`, 'Approve all', async () => {
    const done = await api('POST', `${PROJECT()}/decision-imports/${i.id}/approve`, { draft: i.draft });
    return `Approved. ${plural(done.made?.length ?? 0, 'decision')} brought in.`;
  });
}
async function peekCite(n) {
  const t = cites[n], key = citeKey(t), top = `<p class="kick">Turn ${t.turn} · ${[t.by, when(t.at)].filter(Boolean).map(esc).join(' · ')}</p><p><a class="btn" href="${esc(citeLink(t))}">Open the full session ›</a></p>`;
  if (!aside(key, `${top}<p class="small dim">Loading…</p>`)) return;
  let body;
  try { const x = await api('GET', `${readAt(t)}/turns/${t.turn}`); body = `${partOf('request', 'Request', rich(x.request))}${partOf('reply', 'Reply', x.reply ? rich(x.reply) : '<p class="dim">No reply recorded.</p>')}`; }
  catch (error) { if (error instanceof SignedOut) throw error; body = `<p class="error">${esc(error.message)}</p>`; }
  if (state.sel === key) $('#panel').innerHTML = `${CLOSE}${top}${body}`;
}
// Who said it, when, and their words, beside the source under the pointer or the keyboard.
const hover = $('#hover');
const unhover = () => { hover.hidden = true; };
function hoverCite(e) {
  const chip = e.target.closest?.('[data-cite]'), t = chip && cites[chip.dataset.cite];
  if (!t) return unhover();
  hover.innerHTML = `<p>${t.by ? `${face(t.by)}<b>${esc(t.by)}</b> ` : ''}<span class="small dim">${when(t.at)}</span></p><p class="said">“${esc(cutTo(t.request, 320))}”</p>`;
  hover.hidden = false;
  const at = chip.getBoundingClientRect(), box = hover.getBoundingClientRect(), below = at.bottom + 6 + box.height <= innerHeight;
  hover.style.left = `${Math.max(8, Math.min(at.left, innerWidth - box.width - 8))}px`;
  hover.style.top = `${below ? at.bottom + 6 : Math.max(8, at.top - box.height - 6)}px`;
}
$('#app').addEventListener('mouseover', hoverCite);
$('#app').addEventListener('focusin', hoverCite);
$('#app').addEventListener('mouseleave', unhover);
$('#app').addEventListener('click', unhover, true);
addEventListener('scroll', unhover, true);
addEventListener('hashchange', unhover);
document.addEventListener('keydown', e => { if (e.key === 'Escape') unhover(); });

/** The decisions a pull request carries out, and the proposals that go with it. Without them the rest of its page still shows. */
async function decidedFor(number) {
  try {
    return (await api('GET', `${PROJECT()}/decisions?state=all`)).decisions.flatMap(d => [...(d.state === 'current' && d.version.links.some(l => l.type === 'carried-out-by' && l.to === `#${number}`) ? [{ name: `D-${d.number}`, ref: d.number, title: d.version.title }] : []),
      ...d.open.filter(p => p.pulls?.includes(Number(number))).map(p => ({ name: `P-${p.number}`, ref: `P-${p.number}`, title: p.title, open: true }))]);
  }
  catch (error) { if (error instanceof SignedOut) throw error; return []; }
}

// ---------- Handoffs: seen only by the two people in them ----------
const STATES = { offered: ['amber', 'waiting'], accepting: ['amber', 'being accepted'], accepted: ['green', 'accepted'], declined: ['dim', 'declined'], withdrawn: ['dim', 'withdrawn'] };
const stateOf = h => `<span class="small ${STATES[h.state][0]}">${STATES[h.state][1]}</span>`;
const who = (h, name) => name === state.me.name ? 'you' : `${esc(name)}${h.gone.includes(name) ? ' <span class="dim">(left)</span>' : ''}`;
async function handoffsPage(still) {
  const { handoffs } = await api('GET', '/v1/handoffs');
  if (!still()) return;
  document.title = 'Handoffs · Wisdom Server';
  shell(`<div class="row bar"><h1>Handoffs</h1><span class="small dim">whole work, to a new owner</span><span class="grow"></span><a class="btn main-btn" href="#handoff-new">Hand off work</a></div>
    ${handoffs.length ? `<div class="box wide-table"><table class="sheet"><thead><tr><th>Work</th><th>From</th><th>To</th><th>Holds</th><th>State</th></tr></thead><tbody>${handoffs.map(h => `<tr><td><a class="link big" href="#h/${h.id}">${esc(h.name)}</a></td><td>${who(h, h.from)}</td><td>${who(h, h.to)}</td><td>${plural(h.sessions, 'session')}</td><td>${stateOf(h)} <span class="small dim">${when(h.at)}</span></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="card empty"><b>No handoffs</b>Give someone your work, every turn of it. They own it once they accept.</div>'}`, 'handoffs');
}

let held = null, order = '';  // the handoff on screen, and how it is ordered: pulls, sections, time, or '' for what suits it
const started = s => s.startedAt ?? s.pushedAt ?? '';
const GROUPS = { open: 'Active pull requests', merged: 'Merged', closed: 'Closed without merging', commits: 'In commits, no pull request', none: 'In no commit yet' };
function workRow(s, sort, pulls = []) {
  const name = s.name === null ? '<span class="dim">No longer shared with you</span>' : s.canRead ? `<a class="link big" href="#s/${enc(s.owner)}/${enc(s.id)}">${esc(s.name)}</a>` : `${esc(s.name)}`;
  return `<div class="work"><span class="grow">${name}${s.name === null ? '' : `<span class="small dim"> ${plural(s.turns, 'turn')} · ${started(s) ? new Date(started(s)).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''}${s.recordedBy !== s.owner ? ` · recorded by ${esc(s.recordedBy)}` : ''}${s.canRead ? '' : ' · opens once accepted'}</span>`}</span>${pulls.length ? `<span class="row end-wrap">${pulls.map(p => `<a class="tag ${PULL[p.state][0]}" href="#p/${enc(p.repo)}/r/${p.number}" title="${esc(p.title)}">#${p.number} ${p.state}</a>`).join('')}</span>` : ''}
    ${sort && held.sections.length ? `<select class="field slim" data-move="${esc(s.id)}" aria-label="Section for ${esc(s.name)}"><option value="">Not sorted</option>${held.sections.map(x => `<option value="${x.id}" ${x.id === s.section ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>` : ''}</div>`;
}
async function handoffPage(id, still) {
  const h = await api('GET', `/v1/handoffs/${enc(id)}`);
  if (!still()) return;
  if (held?.id !== h.id) order = '';
  held = h;
  const draw = by => { if (still()) drawHandoff(h, by); };
  if (!state.me.host || !h.items.length) return draw(null);
  draw(undefined);  // what is known now; the pull requests when GitHub has answered
  try { draw(await api('GET', `/v1/handoffs/${enc(id)}/pulls`)); }
  catch (error) { if (error instanceof SignedOut) throw error; draw({ groups: [], pulls: {}, silent: error.message }); }
}
/** `by`: the work by pull request; undefined while that is being looked up, null where there is no code host. */
function drawHandoff(h, by) {
  const on = order || (h.sections.length || by === null ? 'sections' : 'pulls'), pulls = by?.pulls ?? {};
  document.title = `${h.name} · Wisdom Server`;
  const mine = h.to === state.me.name, waiting = h.state === 'offered' || h.state === 'accepting', sort = mine && h.state === 'accepted';
  const sections = [...h.sections, { id: null, name: h.sections.length ? 'Not sorted' : 'Work' }];
  const body = !h.items.length ? '' : on === 'time' ? `<div class="card"><h2>Oldest first</h2>${[...h.items].sort((a, b) => started(a).localeCompare(started(b))).map(s => workRow(s, false, pulls[s.id])).join('')}</div>`
    : on === 'pulls' ? !by ? '<div class="card"><p class="dim">Looking up the pull requests…</p></div>' : `${by.silent ? `<p class="small amber">Without pull requests: ${esc(by.silent)}.</p>` : ''}${[...by.groups, { state: '', sessions: h.items.filter(s => !by.groups.some(g => g.sessions.includes(s.id))).map(s => s.id) }].filter(g => g.sessions.length).map(g => `<div class="card"><div class="row"><h2>${GROUPS[g.state] ?? 'Other work'}</h2><span class="small dim">${g.sessions.length}</span></div>${g.sessions.map(x => h.items.find(s => s.id === x)).filter(Boolean).map(s => workRow(s, sort, pulls[s.id])).join('')}</div>`).join('')}`
    : sections.map(x => { const own = h.items.filter(s => s.section === x.id);
      if (!own.length && !x.id) return '';
      return `<div class="card"><div class="row"><h2>${esc(x.name)}</h2><span class="small dim">${own.length}</span><span class="grow"></span>${sort && x.id ? `<button class="link" data-rename-section="${x.id}">Rename</button><button class="link red" data-remove-section="${x.id}">Remove section</button>` : ''}</div>${own.map(s => workRow(s, sort, pulls[s.id])).join('') || '<p class="small dim">Empty. Move work here from another section.</p>'}</div>`; }).join('');
  shell(`${crumbs('#handoffs', 'Handoffs', h.name)}
    <div class="card"><div class="row"><h1>${esc(h.name)}</h1><span class="grow"></span>${stateOf(h)}</div><p class="small dim">From ${who(h, h.from)} to ${who(h, h.to)} · ${when(h.at)}${h.project ? ` · the whole of ${esc(h.project.name)}` : ''}</p>${h.note ? `<div class="text">${rich(h.note)}</div>` : ''}
      ${waiting ? mine ? `<div class="row foot">${h.state === 'offered' ? '<button class="btn" data-decline>Decline</button>' : ''}<button class="btn main-btn" data-accept>Accept and own it</button></div>` : h.state === 'offered' ? '<div class="row foot"><button class="btn" data-withdraw>Withdraw</button></div>' : '' : ''}</div>
    ${h.items.length ? `<div class="row bar"><span class="pick" role="radiogroup" aria-label="Order">${[...by === null ? [] : [['pulls', 'Pull requests']], ['sections', 'Sections'], ['time', 'Oldest first']].map(([k, name]) => `<button role="radio" aria-checked="${k === on}" data-order="${k}">${name}</button>`).join('')}</span><span class="grow"></span>${sort && on === 'sections' ? '<button class="btn" data-add-section>New section</button>' : ''}</div>` : ''}
    ${body}${h.missing ? `<p class="small dim">${plural(h.missing, 'session')} no longer there.</p>` : ''}
    ${sort ? `<div class="card"><h2>Give it to your agent</h2><pre id="agent-line">${esc(`Use the wisdom-handoff skill on ${h.id}: read the work and tell me where it stands.`)}</pre><p class="row foot"><button class="btn" data-copy="agent-line">Copy</button></p></div>` : ''}`, 'handoffs');
}

let draft = null;
async function newHandoffPage(still) {
  const [{ sessions: free }, { teammates }] = await Promise.all([api('GET', '/v1/handoffs/ready'), api('GET', '/v1/teammates')]);
  if (!still()) return;
  draft = { free, whole: false };
  document.title = 'Hand off work · Wisdom Server';
  const repos = [...new Set(free.map(s => s.repo ?? ''))], projectsOf = repos.filter(Boolean);
  shell(`${crumbs('#handoffs', 'Handoffs', 'new')}<div class="row bar"><h1>Hand off work</h1></div>
    <form id="offer"><div class="card"><label class="up">To<select class="field" id="o-to" required><option value="">Choose a person</option>${teammates.map(n => `<option>${esc(n)}</option>`).join('')}</select></label>
      <label class="up">Name<input class="field" id="o-name" maxlength="80" placeholder="What the work is"></label><label class="up">Note, optional<input class="field" id="o-note" maxlength="1000" placeholder="What to pick up first"></label></div>
    ${projectsOf.length ? '<div class="row bar"><span class="pick" role="radiogroup" aria-label="How much"><button type="button" role="radio" aria-checked="true" data-whole="0">Pick the work</button><button type="button" role="radio" aria-checked="false" data-whole="1">A whole project</button></span></div>' : ''}
    <div class="card" id="o-whole" hidden><label class="up">Project<select class="field" id="o-project">${projectsOf.map(r => `<option value="${esc(r)}" ${r === state.project ? 'selected' : ''}>${esc(repoName(r))}</option>`).join('')}</select></label><div id="o-unseen"></div></div>
    <div id="o-pick">${repos.map(r => { const own = free.filter(s => (s.repo ?? '') === r); return `<div class="card"><div class="row"><h2 class="mono">${esc(repoName(r) || 'No repository')}</h2><span class="grow"></span><button class="link" type="button" data-pick-all="${esc(r)}">Pick all that others have seen</button></div>${own.map(s => `<label class="check"><input type="checkbox" name="pick" value="${esc(s.id)}"><span class="grow">${esc(s.name)}</span><span class="small ${s.unseen ? 'amber' : 'dim'}">${s.unseen ? 'only you have seen it' : plural(s.turns, 'turn')}</span></label>`).join('')}</div>`; }).join('') || '<div class="card empty"><b>You have no sessions to hand off</b></div>'}</div>
    <div class="row"><button class="btn main-btn">Offer it</button><span class="small dim" id="o-count">Nothing picked</span></div><p class="error" role="alert"></p><p class="small dim">They see the names and the note now, and every turn once they accept. It stays yours until then; afterwards you can still read it until they stop sharing.</p></form>`, 'handoffs');
}
const picked = () => [...document.querySelectorAll('#offer [name=pick]:checked')].map(i => i.value);
const countPicked = () => {
  let ids = picked();
  if (draft.whole) {
    const own = draft.free.filter(s => s.repo === $('#o-project').value), unseen = own.filter(s => s.unseen), box = $('#o-unseen');
    if (box.dataset.of !== $('#o-project').value) {
      box.dataset.of = $('#o-project').value;
      box.innerHTML = unseen.length ? `<label class="check"><input type="checkbox" id="o-also"><span class="grow">Also ${unseen.length === 1 ? 'the one' : `the ${unseen.length}`} only you have seen</span></label><details><summary class="small dim">See which</summary>${unseen.map(s => `<p class="small">${esc(s.name)}</p>`).join('')}</details>` : '';
    }
    ids = own.filter(s => !s.unseen || $('#o-also')?.checked).map(s => s.id);
  }
  const never = draft.free.filter(s => ids.includes(s.id) && s.unseen).length;
  $('#o-count').textContent = ids.length ? `${plural(ids.length, 'session')}, every turn${never ? ` · ${never} only you have seen` : ''}` : draft.whole ? 'Nothing there that others have seen' : 'Nothing picked';
};
$('#app').addEventListener('submit', async e => {
  if (e.target.id !== 'offer') return;
  e.preventDefault();
  const error = $('.error', e.target);
  error.textContent = '';
  if (!draft.whole && !picked().length) { error.textContent = 'Pick some work first.'; return; }
  try {
    const h = await api('POST', '/v1/handoffs', { to: $('#o-to').value, name: $('#o-name').value, note: $('#o-note').value, ...(draft.whole ? { project: $('#o-project').value, unseen: !!$('#o-also')?.checked } : { sessions: picked() }) });
    toast(`Offered to ${h.to}. It stays yours until they accept.`);
    location.hash = `#h/${h.id}`;
  } catch (x) { if (x instanceof SignedOut) failed(x); else error.textContent = x.message; }
});
const sectionDialog = s => dialog(s ? 'Rename section' : 'New section', `<label class="up">Name<input class="field" id="x-name" maxlength="60" required value="${esc(s?.name ?? '')}"></label>`, 'Save', async d => {
  const name = $('#x-name', d).value;
  await api('PATCH', `/v1/handoffs/${held.id}`, s ? { renameSection: { id: s.id, name } } : { addSection: name });
});

// ---------- Team: everyone sees it, an Admin changes it ----------
async function teamPage(still) {
  const admins = state.me.admin;
  const [{ team, repos = [] }, { removed }, { tokens } = {}, backup] = await Promise.all([api('GET', '/v1/team'), api('GET', '/v1/people/removed'), ...(admins ? [api('GET', '/v1/ci'), api('GET', '/v1/backups')] : [])]);
  if (!still()) return;
  Object.assign(state, { team, repos, removed });
  document.title = 'Team · Wisdom Server';
  const admin = state.me.admin, host = state.me.host;
  const reads = p => !p.repos ? '' : host ? (!p.github ? `Nothing until they connect ${host}` : p.canRead.length ? `${p.canRead.length} ${p.canRead.length === 1 ? 'repository' : 'repositories'}` : '<span class="amber">No repository</span>') : p.repos.includes('*') ? 'Every repository' : p.repos.length ? `${p.repos.length} ${p.repos.length === 1 ? 'repository' : 'repositories'}` : 'No repository';
  shell(`<div class="row bar"><h1>Team</h1><span class="grow"></span>${admin ? '<button class="btn main-btn" data-add-person>Add person</button>' : ''}</div>
    <div class="card wide-table"><table><thead><tr><th>Person</th><th>Role</th><th>Sessions</th><th>Shared with you</th>${admin ? '<th>Reads</th><th></th>' : ''}</tr></thead><tbody>${team.map(p => `<tr><td>${face(p.name)}${esc(p.name)}${p.name === state.me.name ? ' <span class="dim">(you)</span>' : ''}${p.github && p.github.login.toLowerCase() !== p.name ? ` <span class="small dim">${esc(p.github.login)}</span>` : ''}${p.leaving ? ' <span class="tag amber">leaving</span>' : ''}</td>
      <td><span class="tag ${p.admin ? 'blue' : ''}">${p.admin ? 'Admin' : 'Member'}</span></td><td>${p.sessions}</td><td>${p.name === state.me.name ? '<span class="dim">—</span>' : p.sharedWithYou}</td>
      ${admin ? `<td title="${esc((p.canRead ?? p.repos.filter(r => r !== '*')).join(', '))}">${reads(p)}</td><td class="right"><span class="row end"><button class="link" data-change-person="${esc(p.name)}">Change</button>${p.name === state.me.name ? '' : `<button class="link red" data-remove-person="${esc(p.name)}">Remove</button>`}</span></td>` : ''}</tr>`).join('')}</tbody></table></div>
    ${host ? `<div class="card wide-table"><div class="row"><h2>Repositories</h2><span class="grow"></span>${admin ? '<button class="link" data-connect-repo>Connect a repository</button>' : ''}</div>
      ${state.connected.length ? `<table><tbody>${state.connected.map(r => `<tr><td><b>${esc(r.name)}</b></td><td class="small dim">connected by ${esc(r.by)} ${when(r.at)}</td>${admin ? `<td class="right"><button class="link red" data-disconnect-repo="${esc(r.repo)}">Disconnect</button></td>` : ''}</tr>`).join('')}</tbody></table>` : `<p class="dim">${admin ? 'None is connected yet.' : 'None that you can read is connected.'}</p>`}
      <p class="small dim">${esc(host)} says who can read each one, asked again every 10 minutes.</p></div>` : ''}
    ${admin ? `<div class="card wide-table"><div class="row"><h2>CI tokens</h2><span class="grow"></span><button class="link" data-add-ci>New token</button></div>
      ${tokens.length ? `<table><tbody>${tokens.map(t => `<tr><td><b>${esc(t.repoName)}</b> ${esc(t.name)}</td><td class="small dim">made by ${esc(t.by)} ${when(t.at)}${t.works ? '' : `<div class="amber">Does not work: ${esc(t.by)} cannot read the repository now</div>`}</td><td class="right"><button class="link red" data-end-ci="${esc(t.id)}" data-what="${esc(`${t.name}, ${t.repoName}`)}">End</button></td></tr>`).join('')}</tbody></table>` : '<p class="dim">None yet. A CI job needs one to link merged commits to their sessions.</p>'}</div>
      <p class="small ${backup.on && !backup.failed ? 'dim' : 'amber'}">${!backup.on ? 'This server makes no backups.' : backup.failed ? `The last backup failed ${when(backup.failed.at)}: ${esc(backup.failed.why)}. ${backup.last ? `The one before it was made ${when(backup.last)}.` : 'There is no backup.'}` : backup.last ? `Backed up ${when(backup.last)}. Backups are kept ${plural(backup.days, 'day')}.` : 'The first backup is being made.'}</p>` : ''}
    ${removed.length ? `<div class="card wide-table"><h2>Removed people</h2><table><thead><tr><th>Person</th><th>Removed by</th><th>New owner of their work</th><th>When</th></tr></thead><tbody>${removed.map(r => `<tr><td>${face(r.name)}${esc(r.name)}</td><td>${esc(r.by)}</td><td>${Object.entries(r.owners).map(([who, n]) => `<div>${esc(who)}${who === r.by ? ' <span class="amber">(the same Admin)</span>' : ''} <span class="small dim">${plural(n.sessions, 'session')}, ${n.unshared} not shared before</span></div>`).join('') || '<span class="dim">They owned no sessions</span>'}</td><td class="small dim">${when(r.at)}</td></tr>`).join('')}</tbody></table></div>` : ''}`, 'team');
}

// ---------- Dialogs ----------
/** `save` runs on the main button; what it throws shows in the dialog, which stays open. */
function dialog(title, body, label, save, { bad, wide, also, cancel = true } = {}) {
  const d = $('#dialog');
  d.className = wide ? 'wide' : '';
  d.innerHTML = `<form method="dialog"><h2>${esc(title)}</h2>${body}<p class="error" role="alert"></p><div class="foot">${cancel ? '<button class="btn" type="button" data-close>Cancel</button>' : ''}${also ? `<button class="btn" type="button" data-also>${esc(also[0])}</button>` : ''}<button class="btn main-btn ${bad ? 'bad' : ''}">${esc(label)}</button></div></form>`;
  if (cancel) $('[data-close]', d).onclick = () => d.close();
  $('form', d).onsubmit = async e => {
    e.preventDefault();
    await finish(save);
  };
  const finish = async act => {
    const go = $('.main-btn', d);
    go.disabled = true;
    $('.error', d).textContent = '';
    try { const said = await act(d); d.close(); if (typeof said === 'string') toast(said); await show(); if (typeof said === 'function') said(); }
    catch (error) { if (error instanceof SignedOut) { d.close(); failed(error); } else { $('.error', d).textContent = error.message; go.disabled = false; } }
  };
  if (also) $('[data-also]', d).onclick = () => finish(also[1]);
  d.showModal();
}
const path = s => `/v1/sessions/${enc(s.id)}`;

async function shareDialog() {
  const { s } = open, { teammates } = await api('GET', `/v1/teammates${s.repo ? `?repo=${enc(s.repo)}` : ''}`);
  const free = teammates.filter(n => !s.sharedWith.includes(n));
  if (!free.length) return toast(teammates.length ? 'Everyone who can read its repository already has it.' : 'Nobody else here can read its repository.');
  dialog('Share this session', `<p class="small dim">They read every version, and new ones you push, until you stop sharing.</p>${free.map(n => `<label class="check"><input type="checkbox" value="${esc(n)}">${face(n)}${esc(n)}</label>`).join('')}`, 'Share', async d => {
    const names = [...d.querySelectorAll('input:checked')].map(i => i.value);
    if (!names.length) throw new Error('Choose at least one person.');
    await api('POST', `${path(s)}/share`, { with: names });
    return `Shared with ${names.join(', ')}.`;
  });
}
/** Which ones, by name: a filter may be hiding some of what is selected. */
const namesOf = ones => `<details class="quiet" ${ones.length <= 5 ? 'open' : ''}><summary>${plural(ones.length, 'session')}</summary><ul>${ones.map(s => `<li>${esc(cutTo(s.name, 80))}</li>`).join('')}</ul></details>`;
/** Who could read these: `names`, and `can(name, session)`. */
async function audience(ones) {
  const repos = [...new Set(ones.map(s => s.repo ?? ''))];
  const reads = new Map(await Promise.all(repos.map(async r => [r, (await api('GET', `/v1/teammates${r ? `?repo=${enc(r)}` : ''}`)).teammates])));
  return { can: (n, s) => reads.get(s.repo ?? '').includes(n), names: [...new Set([...reads.values()].flat())].sort() };
}
/** In the dialog on screen: which of the people ticked will not get which, said before it is done. */
function sayCannot(ones, can) {
  $('#dialog form').onchange = () => {
    const to = [...$('#dialog').querySelectorAll('input:checked')].map(i => i.value);
    $('#cannot').innerHTML = to.map(n => [n, ones.filter(s => !can(n, s))]).filter(([, not]) => not.length)
      .map(([n, not]) => `<p>${esc(n)} cannot read the repository of ${not.length === ones.length ? 'any of these' : `${not.slice(0, 5).map(s => `“${esc(cutTo(s.name, 50))}”`).join(', ')}${not.length > 5 ? ` and ${not.length - 5} more` : ''}`}, so will not get ${not.length === 1 ? 'it' : 'them'}.</p>`).join('');
  };
}
/** Send people a copy of their own, for good. `turns`: of the one session, to choose where it ends. */
async function copyDialog(ones, turns) {
  const { can, names } = await audience(ones);
  if (!names.length) return toast(ones.length === 1 ? 'Nobody else here can read its repository.' : 'Nobody else here can read their repositories.');
  const may = n => ones.filter(s => can(n, s)).length, one = ones.length === 1;
  dialog(one ? 'Send a copy' : `Send copies of ${ones.length} sessions`, `${one ? '' : namesOf(ones)}
    ${turns?.length > 1 ? `<label class="up">Up to<select class="field" id="c-turn">${turns.map(t => `<option value="${t.n}" ${t.n === turns.length ? 'selected' : ''}>t${t.n}${t.n === turns.length ? ' (latest)' : ''} · ${esc(cutTo(t.request.split('\n')[0], 60))}</option>`).join('')}</select></label><p class="small dim">Turns after it are not in the copy.</p>` : one ? (turns ? '' : '<p class="small dim">It goes up to its latest turn. To choose another, open the session\'s page.</p>') : '<p class="small dim">Each goes up to its latest turn.</p>'}
    ${names.map(n => `<label class="check"><input type="checkbox" value="${esc(n)}">${face(n)}${esc(n)} <span class="small dim">${may(n) < ones.length ? `can read ${may(n)} of ${ones.length}` : ''}</span></label>`).join('')}<div id="cannot" class="small amber" role="status"></div>
    <p><b>You cannot take ${one ? 'it' : 'them'} back.</b> <span class="small dim">${one ? 'The copy becomes' : 'The copies become'} theirs. What you do to yours later does not reach ${one ? 'it' : 'them'}.</span></p>`, one ? 'Send the copy' : 'Send the copies', async d => {
    const to = [...d.querySelectorAll('input:checked')].map(i => i.value), turn = $('#c-turn', d)?.value;
    if (!to.length) throw new Error('Choose at least one person.');
    const { sessions } = await api('POST', '/v1/sessions/copy', { sessions: ones.map(s => s.id), to, ...(turn && Number(turn) !== turns.length ? { turn: Number(turn) } : {}) });
    state.picked = null;
    const got = [...new Set(sessions.flatMap(s => s.to))], had = [...new Set(sessions.flatMap(s => s.already))];
    return got.length ? `Sent to ${got.join(', ')}.` : had.length ? `${had.join(', ')} already ${had.length === 1 ? 'has' : 'have'} ${one ? 'this copy' : 'these copies'}.` : 'Nothing was sent.';
  });
  sayCannot(ones, can);
}
/** Share what is selected. Whoever cannot read one's repository does not get that one: said before, not after. */
async function sharePickedDialog() {
  const ones = pickedOnes(), { can, names } = await audience(ones);
  if (!names.length) return toast('Nobody else here can read their repositories.');
  const has = n => ones.filter(s => s.sharedWith.includes(n)).length, may = n => ones.filter(s => can(n, s)).length;
  const note = n => has(n) === ones.length ? 'has them all' : [may(n) < ones.length && `can read ${may(n)} of ${ones.length}`, has(n) && `has ${has(n)}`].filter(Boolean).join(', ');
  dialog(`Share ${plural(ones.length, 'session')}`, `${namesOf(ones)}<p class="small dim">They read every version of each, and new ones you push, until you stop sharing.</p>${names.map(n => `<label class="check"><input type="checkbox" value="${esc(n)}" ${has(n) === ones.length ? 'disabled' : ''}>${face(n)}${esc(n)} <span class="small dim">${note(n)}</span></label>`).join('')}<div id="cannot" class="small amber" role="status"></div>`, 'Share', async d => {
    const to = [...d.querySelectorAll('input:checked')].map(i => i.value);
    if (!to.length) throw new Error('Choose at least one person.');
    const { sessions } = await api('POST', '/v1/sessions/share', { sessions: ones.map(s => s.id), with: to }), n = sessions.filter(s => s.with.length).length;
    state.picked = null;
    return n ? `Shared ${plural(n, 'session')} with ${to.join(', ')}.` : 'Nothing new was shared.';
  });
  sayCannot(ones, can);
}
function unsharePickedDialog() {
  const ones = pickedOnes().filter(s => s.sharedWith.length), names = [...new Set(ones.flatMap(s => s.sharedWith))].sort();
  dialog('Stop sharing', `${namesOf(ones)}<p class="small dim">They can no longer read them, from now on.</p>${names.map(n => `<label class="check"><input type="checkbox" value="${esc(n)}">${face(n)}${esc(n)} <span class="small dim">reads ${ones.filter(s => s.sharedWith.includes(n)).length} of the ${pickedOnes().length} selected</span></label>`).join('')}`, 'Stop sharing', async d => {
    const from = [...d.querySelectorAll('input:checked')].map(i => i.value);
    if (!from.length) throw new Error('Choose at least one person.');
    const { sessions } = await api('POST', '/v1/sessions/unshare', { sessions: ones.map(s => s.id), with: from });
    state.picked = null;
    return `${from.join(', ')} can no longer read ${plural(sessions.filter(s => s.without.length).length, 'session')}.`;
  }, { bad: true });
}
function editDialog() {
  const { s } = open;
  dialog('Edit session', `<label class="up">Name<input class="field" id="e-name" maxlength="120" value="${esc(s.named ? s.name : '')}" placeholder="${esc(s.name)}"></label>
    <label class="up">Tags, separated by commas<input class="field" id="e-tags" value="${esc(s.tags.join(', '))}"></label>
    <label class="up">Group<select class="field" id="e-group"><option value="">None</option>${state.groups.map(g => `<option value="${g.id}" ${g.id === s.group ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select></label>
    <label class="up">Intent<textarea class="field" id="e-intent" placeholder="## Goal&#10;…&#10;&#10;## Outcome&#10;…">${esc(s.intent?.text ?? '')}</textarea></label>`, 'Save', async d => {
    const now = { name: $('#e-name', d).value.trim(), tags: $('#e-tags', d).value.split(',').map(t => t.trim()).filter(Boolean), group: $('#e-group', d).value || null, intent: $('#e-intent', d).value.trim() };
    const was = { name: s.named ? s.name : '', tags: s.tags, group: s.group ?? null, intent: s.intent?.text ?? '' };
    const changed = Object.fromEntries(Object.entries(now).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k])));
    if (Object.keys(changed).length) await api('PATCH', path(s), changed);
  }, { wide: true });
}
function groupDialog(group) {
  dialog(group ? 'Rename group' : 'New group', `<label class="up">Name<input class="field" id="g-name" maxlength="60" required value="${esc(group?.name ?? '')}"></label><label class="up">What it is for, optional<input class="field" id="g-about" maxlength="200" value="${esc(group?.about ?? '')}"></label>`, 'Save', async d => {
    const body = { name: $('#g-name', d).value, about: $('#g-about', d).value };
    const g = group ? await api('PATCH', `/v1/groups/${group.id}`, body) : await api('POST', '/v1/groups', body);
    state.group = g.id;
  });
}

/** Shows a new token, once: the server keeps only its hash. */
function tokenDialog({ name, token }) {
  dialog(`Token for ${name}`, `<p>Give it to ${esc(name)} privately. It is shown only now.</p><pre id="new-token">${esc(token)}</pre><p class="small dim">They paste it here to sign in, or run <code>wisdom server login ${esc(location.origin)} --with-token</code></p>`, 'Done', async () => {}, { cancel: false, also: ['Copy', async () => { await navigator.clipboard.writeText(token); return () => { tokenDialog({ name, token }); toast('Copied.'); }; }] });
}
const reposField = (has = []) => {
  const known = [...new Set([...state.repos, ...has.filter(r => r !== '*')])];
  const { host } = state.me;
  return `<fieldset><legend>Repositories they can read</legend><label class="check"><input type="checkbox" id="p-all" ${has.includes('*') ? 'checked' : ''}>${host ? `Every one ${esc(host)} lets them read` : 'Every repository'}</label>${known.map(r => `<label class="check"><input type="checkbox" data-repo value="${esc(r)}" ${has.includes(r) ? 'checked' : ''}><span class="mono">${esc(repoName(r))}</span></label>`).join('')}
    ${host ? `<p class="small dim">Tick some instead to narrow it. Nobody reads here what they cannot read on ${esc(host)}.</p></fieldset>` : `<label class="up">Others, by the repoId in their wisdom-team.yaml<input class="field" id="p-more" placeholder="Separated by commas"></label><p class="small dim">Give only what they can read on the code host: sessions contain code.</p></fieldset>`}`;
};
const pickedRepos = d => $('#p-all', d).checked ? ['*'] : [...[...d.querySelectorAll('[data-repo]:checked')].map(i => i.value), ...($('#p-more', d)?.value ?? '').split(',').map(s => s.trim()).filter(Boolean)];
const roleField = admin => `<label class="up">Role<select class="field" id="p-role"><option value="">Member</option><option value="1" ${admin ? 'selected' : ''}>Admin</option></select></label>`;

const addPersonDialog = () => dialog('Add a person', `<label class="up">Name, in lower case<input class="field" id="p-name" maxlength="64" required autocomplete="off" placeholder="ravi"></label>${state.me.host ? `<label class="up">${esc(state.me.host)} username<input class="field" id="p-github" maxlength="64" required autocomplete="off"></label>` : ''}${roleField()}${reposField(state.me.host ? ['*'] : [])}`, 'Add', async d => {
  const github = $('#p-github', d)?.value.trim();
  const made = await api('POST', '/v1/people', { name: $('#p-name', d).value.trim(), admin: !!$('#p-role', d).value, repos: pickedRepos(d), ...(github ? { github } : {}) });
  if (github) return made.canRead.length ? `${made.name} can sign in now, and read ${made.canRead.join(', ')}.` : `${made.name} is added, but can read none of the connected repositories. Is ${made.github.login} the right account?`;
  return () => tokenDialog(made);
});
function changePersonDialog(name) {
  const p = state.team.find(x => x.name === name);
  dialog(`Change ${name}`, `${roleField(p.admin)}${reposField(p.repos)}`, 'Save', async d => {
    const now = { admin: !!$('#p-role', d).value, repos: pickedRepos(d).sort() };
    const changed = { ...(now.admin !== p.admin ? { admin: now.admin } : {}), ...(now.repos.join() !== [...p.repos].sort().join() ? { repos: now.repos } : {}) };
    if (!Object.keys(changed).length) return;
    const next = await api('PATCH', `/v1/people/${enc(name)}`, changed);
    if (name === state.me.name) state.me = next;
    return `${name} changed.`;
  }, { also: p.github ? ['Sign out everywhere', async () => { await api('POST', `/v1/people/${enc(name)}/sign-out`); return `${name} is signed out everywhere, and can sign in again.`; }] : ['New token…', async () => () => dialog(`New token for ${name}?`, '<p>Their old tokens stop working, and they are signed out everywhere.</p>', 'Make a new token', async () => { const made = await api('POST', `/v1/people/${enc(name)}/token`); return () => tokenDialog(made); }, { bad: true })] });
}
async function removePersonDialog(name) {
  const { groups, ciTokens, decisions } = await api('GET', `/v1/people/${enc(name)}/departure`), leaving = state.team.find(p => p.name === name)?.leaving;
  const total = groups.reduce((n, g) => n + g.sessions, 0), unshared = groups.reduce((n, g) => n + g.unshared, 0);
  // One owner for everything when someone can read all of it; otherwise one per repository.
  const forAll = groups.length ? groups[0].canOwn.filter(n => groups.every(g => g.canOwn.includes(n))) : [];
  const asks = !groups.length ? [] : forAll.length ? [{ label: `Who owns their ${plural(total, 'session')} now?`, canOwn: forAll }] : groups.map(g => ({ label: `${plural(g.sessions, 'session')} from ${g.repo ? repoName(g.repo) : 'no repository'}`, repo: g.repo, canOwn: g.canOwn }));
  dialog(`Remove ${name}?`, `<p>They lose access at once. ${total ? `Their sessions get a new owner; none is deleted.${unshared ? ` <span class="amber">${unshared === 1 ? '1 was' : `${unshared} were`} never shared, and the new owner can read ${unshared === 1 ? 'it' : 'them'}.</span>` : ''}` : 'They own no sessions here.'}</p>${ciTokens.length ? `<p class="amber">The CI tokens they made stop working too: ${esc(ciTokens.join(', '))}. Make new ones first.</p>` : ''}${decisions?.proposals ? `<p>${decisions.proposals === 1 ? 'Their open proposal is' : `Their ${decisions.proposals} open proposals are`} taken back. What is decided already stays.</p>` : ''}${decisions?.unowned.length ? `<p class="amber">Nobody can approve decisions any more in ${esc(decisions.unowned.map(u => `${u.folder || 'the top'} (${u.repoName})`).join(', '))}. Name another owner first.</p>` : ''}
    ${asks.map(a => `<label class="up">${esc(a.label)}${a.canOwn.length ? `<select class="field" data-owner="${esc(a.repo ?? '')}" required><option value="">Choose</option>${a.canOwn.map(n => `<option value="${esc(n)}">${esc(n)}${n === state.me.name ? ' (you)' : ''}</option>`).join('')}</select>` : '<span class="red"> Nobody else can read this repository. Give someone access first.</span>'}</label>`).join('')}
    <p class="small dim">The whole team sees who removed them and who owns the work now.</p>`, 'Remove', async d => {
    const to = [...d.querySelectorAll('[data-owner]')].map(s => ['to', s.dataset.owner ? `${s.dataset.owner}:${s.value}` : s.value]);
    await api('DELETE', `/v1/people/${enc(name)}?${new URLSearchParams(to)}`);
    return `${name} removed.`;
  }, { bad: true, also: [leaving ? 'They are staying' : 'Let them tidy up first', async () => { await api('PATCH', `/v1/people/${enc(name)}`, { leaving: !leaving }); return leaving ? `${name} is staying.` : `${name} keeps access until you remove them, and is told they are leaving.`; }] });
}

function addCiDialog() {
  const can = state.me.host ? state.connected.filter(r => r.reads).map(r => r.repo) : state.repos;
  dialog('New CI token', can.length ? `<label class="up">Repository<select class="field" id="c-repo">${can.map(r => `<option value="${esc(r)}" ${r === state.project ? 'selected' : ''}>${esc(repoName(r))}</option>`).join('')}</select></label><label class="up">Name<input class="field" id="c-name" maxlength="40" required value="CI"></label><p class="small dim">It reads this repository's team data and adds links to it, nothing else. It works while you can read the repository.</p>` : '<p>Connect a repository first.</p>', can.length ? 'Make the token' : 'Close', async d => {
    if (!can.length) return;
    const made = await api('POST', '/v1/ci', { repo: $('#c-repo', d).value, name: $('#c-name', d).value });
    return () => ciTokenDialog(made);
  }, { cancel: can.length > 0 });
}
function ciTokenDialog(made) {
  dialog(`CI token for ${made.repoName}`, `<p>Keep it as the repository's secret <code>WISDOM_SERVER_TOKEN</code>. It is shown only now.</p><pre id="new-token">${esc(made.token)}</pre>`, 'Done', async () => {}, { cancel: false, also: ['Copy', async () => { await navigator.clipboard.writeText(made.token); return () => { ciTokenDialog(made); toast('Copied.'); }; }] });
}
const endCiDialog = (id, what) => dialog('End this CI token?', `<p>${esc(what)}. Jobs that use it fail from now on.</p>`, 'End', async () => { await api('DELETE', `/v1/ci/${enc(id)}`); return 'The token no longer works.'; }, { bad: true });

async function connectRepoDialog() {
  const { available } = await api('GET', '/v1/connections/available');
  const { host } = state.me;
  if (!available.length) { dialog('Connect a repository', `<p>The ${esc(host)} App is installed on no other repository. Add one to it on ${esc(host)} first.</p>`, 'Close', async () => {}, { cancel: false }); return; }
  dialog('Connect a repository', `<label class="up">Repository<select class="field" id="r-name" required><option value="">Choose</option>${available.map(n => `<option>${esc(n)}</option>`).join('')}</select></label><p class="small dim">It must be in Wisdom team mode. Whoever can read it on ${esc(host)} can then read its sessions here.</p>`, 'Connect', async d => {
    const r = await api('POST', '/v1/connections', { name: $('#r-name', d).value });
    return `${r.name} connected.`;
  });
}

// ---------- A command line signing in: the person types the code it shows ----------
function laptopPage() {
  document.title = 'Sign in a computer · Wisdom Server';
  shell(`<div class="row bar"><h1>Sign in a computer</h1></div><form class="card" id="laptop"><label class="up">The code your terminal shows<input class="field code-field" id="l-code" maxlength="12" required autocomplete="off" placeholder="ABCD-EFGH"></label>
    <div class="row"><button class="btn main-btn">Continue</button></div><p class="error" role="alert"></p></form>`, '');
  $('#l-code').focus();
}
$('#app').addEventListener('submit', async e => {
  if (e.target.id !== 'laptop') return;
  e.preventDefault();
  const at = `/v1/laptops/${enc($('#l-code').value.replace(/[^A-Za-z]/g, '') || '-')}`;
  try {
    $('.error', e.target).textContent = '';
    const { laptop } = await api('GET', at);
    dialog(`Sign in ${laptop}?`, `<p>The command line there will act as you, ${esc(state.me.name)}, until you sign it out.</p><p class="small dim">Only go on if you just started this yourself. If someone sent you the code, cancel.</p>`, 'Sign it in', async () => { await api('POST', at); location.hash = '#sessions'; return `${laptop} is signed in.`; });
  } catch (error) { if (error instanceof SignedOut) failed(error); else $('.error', e.target).textContent = error.message; }
});

// ---------- What was clicked ----------
const LISTS = ['#home', '#pulls', '#branches', '#decisions'];
async function openProject(repo) {
  Object.assign(state, { project: repo, branch: '', search: '', page: 1, counts: {}, decisions: { tab: '', folder: null } });
  localStorage.setItem('project', repo);
  if (LISTS.includes(location.hash)) await show(); else location.hash = '#home';
}
const CLICKS = {
  themePick: v => { localStorage.setItem('theme', v); paint(); document.querySelectorAll('[data-theme-pick]').forEach(b => b.setAttribute('aria-checked', b.dataset.themePick === v)); },
  widen: (v, b) => { b.textContent = $('.shell').classList.toggle('wide') ? 'Restore' : 'Expand'; sizePanel(); },
  unpick: () => aside(null),
  back: v => { if (seen.length > 1) history.back(); else location.hash = v; },
  view: v => { state.view = v; $('#tabs').innerHTML = tabsHTML(); for (const map of document.querySelectorAll('#tabs .map')) mountMap(map); },
  peek: v => { const { behind } = rows.get(v); return behind?.length === 1 && behind[0].here ? peekSession({ ...behind[0], work: `c/${v}` }) : peekCommit(v); },
  turnsOf: v => peekSession(JSON.parse(v)),
  project: openProject,
  seeBranch: v => { Object.assign(state, { branch: v, page: 1 }); location.hash = '#home'; },
  signOut: async () => { await api('POST', '/v1/sign-out'); failed(new SignedOut()); },
  tab: v => { Object.assign(state, { tab: v, tag: '', picked: null }); sessionsPage(); },
  group: v => { state.group = v; sessionsPage(); },
  choose: () => { state.picked = state.picked ? null : new Set(); sessionsPage(); },
  pickShown: () => { const shown = listed(), all = shown.every(s => state.picked.has(s.id)); for (const s of shown) state.picked[all ? 'delete' : 'add'](s.id); redrawCards(); },
  copyPicked: () => copyDialog(pickedOnes()),
  sendCopy: () => copyDialog([open.s], open.turns),
  sharePicked: sharePickedDialog,
  unsharePicked: unsharePickedDialog,
  newGroup: () => groupDialog(),
  editGroup: () => groupDialog(state.groups.find(g => g.id === state.group)),
  deleteGroup: () => { const g = state.groups.find(x => x.id === state.group); dialog(`Delete ${g.name}?`, `<p>${g.sessions ? `${g.sessions === 1 ? 'The session in it stays' : `The ${g.sessions} sessions in it stay`}, ungrouped.` : 'It holds no sessions.'}</p>`, 'Delete group', async () => { await api('DELETE', `/v1/groups/${g.id}`); state.group = ''; return 'Group deleted.'; }, { bad: true }); },
  connectRepo: connectRepoDialog,
  disconnectRepo: v => dialog(`Disconnect ${repoName(v)}?`, '<p>Nobody but their owners reads its sessions until it is connected again. Nothing is deleted.</p>', 'Disconnect', async () => { await api('DELETE', `/v1/connections/${enc(v)}`); return 'Disconnected.'; }, { bad: true }),
  decided: v => { state.decisions.tab = v; return show(); },
  approve: approveDialog,
  turnDown: turnDownDialog,
  approveImport: approveImportDialog,
  see: v => $(`#${v}`)?.scrollIntoView({ block: 'start' }),
  prompt: async v => { await navigator.clipboard.writeText(v); toast('Copied. Paste it to your coding agent and finish the sentence.'); },
  pulls: v => { Object.assign(state, { pulls: v, page: 1 }); return show(); },
  toPage: v => { state.page = Number(v); return show(); },
  addPerson: addPersonDialog,
  addCi: addCiDialog,
  endCi: (v, b) => endCiDialog(v, b.dataset.what),
  changePerson: changePersonDialog,
  removePerson: removePersonDialog,
  order: v => { order = v; return show(); },
  whole: v => { draft.whole = v === '1'; document.querySelectorAll('[data-whole]').forEach(b => b.setAttribute('aria-checked', b.dataset.whole === v)); $('#o-pick').hidden = draft.whole; $('#o-whole').hidden = !draft.whole; $('#offer .error').textContent = ''; countPicked(); },
  addSection: () => sectionDialog(),
  renameSection: v => sectionDialog(held.sections.find(s => s.id === v)),
  removeSection: async v => { await api('PATCH', `/v1/handoffs/${held.id}`, { removeSection: v }); await show(); },
  accept: () => dialog('Accept this work?', `<p>You become the owner of ${plural(held.items.length, 'session')} from ${esc(held.from)}. They can still read ${held.items.length === 1 ? 'it' : 'them'} until you stop sharing.</p>`, 'Accept and own it', async () => { await api('POST', `/v1/handoffs/${held.id}/accept`); return 'Yours now.'; }),
  decline: async () => { await api('POST', `/v1/handoffs/${held.id}/decline`); toast('Declined. Nothing moved.'); await show(); },
  withdraw: async () => { await api('POST', `/v1/handoffs/${held.id}/withdraw`); toast('Withdrawn. It never left you.'); await show(); },
  pickAll: v => { for (const s of draft.free) if ((s.repo ?? '') === v && !s.unseen) $(`#offer [value="${CSS.escape(s.id)}"]`).checked = true; $('#offer .error').textContent = ''; countPicked(); },
  copy: async v => { await navigator.clipboard.writeText($(`#${v}`).textContent); toast('Copied.'); },
  share: shareDialog,
  edit: editDialog,
  prIntent: prIntentDialog,
  unshare: async v => { await api('POST', `${path(open.s)}/unshare`, { with: [v] }); toast(`${v} can no longer read it.`); await show(); },
  delete: async () => { const { s } = open, cited = [...new Set((await api('GET', '/v1/sessions?scope=decisions')).sessions.find(x => x.id === s.id)?.decisions.map(citedName))]; dialog('Delete this session?', `<p><b>${esc(s.name)}</b></p><p>${s.versions === 1 ? 'It goes' : `All ${s.versions} versions go`} from the server at once${s.sharedWith.length ? `, for you and for ${esc(s.sharedWith.join(', '))}` : ''}. The recording on the laptop stays.</p>${cited.length ? `<p>${esc(cited.join(', '))} ${cited.length > 1 ? 'cite' : 'cites'} it: what is decided stays, and nobody can open the source any more.</p>` : ''}`, 'Delete', async () => { await api('DELETE', path(s)); history.replaceState(null, '', '#sessions'); return 'Deleted from the server.'; }, { bad: true }); },
};
/** A click on a part of a diagram, or on a row outside its links: true when it opened something. */
async function pressed(e) {
  const node = e.target.closest('[data-node]');
  if (node) {
    const { node: kind, peek, open: to, turnsOf: what, here } = node.dataset;
    if (kind === 'commit') peekCommit(peek);
    else if (to) location.hash = to;
    else if (kind === 'session' && here) await peekSession(JSON.parse(what));
    else toast('That session is not on the server.');
    return true;
  }
  const row = e.target.closest('.item');
  if (!row || e.target.closest('a, button') || getSelection()?.toString()) return false;
  if (row.dataset.open) location.hash = row.dataset.open;
  else if (row.dataset.project) await openProject(row.dataset.project);
  return true;
}
$('#app').addEventListener('keydown', async e => {
  if (!['Enter', ' '].includes(e.key) || !e.target.closest('[data-node]')) return;
  e.preventDefault();
  try { await pressed(e); } catch (error) { failed(error); }
});
$('#app').addEventListener('click', async e => {
  const card = e.target.closest('[data-session], [data-committed], [data-cited], [data-found], [data-cite]');
  try {
    // A card opens in the panel; with Ctrl or Shift it is the link it looks like.
    if ((card?.dataset.found || card?.dataset.cite) && !hasPanel()) return;  // no room beside the results: the link itself
    if (card && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); await (card.dataset.cite ? (card.closest('#main') ? peekCite(Number(card.dataset.cite)) : void (location.hash = card.hash)) : card.dataset.found ? peekFound(Number(card.dataset.found)) : card.dataset.committed ? peekCommitted(card.dataset.committed) : card.dataset.cited ? peekCited(card.dataset.cited) : peekMine(card.dataset.session)); return; }
    if (await pressed(e)) return;
  } catch (error) { failed(error); return; }
  const b = e.target.closest('button');
  if (!b) return;
  for (const [name, value] of Object.entries(b.dataset)) {
    if (!Object.hasOwn(CLICKS, name)) continue;
    try { await CLICKS[name](value, b); } catch (error) { failed(error); }
    return;
  }
});
$('#app').addEventListener('input', e => { if (e.target.id === 'find') { state.find = e.target.value; redrawCards(); } });
$('#app').addEventListener('change', async e => {
  if (e.target.closest('#offer')) $('#offer .error').textContent = '';
  if (e.target.name === 'pick' || ['o-project', 'o-also'].includes(e.target.id)) countPicked();
  if (e.target.dataset.move) { try { await api('PATCH', `/v1/handoffs/${held.id}`, { move: { session: e.target.dataset.move, section: e.target.value || null } }); await show(); } catch (error) { failed(error); } }
  if (e.target.dataset.seek) { const { seek: what } = e.target.dataset; await seek({ ...asked(), [what]: e.target.value.trim(), page: '' }); }
  if (e.target.id === 'project') await openProject(e.target.value);
  if (e.target.id === 'branch-search') { Object.assign(state, { search: e.target.value.trim(), page: 1 }); await show(); }
  if (e.target.id === 'decision-folder') { state.decisions.folder = e.target.value === '*' ? null : e.target.value; await show(); }
  if (e.target.id === 'branch') { Object.assign(state, { branch: e.target.value, page: 1 }); await show(); }
  if (e.target.matches('[data-per]')) { Object.assign(state, { per: Number(e.target.value), page: 1 }); localStorage.setItem('per', state.per); await show(); }
  if (e.target.id === 'tag') { state.tag = e.target.value; redrawCards(); }
  if (e.target.dataset.pick) { state.picked[e.target.checked ? 'add' : 'delete'](e.target.dataset.pick); e.target.closest('.scard').classList.toggle('sel', e.target.checked); $('#picked').innerHTML = pickBar(); } });
$('#app').addEventListener('toggle', e => {
  if (!e.target.open) return;
  if (e.target.dataset.turn) openTurn(e.target);
  if (e.target.dataset.file) { const { patch } = open.files[e.target.dataset.file], into = $('.patch', e.target); if (!into.innerHTML) into.innerHTML = patch ? linesOf(patch) : `<p class="small dim said">Nothing to show here: a binary file, a rename, or too large a change. See it on ${esc(state.me.host)}.</p>`; }
}, true);

function failed(error) {
  if (error instanceof SignedOut) { const was = state.me; queueMicrotask(listen); Object.assign(state, { me: null, mine: [], shared: [], commits: [], cited: [], groups: [], tab: 'mine', group: '', tag: '', find: '', picked: null, counts: {} }); open = null; $('#dialog').close(); signInPage(was && error.message ? 'You are signed out. Sign in again.' : ''); }
  else toast(error.message);
}

// ---------- Live updates ----------
// The server says only that something changed. The page asks again for what it shows; if that is
// different it is drawn anew, or, when someone is in the middle of it, a button offers to.
let line = null, lineTo = '', checking = false, again = false;
function listen() {
  const to = state.me && !document.hidden ? `/v1/live?project=${enc(state.project)}` : '';  // a hidden page waits
  if (to === lineTo) return;
  line?.close();
  line = null; lineTo = to;
  if (!to) return;
  const mine = line = new EventSource(to);
  line.onopen = line.onmessage = look;  // on opening too: for what happened before
  line.onerror = () => { if (mine.readyState === EventSource.CLOSED && mine === line) { lineTo = ''; setTimeout(listen, 5000); } };
}
const busy = () => $('#dialog').open || $('#main')?.scrollTop > 40 || !!state.sel || !!$('#main details[open]:not(.file)') || !!getSelection()?.toString() || !!document.activeElement?.closest('#main, #seek');
const added = (was, is, list, key, what) => { const had = new Set((was?.[list] ?? []).map(x => x[key])), n = was?.page === 1 ? (is[list] ?? []).filter(x => !had.has(x[key])).length : 0; return n ? `${n} new ${what}${n === 1 ? '' : 's'}` : ''; };
async function look() {
  if (checking) { again = true; return; }
  if (['#handoff-new', '#laptop'].includes(location.hash) || !state.me) return;  // a form: nothing to take away from under anyone
  checking = true;
  const of = onScreen;
  try {
    const now = await Promise.all([...of].map(async ([path, was]) => {
      const res = await fetch(path, { headers: { 'x-wisdom-dashboard': '1' } });
      if (res.status === 401) throw new SignedOut();
      const is = res.ok ? await res.json() : undefined;
      return { path, was, is, same: res.status === 503 || res.status >= 500 || JSON.stringify(is) === was };
    }));
    if (of !== onScreen) return;
    const changed = now.filter(x => !x.same);
    if (!changed.length) return;
    // A session's page, and its owner pushed it again: only what is new is added, whatever someone is reading there.
    const grew = changed.find(x => open?.s && x.path === open.at && x.is), before = grew && JSON.parse(grew.was);
    if (grew && $('#about') && !$('#dialog').open && grew.is.versions !== before.versions && ['sharedWith', 'intent', 'inCommits', 'sent'].every(k => JSON.stringify(grew.is[k]) === JSON.stringify(before[k]))) {
      const all = await growSession(grew.is);
      if (of === onScreen) for (const x of changed) onScreen.set(x.path, JSON.stringify(x.is));
      if (of === onScreen && !all) { $('#news').textContent = 'What you are reading has changed. Show'; $('#news').hidden = false; }
      return;
    }
    if (!busy()) { await show(); return; }
    const main = changed.filter(x => x.path !== '/v1/me' && x.path !== '/v1/connections');
    if (!main.length) return;
    const said = main.map(({ path, was, is }) => is && (/\/commits\?/.test(path) ? added(JSON.parse(was), is, 'commits', 'sha', 'commit') : /\/pulls\?/.test(path) ? added(JSON.parse(was), is, 'pulls', 'number', 'pull request') : '')).find(Boolean);
    $('#news').textContent = said || 'This page has changed. Show';
    $('#news').hidden = false;
  } catch (error) { if (error instanceof SignedOut) failed(error); }
  finally { checking = false; if (again) { again = false; look(); } }
}
$('#news').addEventListener('click', () => show());
document.addEventListener('visibilitychange', listen);

let showing = 0, seen = [];  // `seen`: the pages opened here, so that Back never leaves the dashboard
async function show() {
  if (seen.at(-1) !== location.hash) {
    const back = seen.length > 1 && seen.at(-2) === location.hash;
    seen = back ? seen.slice(0, -1) : [...seen, location.hash];
    state.view = '';
    $('#main')?.classList.add('loading');
    if (!back) scrollTo(0, 0);  // on a small screen the whole page scrolls, not #main
  }
  onScreen = new Map();
  $('#news').hidden = true;
  const mine = ++showing, still = () => mine === showing;
  try {
    const [me, { connected }] = await Promise.all([api('GET', '/v1/me'), api('GET', '/v1/connections')]);  // each time: an Admin may have changed it
    Object.assign(state, { me, connected });
    const handoff = /^#h\/([^/]+)$/.exec(location.hash);
    const at = /^#s\/([^/]+)\/([^/]+)(?:\/t(\d+)(?:\/((?:a\d+\/)?c\d+))?)?$/.exec(location.hash);
    const committed = /^#k\/([^/]+)\/([^/]+)\/([^/]+)(?:\/t(\d+)(?:\/((?:a\d+\/)?c\d+))?)?$/.exec(location.hash);
    const behind = /^#p\/([^/]+)\/(?:(c)\/([0-9a-f]+)|(r)\/([1-9]\d*)|(b)\/([^/]+))(?:\/([^/]+)\/([^/]+)\/(\d+)|\/(overview|commits|files|sessions|guide))?$/.exec(location.hash);
    const decided = /^#p\/([^/]+)\/d\/((?:P-)?[1-9]\d*)$/.exec(location.hash);
    const bringing = /^#p\/([^/]+)\/i\/(i-[0-9a-f]{8})$/.exec(location.hash);
    if (location.hash === '#commits') history.replaceState(null, '', '#home');  // what Home was called before
    const kind = behind?.[2] ?? behind?.[4] ?? behind?.[6], id = behind?.[3] ?? behind?.[5] ?? (behind?.[7] && decodeURIComponent(behind[7]));
    if (behind?.[11]) state.view ||= behind[11];
    // Someone with a project starts at its home page.
    if (!location.hash && projects().length && !me.shutOut) history.replaceState(null, '', '#home');
    // Commits, pull requests and branches each start at their first page; coming back from one keeps the place.
    if (LISTS.includes(location.hash) && state.on !== location.hash) Object.assign(state, { on: location.hash, page: 1 });
    // The project in the address wins, so a link someone sends opens the right one.
    const of = (behind ?? decided ?? bringing) && decodeURIComponent((behind ?? decided ?? bringing)[1]);
    if (of && projects().some(r => r.repo === of)) state.project = of;
    else if (!projects().some(r => r.repo === state.project)) Object.assign(state, { project: projects()[0]?.repo ?? '', branch: '', page: 1 });
    if (me.shutOut && location.hash !== '#team') shell(`<div class="card note"><b>Sessions are closed to you</b><p>${esc(me.shutOut[0].toUpperCase() + me.shutOut.slice(1))}.</p></div>`, '');
    else if (of && state.project !== of) throw new Error('You cannot read that project, or it is not connected.');
    else if (behind?.[8]) await workSessionPage(kind, id, decodeURIComponent(behind[8]), decodeURIComponent(behind[9]), behind[10], still);
    else if (behind) await ({ c: commitPage, r: pullPage, b: branchPage })[kind](id, still);
    else if (decided) await decisionPage(decided[2], still);
    else if (bringing) await importPage(bringing[2], still);
    else if (location.hash === '#decisions') await decisionsPage(still);
    else if (location.hash === '#home') await homePage(still);
    else if (location.hash === '#projects') projectsPage();
    else if (location.hash === '#branches') await branchesPage(still);
    else if (location.hash === '#pulls') await pullsPage(still);
    else if (at) await sessionPage(decodeURIComponent(at[1]), decodeURIComponent(at[2]), still, at[3], at[4]);
    else if (committed) await committedPage(...committed.slice(1, 4).map(decodeURIComponent), still, committed[4], committed[5]);
    else if (handoff) await handoffPage(handoff[1], still);
    else if (onSearch()) await searchPage(still);
    else if (location.hash === '#handoffs') await handoffsPage(still);
    else if (location.hash === '#handoff-new') await newHandoffPage(still);
    else if (location.hash === '#laptop') laptopPage();
    else if (location.hash === '#team') await teamPage(still);
    else { await loadSessions(); if (still()) sessionsPage(); }
    if (still()) listen();
  } catch (error) {
    if (!still()) return;
    if (error instanceof SignedOut) failed(error);
    else if (state.me) shell(`<div class="card empty"><b>Cannot open this</b>${esc(error.message)}</div>`);
    else $('#app').innerHTML = `<div class="door"><div class="card empty"><b>Cannot open Wisdom</b>${esc(error.message)}</div></div>`;
  }
}
addEventListener('hashchange', show);
show();
