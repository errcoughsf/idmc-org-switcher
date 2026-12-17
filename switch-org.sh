#!/bin/sh
# macOS/Linux launcher for the IDMC Org Switcher.
# Usage: ./switch-org.sh [org-name | --add]
cd "$(dirname "$0")"
node switch-org.js "$@"
