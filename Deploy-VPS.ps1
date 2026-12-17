$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$ssh = "$env:WINDIR\System32\OpenSSH\ssh.exe"
$scp = "$env:WINDIR\System32\OpenSSH\scp.exe"
function Assert-Exit {
  if ($LASTEXITCODE) { throw "Deployment failed ($LASTEXITCODE)" }
}
$rev = git rev-parse HEAD
Assert-Exit
$remote = git ls-remote origin refs/heads/main
Assert-Exit
if (($remote -split "\s+")[0] -ne $rev) { throw "Push main first" }
$work = Join-Path $env:TEMP ("streamer-release-" + [guid]::NewGuid())
New-Item -ItemType Directory $work | Out-Null
git archive HEAD --format=tar -o "$work/src.tar" server web livebridge
Assert-Exit
tar -xf "$work/src.tar" -C $work
Assert-Exit
New-Item -ItemType Junction -Path "$work/web/node_modules" -Target "$PSScriptRoot/web/node_modules" | Out-Null
Push-Location "$work/web"
try { npm.cmd run build; Assert-Exit } finally { Pop-Location }
Push-Location "$work/server"
try {
  $env:GOOS="linux"; $env:GOARCH="amd64"; $env:CGO_ENABLED="0"
  go build -trimpath -o streamerpanel ./cmd/streamerpanel
  Assert-Exit
} finally {
  Remove-Item Env:GOOS, Env:GOARCH, Env:CGO_ENABLED
  Pop-Location
}
tar -czf "$work/release.tar.gz" -C $work server/streamerpanel web/dist livebridge/index.mjs livebridge/euler.mjs
Assert-Exit
$target = & $ssh -o BatchMode=yes aidev "mktemp -d /tmp/streamer.XXXXXXXX"
Assert-Exit
if ($target -notmatch '^/tmp/streamer\.[a-zA-Z0-9]+$') { throw "Unexpected path" }
$script = @'
set -eu
umask 077
cd /www/wwwroot/streamer.devnuby.id
backup=$(mktemp -d /var/backups/streamer.XXXXXXXX)
sqlite3 server/data/bridge.db ".backup '$backup/bridge.db'"
test "$(sqlite3 "$backup/bridge.db" 'pragma quick_check')" = ok
cp -a server/streamerpanel web/dist livebridge/index.mjs livebridge/euler.mjs "$backup/"
echo "Backup $backup"
tar -xzf "$1/release.tar.gz" -C "$1"
install -d -m 700 /etc/warden-panel
secret=/etc/warden-panel/integration.env
if [ ! -e "$secret" ]; then
  printf 'STREAMER_PANEL_SECRET=%s\n' "$(openssl rand -hex 32)" > "$secret"
fi
grep -Eq '^STREAMER_PANEL_SECRET=[a-f0-9]{64}$' "$secret"
for service in streamerpanel roblox-manager; do
  dir=/etc/systemd/system/$service.service.d
  mkdir -p "$dir"
  printf '[Service]\nEnvironmentFile=%s\n' "$secret" > "$dir/warden-panel.conf"
done
systemctl daemon-reload
install -m 755 "$1/server/streamerpanel" server/streamerpanel.new
install -m 644 "$1"/livebridge/*.mjs livebridge/
cp -a "$1/web/dist" "web/dist.$2"
mv web/dist "$backup/dist-old"
mv "web/dist.$2" web/dist
mv -f server/streamerpanel.new server/streamerpanel
systemctl restart streamerpanel
sleep 4
systemctl is-active streamerpanel
test "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:5643/login)" = 200
echo "health 200"
test "$(curl -s -o /dev/null -w '%{http_code}' -X POST http://127.0.0.1:18787/api/warden/ticket)" = 403
echo "Internal auth OK"
'@
[IO.File]::WriteAllText("$work/deploy.sh",$script.Replace([string][char]13,""),[Text.UTF8Encoding]::new($false))
& $scp -q -o BatchMode=yes "$work/deploy.sh" "$work/release.tar.gz" "aidev:$target/"
Assert-Exit
& $ssh -o BatchMode=yes aidev "bash $target/deploy.sh $target $rev"
Assert-Exit