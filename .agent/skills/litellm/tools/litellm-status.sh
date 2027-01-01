#!/usr/bin/env bash
# One-shot LiteLLM diagnostic: pods, config.yaml against the live model list, and the keys that
# tinytinkerer's Workers created, with their limits. Run this first for any LiteLLM symptom.
#
# Usage: litellm-status.sh
# Exit:  0 no drift | 1 drift detected | 2 service/config unreachable
set -euo pipefail

TOOLS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG=~/git/lair.nntin.xyz/infrastructure/kubernetes/services/litellm/config.yaml
export KUBECONFIG="${KUBECONFIG:-$HOME/.kube/canfactory.yaml}"

echo "== Pods =="
kubectl -n litellm get pods || exit 2
echo

if [[ ! -f "$CONFIG" ]]; then
  echo "ERROR: $CONFIG not found" >&2
  exit 2
fi
config_models="$(sed -nE 's/^[[:space:]]*-[[:space:]]*model_name:[[:space:]]*//p' "$CONFIG" | LC_ALL=C sort)"
live_models="$("$TOOLS_DIR/list-live-models.sh" | LC_ALL=C sort)" || exit 2
echo "== Live models (/v1/models) =="
echo "$live_models"
echo

echo "== tinytinkerer's keys (empty models = every model) =="
kubectl -n litellm exec -i postgres-0 -- psql -U postgres -d litellm -P pager=off -v ON_ERROR_STOP=1 -f - <<'SQL' || exit 2
select key_alias, models, max_budget, round(spend::numeric, 4) as spend, rpm_limit, tpm_limit, updated_at::date
from "LiteLLM_VerificationToken" where key_alias like 'tinytinkerer-%' order by key_alias;
SQL

echo "== Drift report =="
drift="$(LC_ALL=C diff <(echo "$config_models") <(echo "$live_models") | sed -nE \
  's/^< (.*)/DRIFT: in config.yaml but not live (not applied?): \1/p; s/^> (.*)/DRIFT: live but not in config.yaml: \1/p' || true)"
if [[ -n "$drift" ]]; then
  echo "$drift"
  exit 1
fi
echo "OK: config == live ($(wc -l <<<"$live_models") models)"
