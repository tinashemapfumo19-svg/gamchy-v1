# Assumptions requiring business confirmation

These were not specified. They are seeded as editable data, not hardcoded. None should go to production until confirmed.

| # | Assumption | Where it lives | Owner to confirm |
|---|---|---|---|
| A-1 | Branches: Harare Head Office, Lusaka Branch, Dar es Salaam Branch (all USD). Codes HRE-001, LSK-001, DSM-001 | `branches` seed | Operations |
| A-2 | Every branch, in every country, collects and pays out in US dollars (confirmed by the business; D-023) | `system_settings` `transfers.currency`, `branches.currency_code` | Confirmed |
| A-3 | Default commission 3% with no route, amount or customer restriction | `fee_rules` ("Default commission") | Commercial |
| A-4 | Payout code: 5 digits, valid 24 hours, 3 attempts, 15-minute lockout, 3 resends | `system_settings` `verification.*` | Operations / Compliance |
| A-5 | Login lockout after 5 failed attempts for 15 minutes (security default, a constant in code) | `src/routes/auth.ts` | Security |
| A-6 | Session lifetime 12 hours | `SESSION_TTL_HOURS` | Security |
| A-7 | Recipient WhatsApp template wording is confirmed by the business (2026-12-15). It still needs Meta's approval: submit it as {{1}} name, {{2}} reference, {{3}} amount, {{4}} branch, {{5}} code, then record the approved name in the dashboard under WhatsApp → Edit | `notification_templates` | Meta approval pending |
| A-8 | Initial administrator "admin" must change password on first login (enforced: every route except me/logout/change-password returns 403 until changed) | `users.must_change_password` | Security |
| A-9 | All six routes between ZW, ZM and TZ are active | `transfer_routes` | Commercial |
| A-10 | Cash receipt confirmed by the sending branch authorises payout immediately, with no second approval (spec §2) | Design | Business owner |

| A-11 | Transaction references (`GAM-YYYYMMDD-NNNN`) and daily limits roll over at midnight **UTC**, not branch-local midnight | `nextReference`, `checkLimits` | Operations |
| A-12 | No exchange rates: transfers never convert currencies. The recipient receives exactly the amount sent, in US dollars; the commission is paid on top by the sender | D-023 | Confirmed |
| A-13 | Cash collected must equal the total exactly; partial payments are not supported | `collectCash` | Operations |
| A-14 | Only unfunded transfers can be cancelled. Refunds of funded transfers and settlement of inter-branch obligations are not built | Design | Finance |
| A-15 | Payout does not check the paying branch has enough cash on hand; the cash position can go negative | `payOut` | Operations |
| A-16 | Recipients receive the payout code by WhatsApp without a separate opt-in (the sender supplies the number). Customer `whatsappOptIn` is recorded for marketing/other messages | `notification_preferences` | Compliance |
| A-17 | Daily limits are checked without locking; two simultaneous transfers can both pass a nearly-full limit | `checkLimits` | Compliance |
| A-18 | Password policy: 12+ characters with upper-case, lower-case and a digit | `lib/validation.ts` | Security |

## Compliance (not engineering decisions)
Spec §15 requires remittance licensing, FX, KYC/AML, customer identification, reporting and data-protection assessments in each operating country before production. This MVP does not provide those.
