export type Bindings = {
  GITHUB_CLIENT_ID?: string
  GITHUB_CLIENT_SECRET?: string
  TAVILY_API_KEY?: string
  ALLOWED_ORIGIN?: string
  ALLOWED_ORIGINS?: string
  /**
   * Comma-separated origins (same syntax as ALLOWED_ORIGINS) whose requests to
   * the models, search and MCP routes must carry a GitHub token: without one
   * they get 401 and never use the anonymous LiteLLM key. See
   * lib/require-auth-origins.ts.
   */
  REQUIRE_AUTH_ORIGINS?: string
  /** Set to 'true' to allow all origins (dev only). When absent, no CORS header is sent. */
  ALLOW_ALL_ORIGINS?: string
  /** LiteLLM key with permission to create/update/read virtual keys. */
  LITELLM_KEY_MANAGEMENT_API_KEY?: string
  /** Secret used to derive stable per-GitHub-user LiteLLM virtual key values. */
  LITELLM_USER_KEY_SECRET?: string
  LITELLM_BASE_URL?: string
  LITELLM_ALLOWED_BASE_URLS?: string
  /** Optional comma-separated allowlist of GitHub numeric ids or logins. */
  GITHUB_ALLOWED_USERS?: string
  /** Per-user LiteLLM virtual-key budget in USD (default 1). */
  LITELLM_USER_MAX_BUDGET_USD?: string
  /** Per-user LiteLLM budget reset duration (default 30d). */
  LITELLM_USER_BUDGET_DURATION?: string
  /** Per-user LiteLLM request-per-minute limit (default 10). */
  LITELLM_USER_RPM_LIMIT?: string
  /** Per-user LiteLLM token-per-minute limit (default 100000). */
  LITELLM_USER_TPM_LIMIT?: string
  /**
   * Comma-separated models or LiteLLM access groups of every generated key, visitors
   * included. Empty means all configured models.
   */
  LITELLM_USER_MODELS?: string
  /**
   * Comma-separated GitHub numeric ids that get the LITELLM_TRUSTED_* models and limits
   * instead of the LITELLM_USER_* ones. Ids only: a login can change hands.
   */
  LITELLM_TRUSTED_USERS?: string
  /** Limits of LITELLM_TRUSTED_USERS. Each defaults to the LITELLM_USER_* value. */
  LITELLM_TRUSTED_MAX_BUDGET_USD?: string
  LITELLM_TRUSTED_BUDGET_DURATION?: string
  LITELLM_TRUSTED_RPM_LIMIT?: string
  LITELLM_TRUSTED_TPM_LIMIT?: string
  /** Their models, like LITELLM_USER_MODELS. 'all-proxy-models' means every model. */
  LITELLM_TRUSTED_MODELS?: string
  /** Anonymous (unauthenticated) user LiteLLM virtual-key budget in USD (default 0.10). */
  LITELLM_ANONYMOUS_MAX_BUDGET_USD?: string
  /** Anonymous user LiteLLM budget reset duration (default 30d). */
  LITELLM_ANONYMOUS_BUDGET_DURATION?: string
  /** Anonymous user LiteLLM request-per-minute limit (default 6). */
  LITELLM_ANONYMOUS_RPM_LIMIT?: string
  /** Anonymous user LiteLLM token-per-minute limit (default 20000). */
  LITELLM_ANONYMOUS_TPM_LIMIT?: string
  /**
   * Comma-separated hostnames the MCP proxy may connect to. Unset/empty keeps
   * the built-in private-address blocklist; when set, ONLY listed hosts pass
   * (see routes/mcp.ts).
   */
  MCP_ALLOWED_HOSTS?: string
  /**
   * Comma-separated hostnames of host-provided MCP servers (issue #510, T2),
   * e.g. KiPrint for CanFactory. Always reachable, even when MCP_ALLOWED_HOSTS
   * is set, and the only hosts eligible for MCP_HOST_TOKENS injection.
   */
  MCP_HOST_SERVERS?: string
  /**
   * Secret: JSON object mapping a MCP_HOST_SERVERS hostname to the bearer
   * token the edge sends it, e.g. `{"kiprint.nntin.xyz":"<token>"}`. The
   * browser's own `bearerToken` is dropped for these hosts.
   */
  MCP_HOST_TOKENS?: string
  /** Inbound rate-limit window in seconds (default 60). See lib/inbound-rate-limit.ts. */
  RATE_LIMIT_WINDOW_SECONDS?: string
  /** Max OAuth code exchanges per caller per window (default 10; '0' disables). */
  RATE_LIMIT_AUTH_MAX?: string
  /** Max search requests per caller per window (default 30; '0' disables). */
  RATE_LIMIT_SEARCH_MAX?: string
  /** Max MCP discover/call requests per caller per window (default 60; '0' disables). */
  RATE_LIMIT_MCP_MAX?: string
  /** Sentry DSN for edge error reporting (secret; telemetry no-ops when absent). */
  SENTRY_DSN?: string
  /** Release identifier (build hash) for Sentry events. */
  SENTRY_RELEASE?: string
  /** Deployment environment label for Sentry (production, develop). */
  SENTRY_ENVIRONMENT?: string
}
