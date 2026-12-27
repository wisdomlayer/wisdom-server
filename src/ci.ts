// wisdom server ci …: tokens for CI jobs, one repository each (an Admin's work). A job needs
// one to link the commits GitHub makes at a merge to the sessions behind them.
import type { CiToken, NewCiToken } from '../server/src/api.d.ts';
import type { Call } from './command.ts';
import { project } from './commits.ts';
import { handOver } from './team.ts';

export const CI_HELP = `  CI: a token for one repository's jobs; it reads the team data and adds links, nothing else
  ci [--json]                             The tokens there are (Admins)
  ci token [--repo <owner>/<name>] [--name <text>]
                                          A new one, shown once. It works while you can read the repository
  ci end <id> [--yes]                     It stops working at once`;

export async function ci({ args: [action, id], values, server, sure, here }: Omit<Call, 'read'>): Promise<void> {
  if (!action) {
    const { tokens } = await server.get<{ tokens: CiToken[] }>('/v1/ci');
    if (values.json) { console.log(JSON.stringify(tokens, null, 2)); return; }
    console.log(tokens.map(t => `${t.id}  ${t.repoName}  ${t.name}  made by ${t.by} ${t.at.slice(0, 10)}${t.works ? '' : `  does not work: ${t.by} cannot read the repository now`}`).join('\n') || 'No CI tokens. Make one with: wisdom server ci token');
    return;
  }
  if (action === 'token') {
    const repo = await project(server, values.repo, here);
    const made = await server.post<NewCiToken>('/v1/ci', { repo, ...(values.name ? { name: values.name } : {}) });
    handOver({ what: `The CI token for ${made.repoName}`, file: `ci-${made.id}`, token: made.token,
      next: file => `Keep it as the repository's secret WISDOM_SERVER_TOKEN, for example: gh secret set WISDOM_SERVER_TOKEN${file ? ` < "${file}"\nThen delete the file.` : ''}` });
    return;
  }
  if (action === 'end' && id) {
    const t = (await server.get<{ tokens: CiToken[] }>('/v1/ci')).tokens.find(x => x.id === id);
    if (!t) throw new Error(`No CI token ${id}. See: wisdom server ci`);
    if (!await sure(`This ends the CI token ${t.name} of ${t.repoName}: jobs that use it fail from now on.`, values.yes)) return;
    await server.delete(`/v1/ci/${encodeURIComponent(id)}`);
    console.log(`The CI token ${t.name} of ${t.repoName} no longer works.`);
    return;
  }
  throw new Error('Use: wisdom server ci [token [--repo <owner>/<name>] [--name <text>] | end <id>]');
}
