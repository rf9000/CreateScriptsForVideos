# The demo company

Every demo runs in the company the pipeline provisions. It is not empty and not Danish. Build the
demo story on the values below, not on values a customer in the feature's home market would have.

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
