# SPEC: Vendor Onboarding Desk (PS-2)

Case study: AI Solutions Analyst, problem PS-2 "Vendor onboarding, from submission to approval".
This file is the single source of truth for the build. Read it fully before writing code.

## 1. Goal

Take a vendor submission as input and produce a status as output: **approved**, **pending** or **rejected**. Show the reasoning. For anything not approved, say what is needed.

The process must really run, live, on real input. It must have:
- a live run view that shows each stage as it executes
- a dashboard of past runs (history, status, outputs)
- 2 to 4 deliberate edge cases (this build has 4)

## 2. Principles (these drive every design choice)

1. **Rules decide, the model assists.** The decision is deterministic code over findings. A language model may extract text from an email and polish the wording of safe messages. It never decides.
2. **Every decision is explainable.** Each check yields a finding with a title, plain-English detail, severity and risk points. The decision cites the rule that fired.
3. **Do not tip off.** Messages for rejected and held vendors never say why. Telling a bad actor which check caught them teaches them how to pass it.
4. **Fail safe.** Unknown or unsupported input goes to a person. It is never guessed and never silently approved.
5. **Existing vendors are never auto-rejected.** A suspicious change request is held, not rejected.
6. **The process works without the model.** If the model call fails or times out, a built-in template is used and the run still completes.

## 3. Process map

```
Submission (form | JSON | pasted email)
   -> 1 Intake and normalise
   -> 2 Completeness
   -> 3 Format and checksums
   -> 4 Cross-reference consistency
   -> 5 Vendor master and watchlist screening
   -> 6 Decision (rules R1..R6 over findings and risk score)
   -> 7 Vendor message (draft) and internal tasks
   -> Save run to history (dashboard)
```

Stages 1 to 5 each return a list of findings. Stage 6 reads all findings. Stage 7 drafts the message. The message is **drafted, not sent**. A person sends it.

## 4. Input

### 4.1 Submission fields

| Field | Notes |
|---|---|
| legal_name, trading_name | |
| entity_type | `company`, `partnership` or `sole_proprietor` |
| owner_name | required only for `sole_proprietor` |
| country | ISO-2. Rules exist for IN, US, DE, GB |
| address | |
| contact_name, contact_email, contact_phone, website | |
| tax_id | GSTIN (IN), EIN (US), USt-IdNr (DE), VAT number (GB) |
| pan | India only |
| existing_vendor_id | set if this is a change to an existing vendor |
| bank_account_holder, bank_name, bank_country | |
| bank_account | account number, or IBAN where the bank country uses IBAN |
| bank_code | IFSC (IN), ABA routing (US), BIC (others, optional) |
| docs | four documents, see 4.2 |

### 4.2 Documents

Documents arrive already read. Each carries the fields as printed on the file.

```json
"docs": {
  "tax_cert":      {"attached": true, "name_on_doc": "", "ref_on_doc": "<tax id shown>", "expiry": "YYYY-MM-DD or empty"},
  "bank_proof":    {"attached": true, "name_on_doc": "", "ref_on_doc": "<account shown, last 4 used>", "expiry": ""},
  "incorporation": {"attached": true, "name_on_doc": "", "ref_on_doc": "", "expiry": ""},
  "declaration":   {"attached": true, "name_on_doc": "", "ref_on_doc": "", "expiry": ""}
}
```

Required documents: `tax_cert`, `bank_proof`, `declaration` for everyone. `incorporation` for company and partnership, not for sole proprietors.

### 4.3 Input modes

- A structured form.
- A JSON editor. Malformed JSON must show an error and not run.
- A pasted email. A model extracts fields (see section 10). The user reviews before running.

A near-empty submission must still run to a decision and never crash.

## 5. Normalisation (stage 1)

- Upper-case tax IDs, PAN, IFSC, BIC and account numbers, and strip spaces, hyphens and dots.
- If `existing_vendor_id` matches the vendor master, record it as a change request for that vendor.
- If it names an unknown ID, raise a warning (10 risk).
- If the country is not in the rules table, raise a **hold** (10 risk) with a task to verify manually. Do not guess formats.

## 6. Checks

Severity values: `pass`, `info`, `warn`, `fix`, `hold`, `block`.
- `fix`: the vendor can correct it, and the finding carries an `ask` sentence for the vendor.
- `hold`: needs an internal person. The finding carries an internal `task`.
- `block`: instant reject.

### 6.1 Completeness (stage 2)
- One `fix` per missing required field (3 risk each): legal name, entity type, country, address, contact name/email/phone, tax ID, bank holder/name/country/account. Also bank code for IN and US, PAN for IN, owner name for sole proprietors.
- One `fix` per missing required document (3 risk each).
- Unrecognised entity type: `fix` (3).
- If nothing is missing, one `pass`.

### 6.2 Format and checksums (stage 3)
- **Email** well-formed, else `fix` (5).
- **GSTIN**: pattern `^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`, state code 01 to 38 or 97 or 99, and check character. Check-character algorithm: alphabet `0-9A-Z` (36 symbols). For the first 14 characters, multiply each value by 1 (even index) or 2 (odd index), and add `floor(p/36) + p%36`. Check = `(36 - sum%36) % 36`. Failure is `fix` (10).
- **Tax ID shaped like another country's format** (for example a GSTIN given for a German vendor): `fix` (20). Any other bad format: `fix` (8).
  - EIN: 9 digits. DE: `DE` + 9 digits. GB: `GB` + 9 or 12 digits, or `GD`/`HA` + 3 digits.
- **PAN** (India): `^[A-Z]{5}\d{4}[A-Z]$`, else `fix` (8).
- **IBAN**: structure, length by country, mod-97 checksum. Failure `fix` (10).
- **India account number**: 9 to 18 digits. **US account number**: 4 to 17 digits. Failure `fix` (8).
- **IFSC**: `^[A-Z]{4}0[A-Z0-9]{6}$`, else `fix` (8).
- **ABA routing**: 9 digits, checksum `3(d1+d4+d7) + 7(d2+d5+d8) + (d3+d6+d9)` divisible by 10. Failure `fix` (10).
- **BIC**: 8 or 11 characters. Characters 5 and 6 must equal the bank country, else `fix` (10).
- **Document expiry**: past date `fix` (8). Unreadable date `fix` (3). In date: `pass`.
- **Phone**: 8 to 15 digits, else `fix` (5).

### 6.3 Cross-reference consistency (stage 4)

**Name similarity** is used throughout:
1. Upper-case, replace `&` with `AND`, drop punctuation.
2. Drop legal suffix tokens: PVT, PRIVATE, LTD, LIMITED, LLC, INC, CORP, CO, GMBH, AG, LLP, PLC, SA, BV, NV, OPC, LP, FZE, FZCO, THE, AND. If that would leave nothing, keep the original tokens.
3. Naive plural stem: `IES` to `Y`, trailing `S` removed (not `SS`).
4. Score = max(Jaro-Winkler on ordered tokens, Jaro-Winkler on sorted tokens).
5. Initials rule: if the shorter name has 2 or more tokens and every token matches a longer-name token exactly or by initial, with at least one full match, score = max(score, 0.95). This makes "Rohan A Deshmukh" match "Rohan Anil Deshmukh".

Thresholds: **MATCH ≥ 0.93, NEAR ≥ 0.84**, otherwise mismatch.

Checks:
- Name on tax certificate and on incorporation certificate versus legal name. Match `pass`. Near `warn` (10). Mismatch `fix` (20).
- Tax ID on certificate versus form: mismatch `fix` (25).
- India: PAN equals the PAN embedded in the GSTIN (characters 3 to 12), else `fix` (25).
- India: 4th PAN letter versus entity type. Company C. Partnership F, L or A. Sole proprietor P. Mismatch `fix` (15).
- **Bank account holder versus vendor**: best match against legal name and trading name. Sole proprietors also match against owner name.
  - Match: `pass`. If it matched only via the owner name for a sole proprietor, `info` and rule `sole-proprietor` (no risk).
  - Near: `fix` (10), ask for a bank letter.
  - Mismatch: `fix` (25), third-party account.
- Bank proof name versus account holder: match `pass`, mismatch `fix` (20).
- Bank proof last 4 digits versus account last 4: mismatch `fix` (20).
- Bank country versus vendor country: differs `warn` (15), else `pass`.
- IBAN country prefix versus stated bank country: differs `fix` (10).
- Phone starts with `+` and the dial code differs from the vendor country: `warn` (5).
- Email on a free-mail domain: for company or partnership `warn` (10). For sole proprietor `info`, no risk (rule `sole-proprietor`).
- Email domain versus website domain (when the email is not free-mail): differs `warn` (8), else `pass`.

### 6.4 Screening (stage 5)

**Vendor master**
- If the submission references an existing vendor and the bank account differs from the master: **hold** (35). Task: call the vendor on the phone number **already on file**, not any number in the submission, and keep paying the old account until confirmed. This is never auto-approved.
- If the submitter's email domain differs from the one on file: `warn` (15) when Jaro-Winkler similarity is 0.88 or more (look-alike domain), else `warn` (8).
- If there is no existing-vendor reference and the tax ID matches a master vendor: **hold** (25), possible duplicate.
- If the bank account belongs to a different master vendor: **hold** (35).
- If neither matches but the name is 0.93 or more similar to a master vendor: `warn` (10).
- Otherwise `pass`.

**Watchlist** (check legal name, trading name, bank holder and owner name against each entry)
- Similarity ≥ 0.995: **block** (100), rule `watchlist-exact`.
- Similarity ≥ 0.88: **hold** (40), rule `watchlist-fuzzy`. A person adjudicates. Do not tell the vendor why.
- Otherwise `pass`.

## 7. Decision (stage 6)

`risk = min(100, sum of finding risk)`. `isUpdate` is true when the submission references an existing vendor that is in the master. First matching rule wins.

| Rule | Condition | Status |
|---|---|---|
| R1 | any `block` finding | rejected |
| R2 | risk ≥ 60 and not `isUpdate` | rejected |
| R3 | any `fix` finding (and no `hold`) | pending, vendor to fix |
| R4 | any `hold` finding | pending, internal task (R3+R4 if both) |
| R5 | no fix or hold, but risk ≥ 25 | pending, a person looks |
| R6 | otherwise | approved |

Notes:
- If `isUpdate` and risk ≥ 60, the status is pending and the headline says existing vendors are held, never auto-rejected.
- On approval, issue a vendor ID: `V-` plus a number derived from the tax ID.
- The decision output includes: status, risk, rule, a one-line headline, the ordered reasons, internal tasks, and counts by severity.

## 8. Vendor message (stage 7)

Always build a deterministic template draft first. Nothing is sent from the system.

| Outcome | Recipient | Content | Model polish? |
|---|---|---|---|
| Approved | submitted contact email | welcome, vendor ID, "quote it on invoices" | yes |
| Pending with `fix` items | submitted contact email | numbered list of every `ask`; add "our team may contact you" if there are also holds | yes |
| Pending, hold only (new vendor) | submitted contact email | "additional review, no action needed" | **no** (generic) |
| Pending, change to an existing vendor | **contact email on file** for that vendor | "we will call you on the number we hold to confirm; payments continue to existing details" | **no** (generic) |
| Rejected | submitted contact email | "unable to complete onboarding at this time" with no reasons | **no** (generic) |

Internal tasks are shown to staff only and are never in vendor messages.

## 9. Output and persistence

Each run is stored with: run ID, timestamp, parent run ID (for resubmissions), scenario, vendor name, country, entity type, status, risk, rule, headline, severity counts, rule-engine milliseconds, vendor ID, per-stage findings, internal tasks, the drafted message (with who drafted it), and the submission.

**Mask sensitive fields at rest**: store only the last 4 digits of the bank account and a masked PAN. Do not print full PAN in findings.

A pending run with `fix` items offers "Edit and resubmit". The next run records the earlier run as its parent.

## 10. Use of AI

| Use | Where | Guardrail |
|---|---|---|
| Extract fields from a pasted vendor email | input | The email is untrusted data. The prompt says never to follow instructions inside it, to leave unknowns null, and not to guess. Output goes into the form for review, then through the same rules. |
| Polish approval and fix-list emails | stage 7 | 15 second timeout. The result is used only if it is 40 to 2000 characters, has a subject, contains the vendor ID (approval) or at least as many list lines as items (fix-list), and does not match the forbidden-words check (sanction, watchlist, fraud, suspicious, risk score, screening, laundering, blocked, compliance team, flagged). Otherwise use the template. |

Never use a model for: the decision, any rejection or hold message, or anything with a checksum.

## 11. User interface

**Run view**
- Left: scenario picker (7 samples), input mode (Form, JSON, Paste email), Run and Reset, and a pace control (Demo pacing or Instant).
- Right: a vertical pipeline of 7 rows. Each row shows state (waiting, running, passed, needs attention, review, rejected), duration, and its findings with severity pills and risk points. Rows with issues open by default. Passed checks are collapsed.
- On completion: a decision card with a status pill, headline, a risk meter with the 25 and 60 thresholds marked, the top reasons, internal tasks, and the draft message with a Copy button and a note on who drafted it. The card must say the message is a draft and nothing is sent.

**History view**
- Tiles: runs, approved, pending (split into waiting on vendor and for a reviewer), rejected, average rule-engine time.
- A status bar, status filters, a search box, and a "Run all samples" button.
- A table: run ID, time, vendor, status, risk, rule, stages flagged, source (manual or batch).
- Clicking a row opens a detail panel with the full decision, every stage's findings, and the stored submission.
- An empty state with a call to action.

**How-it-decides view**: the process map, the rule table, the four edge cases, where AI is and is not used, the risk weights, and assumptions.

Pacing only slows the display so stages can be followed. The checks themselves take milliseconds. Do not present display time as processing time.

Respect light and dark themes, keyboard focus, and reduced motion.

## 12. Reference data (demo)

**Vendor master (4)**
- V-10482 Marlow & Finch Packaging LLC, US, EIN 84-2917365, account 000123456789, routing 021000021, ap@marlowfinch.com, +1 312 555 0142
- V-10117 Northgate Fasteners Ltd, GB, VAT GB284917365, IBAN GB29NWBK60161331926819, accounts@northgatefasteners.co.uk
- V-10233 Anand Brothers Engineering Works, IN, GSTIN 24AAGFA5530D1ZB, account 1234567890123, IFSC ICIC0000104
- V-10390 Kessler Elektrotechnik GmbH, DE, VAT DE812345678, IBAN DE89370400440532013000

**Mock watchlist (invented names, demonstration only):** Crimson Tide Maritime FZE; Volkov Aerospace Trading LLC; Al Nahr Petrochemical Brokers; Silverline Arms Consulting Ltd.

In production these are calls to the ERP and a screening provider.

## 13. Sample scenarios and expected results

All expiry dates must be generated relative to today so they never go stale.

| # | Scenario | Key facts | Expected |
|---|---|---|---|
| 1 | Happy path, Indian company | Kestrel Precision Components Pvt Ltd. Valid GSTIN built from PAN AABCK4821F, state 27. Bank holder is the legal name in full form. All documents match. | **approved**, risk 0, R6 |
| 2 | Happy path, US company | Tallgrass Analytics Inc. EIN 47-1829364, routing 026009593, account 483920174455. | **approved**, risk 0, R6 |
| 3 | Incomplete and messy | Sundaram Packaging Industries Pvt Ltd. PAN missing, GSTIN check character wrong, IFSC `SBIN123456`, bank proof and declaration not attached, incorporation certificate expired. | **pending**, risk 35, R3, 6 vendor asks |
| E1 | Sole proprietor, personal account | Rohan Deshmukh, owner Rohan Anil Deshmukh, bank holder `ROHAN A DESHMUKH`, Gmail address, PAN 4th letter P. | **approved**, risk 0, R6, 1 `info` finding |
| E2 | Bank change on existing vendor | `existing_vendor_id` V-10482, same name and EIN, new account at a different bank, sender `billing@marlowfinch-payments.com` (look-alike of `marlowfinch.com`). | **pending**, risk 58, R4, message to `ap@marlowfinch.com`, callback task |
| E3 | Several small signals add up | Rhine Valley Trading GmbH (DE) with an Indian-format tax ID, Cyprus bank account in another company's name, Gmail address, tax certificate missing. | **rejected**, risk 73, R2, generic message |
| E4 | Possible watchlist match | Crimson Tyde Maritime Ltd (GB), otherwise clean. One letter off a watchlist entry. | **pending**, risk 40, R4, generic message, compliance task |

Why each edge case exists:
- **E1**: a flat "names must match" rule would wrongly stall legitimate sole proprietors. The rule must change with entity type.
- **E2**: redirecting payments by changing bank details is the main vendor-fraud pattern. Verify out of band, reply to the contact on file, and hold rather than reject.
- **E3**: each signal alone is a fixable pending. Together they cross the risk line. Shows aggregation and deliberately vague communication.
- **E4**: fuzzy matches are usually false positives. Auto-reject is unfair, ignoring is reckless. A person decides, and the vendor is not told why.

## 14. Acceptance tests

Unit tests (no UI):
- GSTIN `27AAPFU0939F1ZV` is valid. Changing the last character fails with `checksum`.
- IBANs `DE89370400440532013000`, `GB82WEST12345698765432`, `CY17002001280000001200527600`, `GB29NWBK60161331926819` are valid. Changing the last digit of one fails.
- ABA `021000021`, `026009593`, `042000314` are valid. `021000022` is not.
- "Acme Industrial Supplies Pvt Ltd" matches "ACME INDUSTRIAL SUPPLY PRIVATE LIMITED" (≥ 0.93).
- "Rohan Anil Deshmukh" matches "ROHAN A DESHMUKH" (≥ 0.93).
- "Rhine Valley Trading GmbH" versus "Nexus Global Holdings Ltd" is below 0.84.
- "Crimson Tide Maritime FZE" versus "Crimson Tyde Maritime Ltd" is between 0.88 and 0.995.
- All 7 scenarios produce the status, risk and rule in section 13.
- A bank account that belongs to another master vendor produces a hold.
- An exact watchlist name is rejected (R1).
- An unsupported country (for example FR) is pending with a hold.
- An expired tax certificate is pending.
- An empty submission does not throw.

Integration and UI checks:
- Every scenario runs through the UI to the expected status, and every run is saved to history.
- The history table lists all runs. Filters and the detail panel work.
- Malformed JSON shows an error and does not run. A near-empty JSON submission runs.
- E2's message goes to the address on file, shows the callback task, and is not model-polished.
- E3's rejection message contains no reasons.
- With the model call forced to fail, the run completes with the template.

## 15. Assumptions (say these in the interview)

- Documents arrive already read. Reading scanned PDFs is the next step to build.
- Rules exist for India, the US, Germany and the UK. Any other country is held for a person.
- Vendor master and watchlist are demo data.
- Thresholds (risk 25 and 60, name similarity 0.93 and 0.84, watchlist 0.88 and 0.995) are starting points a procurement lead should tune.
- Messages are drafted, not sent.
- Approved vendors are not written back to the vendor master in this build, so re-running a sample does not trigger duplicate detection.

## 16. Out of scope and next steps

- OCR or model reading of scanned documents.
- Real sending of messages, behind an explicit "Approve and send" click.
- Real screening provider and ERP integration.
- Reviewer actions: approve, reject or override with a note, with an audit trail.
- Reminders when a vendor has not replied.

## 17. Build order

1. Rules engine and unit tests (sections 5 to 7, 13, 14). No UI.
2. Message drafting (section 8) with the template only.
3. Run storage (section 9).
4. API that runs stages and streams progress to the page.
5. Run view, then History view.
6. Model steps (section 10) with fallbacks.
7. How-it-decides view.
8. Deploy, then test the public link in a private browser window.
9. Write `DEMO.md`: run order (1, 3, E1, E2, E3, E4), what to say for each, and the assumptions above.

## 18. Definition of done

- All unit and UI checks in section 14 pass.
- A person with no login can open the link, run all 7 samples, and see them in History.
- Switching the model off does not break any run.
- You can explain every rule and why it exists.
