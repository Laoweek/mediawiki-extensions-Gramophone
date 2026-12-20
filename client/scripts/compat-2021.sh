#!/bin/sh
# Runs scripts/compat-check.mjs in the oldest browsers of Baseline 2021 (Chrome and Edge 96,
# Firefox 95, Safari 15.2, from `npx browserslist "baseline 2021"`), with the Playwright release
# that shipped each: Chromium 96 and WebKit 15 from Playwright 1.15's Docker image, Firefox 95 from
# Playwright 1.18's. The WebKit is Playwright's Linux build of that time, not Safari.
#
#   sh scripts/compat-2021.sh [--rl]
#
# Needs Docker and the network (the images, and playwright-core from npm inside them).
set -eu

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
status=0

run() {
	version="$1"
	browsers="$2"
	shift 2
	# Runs as root to install PulseAudio: Firefox fails to play media without an audio output.
	# The screenshots then go back to the caller's user.
	docker run --rm --init --ipc=host -e OWNER="$(id -u):$(id -g)" \
		-e GRAMOPHONE_PLAYWRIGHT=/tmp/pw/node_modules/playwright-core \
		-v "$REPO:/repo" -w /repo/client "mcr.microsoft.com/playwright:v$version-focal" \
		sh -ec 'browsers="$1"
			shift
			case "$browsers" in *firefox*)
				apt-get update -qq > /dev/null
				DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends pulseaudio > /dev/null 2>&1
				pulseaudio -D --exit-idle-time=-1 2> /dev/null
			esac
			npm install --silent --no-audit --no-fund --prefix /tmp/pw "playwright-core@$0" > /dev/null
			code=0
			node scripts/compat-check.mjs --browsers="$browsers" "$@" || code=$?
			chown -R "$OWNER" demo/screenshots/compat
			exit "$code"' "$version" "$browsers" "$@" || status=1
}

run 1.15.2 chromium,webkit "$@"
run 1.18.1 firefox "$@"
exit "$status"
