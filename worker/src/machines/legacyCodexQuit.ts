// Compatibility for installed Daytona runners predating the portable quit
// endpoint. This runs inside the paired coordinator, using its Docker socket.
// It never stops the coordinator, backends, proxies, or non-interactive jobs.
export function legacyCodexQuitScript(
  machineId: string,
  workspaceId: string,
  revision: number,
) {
  return `
const {readFileSync} = require('node:fs');
const {execFileSync} = require('node:child_process');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const config = read(process.env.SOFTBOX_RUNNER_CONFIG || '/etc/softbox/runner.json');
const root = config.root;
if (typeof root !== 'string' || !/^\\/[a-zA-Z0-9/_-]+$/.test(root) || root.includes('..')) throw Error('Invalid root');
const identity = read(root + '/credentials/machine.json');
if (identity.machineId !== ${JSON.stringify(machineId)} || identity.workspaceId !== ${JSON.stringify(workspaceId)}) throw Error('Machine changed');
const journal = read(root + '/releases/update-journal.json');
if (journal.format !== 1 || journal.phase !== 'draining' || journal.request.revision !== ${JSON.stringify(revision)} || journal.request.choice === 'later') throw Error('Update is not waiting');
const docker = args => execFileSync('docker', ['--host=unix:///var/run/docker.sock', ...args], {encoding:'utf8', timeout:5000, maxBuffer:4000000});
const ids = docker(['ps', '-q', '--filter', 'label=ai.softbox.transient-root=' + root]).trim().split(/\\s+/).filter(Boolean);
const chats = [];
for (const id of ids) {
  let container;
  try { container = JSON.parse(docker(['inspect', id]))[0]; }
  catch (error) {
    if (docker(['ps', '-q', '--filter', 'id=' + id]).trim()) throw error;
    continue;
  }
  const cmd = container.Config?.Cmd || [];
  if (container.State?.Running && container.Config?.Tty === true &&
      container.Config?.Labels?.['ai.softbox.transient-root'] === root &&
      cmd.includes('softbox-codex-terminal') && cmd.includes('/opt/softbox/node_modules/.bin/codex') &&
      container.Mounts?.some(m => m.Destination === '/workspace' && m.RW === true &&
        m.Source.startsWith(root + '/workspaces/') && /^[a-z][a-z0-9_-]{0,63}$/.test(m.Source.slice((root + '/workspaces/').length)))) chats.push(id);
}
// Snapshot the scoped native sessions before killing any. Their normal exit
// cleanup also removes proxy containers from the original Docker listing.
let closed = 0;
for (const id of chats) {
  try { docker(['kill', id]); closed++; }
  catch (error) {
    if (docker(['ps', '-q', '--filter', 'id=' + id]).trim()) throw error;
  }
}
process.stdout.write(JSON.stringify({closed}));
`;
}
