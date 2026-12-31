# unmAI Auth for Node.js

**Preview** · Confirm that your unmAI workspace supports the API features you plan to use before rollout.

## Install on Node.js 24

`npm install github:unmai-AI/unmai-node`

## Verification with one unmAI API key

For code verification alone, use a server-side workspace API key with the otp-verifications scope. No Auth application, customer dashboard, UI component or database connector is required. The separate embedded sign-in product uses an Auth client ID and secret.

~~~js
import {verification} from '@unmai/auth-node';

const codes = verification(process.env.UNMAI_API_KEY);
const pending = await codes.send({
  channel: 'telegram', to: account.phone, consent: customerRequestedTelegram,
  conversationId: conversation.id, idempotencyKey: requestId
});
// Save pending.id server-side for this account and session.
// When the customer submits the code on your site, use the saved values.
const result = await codes.verify(pending.id, submittedCode, conversation.id);
~~~

Send verification requests from your server using your unmAI workspace key.

| Action | unmAI endpoint |
| --- | --- |
| Send a code | `POST https://unm.ai/api/v1/verifications/otp` |
| Verify a code or magic link | `POST https://unm.ai/api/v1/verifications/otp/{id}/verify` |

| Channel | Destination |
| --- | --- |
| `sms` | Indian mobile number with 91 prefix, digits only |
| `email` | Customer email address |
| `telegram` | International phone number registered with Telegram |
| `whatsapp` | International phone number. Use an eligible WhatsApp sender and pass the approved authentication template’s unmAI ID as `templateId`. |

Any workspace conversation can use one of these four delivery methods. For example, an Instagram chat can initiate email verification. Direct code delivery through other social inboxes is outside this API. Use a trusted contact record and record consent for the requested channel. Supply the same optional numeric conversation ID on send and verify. Only proceed after verify succeeds. The SDK rejects errors and reused codes. Handle errors in your application and choose your own customer-facing response. Never put secrets or OTPs into model prompts, transcripts or logs. Verification alone grants no database access.

Each send accepted by unmAI consumes verification credits. Use the same idempotency key for transport retries. Pass a fresh key for a new code. See the [verification guide](https://unm.ai/developers/docs/otp-verification).

## Email magic links with a six-digit fallback

The workspace owner can save one exact HTTPS confirmation URL per active key under Developers, for example https://shop.example.org/confirm-email. Use a dedicated path with no query, fragment or redirect. Keep it on the origin that started verification. Clearing the field disables link confirmation. The verification API never accepts a destination URL from a browser.

Add **magic_link** set to true to an email send. The standard code and the link share one expiry (default five minutes), five attempts and one send charge. First success consumes both. A newer email verification supersedes the previous one. On a different device use the six-digit code on the original page.

~~~json
{"channel":"email","email":"customer@example.org","consent":true,"magic_link":true}
~~~

Keep the returned ID and account binding in a server-side session. The email contains a fragment beginning with #unmai= followed by a 64-character token. Never redeem on GET. On confirmation send exactly one of otp or magic_token to POST /api/v1/verifications/otp/{id}/verify using the same workspace key and conversation ID. Only a verified single-use result for the pending verification can authorize the next step. The business owns its login session.

### Confirmation page

Serve the following on your registered URL with the browser module copied from [the browser SDK](https://github.com/unmai-AI/unmai-browser). Use HTTPS, no-store, a no-referrer policy and a page free of analytics and third-party scripts. Disable email link rewriting and tracking. Do not log tokens or verification request bodies.

~~~html
<script type="module" src="/assets/unmai.mjs"></script>
<unmai-magic-link button-text="Confirm"></unmai-magic-link>
~~~

The component clears the fragment and only posts after the visitor chooses Confirm. It sends JSON with magic_token to POST /auth/magic-link on your site. Return HTTP 200 with {"verified":true} only on success. Listen for unmai-success to navigate to your account page.

### Express

Use persistent server-side sessions with a Secure, HttpOnly, SameSite=Lax cookie. Mount after the session and size-limited JSON middleware, before mountAuth. Protect the initiating form with CSRF and abuse controls. Keep responses generic to avoid disclosing which accounts exist.

~~~js
import {verification, mountEmailConfirmation} from '@unmai/auth-node';
const codes = verification(process.env.UNMAI_API_KEY);
mountEmailConfirmation(app, {
  origin: 'https://shop.example.org', codes,
  async onVerified(req, accountId) {
    // Reload the bound account and apply your sign-in policy before granting access.
    await signInEligibleAccount(req, accountId);
  }
});

// Inside your email request handler, using the account looked up by your server
const pending = await codes.send({
  channel: 'email', to: account.email, consent: customerRequestedEmail,
  magicLink: true, idempotencyKey: requestId
});
req.session.pendingEmail = {id: pending.id, accountId: account.id};
~~~

The helper regenerates the session before calling your signInEligibleAccount implementation. If you send a conversationId, include it in pendingEmail too. For code fallback, use codes.verify with the same saved ID and rotate the session on success.

## Optional embedded sign-in

Keep your account screens on your own site. The browser talks to your server at POST /auth/{action}. Your server contacts unmAI over HTTPS. This embedded API is separate from hosted OpenID Connect. Choose one adapter per site.

1. Register an application under unmAI Auth → Applications. Register an exact HTTPS callback on your site, even though only hosted login uses it. Select a widget if you need chat. Store your client ID and secret on the server. Fund SMS verification. Indian mobile numbers only.
2. Install a server adapter. Use persistent server-side sessions and Secure, HttpOnly, SameSite=Lax cookies. Configure trusted proxies precisely. Restrict requests to your own HTTPS origin. Apply rate limits and your site's bot checks before the adapter. The hosted CAPTCHA does not run in this embedded flow. Each accepted SMS is billable.
3. Copy only [the browser SDK](https://github.com/unmai-AI/unmai-browser) to your site's /assets/unmai.mjs. Serve as JavaScript. On Laravel pages include a meta tag named csrf-token with the current CSRF token. Keep the default CSRF middleware.
4. Use one component per operation in your own pages. The browser components use Shadow DOM. Customize them with CSS variables, slots and parts, or [use the headless API](https://github.com/unmai-AI/unmai-browser#headless-api). Keep auth screens free of session recording, third-party scripts and body logging. The business server handles codes in this integration.

~~~html
<script type="module" src="/assets/unmai.mjs"></script>
<!-- Public sign-in page -->
<unmai-login></unmai-login>
<unmai-recover-account></unmai-recover-account>
<!-- Signed-in account settings -->
<unmai-change-phone></unmai-change-phone>
<unmai-backup></unmai-backup>
<unmai-logout></unmai-logout>
~~~

Listen for unmai-success on a component. After login, load a protected page. After changing the number or recovering, sign in again and create a new backup. Keep the backup screen open until the customer saves the code. Only one pending verification per session is supported. For custom UI import {auth} from the browser module. Use login(phone), changePhone(phone), recoverAccount(phone, backup), createBackup(), confirm(otp), getUser() and logout(). Supply 10-digit numbers and six-digit codes as strings. When a response includes step, prompt for an OTP and call confirm again. A change requires both the current and new codes.

## Express 5 on Node 24

From your app root run npm install github:unmai-AI/unmai-node and optionally npm install github:unmai-AI/unmai-connector. Mount after secure express-session middleware. The connector needs the raw request stream before body parsers. Keep its configuration outside the web root. Omit the connector lines and set chat to false for Auth alone.

~~~js
import {mountAuth} from '@unmai/auth-node';
import {mountConnector} from '@unmai/connector';
import {readFileSync} from 'node:fs';

const closeConnector = await mountConnector(app,
  JSON.parse(readFileSync(process.env.UNMAI_CONNECTOR_CONFIG, 'utf8')));
app.use('/auth', express.json({limit:'4kb'}));
const requireCustomer = mountAuth(app, {
  origin: 'https://shop.example.org',
  clientId: process.env.UNMAI_CLIENT_ID,
  secret: process.env.UNMAI_CLIENT_SECRET,
  chat: true
});
app.get('/account', requireCustomer, (req,res) => res.json(req.customer));
~~~

Call closeConnector() on shutdown. Follow [the connector guide](https://github.com/unmai-AI/unmai-connector/blob/main/REST.md) to generate private configuration with the CLI, choose database and unmAI Auth, install the database driver and map the application subject to the owner column. Use one process for the connector's in-memory sessions and replay checks. Expose /unmai-chat using direct TLS or a loopback HTTPS reverse proxy that overwrites forwarded headers. The mounted handler replaces running the standalone listener. Use a dedicated read-only database account and allowlist fields. Keep the pairing key private.

## Account handling

Use the issuer and subject as the account key. Recheck access on every private request. Never trust an ID sent by a browser or chat. Your app enforces its own permissions and clears any separate local login state on logout. Avoid storing unrelated login state in the SDK session. Express rotates the entire session. Access expires after one hour. On a logout network error local credentials are cleared but remote access can persist until expiry.

Creating a recovery code requires a fresh SMS and replaces the old code. Anyone with the saved code and a new verified mobile can transfer the account. Keep the code private. Without the old SIM or a saved code, self-service recovery is unavailable. No email recovery, transfer delay or security notifications are included. SMS-only login remains vulnerable to reassigned numbers. Test the flow in a sandbox before rollout.

A successful transfer preserves the subject and revokes existing grants, chat tickets and the backup code. CRM links follow the newly verified number. Existing contacts, histories and marketing preferences stay separate. Review the old CRM contact under your business's retention and messaging policies. No third-party records are migrated automatically.

## Tests

Run `node --test tests/*.test.mjs` from the repository root with Node.js 24 and OpenSSL installed.
