# Canned file conversion (no seam)

Status: walked on an environment on 2026-12-08 with a camt.053 statement: the file was given in the
upload dialog, the subscriber answered, the product stored the statement and filled and matched the
reconciliation lines.

Continia Banking sends every bank file it reads (a statement the user uploads, a file a bank
delivered) to Continia's conversion service and stores the rows the service returns. A demo
environment gets no usable answer: its bank system is one the PTE made up, and a fresh environment
has no service addresses. So a demo that really uploads a file answers the conversion itself.

This is an example of the method in `SKILL.md`, "A call a subscriber can take over". Read the
source named here again before you rely on a detail: it is a description of one commit.

## Where the call is, and the event before it

Codeunit "CTS-CB File Conversion" (`base-application/Conversion/Codeunits/FileConversion.Codeunit.al`),
procedure `ConvertFile`, raises this before it builds the request:

```al
[IntegrationEvent(false, false)]
local procedure OnBeforeConvertFile(SystemCode: Code[30]; TransactionType: Enum "CTS-CB Transaction Type"; FileType: Enum "CTS-CB File Type"; FileArchiveEntryNo: Integer; FileContent: Text; IFileConversionResponse: Interface "CTS-CB IFileConversionResponse"; IHttpFactory: Interface "CTS-CB IHttpFactory"; var Handled: Boolean; var Result: Boolean)
```

With `Handled` true it returns `Result` and sends nothing: no address lookup, no HTTP call.

## The subscriber

One codeunit in the PTE subscribes to the event and does three things:

1. `IHttpFactory.SetResponse(<canned response>)`: the factory keeps the response it is given
   (`IHttpFactory.Interface.al`, `HttpFactory.Codeunit.al`).
2. `Result := IFileConversionResponse.HandleResponse(IHttpFactory, TransactionType, FileArchiveEntryNo, SystemCode)`:
   the product's own code reads the canned response and fills its tables, with the link to the
   uploaded file and every marker it sets after a real conversion.
3. `Handled := true`.

Answer only the conversion the demo shows: leave `Handled` false unless the transaction type, the
file type and the system code are the demo's. The event is raised for every conversion, also when
a payment file is made.

The canned response is a second codeunit that implements the interface "CTS-CB IHttpResponseMessage"
(`base-application/Communication/Decoupled HTTP/`). Model it on the test double
`base-application-test/Communication/Fakes/FakeIHttpResponse.Codeunit.al`; write your own, the
test app is not installed. It must answer:

- `IsSuccessStatusCode()`: true.
- `GetErrorResponseBody()`: an empty JsonObject (a body with the key `errors` counts as a failure).
- `GetResponseBody()`: the body below.

## The body

`{"payload":{"content":"<Base64 of the converted JSON>"}}`

The converted JSON is an array with one object per statement. Its keys are the AL **field names**
of the table the handler fills; a nested array holds the rows of a child table. Find both in the
handler the caller passes in. For a bank statement that is codeunit "CTS-PI File Conv. Response"
(`import/Importing/FileConvResponse.Codeunit.al`): `MapTableNo(ObjectKey)` names the nested arrays
(`Entries` holds the lines), and `InsertRecRefToRec` shows what the handler sets itself (entry
numbers, the link to the file archive, the type). Leave those out of the JSON.

Build the JSON in AL from Labels and values computed at run time (dates relative to the work date,
the company's currency), then encode it with codeunit "Base64 Convert".

## The rows must be the file's rows

The viewer sees the file chosen and then the lines. Read the attached file and give the canned
answer the same statement: the same account, balances, dates, amounts and texts. When the file's
dates are fixed calendar dates, keep them as they are and make the demo data fit them (a
reconciliation's statement date, open entries to match), not the other way round.

## Numbers carry their sign

The service returns rows the product uses as they are, so a number in the canned answer must have
the form the product's code expects, not the form the file has. Read every place that uses the
field after the import, not only the place that stores it. Example: a camt.053 entry gives an
amount without sign and a debit or credit mark. The statement line's amount gets its sign from
`CdtDbtInd`, but the ending balance is the sum of `Amt` as stored (`ProcessBankTransactions` in
codeunit "CTS-PI Import Recon Mgt."). So `Amt` of a debit line is negative in the canned answer;
with a positive amount the lines are right and the ending balance is wrong.

A value the script or the recording states after the import (a balance, a total) is read from the
code that sets it, with the canned rows put in. When the code is not clear, leave the value out of
the script's checks.

## What the product checks before and after (bank statement, manual transfer)

Read these in the source; each is a reason the flow stops or imports nothing:

- The bank account has a bank code whose "CTS-CB Bank" row exists, and Continia Banking is active.
- "CTS-CB Bank Acc. Com. Setup" has an enabled row for the account, the transaction type and the
  file type with `Transfer` = Manual. Its system code must be a "CTS-CB Bank System" row that
  exists: the handler reads it.
- A "CTS-PI Banking Import Setup" record exists, or no line is imported.
- The statement is found for the bank account by its IBAN (or account number), its currency and
  its closing balance date, which must not be later than the date the import allows (the
  reconciliation's statement date, or the work date).
- A statement whose message id is already stored is skipped. The message id is stored once for the
  whole database, so a second upload of the same statement imports nothing.
- With no row imported the product shows "There was no account statement available for import."

## Recorder

The flow shows progress windows the recording needs no step for. A question it asks (a Confirm, a
Message about a balance difference) needs its dialog step: read the code after the import for
`Confirm(` and `Message(` as the recording rules say.
