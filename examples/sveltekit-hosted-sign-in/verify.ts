import { spawnSync } from "node:child_process";
import {
  consumeAuthorizationResponse,
  createAuthorizationRequest,
} from "@authless/browser";
import {
  createSessionHandle,
  exchangeAuthorizationCode,
  logoutResponse,
  revokeToken,
} from "@authless/sveltekit";

const stored = new Map<string, string>();

const builtRuntimeProbe = String.raw`
import { Server } from "./.svelte-kit/output/server/index.js";
import { manifest } from "./.svelte-kit/output/server/manifest.js";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const serverDirectory = join(process.cwd(), ".svelte-kit/output/server");
const server = new Server(manifest);
await server.init({
  env: {},
  read: (file) => readFile(join(serverDirectory, file)),
});

const networkRequests = [];
globalThis.fetch = async (...args) => {
  networkRequests.push(String(args[0]));
  throw new Error("unexpected network request: " + String(args[0]));
};

const respond = (request, options = {}) =>
  server.respond(request, { getClientAddress: () => "127.0.0.1", ...options });
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const cookieValue = (setCookie, name) =>
  setCookie?.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"))?.[1] ?? null;
const cookieHeader = (setCookie, name) => name + "=" + cookieValue(setCookie, name);
const result = { scenarios: [], networkRequests };

const home = await respond(new Request("https://app.example.test/"));
assert(home.status === 200, "anonymous home expected 200, got " + home.status);
result.scenarios.push("anonymous_home_200");

const account = await respond(new Request("https://app.example.test/account"));
assert(account.status === 200, "anonymous account expected 200, got " + account.status);
result.scenarios.push("anonymous_account_200");

const signIn = await respond(
  new Request("https://app.example.test/sign-in", {
    method: "POST",
    headers: { origin: "https://app.example.test" },
  }),
);
assert(signIn.status === 303, "sign-in expected 303, got " + signIn.status);
const location = signIn.headers.get("location");
assert(location, "sign-in redirect missing location");
const authorization = new URL(location);
assert(
  authorization.origin === "https://sign.authle.ss" &&
    authorization.pathname === "/authorize",
  "unexpected authorization redirect: " + location,
);
assert(authorization.searchParams.has("state"), "authorization state missing");
assert(
  authorization.searchParams.has("code_challenge"),
  "authorization PKCE challenge missing",
);
const transactionCookie = signIn.headers.get("set-cookie");
assert(transactionCookie, "transaction cookie missing");
assert(
  transactionCookie.includes("__Host-authless_transaction=") &&
    transactionCookie.includes("HttpOnly") &&
    transactionCookie.includes("Secure") &&
    transactionCookie.includes("SameSite=Lax"),
  "transaction cookie security attributes missing: " + transactionCookie,
);
const state = authorization.searchParams.get("state");
assert(state && cookieValue(transactionCookie, "__Host-authless_transaction") === state, "transaction state mismatch");
result.scenarios.push("sign_in_303_pkce_state_secure_cookie");

const deniedUrl = new URL("https://app.example.test/auth/callback");
deniedUrl.searchParams.set("state", state);
deniedUrl.searchParams.set("error", "access_denied");
deniedUrl.searchParams.set("error_description", "test denial");
const denied = await respond(
  new Request(deniedUrl, {
    headers: { cookie: cookieHeader(transactionCookie, "__Host-authless_transaction") },
  }),
);
assert(denied.status === 303, "denied callback expected 303, got " + denied.status);
assert(
  denied.headers.get("location") === "/?result=authorization_denied",
  "denied callback recovery mismatch: " + denied.headers.get("location"),
);
result.scenarios.push("valid_state_denied_local_recovery");

const replay = await respond(
  new Request(deniedUrl, {
    headers: { cookie: cookieHeader(transactionCookie, "__Host-authless_transaction") },
  }),
);
assert(replay.status === 303, "replay callback expected 303, got " + replay.status);
assert(
  replay.headers.get("location") === "/?result=authorization_transaction_invalid",
  "replay recovery mismatch: " + replay.headers.get("location"),
);
result.scenarios.push("denied_transaction_replay_rejected");

const malformed = await respond(
  new Request("https://app.example.test/auth/callback?state=malformed"),
);
assert(malformed.status === 303, "malformed callback expected 303, got " + malformed.status);
assert(
  malformed.headers.get("location") === "/?result=authorization_state_invalid",
  "malformed callback recovery mismatch: " + malformed.headers.get("location"),
);
result.scenarios.push("malformed_callback_safe_recovery");
assert(networkRequests.length === 0, "unexpected network requests: " + networkRequests.join(", "));
process.stdout.write(JSON.stringify(result));
`;

const runBuiltRuntimeProbe = async () => {
  const nodeCommand = process.env.AUTHLESS_NODE24_BIN ?? "node";
  const version = spawnSync(nodeCommand, ["--version"], { encoding: "utf8" });
  if (version.status !== 0)
    throw new Error(`Node 24 probe unavailable: ${version.stderr}`);
  const nodeVersion = version.stdout.trim();
  if (!/^v24\./.test(nodeVersion))
    throw new Error(`Node 24 required, got ${nodeVersion}`);
  const executable = spawnSync(nodeCommand, ["-p", "process.execPath"], {
    encoding: "utf8",
  });
  if (executable.status !== 0)
    throw new Error(`Node executable lookup failed: ${executable.stderr}`);
  const probe = spawnSync(
    nodeCommand,
    ["--input-type=module", "-e", builtRuntimeProbe],
    {
      cwd: process.cwd(),
      encoding: "utf8",
      env: { ...process.env, AUTHLESS_NODE24_PROBE: "1" },
      timeout: 30_000,
    },
  );
  if (probe.status !== 0)
    throw new Error(
      `built SvelteKit runtime probe failed (${nodeCommand} ${nodeVersion}, ${probe.signal ?? `exit ${probe.status}`}): ${probe.stderr || probe.stdout}`,
    );
};

await runBuiltRuntimeProbe();

const authorization = await createAuthorizationRequest({
  authorizationEndpoint: "https://sign.authle.ss/authorize",
  clientId: "app_test_example",
  redirectUri: "https://app.example.test/auth/callback",
  storage: { setItem: (key, value) => stored.set(key, value) },
});
if (!new URL(authorization.url).searchParams.get("code_challenge"))
  throw new Error("PKCE missing");
const callbackUrl = `https://app.example.test/auth/callback?code=one-time-code&state=${authorization.state}`;
const callback = consumeAuthorizationResponse({
  callbackUrl,
  storage: {
    getItem: (key) => stored.get(key) ?? null,
    removeItem: (key) => {
      stored.delete(key);
    },
  },
});
if ("error" in callback) throw new Error("unexpected denial");
const pair = await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: "SHA-256",
  },
  true,
  ["sign", "verify"],
);
const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
const now = Math.floor(Date.now() / 1_000);
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const header = encode({ alg: "RS256", kid: "test-key" });
const claims = encode({
  iss: "https://sign.authle.ss",
  aud: "app_test_example",
  sub: "person_test",
  nonce: callback.nonce,
  iat: now,
  exp: now + 300,
});
const signature = Buffer.from(
  await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    pair.privateKey,
    new TextEncoder().encode(`${header}.${claims}`),
  ),
).toString("base64url");
const tokens = await exchangeAuthorizationCode({
  callbackUrl,
  clientId: "app_test_example",
  issuer: "https://sign.authle.ss",
  tokenEndpoint: "https://sign.authle.ss/oauth/token",
  jwks: { keys: [{ ...jwk, kid: "test-key" }] },
  pending: { ...callback, expiresAt: Date.now() + 60_000 },
  dpopProof: async () => "opaque-dpop-proof",
  fetch: async () =>
    Response.json({
      access_token: "opaque-server-token",
      id_token: `${header}.${claims}.${signature}`,
      token_type: "DPoP",
      expires_in: 300,
    }),
});
const sessions = new Map([
  ["app-session", { sessionId: "app-session", subject: tokens.subject }],
]);
const handle = createSessionHandle({
  readSession: async () => sessions.get("app-session") ?? null,
});
const event = {
  request: new Request("https://app.example.test/account"),
  locals: {} as Record<string, unknown>,
};
await handle({
  event,
  resolve: async ({ locals }) =>
    Response.json({ protected: Boolean(locals.authless) }),
});
if (!event.locals.authless) throw new Error("protected data unavailable");
await revokeToken({
  clientId: "app_test_example",
  revocationEndpoint: "https://sign.authle.ss/oauth/revoke",
  token: "opaque-server-token",
  tokenTypeHint: "access_token",
  fetch: async () => new Response(null, { status: 200 }),
});
sessions.delete("app-session");
const logout = logoutResponse({ cookieName: "__Host-app_session" });
if (
  logout.status !== 204 ||
  !logout.headers.get("set-cookie")?.includes("HttpOnly; Secure; SameSite=Lax")
)
  throw new Error("logout failed");
console.log("SIGNED_IN protected_data_ok logout_ok revoked_access_denied");
