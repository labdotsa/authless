# `@authless/server`

Server-only TypeScript client for Authless management REST APIs. The package
owns the typed transport, generated wire types, resource clients, retries, and
authority checks. It does not implement browser authorization, application
session storage, agent OAuth, tenant policy, or a CLI.

```ts
import { createAuthlessServerClient } from "@authless/server";

const authless = createAuthlessServerClient({
  baseUrl: process.env.AUTHLESS_API_URL!,
  sessionToken: process.env.AUTHLESS_SESSION_TOKEN!,
});

const workspaces = await authless.workspaces.list({
  correlationId: crypto.randomUUID(),
  limit: 25,
});
```

Use Node.js 24 or newer. Configure exactly one server-side `sessionToken`,
`appCredentialToken`, `workspaceServiceCredentialToken`, or
`managementAccessToken`. A workspace service credential is a named, scoped
workspace key for unattended app and policy automation. The management access token
is the bearer credential issued by the management OAuth flow for unattended
agents and automation. Keep credentials out of browser bundles, browser
storage, logs, and client-visible responses.

The package declares `browser: false` and provides an explicit `browser`
export that throws during module evaluation. This prevents a browser build
from silently producing an empty or partially working module. Move this import
to server code. Use `@authless/browser` for browser authorization.

## Platform session cookie

When `sessionToken` is selected, the transport sends the production platform
session as `__Host-authless_session`. The `__Host-` prefix requires Secure,
Path=/, and no Domain attribute in supporting browsers. That stops a sibling
subdomain from setting a wider-domain cookie with the same name. Your app's
own session cookie should have a different name, such as `__Host-app_session`.

## Agent and OAuth boundary

Unattended agents use the separate management-agent flow. An owner registers a
public JWKS and exact resource and scope. The agent exchanges a short-lived
`private_key_jwt` at the management OAuth token endpoint. There is no device
grant, browser login, refresh-token flow, or automatic privilege grant.

There is no published Authless CLI in this package. Use the documented CLI
package separately for terminal workflows. The CLI keeps personal profile
subscriptions, developer app and environment commerce, and Authless workspace
billing in separate command authorities. Use the documented management-agent
example for delegated machine authority and the OIDC flow for interactive
application sign-in.

App credentials can access app-commerce operations only when the API contract
grants the requested app, workspace, and environment. They cannot access the
buyer's profile subscriptions or Authless workspace billing. Workspace-owner
authority remains required for Authless billing.

## App customer workspaces

## Buyer commerce context

Personal commerce commands use the authenticated platform session and an
explicit customer-workspace and legal-payer selection. Read choices before a
purchase or billing flow. The read does not create a customer or any commerce
record.

```ts
const choices = await authless.commerce.listContextChoices({
  correlationId: crypto.randomUUID(),
  purpose: "purchase",
  limit: 50,
});

const choice = choices.data.items.find((item) => item.kind === "workspace");
if (!choice || choice.kind !== "workspace") throw new Error("No buyer workspace");
const payer = choice.payers.find((candidate) => candidate.purchaseSelectable);
if (!payer) throw new Error("No selectable payer");

await authless.commerce.createQuote({
  appId: choice.target.scope.appId,
  correlationId: crypto.randomUUID(),
  idempotencyKey: crypto.randomUUID(),
  planKey: "launch",
  commerceContext: {
    target: choice.target,
    payer:
      payer.kind === "personal"
        ? { kind: "personal", ...(payer.customerId === null ? {} : { customerId: payer.customerId }) }
        : payer,
  },
});
```

`listContextChoices` accepts optional `appId`, `environment`, `cursor`,
`limit` (1 through 100), and `purpose` (`purchase` or `billing`). It returns
`data.items` and an opaque `data.nextCursor`. Purchase, checkout, quote,
acceptance, subscription changes, cancellation, resumption, and portal calls
carry the same explicit `commerceContext`. Subscription and invoice lists
also accept `customerWorkspaceId`, `payerKind`, `payerCustomerId`, and the
retained-billing `purpose` filter.

The old optional context wire remains a bounded compatibility bridge for old
callers. Omission never selects a first workspace, first payer, or personal
fallback. New callers should always send the explicit selection. App
credentials and management MCP cannot act as a buyer or choose a legal payer.

An app customer's workspace is scoped to an app environment. It is separate
from the developer workspace that owns the app. Keep the selected customer
workspace in each request or app session so two tabs can use different workspaces.

Member administration is available at `appCustomerWorkspaces.members` for a
platform session and `appCustomerWorkspaces.appSession.members` for an external
app session. Both namespaces expose `listMembers`, `listInvitations`, `invite`,
invitation commands, member lifecycle commands, role definitions, ownership,
seat state, role-permission evaluation, and `evaluateWorkspaceAccess`. External
calls require `sessionReference`; recipient preview, accept, and decline use the
dedicated invitation methods. `evaluateRolePermission` checks the assigned role.
`evaluateWorkspaceAccess` also checks every capability bound to the app action
against the selected workspace's current purchased terms.

App owners explicitly publish either `role_only` or `requires_capabilities`
for each action. Missing legacy mappings remain unconfigured in composite
access decisions. A caller cannot bypass a required feature, meter, or setting
by omitting its optional projection. Pass `featureKey` or `meterKey` to inspect
that capability's effective value and provenance. A supplied `requestedUnits`
must be positive and include `meterKey`.

```ts
const decision = await application.appCustomerWorkspaces.appSession.members.evaluateWorkspaceAccess({
  workspaceId: appConfiguration.developerWorkspaceId,
  appId: appConfiguration.appId,
  environment: "test",
  customerWorkspaceId: selectedCustomerWorkspaceId,
  sessionReference: signedInAppSession.sessionReference,
  actionKey: "reports.export",
  meterKey: "exports",
  requestedUnits: 1,
  correlationId: crypto.randomUUID(),
});
if (!decision.allowed) throw new Error(decision.reason);
```

Evaluate access for each protected request. `freshUntil: null` requires a new
decision for the next request. Evaluation reads current authority and capacity;
it does not reserve or consume units. `expectedRevision` can require the exact
membership, role, entitlement, and configuration tuple from a prior decision.

`commerce.updatePlan` saves a new immutable draft with `expectedRevision` and an
idempotency key. Its body contains the plan key/name, price in `amountMicros`,
currency, interval, and complete feature/meter/seat/setting terms. Its typed
response includes the draft ID and revision. `commerce.publishPlan` accepts that
revision as `expectedRevision`; omitting the body preserves the older publication
call. `commerce.retirePlan` retires the current sale revision. Retirement and a
new publication preserve previously purchased terms and accepted, unexpired
quotes. New quotes always select the current published revision.

Addon drafts, addon lifecycle commands, and meters use the same scoped client
and idempotency-key rules:

```ts
const draft = await authless.commerce.createAddonDraft({
  appId, environment: "test", workspaceId,
  key: "storage", name: "Storage", currency: "USD", amountMicros: 500_000,
  interval: "month", benefits: [{ kind: "credits", meterKey: "storage", unit: "gib", units: 10 }],
  expiry: { kind: "period" }, eligibility: { kind: "any_plan" }, standalone: false,
  correlationId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(),
});
await authless.commerce.publishAddonRevision({
  appId, environment: "test", workspaceId, addonId: draft.data.id,
  expectedRevision: 1, correlationId: crypto.randomUUID(), idempotencyKey: crypto.randomUUID(),
});
```

Workspace configuration reads and updates compose app defaults, purchased plan
values/ceilings, and permitted workspace overrides. Effective seats are bounded
by the app ceiling, purchased allowance, and workspace operating limit. A lower
limit preserves existing members while blocking additional seat admissions.

`resumeMember` requires `expectedPolicyRevision` as well as the current member
version and an idempotency key. Resuming a member checks the current published
role and seat policy before increasing seat use.

For a platform session, use `appCustomerWorkspaces.listPage({ connectionId,
correlationId, limit, cursor, environmentId })`. The environment filter is
optional. The page includes `workspaces`, `nextCursor`, and per-environment
creation limits and counts. Follow `nextCursor` for later pages. The legacy
`list()` method returns only the first bounded page's workspace items.

An integrating app uses its server-held app credential together with the opaque
session reference from its completed sign-in flow:

```ts
const application = createAuthlessServerClient({
  baseUrl: process.env.AUTHLESS_API_URL!,
  appCredentialToken: process.env.AUTHLESS_APP_CREDENTIAL!,
});
const page = await application.appCustomerWorkspaces.appSession.listPage({
  workspaceId: appConfiguration.developerWorkspaceId,
  appId: appConfiguration.appId,
  environment: "test",
  sessionReference: signedInAppSession.sessionReference,
  correlationId: crypto.randomUUID(),
  limit: 20,
});
```

Use the same `.appSession` namespace for create, get, rename, and configuration
operations. Pass the selected `customerWorkspaceId` explicitly. Creation uses
the app credential's URL environment; a caller cannot supply another person's
profile or a different environment ID.

App owners use `getPolicy`, `updatePolicyDraft`, and `publishPolicy` with a
developer session or workspace service credential with `app:write` authority.
Saving a draft preserves the active policy. Publication freezes a new revision.
The built-in baseline allows one total workspace, one owned workspace, and one
seat per profile. Publish higher limits before creating additional workspaces.

Configuration updates carry `overrides`, `expectedVersion`,
`expectedPolicyRevision`, and an idempotency key. Read the current configuration
before editing. An empty overrides object explicitly resets workspace values
to inherited defaults. A `configuration_conflict` after a policy change requires
an explicit reset or a valid replacement; reads never clear saved overrides.

## Requests and errors

Mutations require caller-generated idempotency keys and version preconditions
where the contract marks them. Safe operations may retry within the configured
attempt limit. Unsafe operations and HTTP 429 responses return immediately.
Failures use `AuthlessApiError` with a stable code, status, correlation ID,
and retry safety. The client never includes credentials in error messages.
