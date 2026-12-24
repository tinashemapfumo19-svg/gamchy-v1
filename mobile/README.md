# Gamchy Agent — Android app (Expo SDK 58, Expo Router)

Branch staff app: sign in, send money, receive cash, live incoming transfers, pay out with the WhatsApp code, history, cash position.

The app talks only to the Gamchy API with a session token kept in `expo-secure-store`. It holds **no** database credentials or server secrets. All amounts and fees are calculated by the server. Every transfer is in US dollars.

## Screens

| Route | Who | What |
|---|---|---|
| `/login`, `/change-password` | everyone | Sign-in; first-login password change is enforced by the server |
| `/` Dashboard | everyone | Branch, live status, awaiting cash, ready to pay out |
| `/send` | `transactions.create` | Find or register sender → destination → amount/recipient → server quote → create |
| `/receive-cash/[id]` | `transactions.collect` | Confirm cash counted; issues the payout code (sent by WhatsApp) |
| `/incoming` | `payouts.incoming` | Funded transfers for the branch, updated live over WebSocket |
| `/payout/[id]` | `transactions.payout` | Verify code → confirm → pay out; resend code |
| `/history`, `/transaction/[id]` | `transactions.read` | Transfers for the branch with event history |
| `/cash` | `cash.manage` / `cash.monitor` | Expected cash on hand and recent movements |

Live updates: `src/lib/realtime.ts` connects to `/ws`, reconnects with backoff, and replays missed events with `afterSeq`.

## Run in development

```bash
cp .env.example .env      # set EXPO_PUBLIC_API_URL (emulator: http://10.0.2.2:3000, phone: http://<PC LAN IP>:3000)
                          # and EXPO_PUBLIC_DASHBOARD_URL (where managers/admins are sent after sign-in)
npm install               # .npmrc sets legacy-peer-deps (upstream React peer pin in SDK 58)
npx expo start            # press "a" for an Android emulator, or scan the QR code with Expo Go
npm run typecheck
npx expo start --web      # browser preview at http://localhost:8081 (add it to the API's CORS_ORIGINS)
```

Sign-in is shared with the dashboard (see `docs/DECISIONS.md` D-020): counter staff stay in this app, managers and administrators are handed off to the dashboard. The look follows Apple's guidelines (D-021); tokens are in `src/components/theme.ts`, components in `src/components/ui.tsx`.

The backend must be running (`cd ../backend && npm run dev`). With `EXPOSE_DEV_PAYOUT_CODES=true` on the backend, the payout code is shown on the receive-cash screen marked DEVELOPMENT ONLY, so the full flow works without WhatsApp.

## Build the APK (needs an Expo account)

1. Set the production API URL (HTTPS) in `eas.json` → `build.preview.env.EXPO_PUBLIC_API_URL`, and `EXPO_PUBLIC_DASHBOARD_URL` to the dashboard's HTTPS address.
2. `npx eas-cli@latest login`
3. `npx eas-cli@latest build -p android --profile preview` → produces an installable `.apk` (EAS manages the signing key).
4. Install on a device from the build URL, or `adb install app.apk`.

`production` builds an `.aab` for Google Play. Release builds block plain `http://`, so the API must be served over HTTPS (see `../deploy/`).
