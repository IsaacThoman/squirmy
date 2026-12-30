#!/usr/bin/env bash
# Backs a running server up over its API, wipes it, restores the archive with the documented
# command and signs in again.
#
#   backup-round-trip.sh <app container> <postgres container> <network> <image> <url>
#
# It destroys the data of both containers. The server must be new: this creates its admin.
set -euo pipefail
app=$1 postgres=$2 network=$3 image=$4 url=$5
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
database=postgres://squirmy:squirmy@postgres:5432/squirmy

api() { curl --silent --show-error --fail-with-body --cookie-jar "$work/cookies" --cookie "$work/cookies" -H 'X-Squirmy-Client: web' -H 'X-Squirmy-Request: 1' -H 'Content-Type: application/json' "$@"; }
field() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(eval("("+s+")")'"$1"'))'; }
ready() {
  for _ in $(seq 1 150); do 
    curl --silent --fail "$url/ready" > /dev/null && return
    [ "$(docker inspect --format '{{.State.Running}}' "$app")" = true ] || break
    sleep 0.4
  done
  docker logs "$app"
  return 1
}
# The archive on standard input, in a one-off container with the app's data folder.
restore() { docker run --rm -i --network "$network" --volumes-from "$app" -e "DATABASE_URL=$database" "$image" node apps/server/dist/restore.js "$@"; }
fails_with() {
  local expected=$1
  shift
  if "$@" > "$work/out" 2>&1; then echo "Expected a refusal: $expected"; exit 1; fi
  grep -q -- "$expected" "$work/out" || { cat "$work/out"; exit 1; }
  echo "refused: $(tail -1 "$work/out")"
}

ready
api -d '{"username":"alex","password":"correct horse 1"}' "$url/api/v1/setup" > /dev/null
api -d '{"name":"Kept in the backup"}' "$url/api/v1/playlists" > /dev/null
docker exec "$app" sh -c 'mkdir -p /data/assets/ab && echo cover > /data/assets/ab/cover.jpg'

api -X POST -d '{}' "$url/api/v1/admin/host/backups" > /dev/null
for _ in $(seq 1 100); do
  list=$(api "$url/api/v1/admin/host/backups")
  [ "$(field .creating <<< "$list")" = false ] && break
  sleep 0.3
done
name=$(field '.items[0].name' <<< "$list") || { echo "$list"; exit 1; }
path=$(api -d '{"currentPassword":"correct horse 1"}' "$url/api/v1/admin/host/backups/$name/download" | field .url)
api "$url$path" -o "$work/backup.tar.gz"
tar -tzf "$work/backup.tar.gz"
key=$(docker exec "$app" sha256sum /data/secret.key)

fails_with 'Stop Squirmy first' restore --replace < "$work/backup.tar.gz"

echo "Wiping the server"
docker stop "$app" > /dev/null
docker run --rm --volumes-from "$app" "$image" sh -c 'rm -rf /data/* /data/.[!.]*'
docker exec "$postgres" psql -q -U squirmy -d postgres -c 'drop database squirmy with (force)' -c 'create database squirmy'

head -c 5000 "$work/backup.tar.gz" > "$work/cut.tar.gz"
fails_with 'Not restored' restore < "$work/cut.tar.gz"
restore < "$work/backup.tar.gz"
fails_with 'add --replace' restore < "$work/backup.tar.gz"
restore --replace < "$work/backup.tar.gz"

docker start "$app" > /dev/null
ready
[ "$(docker exec "$app" sha256sum /data/secret.key)" = "$key" ]
[ "$(docker exec "$app" cat /data/assets/ab/cover.jpg)" = cover ]
rm "$work/cookies"
api -d '{"username":"alex","password":"correct horse 1"}' "$url/api/v1/auth/login" > /dev/null
api "$url/api/v1/playlists" | grep -q 'Kept in the backup'
api "$url/api/v1/admin/host/logs" | grep -q 'running as all'
echo "The restored server has its account, playlist, key and artwork"
