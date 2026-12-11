#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

require_gitleaks() {
  local version
  version=$(gitleaks version) && [[ "$version" == 8.30.1 ]] ||
    fail 'Install Gitleaks 8.30.1 and make it available on PATH.'
}

install_hooks() {
  local version hook wrapper
  require_gitleaks
  version=$(lefthook version) && [[ "$version" == '› 2.3.2' || "$version" == 2.3.2 ]] ||
    fail 'Install Lefthook 2.3.2 and make it available on PATH.'
  if git config --get core.hooksPath >/dev/null; then
    fail 'Review your custom core.hooksPath before installing these hooks.'
  fi
  hook=$(git rev-parse --git-path hooks/pre-commit)
  # Normal Lefthook pre-commit automatically hides partially staged edits.
  wrapper='#!/bin/sh
exec lefthook run pre-commit --no-stage-fixed "$@"'
  if [[ -L "$hook" ]] || { [[ -e "$hook" ]] && ! cmp -s "$hook" - <<< "$wrapper"; }; then
    fail "Existing pre-commit hook at $hook; review it before installing."
  fi
  lefthook validate
  lefthook install pre-push
  if [[ ! -e "$hook" ]]; then
    (umask 022; set -o noclobber; printf '%s\n' "$wrapper" > "$hook")
  fi
  chmod +x "$hook"
}

staged_quality() {
  local list file
  local -a files=() js_files=()
  list=$(mktemp)
  trap 'rm -f -- "$list"' EXIT
  git diff --cached --name-only --diff-filter=ACMRT -z -- \
    ':(glob)apps/*/src/**/*.ts' ':(glob)apps/*/src/**/*.js' \
    ':(glob)packages/*/src/**/*.ts' ':(glob)packages/*/src/**/*.js' \
    ':(glob)tools/*.mjs' ':(glob)tests/**/*.ts' ':(glob)tests/**/*.js' \
    ':(exclude,glob)packages/core/src/vendor/**' > "$list"
  while IFS= read -r -d '' file; do
    git --literal-pathspecs diff --quiet -- "$file" ||
      fail "Stage or set aside unstaged changes before checking: $file"
    files+=("./$file")
    [[ "$file" == *.ts ]] || js_files+=("./$file")
  done < "$list"
  rm -f -- "$list"
  trap - EXIT
  if ((${#js_files[@]})); then
    ./node_modules/.bin/oxfmt --check "${js_files[@]}"
  fi
  if ((${#files[@]})); then
    ./node_modules/.bin/effect-tsgo oxlint --type-aware \
      -c oxlint.config.mjs --deny-warnings "${files[@]}"
  fi
}

# Resolve tags to commits and accept only full object IDs from Git's hook input.
commit_id() {
  [[ "$1" =~ ^([[:xdigit:]]{40}|[[:xdigit:]]{64})$ ]] ||
    fail "Invalid object ID in Git pre-push input: $1"
  git rev-parse --verify "$1^{commit}"
}

outgoing_secrets() {
  local local_ref local_oid remote_ref remote_oid extra tip base range
  while read -r local_ref local_oid remote_ref remote_oid extra; do
    [[ -n "$local_ref" && -n "$remote_ref" && -z "$extra" ]] ||
      fail 'Invalid Git pre-push input.'
    [[ "$local_oid" =~ ^(0{40}|0{64})$ ]] && continue
    require_gitleaks
    [[ "$(git rev-parse --is-shallow-repository)" == false ]] ||
      fail 'Fetch full Git history before pushing with secret scanning enabled.'
    tip=$(commit_id "$local_oid")
    range=$tip
    if [[ ! "$remote_oid" =~ ^(0{40}|0{64})$ ]]; then
      base=$(commit_id "$remote_oid") ||
        fail "Fetch $remote_ref before pushing so its outgoing commits can be scanned."
      range="$base..$tip"
    fi
    printf 'Scanning outgoing commits for %s\n' "$remote_ref"
    gitleaks git --redact=100 --no-banner --ignore-gitleaks-allow \
      --log-opts="--diff-merges=first-parent --no-ext-diff --no-textconv $range --" .
  done
}

case "${1:-}" in
  install) install_hooks ;;
  staged-quality) staged_quality ;;
  staged-secrets)
    require_gitleaks
    gitleaks git --staged --redact=100 --no-banner --ignore-gitleaks-allow .
    ;;
  outgoing-secrets) outgoing_secrets ;;
  *) fail 'Expected install, staged-quality, staged-secrets, or outgoing-secrets.' ;;
esac
