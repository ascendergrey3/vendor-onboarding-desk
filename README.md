# Vendor Onboarding Desk (PS-2)

Takes a vendor submission (form, JSON or pasted email) and returns **approved**, **pending** or **rejected**, with every finding visible, a decision rule cited and a drafted vendor message. Built to `SPEC.md`.

## Files

| File | What it is |
|---|---|
| `engine.js` | The rules engine: stages 1 to 7, validators (GSTIN, IBAN, ABA, BIC, IFSC, PAN), name similarity, decision rules R1 to R6, message templates, masking, sample scenarios. Pure JS, no DOM. |
| `app.js` | The UI: live run view, history dashboard, detail panel, email extraction and message polish via Claude with fallbacks. |
| `index.html` | Layout, styles and the "How it decides" page. |
| `test/engine.test.js` | Unit tests from SPEC section 14. |
| `DEMO.md` | Run order and talking points for the video and the interview. |

## Run locally

```bash
cd vendor-desk && python3 -m http.server 8000
```

Then open http://localhost:8000. No server, build step or API key is needed. When no AI model is connected (any ordinary static host), email extraction uses the built-in parser and messages use the templates; the decisions are identical because rules make them.

## Test

```bash
node --test test/engine.test.js
```

## Hosting

It is a static site: three files, no build step, no backend, no keys. Deploy the folder as-is to Netlify, Vercel or GitHub Pages. The optional model features (email extraction, message polish) light up only when the page runs inside a Claude artifact; everywhere else the built-in parser and templates are used and every run still completes.
