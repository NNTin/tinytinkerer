# Add or remove a LiteLLM model

The list is `infrastructure/kubernetes/services/litellm/config.yaml` in lair.nntin.xyz. That repository is changed directly on
`develop`; its `docs/litellm/deployment.md` describes the models and sign-ins.

1. Record the state before: `.agent/skills/litellm/tools/litellm-status.sh`.
2. Edit `config.yaml`. Copy the shape of an entry with the same prefix, including `model_info`.
3. Apply it, in the lair checkout. LiteLLM restarts and is offline for about 30 seconds:

   ```bash
   kubectl apply --server-side -k infrastructure/kubernetes/services/litellm
   kubectl -n litellm rollout status deploy/litellm
   ```

4. Test a new model: `.agent/skills/litellm/tools/smoke-test-models.sh <model>`. If it prints `ERR`, remove it again: listed does
   not mean usable.
5. Who sees it: `model_info.access_groups: [chatgpt-subscription]` in `config.yaml` offers it to everyone, visitors included.
   Without the group, only `LITELLM_TRUSTED_USERS` get it. Never add the group to a model that is billed by use.
6. If the default model goes away, change `DEFAULT_LITELLM_MODEL` in `packages/shared/contracts/src/edge.ts`.
7. Run `litellm-status.sh` again; it must exit 0. The edge caches model lists for 5 minutes.
