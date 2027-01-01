import { afterEach, describe, expect, it, vi } from 'vitest'
import { setCaptureMessageSink, type CaptureMessageSink } from '@tinytinkerer/sentry-telemetry'
import {
  clearLiteLLMUserKeyCache,
  deriveLiteLLMUserCredentialKey,
  provisionedMarkerCacheSize,
  requireLiteLLMUserKeyConfiguration,
  resolveAnonymousLiteLLMKey,
  resolveLiteLLMUserKey
} from './litellm-user-keys.js'
import type { Bindings } from './bindings.js'
import type { CallerIdentity } from './caller-validation.js'
import { makeCacheMock } from '../test/cache-mock.js'
import { SWEEP_EVERY_N_SETS } from './expiring-map.js'

// Mirrors the module's own (unexported) PROVISIONED_TTL_MS — how long a
// provisioned marker is trusted before re-checking LiteLLM.
const PROVISIONED_TTL_MS = 10 * 60_000

const BASE_URL = 'https://litellm.nntin.xyz'
const IDENTITY: CallerIdentity = { id: '12345', login: 'nntin' }
const OTHER_IDENTITY: CallerIdentity = { id: '67890', login: 'other-user' }

const CONFIGURED_ENV: Bindings = {
  LITELLM_KEY_MANAGEMENT_API_KEY: 'litellm-management-key',
  LITELLM_USER_KEY_SECRET: 'litellm-user-key-secret'
}

const toRequestUrl = (input: RequestInfo | URL): string => {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.href
  return input.url
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  })

// The per-user key alias is namespaced by a non-reversible digest of
// LITELLM_USER_KEY_SECRET (`tinytinkerer-<digest>-github-<id>`), so tests must
// not hardcode it.
const ALIAS_PATTERN = /^tinytinkerer-[0-9a-f]{12}-github-12345$/
// The anonymous tier uses a fixed identity (no GitHub id) under the same
// per-deployment namespace.
const ANONYMOUS_ALIAS_PATTERN = /^tinytinkerer-[0-9a-f]{12}-anonymous$/

/**
 * Key-management fetch stub. `keyInfoForAttempt` lets a test return a different
 * `/v2/key/info` body per call (used by the generate-race path, which re-reads
 * by alias after a duplicate-alias 400). It receives the alias the route asked
 * for so an "existing key" response can echo the real (namespaced) alias.
 */
const keyManagementStub = (options: {
  keyInfoForAttempt?: (attempt: number, requestedAlias: string) => Response
  generate?: (body: { key?: string }) => Response
  update?: (body: Record<string, unknown>) => Response
}) => {
  let infoAttempt = 0
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(toRequestUrl(input)).pathname
    if (path === '/v2/key/info') {
      infoAttempt += 1
      const rawBody = typeof init?.body === 'string' ? init.body : '{}'
      const requestedAlias =
        (JSON.parse(rawBody) as { key_aliases?: string[] }).key_aliases?.[0] ?? ''
      return Promise.resolve(
        options.keyInfoForAttempt?.(infoAttempt, requestedAlias) ?? jsonResponse({ info: [] })
      )
    }
    if (path === '/key/generate') {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}'
      const body = JSON.parse(rawBody) as { key?: string }
      return Promise.resolve(options.generate?.(body) ?? jsonResponse({ key: body.key }))
    }
    if (path === '/key/update') {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}'
      const body = JSON.parse(rawBody) as Record<string, unknown>
      return Promise.resolve(options.update?.(body) ?? jsonResponse({ updated: true }))
    }
    return Promise.resolve(new Response('unexpected', { status: 500 }))
  })
}

const requestBodyForPath = (
  fetchSpy: ReturnType<typeof vi.fn>,
  path: string
): Record<string, unknown> => {
  const call = (fetchSpy.mock.calls as Array<[RequestInfo | URL, RequestInit | undefined]>).find(
    ([input]) => new URL(toRequestUrl(input)).pathname === path
  )
  if (!call) throw new Error(`expected a ${path} call`)
  const rawBody = call[1]?.body
  if (typeof rawBody !== 'string') throw new Error('expected a JSON body')
  return JSON.parse(rawBody) as Record<string, unknown>
}

const generateBody = (fetchSpy: ReturnType<typeof vi.fn>): Record<string, unknown> =>
  requestBodyForPath(fetchSpy, '/key/generate')

const updateBody = (fetchSpy: ReturnType<typeof vi.fn>): Record<string, unknown> =>
  requestBodyForPath(fetchSpy, '/key/update')

describe('litellm-user-keys', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    void clearLiteLLMUserKeyCache()
  })

  it('reports configuration gaps', () => {
    expect(requireLiteLLMUserKeyConfiguration({})).toBe(
      'LiteLLM user key provisioning is not configured.'
    )
    expect(
      requireLiteLLMUserKeyConfiguration({
        LITELLM_KEY_MANAGEMENT_API_KEY: 'k'
      })
    ).toBe('LiteLLM user key provisioning is not configured.')
    expect(requireLiteLLMUserKeyConfiguration(CONFIGURED_ENV)).toBeUndefined()
  })

  it('derives a stable credential key that is distinct per user, base URL, and secret', async () => {
    const a = await deriveLiteLLMUserCredentialKey(CONFIGURED_ENV, IDENTITY, BASE_URL)
    // Stable for the same inputs (backoff/marker scopes must survive isolates).
    expect(await deriveLiteLLMUserCredentialKey(CONFIGURED_ENV, IDENTITY, BASE_URL)).toBe(a)
    // Distinct per GitHub user — one user's backoff/key scope cannot collide.
    expect(await deriveLiteLLMUserCredentialKey(CONFIGURED_ENV, OTHER_IDENTITY, BASE_URL)).not.toBe(
      a
    )
    // Distinct per LiteLLM deployment base URL (issue #146).
    expect(
      await deriveLiteLLMUserCredentialKey(
        CONFIGURED_ENV,
        IDENTITY,
        'https://other.litellm.nntin.xyz'
      )
    ).not.toBe(a)
    // Distinct per key-minting secret — two deployments on one backend with
    // different secrets must not share a provisioning marker.
    expect(
      await deriveLiteLLMUserCredentialKey(
        { ...CONFIGURED_ENV, LITELLM_USER_KEY_SECRET: 'a-different-secret' },
        IDENTITY,
        BASE_URL
      )
    ).not.toBe(a)
  })

  it('returns undefined without touching the network when provisioning is unconfigured', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)

    await expect(resolveLiteLLMUserKey({}, BASE_URL, IDENTITY)).resolves.toBeUndefined()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('mints a per-user key carrying the configured budget on first use', async () => {
    const fetchSpy = keyManagementStub({})
    vi.stubGlobal('fetch', fetchSpy)

    const env: Bindings = {
      ...CONFIGURED_ENV,
      LITELLM_USER_MAX_BUDGET_USD: '5',
      LITELLM_USER_BUDGET_DURATION: '7d',
      LITELLM_USER_RPM_LIMIT: '20',
      LITELLM_USER_TPM_LIMIT: '250000',
      LITELLM_USER_MODELS: 'openai/gpt-5, openai/gpt-4.1-mini'
    }

    const key = await resolveLiteLLMUserKey(env, BASE_URL, IDENTITY)

    expect(key?.apiKey).toMatch(/^sk-tt-/)
    expect(key?.userId).toBe('github-12345')
    expect(key?.keyAlias).toMatch(ALIAS_PATTERN)

    // The minted key carries the per-user budget — this is the whole feature.
    const body = generateBody(fetchSpy)
    expect(body['key']).toBe(key?.apiKey)
    expect(body['user_id']).toBe('github-12345')
    expect(body['key_alias']).toBe(key?.keyAlias)
    expect(body['max_budget']).toBe(5)
    expect(body['budget_duration']).toBe('7d')
    expect(body['rpm_limit']).toBe(20)
    expect(body['tpm_limit']).toBe(250000)
    expect(body['spend']).toBe(0)
    expect(body['models']).toEqual(['openai/gpt-4.1-mini', 'openai/gpt-5'])
    expect(body['allowed_routes']).toEqual(['llm_api_routes', 'info_routes'])
    expect(body['key_type']).toBeUndefined()
  })

  it('falls back to the documented budget defaults when no env overrides are set', async () => {
    const fetchSpy = keyManagementStub({})
    vi.stubGlobal('fetch', fetchSpy)

    await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)

    const body = generateBody(fetchSpy)
    expect(body['max_budget']).toBe(1)
    expect(body['budget_duration']).toBe('30d')
    expect(body['rpm_limit']).toBe(10)
    expect(body['tpm_limit']).toBe(100000)
    // Never an empty list: LiteLLM 1.115+ then lists no models for our users.
    expect(body['models']).toEqual(['all-proxy-models'])
  })

  it('gives LITELLM_TRUSTED_USERS their own limits and models, matched by GitHub id only', async () => {
    const env: Bindings = {
      ...CONFIGURED_ENV,
      LITELLM_TRUSTED_USERS: `999, ${IDENTITY.id}, ${OTHER_IDENTITY.login}`,
      LITELLM_USER_MAX_BUDGET_USD: '0.5',
      LITELLM_USER_BUDGET_DURATION: '1d',
      LITELLM_TRUSTED_MAX_BUDGET_USD: '3',
      LITELLM_TRUSTED_RPM_LIMIT: '20',
      LITELLM_USER_MODELS: 'chatgpt-subscription',
      LITELLM_TRUSTED_MODELS: 'all-proxy-models'
    }
    const limitsOf = async (identity: typeof IDENTITY) => {
      const fetchSpy = keyManagementStub({})
      vi.stubGlobal('fetch', fetchSpy)
      await resolveLiteLLMUserKey(env, BASE_URL, identity)
      const body = generateBody(fetchSpy)
      return [
        body['max_budget'],
        body['budget_duration'],
        body['rpm_limit'],
        body['tpm_limit'],
        body['models']
      ]
    }

    // Unset trusted values fall back to the per-user ones.
    expect(await limitsOf(IDENTITY)).toEqual([3, '1d', 20, 100000, ['all-proxy-models']])
    // Listed by login, which can change hands: not trusted.
    expect(await limitsOf(OTHER_IDENTITY)).toEqual([
      0.5,
      '1d',
      10,
      100000,
      ['chatgpt-subscription']
    ])
  })

  it('derives a DISTINCT key, user_id and alias for each GitHub user (per-user isolation)', async () => {
    const fetchSpy = keyManagementStub({})
    vi.stubGlobal('fetch', fetchSpy)

    const first = await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)
    const second = await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, OTHER_IDENTITY)

    expect(first?.apiKey).toBeDefined()
    expect(second?.apiKey).toBeDefined()
    // One user's minted key must never equal another's.
    expect(first?.apiKey).not.toBe(second?.apiKey)
    expect(first?.userId).not.toBe(second?.userId)
    expect(first?.keyAlias).not.toBe(second?.keyAlias)
    expect(first?.credentialKey).not.toBe(second?.credentialKey)
  })

  it('short-circuits on the in-memory provisioned marker without re-hitting the key plane', async () => {
    const fetchSpy = keyManagementStub({})
    vi.stubGlobal('fetch', fetchSpy)

    const first = await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)
    const callsAfterFirst = fetchSpy.mock.calls.length
    expect(callsAfterFirst).toBeGreaterThan(0)

    // Second resolve for the same user + base URL + config fingerprint must be
    // served from the provisioned marker — no further /v2/key/info, /key/generate.
    const second = await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)
    expect(second?.apiKey).toBe(first?.apiKey)
    expect(fetchSpy.mock.calls.length).toBe(callsAfterFirst)
  })

  it.each([
    ['an empty model list', { models: [] }, { models: ['all-proxy-models'] }],
    [
      'limits of a user who is no longer trusted',
      { max_budget: 3, rpm_limit: 20 },
      { max_budget: 1, rpm_limit: 10 }
    ]
  ])('updates an existing key with %s', async (_, existing, expected) => {
    const fetchSpy = keyManagementStub({
      keyInfoForAttempt: (_attempt, requestedAlias) =>
        jsonResponse({ info: [{ key_alias: requestedAlias, ...existing }] })
    })
    vi.stubGlobal('fetch', fetchSpy)

    await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)

    expect(requestBodyForPath(fetchSpy, '/key/update')).toMatchObject(expected)
  })

  it('reconciles an existing key whose budget has drifted from the configured value', async () => {
    const fetchSpy = keyManagementStub({
      keyInfoForAttempt: (_attempt, requestedAlias) =>
        jsonResponse({
          info: [
            {
              key_alias: requestedAlias,
              user_id: 'github-12345',
              // Operator changed the budget upstream: a concrete differing value
              // must trigger a /key/update, not silently keep the stale budget.
              max_budget: 999
            }
          ]
        })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const key = await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)

    expect(key?.apiKey).toMatch(/^sk-tt-/)
    const updateCalled = fetchSpy.mock.calls.some(
      ([input]) => new URL(toRequestUrl(input)).pathname === '/key/update'
    )
    expect(updateCalled).toBe(true)
    // No generate when the alias already exists.
    const generateCalled = fetchSpy.mock.calls.some(
      ([input]) => new URL(toRequestUrl(input)).pathname === '/key/generate'
    )
    expect(generateCalled).toBe(false)
  })

  it('reconciles an existing key that cannot read model metadata', async () => {
    const fetchSpy = keyManagementStub({
      keyInfoForAttempt: (_attempt, requestedAlias) =>
        jsonResponse({
          info: [
            {
              key_alias: requestedAlias,
              user_id: 'github-12345',
              max_budget: 1,
              budget_duration: '30d',
              rpm_limit: 10,
              tpm_limit: 100000,
              allowed_routes: ['llm_api_routes']
            }
          ]
        })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const key = await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)

    expect(key?.apiKey).toMatch(/^sk-tt-/)
    const body = updateBody(fetchSpy)
    expect(body['allowed_routes']).toEqual(['llm_api_routes', 'info_routes'])
    const generateCalled = fetchSpy.mock.calls.some(
      ([input]) => new URL(toRequestUrl(input)).pathname === '/key/generate'
    )
    expect(generateCalled).toBe(false)
  })

  it('recovers from a duplicate-alias generate race by re-reading the key by alias', async () => {
    const fetchSpy = keyManagementStub({
      // First /v2/key/info: nothing yet (cold). Second (after the racing 400):
      // the concurrent request already created the alias.
      keyInfoForAttempt: (attempt, requestedAlias) =>
        attempt === 1
          ? jsonResponse({ info: [] })
          : jsonResponse({
              info: [
                {
                  key_alias: requestedAlias,
                  user_id: 'github-12345',
                  max_budget: 1,
                  budget_duration: '30d',
                  rpm_limit: 10,
                  tpm_limit: 100000
                }
              ]
            }),
      // The deterministic alias is already taken: LiteLLM 400s the generate.
      generate: () => new Response('duplicate alias', { status: 400 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    const key = await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)

    // The race is recoverable: the edge re-reads the alias and serves the key
    // rather than surfacing a provisioning failure.
    expect(key?.apiKey).toMatch(/^sk-tt-/)
    expect(key?.keyAlias).toMatch(ALIAS_PATTERN)
  })

  // Regression for the flagged Low-severity issue: if LiteLLM accepts the
  // generate but mints a DIFFERENT key value than the deterministic one we
  // supplied, our derived bearer can never authenticate. The edge must NOT
  // re-read the now-existing alias and trust it (that would hand LiteLLM a
  // non-existent bearer and 401 forever); it must fail hard AND surface it.
  it('fails hard and reports telemetry when generate echoes a different key value', async () => {
    const messageSink = vi.fn<CaptureMessageSink>()
    setCaptureMessageSink(messageSink)

    let aliasReReads = 0
    const fetchSpy = keyManagementStub({
      // Cold on the first read; after the mismatched generate the alias DOES
      // exist upstream (with LiteLLM's own value). The old code re-read this,
      // trusted "alias exists ⇒ value matches", and returned our derived key —
      // a bearer LiteLLM never stored. The fix must never reach this re-read.
      keyInfoForAttempt: (attempt, requestedAlias) => {
        if (attempt === 1) return jsonResponse({ info: [] })
        aliasReReads += 1
        return jsonResponse({
          info: [
            {
              key_alias: requestedAlias,
              user_id: 'github-12345',
              max_budget: 1,
              budget_duration: '30d',
              rpm_limit: 10,
              tpm_limit: 100000
            }
          ]
        })
      },
      // 200 OK, but LiteLLM ignored our `key` and assigned its own value.
      generate: () => jsonResponse({ key: 'sk-litellm-assigned-something-else' })
    })
    vi.stubGlobal('fetch', fetchSpy)

    await expect(resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)).resolves.toBeUndefined()

    // It must NOT fall through to the recoverable re-read-by-alias path.
    expect(aliasReReads).toBe(0)

    const mismatchReport = messageSink.mock.calls.find(
      ([, options]) => options.tags?.['failure_kind'] === 'key_value_mismatch'
    )
    expect(mismatchReport).toBeDefined()
    expect(mismatchReport?.[1].level).toBe('error')
    expect(mismatchReport?.[1].tags?.['github_id']).toBe('12345')
    expect(mismatchReport?.[1].tags?.['key_alias']).toMatch(ALIAS_PATTERN)
    // The key value itself must never be in telemetry.
    expect(JSON.stringify(mismatchReport)).not.toContain('sk-litellm-assigned-something-else')

    setCaptureMessageSink(null)
  })

  it('mints an anonymous key with the anonymous tier budget defaults and fixed identity', async () => {
    const fetchSpy = keyManagementStub({})
    vi.stubGlobal('fetch', fetchSpy)

    const key = await resolveAnonymousLiteLLMKey(CONFIGURED_ENV, BASE_URL)

    expect(key?.apiKey).toMatch(/^sk-tt-/)
    expect(key?.userId).toBe('anonymous')
    expect(key?.keyAlias).toMatch(ANONYMOUS_ALIAS_PATTERN)

    // The anonymous tier reads its OWN env vars / defaults (tighter than user).
    const body = generateBody(fetchSpy)
    expect(body['user_id']).toBe('anonymous')
    expect(body['max_budget']).toBe(0.1)
    expect(body['budget_duration']).toBe('30d')
    expect(body['rpm_limit']).toBe(6)
    expect(body['tpm_limit']).toBe(20000)
    expect(body['allowed_routes']).toEqual(['llm_api_routes', 'info_routes'])
    expect(body['key_type']).toBeUndefined()
  })

  // Anonymous counterpart of the user value-mismatch regression: the same
  // fail-hard behaviour, but the telemetry carries the anonymous wording/
  // fingerprint and NO github_id tag.
  it('fails hard and reports anonymous telemetry when generate echoes a different key value', async () => {
    const messageSink = vi.fn<CaptureMessageSink>()
    setCaptureMessageSink(messageSink)

    let aliasReReads = 0
    const fetchSpy = keyManagementStub({
      keyInfoForAttempt: (attempt, requestedAlias) => {
        if (attempt === 1) return jsonResponse({ info: [] })
        aliasReReads += 1
        return jsonResponse({
          info: [
            {
              key_alias: requestedAlias,
              user_id: 'anonymous',
              max_budget: 0.1,
              budget_duration: '30d',
              rpm_limit: 3,
              tpm_limit: 20000
            }
          ]
        })
      },
      generate: () => jsonResponse({ key: 'sk-litellm-assigned-something-else' })
    })
    vi.stubGlobal('fetch', fetchSpy)

    await expect(resolveAnonymousLiteLLMKey(CONFIGURED_ENV, BASE_URL)).resolves.toBeUndefined()

    // It must NOT fall through to the recoverable re-read-by-alias path.
    expect(aliasReReads).toBe(0)

    const mismatchReport = messageSink.mock.calls.find(
      ([, options]) => options.tags?.['failure_kind'] === 'key_value_mismatch'
    )
    expect(mismatchReport).toBeDefined()
    expect(mismatchReport?.[1].level).toBe('error')
    // Anonymous has no GitHub id, so the tag must be absent.
    expect(mismatchReport?.[1].tags?.['github_id']).toBeUndefined()
    expect(mismatchReport?.[1].tags?.['key_alias']).toMatch(ANONYMOUS_ALIAS_PATTERN)
    expect(mismatchReport?.[1].fingerprint).toEqual(['litellm-anonymous-key-value-mismatch'])
    expect(JSON.stringify(mismatchReport)).not.toContain('sk-litellm-assigned-something-else')

    setCaptureMessageSink(null)
  })

  it('returns undefined when minting fails and no key exists to fall back to', async () => {
    const fetchSpy = keyManagementStub({
      keyInfoForAttempt: () => jsonResponse({ info: [] }),
      // Generate fails for a real reason (e.g. management key lacks permission)
      // and the post-failure alias re-read still finds nothing.
      generate: () => new Response('forbidden', { status: 403 })
    })
    vi.stubGlobal('fetch', fetchSpy)

    await expect(resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)).resolves.toBeUndefined()
  })

  it('reclaims an expired provisioned marker from the in-memory mirror via the amortized sweep (issue #343)', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2024-01-01T00:00:00.000Z'))
    const fetchSpy = keyManagementStub({})
    vi.stubGlobal('fetch', fetchSpy)

    await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)
    expect(provisionedMarkerCacheSize()).toBe(1)

    // Advance past the marker TTL: the entry is expired but nothing has read
    // (or swept) it yet.
    vi.setSystemTime(new Date(Date.now() + PROVISIONED_TTL_MS + 1))

    // A flood of distinct users after expiry: the original marker's key is
    // never touched again, so only the amortized sweep-on-write reclaims it.
    for (let i = 0; i < SWEEP_EVERY_N_SETS; i++) {
      await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, {
        id: `flood-${i}`,
        login: `flood-${i}`
      })
    }
    expect(provisionedMarkerCacheSize()).toBe(SWEEP_EVERY_N_SETS)
  })

  it('clearLiteLLMUserKeyCache drops the durable marker so the next resolve re-provisions', async () => {
    const { store, cache } = makeCacheMock()
    vi.stubGlobal('caches', { default: cache })
    const fetchSpy = keyManagementStub({})
    vi.stubGlobal('fetch', fetchSpy)

    await resolveLiteLLMUserKey(CONFIGURED_ENV, BASE_URL, IDENTITY)
    // A durable provisioned marker was written.
    expect(store.size).toBeGreaterThan(0)

    await clearLiteLLMUserKeyCache()
    expect(store.size).toBe(0)
  })
})
