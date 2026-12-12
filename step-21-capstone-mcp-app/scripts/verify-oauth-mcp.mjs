// End-to-end OAuth (authorization code + PKCE) verification for the Step 09
// MCP server. Signs in through the app's own /sign-in form (which carries the
// signed oauth_query), selects the personal company, exchanges the code for a
// JWT access token, then checks resources/list, resources/read for all three
// ui:// widgets, and tools/list metadata.
//
// Secrets are read from a git-ignored file (.env.testaccounts) or env vars and
// are never printed.
//
// Usage:
//   node scripts/verify-oauth-mcp.mjs
//   (env: STEP09_EMAIL, STEP09_PASSWORD, optional STEP09_ORGANIZATION_ID)
//
// Exit: 0 all checks passed, 1 a check failed, 2 could not authenticate.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

const BASE = (process.env.STEP09_BASE_URL ?? "https://learn-mcp-step-13.laiba-imran.workers.dev").replace(/\/$/, "");
const MCP = `${BASE}/mcp`;
const REDIRECT = process.env.STEP09_REDIRECT_URI ?? "http://127.0.0.1:8888/callback";

function loadCreds() {
  if (process.env.STEP09_EMAIL && process.env.STEP09_PASSWORD) {
    return { email: process.env.STEP09_EMAIL, password: process.env.STEP09_PASSWORD };
  }
  try {
    const text = readFileSync(new URL("../.env.testaccounts", import.meta.url), "utf8");
    const map = new Map();
    for (const line of text.split(/\r?\n/)) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m) map.set(m[1], m[2]);
    }
    const email = map.get("STEP09_EMAIL") ?? map.get("FRESH_EMAIL");
    const password = map.get("STEP09_PASSWORD") ?? map.get("FRESH_PASSWORD");
    if (email && password) return { email, password };
  } catch {
    /* fall through */
  }
  console.error("No credentials: set STEP09_EMAIL/STEP09_PASSWORD or add .env.testaccounts");
  process.exit(2);
}

const htmlUnescape = (s) =>
  s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
   .replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'");

const cookies = new Map();
function remember(res) {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of list) {
    const [pair] = sc.split(";");
    const i = pair.indexOf("=");
    if (i > 0) cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
  }
}
async function req(pathOrUrl, init = {}) {
  const url = pathOrUrl.startsWith("http") ? pathOrUrl : `${BASE}${pathOrUrl}`;
  const headers = new Headers(init.headers);
  headers.set("Origin", BASE);
  if (cookies.size) headers.set("Cookie", [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; "));
  const res = await fetch(url, { ...init, headers, redirect: "manual" });
  remember(res);
  return res;
}
const loc = (res) => res.headers.get("location") ?? "";
// Better Auth returns a JSON {redirect,url} body when the client accepts JSON,
// and a 3xx Location when it accepts HTML. Handle both.
async function redirectTarget(res) {
  const viaHeader = res.headers.get("location");
  if (viaHeader) return viaHeader;
  const ct = res.headers.get("content-type") ?? "";
  if (res.status === 200 && ct.includes("application/json")) {
    const body = await res.clone().json().catch(() => null);
    if (body && typeof body.url === "string") return body.url;
  }
  return "";
}
const b64url = (b) => Buffer.from(b).toString("base64url");

function blocked(msg) {
  console.error(`BLOCKED: ${msg}`);
  process.exit(2);
}
let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures += 1;
};

const { email, password } = loadCreds();
const verifier = b64url(randomBytes(32));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = randomBytes(16).toString("hex");

// 1) Dynamic client registration.
const reg = await req("/api/auth/oauth2/register", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    client_name: "Step09 OAuth Harness",
    redirect_uris: [REDIRECT],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    scope: "openid offline_access",
  }),
});
if (!reg.ok) blocked(`client registration HTTP ${reg.status}`);
const clientId = (await reg.json()).client_id;

// 2) Authorize unauthenticated -> /sign-in with signed oauth_query.
const authUrl =
  `/api/auth/oauth2/authorize?response_type=code&client_id=${encodeURIComponent(clientId)}` +
  `&redirect_uri=${encodeURIComponent(REDIRECT)}&scope=${encodeURIComponent("openid offline_access")}` +
  `&state=${encodeURIComponent(state)}&code_challenge=${challenge}&code_challenge_method=S256` +
  `&resource=${encodeURIComponent(MCP)}`;
const firstAuthorize = await req(authUrl, { headers: { accept: "text/html" } });
if (firstAuthorize.status === 503) blocked("authorize HTTP 503 (Worker CPU limit)");
const signInPath = await redirectTarget(firstAuthorize);
if (!signInPath.startsWith("/sign-in")) blocked(`expected /sign-in, got ${signInPath.slice(0, 60) || firstAuthorize.status}`);

// 3) GET the sign-in form page and read the hidden oauth_query.
const signInPage = await (await req(signInPath)).text();
const rawOauthQuery = /name="oauth_query" value="([^"]*)"/.exec(signInPage)?.[1] ?? "";
if (!rawOauthQuery) blocked("sign-in page had no oauth_query");
const oauthQuery = htmlUnescape(rawOauthQuery);

// 4) POST the form WITH Origin (the route enforces same-origin POSTs).
const signIn = await req("/sign-in", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ email, password, oauth_query: oauthQuery }),
});
if (signIn.status === 503) blocked("sign-in POST HTTP 503 (Worker CPU limit)");
if (signIn.status !== 303) blocked(`sign-in POST HTTP ${signIn.status} (expected 303); check credentials`);
const authorizeResume = loc(signIn);

// 5) Resume authorize -> 302 to /select-organization.
const resume = await req(authorizeResume, { headers: { accept: "text/html" } });
const continuation = await redirectTarget(resume);
let start;
if (continuation.includes("/select-organization")) {
  // 6) GET the selection page and follow the chosen company's link.
  const selectPage = await (await req(continuation)).text();
  const orgLinks = [...selectPage.matchAll(/href="([^"]*organizationId=[^"]*)"/g)].map((m) => htmlUnescape(m[1]));
  const chosen = process.env.STEP09_ORGANIZATION_ID
    ? orgLinks.find((h) => h.includes(`organizationId=${process.env.STEP09_ORGANIZATION_ID}`))
    : orgLinks[0];
  if (!chosen) blocked(`no organization link on selection page (${orgLinks.length} found)`);
  start = chosen;
} else if (continuation) {
  // Servers without a company-selection page (e.g. Step 08) go straight to consent.
  start = continuation;
} else {
  blocked(`authorize resume produced no continuation (HTTP ${resume.status})`);
}

// After selection the server continues through /oauth2/continue, the authorize
// resume, and the /consent approval page. Follow hops; auto-accept consent.
async function followToCode(start) {
  let current = start;
  for (let hop = 0; hop < 8; hop += 1) {
    const r = await req(current.startsWith("http") ? current : `${BASE}${current}`, { headers: { accept: "text/html" } });
    if (r.status === 503) blocked("authorize continuation HTTP 503");
    const target = await redirectTarget(r);
    if (target) {
      const m = /[?&]code=([^&]+)/.exec(target)?.[1];
      if (m) return m;
      current = target;
      continue;
    }
    const ct = r.headers.get("content-type") ?? "";
    if (r.status === 200 && ct.includes("text/html")) {
      const html = await r.text();
      const consentQuery = htmlUnescape(/name="oauth_query" value="([^"]*)"/.exec(html)?.[1] ?? "");
      if (consentQuery && /name="decision"/.test(html)) {
        const consent = await req("/consent", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ decision: "accept", oauth_query: consentQuery }),
        });
        if (consent.status === 503) blocked("consent POST HTTP 503");
        const afterConsent = await redirectTarget(consent);
        const m = /[?&]code=([^&]+)/.exec(afterConsent)?.[1];
        if (m) return m;
        current = afterConsent;
        continue;
      }
      return "";
    }
    return "";
  }
  return "";
}

const rawCode = await followToCode(start);
if (!rawCode) blocked("no authorization code after company selection and consent");
const code = decodeURIComponent(rawCode);

// 7) Token exchange (PKCE).
const token = await req("/api/auth/oauth2/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_verifier: verifier,
    resource: MCP,
  }),
});
const tokenText = await token.text();
if (!token.ok) blocked(`token exchange HTTP ${token.status} ct=${token.headers.get("content-type")} len=${tokenText.length} ray=${token.headers.get("cf-ray")} body=${tokenText.slice(0, 200)}`);
const accessToken = JSON.parse(tokenText).access_token;
if (!accessToken) blocked("token response had no access_token");
console.log(`auth OK: PKCE code exchanged for a bearer token (${String(accessToken).slice(0, 6)}…, redacted)`);

// 8) MCP protocol checks.
async function mcp(method, params = {}) {
  const res = await fetch(MCP, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const text = await res.text();
  // Streamable HTTP may answer as SSE: one "data: <json>" frame. Take the frame
  // from the FIRST data: prefix (the widget HTML itself can contain "data:").
  let payload = text;
  const at = text.indexOf("data:");
  if (at >= 0) payload = text.slice(at + 5).split("\n\n")[0].trim();
  return { status: res.status, json: JSON.parse(payload) };
}

const list = await mcp("resources/list");
const uris = (list.json?.result?.resources ?? []).map((r) => r.uri);
for (const want of ["ui://widgets/orders-table.html", "ui://widgets/sales-chart.html", "ui://widgets/order-form.html"]) {
  check(`resources/list contains ${want}`, uris.includes(want), `${uris.length} resources`);
}

for (const uri of ["ui://widgets/orders-table.html", "ui://widgets/sales-chart.html", "ui://widgets/order-form.html"]) {
  const read = await mcp("resources/read", { uri });
  const c = read.json?.result?.contents?.[0] ?? {};
  check(`read ${uri} MIME is text/html;profile=mcp-app`, c.mimeType === "text/html;profile=mcp-app", c.mimeType ?? "(none)");
  const text = c.text ?? "";
  check(`read ${uri} has React bundle`, text.includes("createElement") && text.includes("createRoot"), `${Math.round(text.length / 1024)} KB`);
}

const tools = (await mcp("tools/list")).json?.result?.tools ?? [];
const byName = new Map(tools.map((t) => [t.name, t]));
for (const [name, uri] of Object.entries({
  list_purchase_orders: "ui://widgets/orders-table.html",
  get_inventory_summary: "ui://widgets/sales-chart.html",
  create_purchase_order: "ui://widgets/order-form.html",
})) {
  const metaUri = byName.get(name)?._meta?.ui?.resourceUri;
  check(`tools/list ${name} -> ${uri}`, metaUri === uri, metaUri ?? "(missing)");
}

if (process.env.STEP09_CALL_LIST_ORDERS === "1") {
  const call = await mcp("tools/call", { name: "list_purchase_orders", arguments: {} });
  const result = call.json?.result ?? {};
  const structured = result.structuredContent ?? {};
  const arrayKey = Object.keys(structured).find((key) => Array.isArray(structured[key]));
  const rows = arrayKey ? structured[arrayKey] : [];
  console.log(`list_purchase_orders (deployed MCP): status=${call.status} rows=${rows.length}${arrayKey ? ` (${arrayKey})` : ""}`);
  if (rows[0]) console.log(`first row: order_id=${rows[0].order_id} date=${rows[0].order_date} customer=${rows[0].supplier_name} total=${rows[0].order_total}`);
}

if (process.env.STEP09_CHECK_ORDER_REVIEW === "1") {
  const review = await mcp("tools/call", {
    name: "create_purchase_order",
    arguments: {
      customerId: "cus-001",
      orderDate: new Date().toISOString().slice(0, 10),
      items: [{ productId: "prod-coffee", quantity: 1 }],
    },
  });
  const result = review.json?.result ?? {};
  const structured = result.structuredContent ?? {};
  const token = result._meta?.confirmationToken;
  console.log(
    `create_purchase_order (no token): http=${review.status} isError=${!!result.isError} resultStatus=${structured.status ?? "(none)"} orderId=${structured.orderId ?? "(none)"} signedToken=${typeof token === "string" ? `yes (${token.length} chars)` : "no"}`,
  );
  check("create_purchase_order review issues a sealed token in _meta", typeof token === "string" && token.includes("."));
  check(
    "create_purchase_order review keeps the token out of model-visible content",
    !JSON.stringify(structured).includes("confirmationToken"),
  );

  const forged = await mcp("tools/call", {
    name: "create_purchase_order",
    arguments: {
      customerId: "cus-001",
      orderDate: new Date().toISOString().slice(0, 10),
      items: [{ productId: "prod-coffee", quantity: 1 }],
      confirmationToken: "forged.token",
    },
  });
  const forgedResult = forged.json?.result ?? {};
  const forgedError = forgedResult.structuredContent?.error;
  console.log(
    `create_purchase_order (forged token): http=${forged.status} isError=${!!forgedResult.isError} error=${forgedError ?? "(none)"}`,
  );
  check("create_purchase_order refuses a forged token", forgedError === "CONFIRMATION_INVALID");
}

console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
