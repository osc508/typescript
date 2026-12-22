#!/bin/sh
# Builds the pages for https://osc508.github.io/typescript/ into _site.
set -eu
cd "$(dirname "$0")/.."
rm -rf _site
node_modules/.bin/typedoc
# The title links to the website, and TypeDoc can't give it a text of its own.
find _site -name '*.html' -exec perl -pi -e \
  's{(<a href="/" class="title">)[^<]*(</a>)}{$1OSC 508$2}' {} +
