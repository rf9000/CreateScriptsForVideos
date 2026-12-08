---
name: demo-external-services
description: Decides whether a Continia Banking demo flow needs canned answers from an outside party and, if it does, builds them. Use when a demo flow needs an answer from a bank, Ponto or a payment service provider, for example an onboarding or connection flow with consent, authentication, account list or activation calls. Also use when a file the demo uploads is sent to Continia's file conversion.
---

# Demo External Services

Some demo flows cannot go on without an answer from a party the customer has their own agreement with. A demo environment has no such agreement. For those flows the pipeline builds the product with a demo seam, and the demo extension answers the HTTP calls of the product in-process. This skill says when a flow needs the seam, how to write the answers, and where the knowledge about known flows lives.

## When a flow needs the seam

Set `demoSeam` to true when the flow the script shows cannot go on without an answer from a party the customer has their own agreement with: a bank, Ponto, a payment service provider. These are the consent, authentication, account-list and activation calls of an onboarding or connection flow.

Set `demoSeam` to false for services that already answer in a demo environment and need no customer agreement: the bank information lookup, exchange rates, the setup data import. Those calls stay real, also in a seam item.

Set `demoSeam` to false when the outside call is not on the path the script shows.

When `demoSeam` is true, also report `services` (the outside services whose answers are canned) and `recipes` (the names of the recipes you used, or an empty list).

The pipeline checks one case itself. Every recipe names its start pages. If the recording script opens a recipe's start page and `demoSeam` is false, the item fails after generate.

## A call a subscriber can take over (no seam)

Look for this before you set `demoSeam`: it needs no build from source. Some outside calls are
made by code that first raises an integration event with a `Handled` parameter. A subscriber in the
PTE can then answer in place of the service, and the item stays a normal item (`demoSeam: false`).

1. Read the procedure that makes the outside call on the path the script shows. Look for an event
   it raises before the request is built, with `var Handled: Boolean`.
2. Read what the caller does when `Handled` is true, and what the event hands the subscriber. The
   best case is an interface that takes a response (`SetResponse`) plus the product's own response
   handler: the subscriber gives a canned response and calls the handler, so the product fills its
   tables itself. Otherwise the subscriber inserts the rows the handler would have inserted.
3. Read how the response is parsed. The canned answer must have the shape that code reads.
4. Answer only the call the demo shows: test the event's parameters, and leave `Handled` false
   for every other call.
5. Report the canned answer in `assumptions`, and name the service in `gaps` as answered by the PTE.

Use this for a service that is Continia's own but gives a demo environment no usable answer. The
known case is the file conversion a file upload leads to: `references/file-conversion.md`.
When the call has no such event, and the flow cannot go on without the answer, use the seam.

## How the seam works

The pipeline adds a codeunit "CTS-CB Demo Http Seam" to the product checkout. The product's "CTS-CB Http Client" calls it before each request it sends. The codeunit raises this event:

```al
[InternalEvent(false)]
local procedure OnBeforeSend(Method: Text; Uri: Text; RequestBody: Text; var Handled: Boolean; var StatusCode: Integer; var ResponseBody: Text; var ETag: Text)
```

The seven parameters are the HTTP method, the request URI, the request body, and four values the subscriber sets. A subscriber sets `Handled` to true to answer the call. It then sets `StatusCode`, `ResponseBody` and, for a `HEAD` call, `ETag`. When no subscriber sets `Handled`, the request goes to the real service as before.

The answering codeunit subscribes like this:

```al
[EventSubscriber(ObjectType::Codeunit, Codeunit::"CTS-CB Demo Http Seam", OnBeforeSend, '', false, false)]
```

## Rules for the answering codeunit

Match a call by the URL the product itself builds, not by a URL written into the extension. For Ponto that is `StrSubstNo(Urls.GetUrl(<Name>), 'ponto')`.

Answer only what the recipe lists. Every other call goes to the real service as before.

Use the reserved host name `demo.invalid` for every host in a canned link.

## Using a recipe

A recipe describes one flow that was run to its end. The folder `recipes/` holds one file per flow. To use one:

1. Read the front matter. If a start page of a recipe appears in the flow you script, the recipe applies.
2. Write one codeunit that subscribes to `OnBeforeSend` and answers every call in the section "Calls", with the bodies the recipe gives.
3. Seed every row in the section "Seed data" in an install codeunit of the demo extension.
4. Put the recipe name in `recipes` and the service in `services`.
5. Do not copy the section "Recorder rules" anywhere. The recorder rules of each recipe named in `recipes` reach the recording stage through its brief. Your part is to name the recipes you used in your output.

A recipe with `status: proven` was walked to the end of the flow on a real environment. The comment on the work item says `proven` only when every recipe named in `recipes` is proven.

## Flows without a recipe

If the flow needs the seam and no recipe covers it, derive the answers from the product code. The repository is read-only for you.

1. Find every call to "CTS-CB Http Client" on the path the script shows.
2. For each call, read how the response is parsed. The answer must have the shape that code reads, and a wrong shape makes the step fail.
3. Find what the page checks in tables before and between the calls, such as a bank, a bank system, a mapping or a bank account. Seed the rows that satisfy each check.
4. Write the answering codeunit and the seed data as described above.

Report `demoSeam: true` and `recipes: []`. The item then counts as `derived`. Do not write recipe files. A person turns a derived run that worked into a recipe and commits it.

## Recipe file format

A recipe is a Markdown file in `recipes/`. Every `.md` file there except `README.md` is a recipe and must have valid front matter; a file the pipeline cannot read fails every item. Its front matter has these keys:

- `name`: the recipe name, equal to the file name without `.md`.
- `status`: `proven` or `derived`.
- `proven`: free text for people, for example the date and the item. The pipeline ignores it.
- `services`: a list of the outside services the recipe answers.
- `startPages`: a list of page captions. The pipeline matches each as a case-insensitive substring of the recording script.

The body has these headings, in this order:

1. `## Where the flow starts`: the page and action, and how the recorder gets there.
2. `## Calls`: the calls in order, with the method, how the URL is built, what tells two calls to the same URL apart, and the answer body.
3. `## Seed data`: the tables and rows, and the check in the product each row satisfies.
4. `## Recorder rules`: what not to click and what to wait for.
5. `## Variants`: the answers that show the other states of the flow.

## Examples

The folder `examples/` holds the two codeunits of the recipe `ponto-assisted-setup`: `DemoPontoAnswers.Codeunit.al` answers the calls, and `DemoPontoWizardData.Codeunit.al` seeds the data. Use them as a model for structure and naming. Give your own codeunits object ids from the range of the demo extension, 50000 to 50099 (the `idRanges` in its `app.json`). The ids in the example files, 50001 and 50002, are examples. They must not collide with the other codeunits the extension already has.
