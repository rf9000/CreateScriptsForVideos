---
name: ponto-assisted-setup
status: proven
proven: 2026-12-03, spike environment 24d6b398 (PR 63271), walked by hand to Finish
services: [Ponto]
startPages: ["Set up Ponto"]
---

# Ponto assisted setup

This recipe lets the demo extension answer the Ponto calls of the Ponto assisted setup, so the wizard runs from "Connect to Ponto" to Finish without the real service.

## Where the flow starts

The flow starts in Bank Accounts. Open a bank account and run the action "Set up Bank Account". That action opens page 71553588 "CTS-CB MultiBankAccAssistSetup". That page opens page 72918643 "CTS-CB Ponto Assisted Setup", whose caption is "Set up Ponto". The wizard has the steps "Connect to Ponto" and "Activate payments in Ponto".

The bank account must be the one in the seed data below. In codeunit "CTS-CB Assisted Bank Acc Setup", procedure `ResolveBankForBankAccount` treats a bank code already on the bank account as authoritative, and the wizard reads the bank from it. The IBAN directory lookup is used only when the code is empty or names a bank that does not exist. The seeded account has its bank code set, so the wizard uses the seeded bank without an outside lookup.

The second step of the wizard lists every bank account of the company, and the account must be picked there.

2026-12-03: replayed by the recorder to Finish on item 88846's environment, with the row picked by value.

## Calls

All calls are `Post`, except two `HEAD` calls described at the end of this section.

The product builds each URL as `StrSubstNo(Urls.GetUrl(<Name>), 'ponto')`. The names are `GetAuthCode`, `GetAsyncStatus`, `DeleteAsyncStatus`, `Accounts`, `PaymentActivation`, `PaymentActivationStatus` and `RefreshToken`. Match a call by comparing the request URI, in lower case, with that value.

The first answer of the calls `GetAuthCode`, `Accounts`, `PaymentActivation` and `PaymentActivationStatus` is status 200 with the body `{"status-entry-id":"<id>"}`. The answer to `DeleteAsyncStatus` is status 200 with the body `{}`.

The four polls share the `GetAsyncStatus` URL. Only the value `status-entry-id` in the request body tells them apart. For that reason the id carries a prefix that names the call it belongs to:

| Prefix | Issued by | Poll content (before base64) |
| --- | --- | --- |
| `auth-` | `GetAuthCode` | `{"url":"https://demo.invalid/ponto/consent","token-status-entry-id":"tok-<guid>"}` |
| `tok-` | the `auth-` poll | `{"authentication-items":{"access-token":"demo-access-token","refresh-token":"demo-refresh-token","ponto-organization-id":"demo-organization-id","scope":"ai pi"}}` |
| `acc-` | `Accounts` | `{"accounts":[{"ponto-account-id":"demo-ponto-account-1","reference":"BE68539007547034","reference-type":"IBAN","deprecated":false}]}` |
| `act-` | `PaymentActivation` | `{"activation-state":"NotRequested","activation-url":"https://demo.invalid/ponto/activate"}` |
| `actst-` | `PaymentActivationStatus` | `{"activation-state":"NotRequested"}` |

An `actst-` id does not start with `act-`, because the fourth character differs. A `StartsWith` test for each prefix therefore tells the two apart.

The answer to a poll is `{"status":"Completed","content":"<base64 of a JSON object>"}`. The value of `status` must be exactly `Completed`. The `content` is the base64 text of the JSON object in the table.

The poll content leaves out `access-token-expires-at`. With that key absent, the product does not try to refresh the token, so `RefreshToken` is never called in this flow.

The wizard also sends two `HEAD` calls to the setup storage, one for the bank and one for the bank system. Both compare an ETag. Answer each with status 200 and the ETag stored on the seeded record ("CTS-CB Bank" and "CTS-CB Bank System"). The product reads that as "up to date" and fetches no setup file. Find the URI of each call with `Urls.GetDataEndpoint(Enum::"CTS-CB File Category"::Bank, 'PONTO-NEW')` and `Urls.GetDataEndpoint(Enum::"CTS-CB File Category"::"Bank System", 'PONTO')`. Do not answer a `HEAD` call when the stored ETag is empty.

The example files do not record what the product does when an answer has a wrong shape. Neither the spike nor the brief tested that.

## Seed data

Each row below satisfies one check in the product. The install codeunit in `examples/DemoPontoWizardData.Codeunit.al` creates them with the codes `PONTO` (bank system) and `PONTO-NEW` (bank).

| Table | Row | Check it satisfies |
| --- | --- | --- |
| "CTS-CB Bank" | Code `PONTO-NEW`, with a non-empty ETag | Codeunit "CTS-CB Import Setup" (`BankSetupUpToDate`) compares the stored ETag with the ETag of the `HEAD` call. Equal means no setup file is fetched. The stored ETag must be non-empty, because the product treats an empty ETag from the call as a failure. |
| "CTS-CB Bank System" | Code `PONTO`, communication type Ponto, with a non-empty ETag | The row must exist with communication type Ponto. What else the wizard reads from it is not recorded. The ETag works as for "CTS-CB Bank" (`BankSystemSetupUpToDate`). |
| "CTS-CB Bank System Mapping2" | Bank `PONTO-NEW`, bank system `PONTO`, supported communication Ponto | Page 71553588, procedure `DoesABankExist`: with no row for the bank code the step shows "The bank is not supported". The same table gives the wizard the bank system code for the bank (`SetBankSystemFromMapping`). |
| "CTS-CB Bank System Active Map" | Bank `PONTO-NEW`, bank system `PONTO`, import/export communication type Direct, `Active` true | Which check reads this row is not recorded. The row was present in the run that reached Finish. |
| "Bank Account" | `IBAN` equal to the `reference` of the accounts answer (`BE68539007547034`), "CTS-CB Bank Code" set to `PONTO-NEW` | The wizard maps the Ponto account to the Business Central bank account with that IBAN on its own, and no step asks the user to pick. Which procedure does the match is not recorded. The bank code is explained under "Where the flow starts". |
| "CSC App Feature" (Continia Core) | "App Code" = `ProductCode()` of codeunit "CTS-CB Core Mgt.", "Feature Code" `87070` | Codeunit "CTS-CB Ponto Assisted Setup" (`EnsureFeatureEnabled`): without the feature "Ponto Direct Communication" the Next that should open "Set up Ponto" shows the error "Ponto Direct Communication is not yet available." (item 88846, 2026-12-03, built from `main` after PR 63271 merged). `EnableFeature` asks for a password in a page, so an install cannot call it; the row is inserted directly. The PTE then depends on Continia Core. Skip the row when the checkout's enum "CTS-CB Feature" has no value `87070`. Proven on item 88846, 2026-12-03: the row enabled the feature and the wizard opened "Set up Ponto". The install checks it with `IsFeatureEnabled` and fails the publish when the row does not enable the feature. |
| "CTS-CB Url" | One row for each of the seven names in the Calls section | `Urls.GetUrl(<Name>)` returns a pattern. An empty value or a missing row makes the call impossible to match. |

The general setup import may not carry every row: the `PaymentActivation` rows come with a later setup-files branch. The example answering codeunit therefore fills any missing or empty row after the setup import (event `OnAfterImportGeneralSetup` of codeunit "CTS-CB Import Setup") and again at install. A row is filled with `https://demo.invalid/public-api/v1/%1/<name in lower case>`.

## Recorder rules

Do not click the consent link or the activation link. Both open another site, and that site is not reachable. Press Next to move on. Close the wizard with Finish.

Put the first Next of the "Set up Bank Account" wizard (page "CTS-CB MultiBankAccAssistSetup", action `ActionNext`) in `prepare` as well as in `steps`. The first time it runs in a company, it looks up the bank and imports the setup files for every bank account without a bank code (`InitAndSetupBankAccount` calls `ResolveBankForBankAccount` for each one). On item 88846 that took 39 seconds on camera. The result is stored on the bank accounts and banks, and closing the wizard does not remove it, so the same Next is fast in the video.

In the "Set up Bank Account" wizard, pick the bank account by value: a `set-current-row` step with `targetRecord.where.value: PONTO-NEW`, then `validate` `No.`. The list holds every bank account of the company and opens on its last row, so do not count rows.

## Variants

The answer of the `act-` poll, and of the `actst-` poll, carries `activation-state`. The example answers `NotRequested`, and the `act-` answer adds `activation-url`. The other two states show the other ends of the flow:

- `NotRequested`: with `activation-url`, as in the calls table.
- `Requested`: change `activation-state` in the `act-` and `actst-` answers.
- `Activated`: change `activation-state` in the `act-` and `actst-` answers.

Only `NotRequested` was walked by hand to Finish. The states `Requested` and `Activated` are named in the design and were not run in the spike, so what the wizard shows for them is not recorded here.
