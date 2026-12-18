#!/usr/bin/env bash
# Runs the extension's PHP checks in a throwaway MediaWiki container (1.47 unless GRAMOPHONE_PHP_IMAGE says otherwise): parser tests (both
# runners), PHPUnit, phpcs, extension.json validation and php -l. Prints a summary and removes
# the container. Needs Docker (Colima). Takes a few minutes, mostly installing dev dependencies.
set -euo pipefail

IMAGE="${GRAMOPHONE_PHP_IMAGE:-mediawiki:1.47}"
NAME="gramophone-php-test-$$"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
EXT="Gramophone"

docker run -d --name "$NAME" --entrypoint sleep \
	-v "$ROOT:/var/www/html/extensions/$EXT:ro" "$IMAGE" infinity >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT

# The image ships no Composer or unzip and the release tarball has no PHPUnit configuration.
docker exec "$NAME" sh -ec '
	export DEBIAN_FRONTEND=noninteractive
	apt-get update -qq > /dev/null && apt-get install -y -qq unzip > /dev/null
	cd /var/www/html
	version=$(grep -m1 -o "MW_VERSION'"'"', '"'"'[0-9.]*" includes/Defines.php | grep -o "[0-9][0-9.]*$")
	# Composer is pinned and checked against the sha256 published on getcomposer.org/download and
	# on the GitHub release. Change the version and the hash together.
	composer_version=2.11.3
	composer_sha256=04f8b003da4e3a2459056591fbfebd02b4dc3e5adeb158616b90cf55a65113ec
	curl -fsSL --retry 4 --retry-all-errors "https://getcomposer.org/download/$composer_version/composer.phar" -o /usr/local/bin/composer
	echo "$composer_sha256  /usr/local/bin/composer" | sha256sum -c --quiet -
	chmod +x /usr/local/bin/composer
	curl -fsSL --retry 4 --retry-all-errors "https://raw.githubusercontent.com/wikimedia/mediawiki/$version/phpunit.xml.template" -o phpunit.xml.template
	COMPOSER_ALLOW_SUPERUSER=1 composer update --no-interaction --no-progress --quiet
	php maintenance/run.php install --dbtype sqlite --dbpath /var/www/data --server http://localhost \
		--scriptpath "" --lang en --pass "gramophone-$(date +%s)-test" GramophoneTest Admin > /dev/null
	echo "wfLoadExtension( '"'"'Gramophone'"'"' );" >> LocalSettings.php
'

status=0
run() {
	local label="$1"
	shift
	echo "== $label"
	if docker exec -w /var/www/html "$NAME" "$@"; then echo "-- $label: pass"; else echo "-- $label: FAIL"; status=1; fi
}

# The shell command for a PHPUnit run. PHPUnit exits 0 when a filter selects no tests, so a
# run that executed none fails.
phpunit_command() {
	echo "COMPOSER_ALLOW_SUPERUSER=1 composer phpunit:entrypoint -- $* > /tmp/phpunit.log 2>&1; code=\$?; cat /tmp/phpunit.log;
		! grep -q 'No tests executed' /tmp/phpunit.log && [ \$code = 0 ]"
}

run "php -l" sh -c "find extensions/$EXT/includes extensions/$EXT/tests -name '*.php' -print0 | xargs -0 -n1 php -l > /dev/null"
run "extension.json" php maintenance/run.php validateRegistrationFile "extensions/$EXT/extension.json"
run "parser tests" php tests/parser/parserTests.php --quiet --file="extensions/$EXT/tests/parser/gramophoneParserTests.txt"
# composer phpunit generates a test class for each extension parser test file, in the extensions suite.
run "parser tests (PHPUnit)" sh -c "$(phpunit_command --testsuite extensions --filter gramophoneParserTests)"
run "PHPUnit" sh -c "$(phpunit_command "extensions/$EXT/tests/phpunit")"
run "phpcs" vendor/bin/phpcs -p -s --standard=vendor/mediawiki/mediawiki-codesniffer/MediaWiki --extensions=php "extensions/$EXT/includes" "extensions/$EXT/tests"

[ "$status" = 0 ] && echo "all PHP checks passed" || echo "some PHP checks failed"
exit "$status"
