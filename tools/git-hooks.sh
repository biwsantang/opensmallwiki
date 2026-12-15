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
  local version git_dir common_dir hooks configured name hook wrapper
  require_gitleaks
  version=$(lefthook version) && [[ "$version" == '› 2.3.2' || "$version" == 2.3.2 ]] ||
    fail 'Install Lefthook 2.3.2 and make it available on PATH.'
  git_dir=$(git rev-parse --absolute-git-dir)
  common_dir=$(git rev-parse --path-format=absolute --git-common-dir)
  hooks="$git_dir/opensmallwiki-hooks"
  configured=$(git config --get core.hooksPath || :)
  if [[ -n "$configured" && "$configured" != "$hooks" ]]; then
    fail "Review your custom core.hooksPath before installing: $configured"
  fi
  if [[ -z "$configured" ]]; then
    for hook in "$common_dir/hooks/"*; do
      if [[ "$hook" != *.sample && ( -x "$hook" || -L "$hook" ) ]]; then
        fail "Existing hook at $hook; review it before installing."
      fi
    done
    # With worktreeConfig enabled, a shared core.worktree or core.bare=true
    # must first be moved to the main worktree's config (git-worktree(1)).
    if [[ "$(git config --bool --get extensions.worktreeConfig || :)" != true ]] &&
      { git config --local --get core.worktree >/dev/null ||
        [[ "$(git config --local --bool --get core.bare || :)" == true ]]; }; then
      fail 'Review core.worktree and core.bare before enabling worktree configuration.'
    fi
  fi
  lefthook validate
  [[ ! -L "$hooks" ]] || fail "Hook directory is a symlink: $hooks"
  mkdir -p "$hooks"
  for name in pre-commit pre-push; do
    hook="$hooks/$name"
    # Invoke Lefthook directly so it never auto-installs or stages fixes.
    wrapper=$(printf '#!/bin/sh\nexec lefthook run %s --no-auto-install --no-stage-fixed "$@"' "$name")
    if [[ -L "$hook" ]] || { [[ -e "$hook" ]] && ! cmp -s "$hook" - <<< "$wrapper"; }; then
      fail "Existing $name hook at $hook; review it before installing."
    fi
    if [[ ! -e "$hook" ]]; then
      (umask 022; set -o noclobber; printf '%s\n' "$wrapper" > "$hook")
    fi
    chmod +x "$hook"
  done
  git config --local extensions.worktreeConfig true
  git config --worktree core.hooksPath "$hooks"
  printf 'Lefthook enabled for %s\n' "$(git rev-parse --show-toplevel)"
}

staged_quality() {
  local list file
  local -a files=()
  list=$(mktemp)
  trap 'rm -f -- "$list"' EXIT
  git diff --cached --name-only --diff-filter=ACMRT -z -- \
    ':(glob)apps/*/src/**/*.ts' ':(glob)apps/*/src/**/*.js' \
    ':(glob)packages/*/src/**/*.ts' ':(glob)packages/*/src/**/*.js' \
    ':(glob)tools/*.mjs' ':(glob)tests/**/*.ts' ':(glob)tests/**/*.js' > "$list"
  while IFS= read -r -d '' file; do
    git --literal-pathspecs diff --quiet -- "$file" ||
      fail "Stage or set aside unstaged changes before checking: $file"
    files+=("./$file")
  done < "$list"
  rm -f -- "$list"
  trap - EXIT
  if ((${#files[@]})); then
    ./node_modules/.bin/oxfmt --check "${files[@]}"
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
