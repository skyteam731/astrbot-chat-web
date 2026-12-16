#!/bin/sh
# Build a Keycloak theme directory from the same assets served by Chat.
set -eu
root=$(cd "$(dirname "$0")/../.." && pwd)
dest=${1:?Pass an output directory}/insetext/login
mkdir -p "$dest/resources/css"
cp "$root/deploy/keycloak/insetext/login/theme.properties" "$dest/theme.properties"
cp "$root/static/chat-entry.css" "$root/static/studio-mark.svg" "$dest/resources/css/"
