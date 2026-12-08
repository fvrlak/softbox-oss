#!/usr/bin/env python3
"""Install/reinstall only the portable coordinator. Docker must already be running.

Persistent services, workspaces, volumes and artifacts are never enumerated or
changed. Run as root on VPS or a Docker-enabled Daytona snapshot.
"""
import argparse
import fcntl
import json
import os
import pathlib
import re
import secrets
import subprocess


def docker(*args):
    result = subprocess.run(['docker', '--host=unix:///var/run/docker.sock', *args],
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=True,
                            env={'PATH': '/usr/local/bin:/usr/bin:/bin', 'HOME': '/root'})
    return result.stdout.strip()


def pinned(value):
    if not re.fullmatch(r'(sha256:[a-f0-9]{64}|[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64})', value):
        raise ValueError('Use an immutable image digest or a locally built image ID')
    return value


def directory(path, mode=0o700):
    if path.is_symlink() or path.resolve() != path.absolute():
        raise ValueError('Installation paths cannot contain symlinks')
    path.mkdir(mode=mode, parents=True, exist_ok=True)


def ensure_controller(args, root, token, config_path):
    public_key = pathlib.Path(args.release_public_key)
    if public_key.exists():
        trust_path = root / 'config/updater.json'
        trust = {'format': 1, 'publicKey': public_key.read_text(), 'port': args.port}
        if trust_path.exists() and json.loads(trust_path.read_text()) != trust:
            raise ValueError('Update trust is pinned; changing it requires explicit owner key rotation')
        if not trust_path.exists():
            with trust_path.open('x') as output:
                json.dump(trust, output)
            trust_path.chmod(0o600)
        controller = 'softbox-updater-' + __import__('hashlib').sha256(str(root).encode()).hexdigest()[:12]
        # Docker refuses a duplicate name. Installation never removes an existing controller.
        try:
            installed = json.loads(docker('inspect', controller))[0]
        except subprocess.CalledProcessError:
            installed = None
        if installed:
            if installed['Config']['Labels'].get('ai.softbox.updater-root') != str(root):
                raise ValueError('Controller belongs to another installation')
            if not installed['State']['Running']:
                docker('start', controller)
            return
        docker('run', '-d', '--name', controller, '--restart', 'unless-stopped',
               '--label', 'ai.softbox.updater-root=' + str(root), '--read-only',
               '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges:true',
               '--pids-limit', '64', '--memory', '256m', '--cpus', '0.5',
               '--tmpfs', '/tmp:rw,nosuid,nodev,size=33554432', '--network', 'host',
               '--mount', 'type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock',
               '--mount', 'type=bind,source=' + str(root / 'config') + ',target=' + str(root / 'config'),
               '--mount', 'type=bind,source=' + str(root / 'releases') + ',target=' + str(root / 'releases'),
               '--mount', 'type=bind,source=' + str(token) + ',target=/run/softbox/gateway-token,readonly',
               '--env', 'SOFTBOX_RUNNER_CONFIG=' + str(config_path),
               '--entrypoint', 'node', args.runner_image, '/opt/softbox/updater.mjs')


def install(args):
    if os.geteuid() != 0:
        raise ValueError('The trusted container launcher requires root/Docker access')
    root = pathlib.Path(args.root)
    if not re.fullmatch(r'/[a-zA-Z0-9/_-]+', str(root)) or root.resolve() != root or str(root) == '/':
        raise ValueError('Use a normalized dedicated absolute storage root')
    directory(root)
    # Serialize installation without locking or modifying app-owned storage.
    with (root / '.install.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        info = json.loads(docker('info', '--format', '{{json .}}'))
        if int(info['ServerVersion'].split('.')[0]) < 28 or info['CgroupVersion'] != '2':
            raise ValueError('Docker 28+ and cgroup v2 are required')
        for image in [args.runner_image, args.toolchain_image]:
            details = json.loads(docker('image', 'inspect', pinned(image)))[0]
            if details['Architecture'] != 'amd64' or details['Os'] != 'linux':
                raise ValueError('Only Linux x86-64 is supported')
        release = json.loads(docker('run', '--rm', '--network', 'none', '--read-only',
                                    '--entrypoint', 'node', args.runner_image, '-e',
                                    'process.stdout.write(require("fs").readFileSync("/opt/softbox/release.json"))'))
        for name in ['releases', 'config', 'credentials', 'metadata', 'workspaces', 'artifacts', 'volumes']:
            directory(root / name)
        directory(root / 'config/services')
        config_path = root / 'config/runner.json'
        config = {'format': 1, 'provider': args.provider, 'root': str(root),
                  'runnerVersion': release['version'], 'toolchainImage': args.toolchain_image,
                  'registryHosts': ['registry.npmjs.org']}
        if config_path.exists():
            if config_path.is_symlink():
                raise ValueError('Configuration cannot be a symlink')
            existing = json.loads(config_path.read_text())
            if any(existing.get(k) != config[k] for k in ['root', 'provider', 'toolchainImage']):
                raise ValueError('Existing installation differs; explicit release activation is required')
        else:
            with config_path.open('x') as output:
                json.dump(config, output, indent=2)
            config_path.chmod(0o600)
        token = root / 'credentials/gateway-token'
        if token.is_symlink():
            raise ValueError('Credential path cannot be a symlink')
        if not token.exists():
            descriptor = os.open(token, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(descriptor, 'w') as output:
                output.write(secrets.token_hex(32))
        name = 'softbox-runner-' + __import__('hashlib').sha256(str(root).encode()).hexdigest()[:12]
        # Never remove somebody else's container, or any app service.
        try:
            old = json.loads(docker('inspect', name))[0]
        except subprocess.CalledProcessError:
            old = None
        if old and old['Config']['Labels'].get('ai.softbox.runner-root') != str(root):
            raise ValueError('Runner container name belongs to another installation')
        if (root / 'config/updater.json').exists():
            if not old:
                raise ValueError('Controller-managed runner is recovering; restart the existing update controller')
            desired = json.loads(docker('image', 'inspect', args.runner_image))[0]['Id']
            if old['Image'] != desired:
                raise ValueError('This installation is controller-managed; use Settings update choices instead of replacing its runner')
            ensure_controller(args, root, token, config_path)
            encryption = json.loads(docker('exec', name, 'node', '/opt/softbox/runner.mjs', 'credential-key'))
            print(json.dumps({'container': name, 'config': str(config_path), 'port': args.port, 'encryption': encryption}))
            return
        if config_path.exists():
            config = json.loads(config_path.read_text())
            config['runnerVersion'] = release['version']
            temporary = config_path.with_suffix('.next')
            temporary.write_text(json.dumps(config))
            temporary.chmod(0o600)
            temporary.replace(config_path)
        if old:
            docker('rm', '-f', name)
        docker('run', '-d', '--name', name, '--restart', 'unless-stopped',
               '--label', 'ai.softbox.runner-root=' + str(root), '--read-only',
               '--label', 'ai.softbox.runner-version=' + release['version'],
               '--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'DAC_OVERRIDE',
               '--security-opt', 'no-new-privileges:true', '--pids-limit', '256',
               '--memory', '512m', '--cpus', '1', '--tmpfs', '/tmp:rw,nosuid,nodev,size=134217728',
               '--mount', 'type=bind,source=/var/run/docker.sock,target=/var/run/docker.sock',
               '--mount', 'type=bind,source=' + str(root) + ',target=' + str(root),
               '--env', 'SOFTBOX_RUNNER_CONFIG=' + str(config_path),
               '--publish', '127.0.0.1:' + str(args.port) + ':4173', args.runner_image)
        # This contains only release identity, never app state or credentials.
        record = root / 'releases' / (args.runner_image.split(':')[-1] + '.json')
        if not record.exists():
            with record.open('x') as output:
                json.dump({'runnerImage': args.runner_image, 'toolchainImage': args.toolchain_image}, output)
        encryption = json.loads(docker('exec', name, 'node', '/opt/softbox/runner.mjs', 'credential-key'))
        ensure_controller(args, root, token, config_path)
        print(json.dumps({'container': name, 'config': str(config_path), 'port': args.port, 'encryption': encryption}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', default='/var/lib/softbox')
    parser.add_argument('--provider', choices=['vps', 'daytona'], required=True)
    parser.add_argument('--runner-image', type=pinned, required=True)
    parser.add_argument('--toolchain-image', type=pinned, required=True)
    parser.add_argument('--port', type=int, default=4173)
    parser.add_argument('--release-public-key', default=str(pathlib.Path(__file__).with_name('release-public-key.pem')))
    install(parser.parse_args())
