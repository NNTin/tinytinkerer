# Renew the ChatGPT or GitHub Copilot sign-in

Use for: all models of one provider fail with authentication errors while the others work.

1. Confirm that it is the sign-in: `.agent/skills/litellm/tools/smoke-test-models.sh` (add names for other models). If only one
   model fails with `...not supported when using Codex with a ChatGPT account`, the account lost that model: see
   `add-or-remove-model.md`.
2. In the lair checkout on `nuc-server`, run `tools/ai/login.sh chatgpt --again` or `tools/ai/login.sh copilot --again`. It prints an
   address and a code. **The owner has to enter it** with the account that has the subscription; the command waits.
3. Run the smoke test again. A restart is not needed. The sign-in is on a persistent volume and renews itself.
