#!/usr/bin/env bash
set -euo pipefail

if [ $# -ne 1 ]; then
  echo "Usage: ./scripts/push-to-github.sh git@github.com:USER/REPO.git"
  exit 1
fi

REMOTE="$1"

git init
git add .
git commit -m "Initial Velotube backend and Android APK workflow"
git branch -M main
git remote add origin "$REMOTE"
git push -u origin main
