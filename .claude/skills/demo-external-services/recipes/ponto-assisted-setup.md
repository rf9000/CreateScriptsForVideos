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

The bank account must be the one in the seed data below, because its "CTS-CB Bank Code" selects the Ponto bank.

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
| "CTS-CB Bank" | Code `PONTO-NEW`, with a non-empty ETag | The wizard finds the bank. The ETag lets the `HEAD` call be answered as up to date. |
| "CTS-CB Bank System" | Code `PONTO`, communication type Ponto, with a non-empty ETag | The wizard finds the bank system. The ETag lets the `HEAD` call be answered as up to date. |
| "CTS-CB Bank System Mapping2" | Bank `PONTO-NEW`, bank system `PONTO`, supported communication Ponto | `DoesABankExist`. Without this row the wizard shows "The bank is not supported". |
| "CTS-CB Bank System Active Map" | Bank `PONTO-NEW`, bank system `PONTO`, import/export communication type Direct, `Active` true | The bank has an active direct communication entry. |
| "Bank Account" | `IBAN` equal to the `reference` of the accounts answer (`BE68539007547034`), "CTS-CB Bank Code" set to `PONTO-NEW` | The wizard links the account that the accounts answer lists. |
| "CTS-CB Url" | One row for each of the seven names in the Calls section | `Urls.GetUrl(<Name>)` returns a pattern. An empty value or a missing row makes the call impossible to match. |

The setup data import can overwrite or leave out "CTS-CB Url" rows. The example answering codeunit therefore fills any missing or empty row after the setup import (event `OnAfterImportGeneralSetup` of codeunit "CTS-CB Import Setup") and again at install. A row is filled with `https://demo.invalid/public-api/v1/%1/<name in lower case>`.

## Recorder rules

Do not click the consent link or the activation link. Both open another site, and that site is not reachable. Press Next to move on. Close the wizard with Finish.

## Variants

The answer of the `act-` poll, and of the `actst-` poll, carries `activation-state`. The example answers `NotRequested`, and the `act-` answer adds `activation-url`. The other two states show the other ends of the flow:

- `NotRequested`: with `activation-url`, as in the calls table.
- `Requested`: change `activation-state` in the `act-` and `actst-` answers.
- `Activated`: change `activation-state` in the `act-` and `actst-` answers.

Only `NotRequested` was walked by hand to Finish. The states `Requested` and `Activated` are named in the design and were not run in the spike, so what the wizard shows for them is not recorded here.
