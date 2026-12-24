# Gamchy management dashboard

React + Vite + TypeScript web app for administrators and branch managers. Pages (D-026): **Overview** (key figures, daily chart with table view, unpaid transfers, settlements between branches), **Transactions** (search, status filter, detail drawer with money breakdown, timeline, payout codes and WhatsApp messages), **Staff** (add, roles, branches, password reset, deactivate), **Branches** (branch cards and routes), **Fees & limits**, **WhatsApp** (template preview, Meta approval, delivery log), **Settings** and **Activity log**. Each page has its own address (`#/staff/<id>` and so on). Every page reads real data from the Gamchy API; there is no mock data.

## Run in development

```bash
cp .env.example .env   # VITE_API_URL (the API) and, optionally, VITE_AGENT_APP_URL (agent app web build)
npm install
npm run dev            # http://localhost:5173 (must be in the API's CORS_ORIGINS)
npm run build          # type-check and production build into dist/
```

## Sign-in

The sign-in page is shared with the agent app (`docs/DECISIONS.md` D-020). Managers and administrators stay here; counter staff are handed off to the agent app with a single-use code when `VITE_AGENT_APP_URL` is set, otherwise they are told to use the branch app. A first-time password change is step 2 of the same page. The session token is kept in `sessionStorage`, so it ends when the tab closes.

## Design

Apple/macOS-inspired (D-021): system font stack with self-hosted Inter, system colours, translucent sidebar with Lucide icons, grouped white cards, segmented tabs and tinted status capsules. All tokens are CSS variables at the top of `src/index.css`.
