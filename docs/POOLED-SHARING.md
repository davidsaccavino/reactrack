# Pooled sharing: how it fits together and what a server needs

Opt-in sharing of per-person result summaries, pooled into starting guesses
("priors") that ship inside later app versions. Each person's own model still
runs on their phone. Off for everyone by default, and in this version there is
no server, so nothing is sent.

## Pieces

| File | What it does |
| --- | --- |
| `src/lib/pooled/summary.ts` | Builds the summary a phone would send (rounded, noised, no dates or product names). |
| `src/lib/pooled/sharing.ts` | Opt-in state, weekly sending, withdrawal and deletion requests. |
| `src/lib/pooled/consentText.ts` | Consent wording. **Draft: needs a lawyer's review** (Washington My Health My Data Act, similar state laws, FTC Health Breach Notification Rule) before sharing is switched on. |
| `src/pages/SharingCard.tsx` | The separate consent screen, stop / stop-and-delete, and a preview of exactly what would be sent. |
| `src/lib/pooled/pool.ts`, `scripts/pool-priors.ts` | Turns received summaries into a priors file. |
| `src/lib/pooled/priors.ts`, `pooledPriors.json` | Reads the priors file. The bundled one is built from **simulated users** and marked `simulated`, so the app ignores it. |
| `test/pooled-measure.ts` | Before/after measurement on simulated populations. |

## Switching it on later

1. Pick a host and have the consent text and privacy policy reviewed.
2. Run a server with two HTTPS endpoints that take JSON:
   - `POST /summary` with a summary (`schema`, `id`, ...). Keep only the
     latest summary per `id`. Reply 2xx once stored.
   - `POST /delete` with `{ "id": "..." }`. Delete everything stored under
     that id, including copies waiting to be pooled. Reply 2xx once done; the
     app retries until it gets one.
   - Don't keep IP addresses or request logs that tie an address to an id.
     Reject bodies over a few KB. Validate with `parseSummary` (or the same
     rules) and drop anything else. No cookies or accounts are needed; the app
     sends none.
3. Build the app with `VITE_POOLED_SHARING=1` (shows the screen) and
   `VITE_POOLED_ENDPOINT=https://...` (where to send). Without the endpoint,
   the screen shows but nothing is sent.
4. Now and then, after honouring deletions, run
   `npx tsx scripts/pool-priors.ts summaries.jsonl > src/lib/pooled/pooledPriors.json`
   (no `--simulated`), review the file, and ship it in an app update. It needs
   at least 50 people; foods reported by fewer than 20 fall back to the typical value.

## What risk remains

A summary has no name, account, dates or product names, but it is still health
information about one person: which food groups seem to give them symptoms,
their usual onset time and amount. Someone who already knows a lot about a
person's diet and reactions could recognise it. The server sees the sender's IP
address on arrival. The random id links one person's weekly summaries together
(that is what lets them be replaced and deleted). Rounding, count ranges and
noise make matching harder, not impossible.
