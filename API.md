# Server endpoints for the new console features

The UI shows each feature only when `GET /api/health` says the server supports it:

```json
{ "configured": true, "features": { "sessions": true, "password": true, "passkeys": true } }
```

Turn a flag on only after its endpoints work. All POSTs from a signed-in session carry `X-CSRF-Token`.
Errors are `{ "error": "message" }`. 401 means the session ended.

| Method and path | Request | Success response |
|---|---|---|
| GET /api/auth/sessions | | `{sessions:[{id, agent, ip, lastSeen, current}]}` |
| POST /api/auth/sessions/revoke | `{id}` | `{}` |
| POST /api/auth/sessions/revoke-all | | `{}` (ends the current session too) |
| POST /api/auth/password | `{current, new}` | `{csrf}` |
| POST /api/auth/passkey/register/options | `{password}` | `{publicKey}` |
| POST /api/auth/passkey/register/verify | `{credential}` | `{}` |
| POST /api/auth/passkey/login/options | | `{publicKey}` |
| POST /api/auth/passkey/login/verify | `{credential}` | `{csrf}` (and set the session cookie) |

## Server rules
- `id` must not be the session cookie value. Only let a user list and revoke their own sessions.
- Password change: verify `current`, rate-limit, enforce length server-side, revoke other sessions, write an audit entry.
- Passkeys: use a maintained library (for Python, `webauthn` by Duo Labs). Binary fields are base64url.
  Challenges are single-use and short-lived; check origin and RP ID. Require user verification,
  because a passkey sign-in skips the password and one-time code.
- Do not return `problems` from /api/health in production. Hiding it in the UI is not enough.
- The audit view filters and exports only the rows the endpoint returns.
- QR code: if your authenticator settings differ from SHA-1 / 6 digits / 30 s, return `uri`
  (the full otpauth URI) from /api/auth/2fa/setup.
- The idle countdown assumes a 30-minute idle limit that any authenticated request resets.
