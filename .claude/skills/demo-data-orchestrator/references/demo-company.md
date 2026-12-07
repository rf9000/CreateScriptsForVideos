# The demo company

Every demo runs in the company the pipeline provisions. It is not empty, and it is not the company
a customer in the feature's home market would have. Build the demo story on the values below.

A demo can run in more than one company: when the brief has the section "The same demo is recorded
on other localizations", read "More than one demo company" at the end of this file first.

## What the company holds

Each fact was read from a provisioned environment (profile "BASE Business Central 29.0").

| Fact | Value | Seen on |
| --- | --- | --- |
| Company | CRONUS International Ltd. (the W1 demo company) | item 83383, 2026-12-03 |
| Local currency, General Ledger Setup "LCY Code" | `GBP` | item 83383, 2026-12-03 |
| Bank accounts | `GIRO`, `NBL`, `WWB-EUR`, `WWB-OPERATING`, `WWB-TRANSFERS`, `WWB-USD`, none with a "CTS-CB Bank Code" | item 88846, 2026-12-03 |
| Currency Exchange Rate Services | none | item 83383, 2026-12-03 |

The company also holds the standard CRONUS customers, vendors, items and posted entries. A value
that is not in the table is not known: read it from the Microsoft demo data or the product's tests,
or have the PTE set it.

## Rules

These hold for the first company, the one the table describes.

- **A setup value the story depends on is never assumed.** When what the screen shows follows from
  a company-wide value (the local currency, the country, a setup field), either build the story on
  the value in the table, or have the PTE set the value it needs.
- **Never "set it only when it is blank" and then tell the story as if it was set.** The value is
  not blank. Item 83383 seeded `LCY Code` = `DKK` only when blank and scripted "Provider shows
  Danmarks Nationalbank"; the company had `GBP`, the guide recommended European Central Bank, and
  the video failed on its first check.
- **Prefer the company's own value.** Changing a company-wide value (the local currency of a
  company with posted entries) can break other pages. Tell the story with `GBP` when the feature
  allows it; change the value only when the feature cannot be shown otherwise, and log why.
- **`VerifyDemoData()` checks the value.** For every company-wide value the script's "You'll see"
  lines depend on, read it back and raise an error that names the expected and the actual value.
  A wrong assumption then fails the publish with a clear message instead of the video.
- **Say it in the script.** "Before you record" states the value the story uses (for example
  "The company's local currency is GBP").

## More than one demo company

When the brief has the section "The same demo is recorded on other localizations", the PTE is
installed and the steps are recorded in several demo companies, one per localization. They differ
in company name, local currency, standard records and the language on screen. The table above
describes the first one only; the others are not listed, so nothing about them may be assumed.

- **The PTE creates every record the story uses**, with the same codes and names in every company.
  A bank account, a vendor, a currency the story needs is created by the PTE, not taken from the
  company's standard data: the standard records of one company are not in the next.
- **A company-wide value is read at run time or set without a condition.** Code that needs the
  local currency reads General Ledger Setup. When the story needs one certain value, the PTE sets
  it in every company and `VerifyDemoData()` checks it. "Prefer the company's own value" still
  holds: build the story so that it is true whatever the local currency is.
- **The script names nothing that differs between the companies**: no company name, no local
  currency code, no amount that is only right in one currency, no standard record. It names what
  the PTE seeded.
- **The script stays English.** The other videos get their on-screen names from the product's
  translations. Don't write captions in another language, and don't describe the screen as English.
