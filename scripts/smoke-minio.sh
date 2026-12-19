#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
root=$PWD
if [[ $# != 1 || ! -x $1 ]]; then
  echo 'Usage: scripts/smoke-minio.sh /path/to/verified-official-minio-binary (Linux x86-64)' >&2
  exit 2
fi
bin=$(realpath "$1")
# Official github.com/minio/minio release asset; deliberately pinned for QA only.
printf '%s  %s\n' '7c5bd8512c6e966455b1d198209358b2d191c77a83ab377c4073281065fb855f' "$bin" | sha256sum --check --status -
tmp=$(mktemp -d "${TMPDIR:-/tmp}/auroraops-minio-smoke.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
(cd server && go build -o "$tmp/auroraops-server" ./cmd/server)
python3 - "$root" "$tmp" "$bin" <<'PY'
import json, os, pathlib, secrets, socket, struct, subprocess, sys, time, zlib
import hashlib
from urllib.request import build_opener, ProxyHandler, Request
from urllib.error import HTTPError

root, tmp, minio = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), sys.argv[3]
def free_ports(n):
    listeners = [socket.socket() for _ in range(n)]
    for s in listeners:
        s.bind(('127.0.0.1', 0))
    ports = [s.getsockname()[1] for s in listeners]
    for s in listeners:
        s.close()
    return ports

s3_port, console_port, web_port, tcp_port = free_ports(4)
storage = f'http://127.0.0.1:{s3_port}'
web = f'http://127.0.0.1:{web_port}'
bucket = 'auroraops-minio-qa'
key, secret = 'auroraops-qa-minio-root', secrets.token_hex(32)
http = build_opener(ProxyHandler({}))
clean = dict(PATH=os.environ['PATH'], HOME=str(tmp))
processes = []

def start(cmd, name, env, cwd=None):
    with (tmp / (name + '.log')).open('wb') as out:
        process = subprocess.Popen(cmd, env=env, cwd=cwd, stdout=out, stderr=subprocess.STDOUT)
    processes.append(process)
    return process

def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()

def get(url, body=None, headers=None):
    with http.open(Request(url, data=body, headers=headers or {}), timeout=4) as res:
        return res.read(), res.headers

def check_json(url, body=None, headers=None):
    data = json.loads(get(url, body, headers)[0])
    if data.get('code') != 0:
        raise RuntimeError(f'AuroraOps response code {data.get("code")}')
    return data['data']

def await_health(process, url):
    for _ in range(100):
        if process.poll() is not None:
            break
        try:
            get(url)
            return
        except OSError:
            time.sleep(.1)
    raise RuntimeError('Disposable service not ready: ' + url)

def png():
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 2, 2, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(b'\0' + b'\xff\x00\x00'*2 + b'\0' + b'\x00\xff\x00'*2))
            + chunk(b'IEND', b''))

config = {
    'server': {'address': f'127.0.0.1:{web_port}', 'tcpAddress': f'127.0.0.1:{tcp_port}', 'releaseDir': str(tmp / 'release-spool')},
    'database': {'driver': 'sqlite', 'dsn': str(tmp / 'db.sqlite')},
    'jwt': {'secret': secrets.token_hex(32)},
    'rbac': {'modelPath': str(root / 'server/configs/casbin.conf'), 'superRoleKey': 'super'},
    'bootstrap': {'credentialFile': str(tmp / 'first-admin.json')},
}
config_file = tmp / 'config.json'
config_file.write_text(json.dumps(config))
config_file.chmod(0o600)
app_env = clean | {
    'AURORA_STORAGE_DRIVER': 's3', 'AURORA_STORAGE_ENDPOINT': storage, 'AURORA_STORAGE_BUCKET': bucket,
    'AURORA_STORAGE_REGION': 'us-east-1', 'AURORA_STORAGE_KEY_PREFIX': 'qa/external',
    'AURORA_STORAGE_ACCESS_KEY': key, 'AURORA_STORAGE_SECRET_KEY': secret,
}
try:
    minio_p = start([minio, 'server', '--address', f'127.0.0.1:{s3_port}', '--console-address', f'127.0.0.1:{console_port}', str(tmp / 'data')],
                    'minio', clean | {'MINIO_ROOT_USER': key, 'MINIO_ROOT_PASSWORD': secret, 'MINIO_BROWSER': 'off'})
    await_health(minio_p, storage + '/minio/health/ready')
    # QA-only root identity in an otherwise empty loopback test instance.
    # Send it via curl stdin rather than putting it on the host command line.
    curl_auth = f'user = "{key}:{secret}"\n'.encode()
    req = ['curl', '--config', '-', '--aws-sigv4', 'aws:amz:us-east-1:s3', '--noproxy', '*',
           '--fail', '--silent', '--show-error', '--max-time', '8']
    subprocess.run(req + ['-X', 'PUT', storage + '/' + bucket], input=curl_auth, check=True)

    cmd = [str(tmp / 'auroraops-server'), '-config', str(config_file), '-migrate']
    app = start(cmd, 'auroraops', app_env, cwd=root / 'server')
    await_health(app, web + '/healthz')
    first = json.loads((tmp / 'first-admin.json').read_text())
    token = check_json(web + '/admin/site/accountLogin',
                       json.dumps({k: first[k] for k in ('username', 'password')}).encode(),
                       {'Content-Type': 'application/json'})['token']
    delimiter = 'qa-' + secrets.token_hex(12)
    raw = f'--{delimiter}\r\nContent-Disposition: form-data; name="name"\r\n\r\nQA MinIO\r\n'.encode()
    for kind in ('logo', 'icon'):
        raw += (f'--{delimiter}\r\nContent-Disposition: form-data; name="{kind}"; filename="fixture.png"\r\n'
                'Content-Type: image/png\r\n\r\n').encode() + png() + b'\r\n'
    raw += f'--{delimiter}--\r\n'.encode()
    check_json(web + '/admin/settings/branding', raw, {
        'Authorization': 'Bearer ' + token, 'Content-Type': 'multipart/form-data; boundary=' + delimiter
    })

    releases_api = web + '/admin/settings/releases'
    auth_header = {'Authorization': 'Bearer ' + token}
    fixture = b'AuroraOps MinIO disposable release package fixture'
    raw = b''
    for k, v in {'version': '0.0.0-test', 'platform': 'linux', 'arch': 'arm64', 'notes': 'Isolated smoke test only'}.items():
        raw += f'--{delimiter}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
    raw += (f'--{delimiter}\r\nContent-Disposition: form-data; name="artifact"; filename="fixture.deb"\r\n'
            'Content-Type: application/octet-stream\r\n\r\n').encode() + fixture + f'\r\n--{delimiter}--\r\n'.encode()
    draft = check_json(releases_api, raw, auth_header | {'Content-Type': 'multipart/form-data; boundary=' + delimiter})
    assert draft['sha256'] == hashlib.sha256(fixture).hexdigest() and not draft['published']
    package_url = f"{web}/admin/site/releases/{draft['id']}/download"
    def unavailable(url):
        try:
            get(url)
        except HTTPError as err:
            assert err.code == 404
        else:
            raise AssertionError('unpublished asset was downloadable')
    unavailable(package_url)
    published = check_json(f"{releases_api}/{draft['id']}/publish", b'', auth_header)
    assert published['published'] and get(package_url)[0] == fixture

    stop(app)
    app = start(cmd, 'auroraops-restart', app_env, cwd=root / 'server')
    await_health(app, web + '/healthz')
    info = check_json(web + '/admin/site/branding')
    assert info['name'] == 'QA MinIO'
    for kind in ('logo', 'icon'):
        image, headers = get(web + info[kind + 'Url'])
        assert image.startswith(b'\x89PNG\r\n\x1a\n') and headers['Content-Type'] == 'image/png'
        name = hashlib.sha256(image).hexdigest()
        url = f'{storage}/{bucket}/qa/external/branding/{kind}/{name}.png'
        downloaded = subprocess.run(req + [url], input=curl_auth, check=True, capture_output=True).stdout
        assert image == downloaded, f'{kind} was not read from S3'
    assert get(package_url)[0] == fixture
    object_url = f"{storage}/{bucket}/qa/external/releases/{draft['id']}"
    assert subprocess.run(req + [object_url], input=curl_auth, check=True, capture_output=True).stdout == fixture
    check_json(f"{releases_api}/{draft['id']}/unpublish", b'', auth_header)
    unavailable(package_url)
    print('MinIO release smoke passed: draft is private, user-facing published download persists after app restart, bytes equal S3, and unpublish hides the package.')
    print('MinIO branding smoke passed: real official backend, scoped key layout, authenticated logo/icon uploads, same-origin served bytes equal S3 bytes after AuroraOps restart.')
finally:
    for p in reversed(processes):
        stop(p)
PY
