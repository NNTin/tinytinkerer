# litellm

<!-- BEGIN GENERATED: .agent/README.md — do not edit; run `pnpm sync:skill-readme`

# `.agent` — WAT skills (Workflow · Agent · Tools)

Skills the agent uses to work in this repo. Core idea: **offload deterministic steps to scripts so you stay focused on decisions.** Chained 90%-accurate manual steps decay fast (0.9^5 ≈ 59%) — scripts don't drift, and they save tokens.

## Skill layout

```
.agent/skills/<skill-name>/
  SKILL.md      # when to use, how, available tools, constraints, success criteria
  workflows/    # OPTIONAL: markdown SOPs (some skills are just SKILL.md + tools/)
  tools/        # deterministic scripts SKILL.md / the workflows call
```

## How you (the agent) work

1. Match the task to a skill, read its `SKILL.md`.
2. If it has `workflows/`, scan their **filenames** for a relevant SOP — don't read every file.
3. Follow `SKILL.md` (and the SOP, if any); run the tool scripts instead of doing the steps by hand.
4. **Self-evolve:** if you solved something repeatable the hard way, capture it as a new workflow SOP (+ tool). Future agents thank you.

END GENERATED: .agent/README.md -->

Operate and debug the hosted LiteLLM service used by tinytinkerer. It runs on Kubernetes, and
[lair.nntin.xyz](https://github.com/NNTin/lair.nntin.xyz) owns it. Its
[`docs/litellm/deployment.md`](https://github.com/NNTin/lair.nntin.xyz/blob/develop/docs/litellm/deployment.md) covers setup, models,
sign-ins, keys, backups and updates. This skill covers tinytinkerer's side.

## When to use

- tinytinkerer's LiteLLM provider fails, lists stale models, or returns opaque 400/401/429/5xx errors.
- A user asks which models are available or exposed to tinytinkerer.
- You need to add or retire a model, or to renew the ChatGPT or Copilot sign-in.
- You need another LiteLLM API path, or want to test a local edge worker against the real service.

## How

1. Run `tools/litellm-status.sh` first for any symptom.
2. Pick the workflow that matches the task and follow it.
3. Check `git status` in the target repository before editing anything.

The tools need `kubectl` access to the cluster (`~/.kube/canfactory.yaml` on `nuc-server`). Without it, only the public
addresses can be checked.

## Tools

All read secrets inside the pods and print only model names and statuses, never keys.

- `tools/litellm-status.sh`: pods, `config.yaml` against the live models, tinytinkerer's keys and limits. Exit 0 = aligned,
  1 = drift, 2 = unreachable.
- `tools/list-live-models.sh [--prefix PREFIX]`: live model ids, one per line.
- `tools/smoke-test-models.sh [MODEL ...]`: one minimal streamed chat per model (default: all live `chatgpt/*`).
- `tools/probe-api.sh [--public-base URL] [--no-public]`: internal API paths, `/model/info` limits, public routing.

## Workflows

- `workflows/diagnose-errors.md`: errors and stale model lists, known failure signatures.
- `workflows/add-or-remove-model.md`: change the model list.
- `workflows/refresh-chatgpt-auth.md`: renew the ChatGPT or GitHub Copilot sign-in.
- `workflows/local-edge-and-api.md`: API paths, key route scopes, a local edge worker.

## Where things are

- Service (lair repository): `infrastructure/kubernetes/services/litellm/` (`config.yaml` has the models, `route.yaml` the
  public paths), namespace `litellm`
- Edge: `apps/edge/src/routes/models.ts` (proxying, caching, backoff, caller validation) and
  `apps/edge/src/lib/litellm-user-keys.ts` (per-user and anonymous keys)
- Browser: `packages/app/app-browser/src/models.ts`, `packages/app/app-browser/src/runtime/litellm-provider.ts`,
  `packages/app/app-browser/src/runtime/react-decider.ts`

## Facts

- Public host: `https://litellm.nntin.xyz`. Only the API paths in `route.yaml` are open; everything else, such as
  `/openapi.json`, redirects to Authentik.
- Each Worker (develop, production) has its own management key and its own `LITELLM_USER_KEY_SECRET`. It creates one key per
  GitHub user, `tinytinkerer-<namespace>-github-<id>`, and one for visitors, `tinytinkerer-<namespace>-anonymous`. The
  namespace is derived from the secret. There is no shared key to keep in sync: the edge applies changed limits and
  models at the user's next request.
- Visitors and signed-in users get the access group `chatgpt-subscription`; `LITELLM_TRUSTED_USERS` get every model. The
  picker shows what the caller's key may use.
- Two caches follow: the edge keeps model lists for 5 minutes, the browser keeps them in memory (Settings refresh bypasses it).
- **Listed does not mean usable.** A `chatgpt/*` model can be listed and still be refused by the account. Never expose one
  that fails `tools/smoke-test-models.sh`, not even as a fallback.
- `key_type: "llm_api"` on `/key/generate` blocks metadata paths such as `/model/info`. Set
  `allowed_routes: ["llm_api_routes", "info_routes"]` instead.
- `/model/info` is the source for a model's `mode` and context window. The context gauge also needs
  `stream_options.include_usage` on the final streamed call.
- PR previews use the develop edge. Test edge changes with a local worker.

## Constraints

- LiteLLM is a production service that others use too (Open WebUI). Every change of `config.yaml` restarts it.
- Calls run on the owner's personal subscriptions. Keep tests short.
- Never print `LITELLM_MASTER_KEY` or other secrets in commands, logs, PR bodies or answers.

## Success criteria

- `tools/litellm-status.sh` exits 0, and every exposed `chatgpt/*` model passes `tools/smoke-test-models.sh`.
- tinytinkerer code changes are verified with focused tests and typechecks.
