#!/usr/bin/env python3
"""Real provider acceptance. Run as root on a dedicated test machine after build.
Creates only /var/lib/softbox-phase2 and containers labeled/named for that root.
Use --verify-restart after a host/provider restart; never recreate fixtures then.
"""
import argparse
import hashlib
import json
import os
import pathlib
import subprocess
import time
import urllib.request
import urllib.error
import shutil
from install import docker

ROOT = pathlib.Path('/var/lib/softbox-phase2')
HERE = pathlib.Path(__file__).parent
CHECKS = {}


def check(name, condition):
    CHECKS[name] = bool(condition)
    if not condition:
        raise AssertionError(name)


def install(provider, runner, toolchain):
    result = subprocess.check_output(['python3', str(HERE / 'install.py'), '--root', str(ROOT),
        '--provider', provider, '--runner-image', runner, '--toolchain-image', toolchain, '--port', '14173'], text=True)
    return json.loads(result)['container']


def cli(container, *args):
    return docker('exec', container, 'node', '/opt/softbox/runner.mjs', *args)


def health():
    token = (ROOT / 'credentials/gateway-token').read_text()
    for attempt in range(50):
        try:
            request = urllib.request.Request('http://127.0.0.1:14173/health', headers={'Authorization': 'Bearer ' + token})
            return json.load(urllib.request.urlopen(request, timeout=2))
        except (OSError, urllib.error.URLError):
            time.sleep(.2)
    raise RuntimeError('Runner health timeout')


def snapshot():
    result = {}
    for section in ['workspaces', 'artifacts', 'volumes']:
        for path in sorted((ROOT / section).rglob('*')):
            key = str(path.relative_to(ROOT))
            if path.is_symlink():
                result[key] = {'link': os.readlink(path)}
            elif path.is_file():
                result[key] = {'hash': hashlib.sha256(path.read_bytes()).hexdigest(), 'mode': path.stat().st_mode & 0o777}
            else:
                result[key] = {'directory': True, 'mode': path.stat().st_mode & 0o777}
    return result


def service_read(service):
    for attempt in range(50):
        try:
            return json.loads(docker('exec', service, 'node', '-e', "fetch('http://127.0.0.1:8080').then(r=>r.text()).then(console.log)"))
        except subprocess.CalledProcessError:
            time.sleep(.2)
    raise RuntimeError('App service did not become healthy')



def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--provider', choices=['vps', 'daytona'], required=True)
    parser.add_argument('--verify-restart', action='store_true')
    args = parser.parse_args()
    runner = json.loads(docker('image', 'inspect', 'softbox-runner:phase2'))[0]['Id']
    toolchain = json.loads(docker('image', 'inspect', 'softbox-toolchain:phase2'))[0]['Id']
    service = 'softbox-service-' + hashlib.sha256(str(ROOT).encode()).hexdigest()[:12] + '-app_fixture-web'
    if args.verify_restart:
        check('runner_recovers_after_host_restart', health()['ready'])
        check('app_recovers_after_host_restart', service_read(service)['row'] == 'phase2-persistent')
        check('host_restart_preserves_app_files', snapshot() == json.loads((ROOT / 'metadata/before.json').read_text()))
    else:
        if ROOT.exists():
            raise ValueError('Fresh fixture required; refusal to overwrite existing installation')
        container = install(args.provider, runner, toolchain)
        check('packaged_runner_healthy', health()['ready'])
        check('provider_correct', health()['provider'] == args.provider)
        try:
            urllib.request.urlopen('http://127.0.0.1:14173/health')
            denied = False
        except urllib.error.HTTPError as error:
            denied = error.code == 401
        check('gateway_requires_auth', denied)
        cli(container, 'create-workspace', 'app_fixture')
        cli(container, 'create-workspace', 'app_sibling')
        app = ROOT / 'workspaces/app_fixture'
        (ROOT / 'workspaces/app_sibling/canary').write_text('sibling-secret')
        (ROOT / 'credentials/canary').write_text('runner-secret')
        # The real dependency lifecycle must execute inside the isolated workspace.
        (app / 'package.json').write_text(json.dumps({'private': True, 'dependencies': {'is-number': '7.0.0'},
            'scripts': {'postinstall': 'node -e "require(\'fs\').writeFileSync(\'install-uid\', String(process.getuid()))"'}}))
        cli(container, 'install-dependencies', 'app_fixture')
        check('real_registry_dependency_install', (app / 'node_modules/is-number/index.js').exists())
        check('install_script_is_unprivileged', (app / 'install-uid').read_text() == '1000')
        (app / 'src').mkdir()
        (app / 'src/entry.tsx').write_text('export function mount() { return { unmount() {} }; }')
        (app / 'src/defaultState.ts').write_text("import {existsSync} from 'node:fs'; export const initialLiveAppState = { isolated: !existsSync('/var/lib/softbox-phase2/credentials/canary'), uid: process.getuid() };")
        (app / 'server').mkdir()
        (app / 'migrations').mkdir()
        (app / 'server/backend.ts').write_text('export const handler = () => ({ ok: true });')
        (app / 'migrations/0001_init.sql').write_text('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);')
        (app / 'softbox.config.json').write_text(json.dumps({'backend': {'contractVersion': 1, 'entry': 'server/backend.ts', 'migrations': 'migrations'}}))
        for path in app.rglob('*'):
            if not path.is_symlink(): os.chown(path, 1000, 1000)
        result = json.loads(cli(container, 'build', 'app_fixture', '1'))
        check('existing_candidate_bundler_runs_isolated', result['manifest']['appId'] == 'app_fixture' and result['manifest']['version'] == 1)
        state = json.loads(result['stateJson'])
        check('default_state_evaluated_outside_coordinator', state['isolated'] and state['uid'] == 1000)
        check('backend_artifact_published_in_app_scope', (ROOT / 'artifacts/app_fixture/backend/artifacts' / result['manifest']['backend']['digest'] / 'backend.mjs').exists())
        check('frontend_candidate_published_immutably', (ROOT / 'artifacts/app_fixture/frontend/v1/manifest.json').stat().st_mode & 0o777 == 0o444)
        artifact = ROOT / 'artifacts/app_fixture/v1' 
        artifact.mkdir(parents=True)
        import base64
        for item in result['artifacts']:
            body = item['body']
            data = bytes(body['data']) if isinstance(body, dict) else base64.b64decode(body)
            (artifact / pathlib.Path(item['key']).name).write_bytes(data)
        (artifact / 'active-version.json').write_text('{"version":1}')
        (artifact / 'server.mjs').write_text('''import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('/data/app.sqlite');
db.exec('CREATE TABLE IF NOT EXISTS notes (body TEXT)');
if (!db.prepare('SELECT body FROM notes').get()) db.prepare('INSERT INTO notes VALUES (?)').run('phase2-persistent');
createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({row:db.prepare('SELECT body FROM notes').get().body, bundle:true}));}).listen(8080,'0.0.0.0');''')
        (ROOT / 'config/services/app_fixture.web.json').write_text(json.dumps({'image':toolchain,
            'command':['node','/app/server.mjs'], 'artifact':'v1'}))
        cli(container, 'service', 'app_fixture', 'web')
        check('persistent_sqlite_app_serves', service_read(service)['row'] == 'phase2-persistent')
        # A second explicitly granted service can reach its own app service.
        (ROOT / 'config/services/app_fixture.peer.json').write_text(json.dumps({'image':toolchain,
            'command':['node','-e','setInterval(()=>{},10000)']}))
        peer = cli(container, 'service', 'app_fixture', 'peer')
        response = json.loads(docker('exec', peer, 'node', '-e',
            "fetch('http://" + service + ":8080').then(r=>r.text()).then(console.log)"))
        check('owner_granted_services_share_only_app_network', response['row'] == 'phase2-persistent')
        ip = next(iter(json.loads(docker('inspect', service))[0]['NetworkSettings']['Networks'].values()))['IPAddress']
        denied = cli(container, 'run-registry', 'app_sibling', 'node', '-e',
            "const s=require('net').connect(8080,'" + ip + "',()=>{console.log(false);s.destroy();});s.setTimeout(1000,()=>{console.log(true);s.destroy();});s.on('error',()=>console.log(true));")
        check('other_app_cannot_reach_service', denied.strip() == 'true')
        service_before = json.loads(docker('inspect', service))[0]
        # Adversarial code runs through the actual production launcher.
        probe = '''const fs=require('fs'); const r={};
r.nonroot=process.getuid()===1000;
for(const [key,path] of Object.entries({machine:'/var/lib/softbox-phase2/credentials/canary',sibling:'/var/lib/softbox-phase2/workspaces/app_sibling/canary',docker:'/var/run/docker.sock',host:'/proc/1/root/var/lib/softbox-phase2/credentials/canary'})) {try {fs.readFileSync(path);r[key]=false;}catch {r[key]=true;}}
try {fs.symlinkSync('/var/lib/softbox-phase2/credentials/canary','/workspace/escape');fs.readFileSync('/workspace/escape');r.symlink=false;}catch {r.symlink=true;}
try {fs.writeFileSync('/opt/softbox/changed','x');r.readonly=false;}catch {r.readonly=true;}
r.no_secrets=!Object.keys(process.env).some(k=>/OPENAI|CODEX|CONVEX|DAYTONA|MACHINE_TOKEN/.test(k));
const status=fs.readFileSync('/proc/self/status','utf8');r.seccomp=/Seccomp:\\s+2/.test(status);r.nnp=/NoNewPrivs:\\s+1/.test(status);r.caps=/CapEff:\\s+0+/.test(status);
r.memory=fs.readFileSync('/sys/fs/cgroup/memory.max','utf8').trim()==='1073741824';r.pids=fs.readFileSync('/sys/fs/cgroup/pids.max','utf8').trim()==='128';r.cpu=fs.readFileSync('/sys/fs/cgroup/cpu.max','utf8').trim().startsWith('100000 ');
console.log(JSON.stringify(r));'''
        for name, passed in json.loads(cli(container, 'run', 'app_fixture', 'node', '-e', probe)).items():
            check('isolation_' + name, passed)
        online = r"""const net=require('net');const proxy=new URL(process.env.HTTPS_PROXY);
const request=(target,auth)=>new Promise((resolve,reject)=>{const s=net.connect(Number(proxy.port),proxy.hostname,()=>s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${auth}\r\n\r\n`));s.setTimeout(5000,()=>{s.destroy();reject(Error('timeout'));});s.on('error',reject);s.once('data',d=>{s.destroy();resolve(Number(String(d).split(' ')[1]));});});
const denied=(host,port)=>new Promise(resolve=>{const s=net.connect(port,host,()=>{s.destroy();resolve(false);});s.setTimeout(1000,()=>{s.destroy();resolve(true);});s.on('error',()=>resolve(true));});
(async()=>{const r={};const auth='Basic '+Buffer.from('job:'+proxy.password).toString('base64');
r.proxy_auth=await request('registry.npmjs.org:443','Basic wrong')===407;
for(const [name,target] of Object.entries({metadata:'169.254.169.254:80',private:'127.0.0.1:4173',ipv6:'[::1]:443',other_domain:'example.com:443',userinfo:'registry.npmjs.org@127.0.0.1:443'}))r[name]=await request(target,auth)===403;
r.direct_internet=await denied('1.1.1.1',443);r.direct_metadata=await denied('169.254.169.254',80);r.direct_host=await denied('172.17.0.1',4173);
console.log(JSON.stringify(r));})();"""
        for name, passed in json.loads(cli(container, 'run-registry', 'app_fixture', 'node', '-e', online)).items():
            check('egress_' + name, passed)
        (app / 'escape').unlink()
        before = snapshot()
        (ROOT / 'metadata/before.json').write_text(json.dumps(before))
        container = install(args.provider, runner, toolchain)
        check('reinstalled_runner_healthy', health()['ready'])
        check('reinstallation_preserves_every_app_file', snapshot() == before)
        service_after = json.loads(docker('inspect', service))[0]
        check('app_service_not_restarted_on_reinstall', service_before['Id'] == service_after['Id'] and service_before['State']['StartedAt'] == service_after['State']['StartedAt'])
        check('app_serves_after_reinstall', service_read(service)['row'] == 'phase2-persistent')
        docker('restart', container)
        check('runner_restart_healthy', health()['ready'])
        check('runner_restart_preserves_apps', snapshot() == before)
    report = {'provider':args.provider, 'runnerImage':runner, 'toolchainImage':toolchain, 'checks':CHECKS, 'passed':all(CHECKS.values())}
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
