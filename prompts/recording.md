## Stage: recording

The demo is ready: the PTE is installed on a running environment and the recording script describes
what the video shows. Turn the recording script into a Business Central Page Scripting recording
that BC's own engine will replay on camera, plus the narration for it. You don't record anything
yourself; you write two files and prove them with the check tool.

### 1. `recording.yml`

Write it fresh from the current recording script. If a `recording.yml` or `narration.yml` from an
earlier run is in the folder, replace it; don't carry over its values.

Use only these step shapes:

```yaml
name: <short name>
description: <one line>
start:
  profile: BUSINESS MANAGER
  pageId: 371                           # the demo's first page; the recorder opens it directly
prepare:                                # optional: played once off camera, before the video starts
  - type: invoke                        # see "Slow one-time work" in the rules
    target:
      - page: CTS-CB MultiBankAccAssistSetup
      - action: ActionNext
    description: Invoke <caption>Next</caption>
steps:
  - type: invoke                        # on the start page: no runtimeRef
    target:
      - page: Bank Account List         # page name exactly as the symbols list it
      - action: Control_New             # built-in New action
    invokeType: New
    description: Invoke <operation>Create new</operation> on <caption>New</caption>
  - type: page-shown                    # after every page that opens
    source:
      page: Bank Account Card
    modal: false
    runtimeId: p2                       # unique id, referenced by later steps
    description: Page <caption>Bank Account Card</caption> was shown.
  - type: input
    target:
      - page: Bank Account Card
        runtimeRef: p2
      - field: IBAN                     # field control name from the symbols
    value: NL85RABO0347427693
    description: Input <value>NL85RABO0347427693</value> into <caption>IBAN</caption>
  - type: invoke                        # an action: its name from the symbols, not its caption
    target:
      - page: Bank Account Card
        runtimeRef: p2
      - action: Action76
    description: Invoke <caption>Statistics</caption>
  # Shapes below are from BC's own recorder (spikes/replay-video/recordings/real-banksapi-connect.yml).
  - type: set-current-row               # pick a row in a list part before editing it: by a value it shows
    target:
      - page: CTS-CB MultiBankAccAssistSetup
      - part: SetupBankAccountList      # the part control on the host page, from the symbols
      - page: CTS-CB SetupMultiBankAccList   # the part's own page, right after the part
      - repeater: BankAccountList
    targetRecord:
      where:
        value: PONTO-NEW                # the recorder finds the row that shows this value and clicks it
    description: Set current row in <caption>BankAccountList</caption>
  - type: input                         # a field in that row
    target:
      - page: CTS-CB MultiBankAccAssistSetup
      - part: SetupBankAccountList
      - page: CTS-CB SetupMultiBankAccList
      - repeater: BankAccountList
      - field: CommunicationType
    value: Direct                       # option/enum fields take the caption, never a number
    description: Input <value>Direct</value> into <caption>Communication Type</caption>
  - type: set-current-row               # by count: only for rows this recording created (a document's lines)
    target:
      - page: <document page>
      - part: <lines part>
      - page: <the lines part's page>
      - repeater: <lines repeater>
    targetRecord:
      relative: -1                      # rows to move from the current row (negative = up)
    description: Set current row in <caption>Lines</caption>
  - type: invoke                        # a lookup: open it, the list shows, OK picks the current row
    target:
      - page: CTS-CB MultiBankAccAssistSetup
      - field: Bank System
    invokeType: Lookup
    description: Invoke <operation>Open lookup</operation> on <caption>Bank System</caption>
  - type: page-shown
    source:
      page: CTS-CB Bank System Map List
    modal: true
    runtimeId: p3
    description: Page <caption>Bank Systems</caption> was shown.
  - type: invoke
    target:
      - page: CTS-CB Bank System Map List
        runtimeRef: p3
    invokeType: LookupOk
    description: Invoke <operation>Lookup OK</operation> on <caption>Bank Systems</caption>
  - type: page-closed
    source:
      page: CTS-CB Bank System Map List
    runtimeId: p3
    description: Page <caption>Bank Systems</caption> was closed.
  - type: invoke                        # a link field (opens a pop-up on another site)
    target:
      - page: CTS-CB BANKS api Setup
        runtimeRef: p4
      - field: SyncBankAccWithBanksAPILink
    invokeType: DrillDown
    description: Invoke <operation>Drill down</operation> on <caption>Connect Bank Account</caption>
  - type: invoke                        # open the current row of a list
    target:
      - page: Bank Account List
      - repeater: Control1
    invokeType: Edit
    description: Invoke row on <caption>Control1</caption>
  - type: filter                        # find one record in a list: add a filter on a column...
    target:
      - page: Vendor Bank Account List  # with runtimeRef when the list is not the start page
    operation: add
    column:
      field: Code
      scope: filter
    description: Add filter for <caption>Code</caption> on <caption>Vendor Bank Account List</caption>
  - type: input                         # ...and type the value into it
    target:
      - page: Vendor Bank Account List
      - scope: filter
        field: Code
    value: OPERATING
    description: Input <value>OPERATING</value> into <caption>Code</caption>
  - type: close-page                    # leave a card: close it, then the page-closed marker
    target:
      - page: Vendor Bank Account Card
        runtimeRef: p2
    description: Close page <caption>Vendor Bank Account Card</caption>
  - type: page-closed
    source:
      page: Vendor Bank Account Card
    runtimeId: p2
    description: Page <caption>Vendor Bank Account Card</caption> was closed.
  - type: invoke                        # answer a question the code asks (Confirm): no page, no runtimeRef
    target:
      - dialog: Do you want to post     # words the dialog shows
      - button: Yes                     # caption of the button to press
    description: Answer <caption>Yes</caption>
  - type: invoke                        # an option list (StrMenu): choose, then the button
    target:
      - dialog: Ship and Invoice        # one of its options, or its instruction text
      - button: OK
    choose: Ship and Invoice            # caption of the option to pick
    description: Choose <caption>Ship and Invoice</caption>
  - type: invoke                        # give a file when Business Central asks for one: no page, no runtimeRef
    target:
      - upload: statement.xml           # a file name from "Files attached to the work item"
    description: Choose the file <value>statement.xml</value>
  - type: navigate                      # open another page by name, for a part that starts elsewhere
    target:
      - page: Vendor List
    description: Navigate to <caption>Vendors</caption>
  - type: page-shown
    source:
      page: Vendor List
    modal: false
    runtimeId: p3
    description: Page <caption>Vendors</caption> was shown.
  - type: validate                      # prove the outcome with a value that is certain
    target:
      - page: Bank Account Card
        runtimeRef: p2
      - field: Currency Code
    operation: =
    value: EUR
    description: Validate <caption>Currency Code</caption> <operation>is</operation> <value>EUR</value>
```

Rules:
- **Names come from the symbols, never from memory.** Run the `symbols` tool (see "Recording tools")
  for every page you use and copy page, field, action and repeater names exactly. Captions are
  often different from names (Statistics is `Action76` on the Customer Card) and a page can have
  two actions with the same caption.
- Start on the page where the demo begins: set `start.pageId` (the symbols tool prints the page ID)
  and give steps on that first page no `runtimeRef`. Don't navigate from the Role Center unless
  the Role Center is part of what the video teaches.
- Put the visible caption in `<caption>` in each description.
- A page the symbols tool lists as a `part` of another page never opens on its own: wizard steps,
  list parts and document lines are shown inside their host page. Give it no `page-shown`; target
  it through the host with `- part: <part name>` followed by `- page: <the part's page>`, as above.
  A wizard's Next keeps the same page.
- Never count rows to reach a record on a list page. The environment already holds the standard
  demo company's records (vendors, customers, bank accounts and their bank accounts), so a seeded
  record is rarely on the first rows. Filter the list down to the record instead: a `filter` step
  on a column that identifies it, then an `input` with the value (shapes above), then open the row
  with `invokeType: Edit`. Use a value only the seeded record has; add a second filter when one
  column is not enough.
- After the record's card opens, `validate` a key field first (its `Code` or `No.`), before any
  `input`. A wrong record then stops the recording at once instead of being edited. The same goes
  for a row picked by value: `validate` its key field right after the pick.
- A field that takes a record's key (a bank account number, a customer number, a code) is filled
  with an `input` step and the key as its value, also when the script says to pick it from a list.
  On such a field the web client opens a dropdown, and a dropdown is not a page: a `Lookup` step
  followed by `page-shown` of the list page stops the recording. Use the `Lookup` shape only when
  the field cannot be typed into, or when the script's step is about the page the lookup opens
  (a setup list the viewer is meant to see).
- A new record is stored only when the user enters something in it. A list opened from a record
  (a card's action that shows "its" documents) is filtered on that record, and `New` there fills
  the key from the filter and locks it: nothing is entered, so nothing is stored, and an action on
  the new record then fails with "does not exist". When the next step after `New` is an action,
  open the list on its own with `navigate` instead, so that the key is entered with an `input`
  step, or enter another field of the new record first.
- `page-closed` only notes that a page went away; it closes nothing. A lookup closes with its
  `LookupOk`. Any other page you leave (a card, before the next step on its list) needs a
  `close-page` step first, then its `page-closed`. Without it the card stays open and the next
  step on the list fails.
- Every step that makes a page go away is followed by that page's `page-closed` marker: a lookup's
  OK, a picker's Choose, a dialog's accept button, a `close-page`. The recorder reads the marker to
  know which page a step closes, and holds the page on screen for a few seconds first, so a page
  that only serves to pick a value is not gone before the viewer has seen it. A missing marker
  means no hold.
- `set-current-row` with `relative` is only for rows the recording itself created, such as the
  lines of a document it just made. Every other list part, a wizard's list included, is picked by
  value: `targetRecord: where: value: <text>`. The value is the row's key (`No.`, `Code`), and
  only that row shows it. When no single value tells the row apart (the list's key has several
  fields, and the rows share the first), give a list of the values that only this row shows
  together: `value: [<text>, <text>]`. The first is the cell the cursor points at. Quote a value that looks like a number or a boolean (`value: "0010"`):
  the recorder compares text. A list part can open on any row (the "Set up Bank Account" list opens
  on its last), so a count from the current row is a guess. Give a step either `relative` or
  `where`, never both. Say in `notes` which row you meant.
- Option and enum fields take the caption shown in their dropdown (e.g. `Fixed Amount`), never a
  number: BC's engine reads a number as a position in the dropdown, which is often not the enum
  ordinal. The symbols tool lists each enum field's captions.
- **Write every value the English way; the same recording is played in other languages.** The
  recorder turns values into what the video's language shows, and it reads only this form:
  - an option or enum value: its English caption from the symbols tool;
  - a number: a decimal point and no other signs (`1234.56`, never `1.234,56`);
  - a Boolean field (a toggle, a checkbox): `true` or `false` without quotes. The engine compares
    a real true or false, and `"true"` in quotes never equals it;
  - a date: month/day/year (`12/31/2026`) or year-month-day (`2026-12-31`). A date shortcut (`t`
    for today) is an English word and fails on a client in another language: write a full date;
  - a dialog: its English words, and its button as `Yes`, `No`, `OK` or `Cancel`.

  Page, field, action and repeater names are AL names and are the same in every language.
- Mind fields that are editable only for certain values (the symbols tool shows `[editable when:
  ...]`): set the controlling field first, in the same row, then the dependent one.
- When the flow leaves Business Central (an action opens a pop-up on another site, such as a
  bank's login), end the recording with the action that opens it. Nothing after it can be
  replayed. Narrate that step with what happens next, and say in `notes` where it stops. Such a
  recording needs no `validate` step after it.
- **A file Business Central asks for gets an upload step.** An action or field asks for a file from
  the computer when the code behind it reaches `UploadIntoStream(`, `Upload(` or "File Management"
  `BLOBImport(`. The web client then shows its own upload dialog; it is not a page and gets no
  `page-shown`.
  - Shape (above): `type: invoke` with the one target `- upload: <file name>`, right after the
    `invoke` step that asks (the action, or the field's assist button). Nothing may come between.
  - The file name is one from the brief's "Files attached to the work item", without a folder. The
    check rejects any other name. Narrate the step with which file is chosen and what it holds.
  - What Business Central does with the file comes next as usual: a dialog step for a question it
    asks, a `page-shown` for a page it opens.
  - When the brief lists no file for it, there is nothing to give. Don't invoke the step that asks:
    the open upload dialog stops every step after it. End the recording before it and say so in
    `notes`, with the action's name.
- Cover the whole flow up to that point: every step of the recording script that happens inside
  Business Central belongs in the recording. Don't stop early.
- Add a `page-shown` step for every page that opens.
- **A dialog the code opens without a page gets a dialog step.** `Confirm` (Yes/No), `StrMenu` (an
  option list with OK/Cancel) and `Message` (OK) are not pages: they are not in the symbols, and
  they get no `page-shown` and no `page-closed`. Find them in the source: read the code behind
  every action the recording invokes and every field it fills (the action's `OnAction`, the field's
  `OnValidate`, and the procedures they call) for `Confirm(`, `StrMenu(` and `Message(`. Each one
  that runs in the flow needs its step right after the step that triggers it, or the next step
  fails on the open dialog.
  - Shape (above): `type: invoke`, target `- dialog: <words it shows>` then `- button: <caption>`.
    For a StrMenu add `choose: <option caption>`. A Message is closed with `button: OK`.
  - `dialog` is a part of the text the dialog shows, copied from the label in the source, without
    its placeholders: for the label `'Delete %1?'` write `Delete`. The recorder checks that the
    open dialog shows these words and stops when another dialog is open. When the dialog is
    Microsoft's and the source is not there to read, its title works too (`Confirm`).
  - A dialog that opens only on some data (asked when a record already exists, when a value
    differs) gets `optional: true`: the step is skipped when no dialog opens. Don't mark a dialog
    optional that the flow always shows.
  - A page of type ConfirmationDialog or StandardDialog is a page: it is in the symbols and is
    recorded like any page (`page-shown` with `modal: true`, then `invoke` of its action).
- **A part of the script that starts on another page is opened with `navigate`.** When the
  recording script says "open <page> directly" or begins a new part on a page that nothing in the
  flow links to, add `type: navigate` with `- page: <name from the symbols>`, then that page's
  `page-shown` with a new `runtimeId`, and go on from there. `start.pageId` is only the first page;
  "it needs another start page" is never a reason to leave a part out.
  - `navigate` opens a page through Business Central's search, so it works only for a page that
    is in the search. The symbols tool marks every other page `[not in search: cannot be opened
    with navigate]`; the check rejects a `navigate` to one. To go back to a page that is still
    open under the current one (the start page, a list you opened a card from), close the pages
    above it: `close-page`, then its `page-closed`. To reach a page that is not open and not in
    the search, open it the way a user does: from the page that links to it.
  - Close every modal page first (a wizard, a lookup, a dialog): BC does not navigate while one is
    open. The pages behind stay open; that is fine.
  - Narrate the `navigate` step with where the video goes next and why.
- **A Microsoft page the flow opens is in the symbols; find its name, don't stop there.** The
  product checkout does not hold Microsoft's source, so the recording script often describes such
  a page only by what it shows. Give the `symbols` tool a word from its name or title instead of a
  page name (`symbols <pte> consent`, `symbols <pte> review terms`): it lists every page whose name
  or caption contains the words, and a second call with the name lists its actions. "Its name is
  not in the symbols" is never a reason to end the recording before you have searched.
  - The known case, proven on item 83383: switching on a service that calls out of Business
    Central (an exchange rate service's `Enabled`) opens `Cust. Consent Confirmation` (page 1820,
    title "Please review terms and conditions"). Record it as a `page-shown` with `modal: true`,
    then an `invoke` of its action `Accept` ("I accept"). The flow goes on after it: the steps
    behind the consent belong in the recording too.
- A column of a list is reached through its repeater: the symbols tool marks such a field with
  `[column of repeater <name>]`. Target it as page, `- repeater: <name>`, `- field: <name>`, on a
  list page as well as in a list part. The step reads or writes the current row, so pick the row
  first when it is not the first one. Without the repeater BC answers "Field '<name>' was not
  found" (item 83383, a check of `Code` on the services list).
- End with `validate` steps for what the viewer is meant to see change, but only values that are
  certain: data the PTE seeds, or values the recording itself enters. Never guess values an
  external service returns (bank information lookup, exchange rates); a wrong guess fails the video.
- Keep it to the flow the recording script shows; no extra navigation.
- When the brief has a `## Recorder rules (demo seam)` section, follow it. It says what not to click
  in a flow whose outside answers are canned.
- In a demo seam flow, never add a step that follows a link out of Business Central: the site it
  opens is not reachable, and the canned answers carry no working link.
- **Slow one-time work goes in `prepare`.** Some steps do work the first time only, and the picture
  freezes while they do it. The known case: the first Next of an assisted setup imports setup data.
  In the Bank Account Setup (`CTS-CB MultiBankAccAssistSetup`) it looks up the bank and imports the
  setup files for every bank account of the company; on item 88846 that took 39 seconds on camera,
  and a quarter of a second once the data was there. Give such a step to `prepare` as well: the recorder
  plays the `prepare` steps off camera on the start page, then opens the start page again for the
  video, where `steps` plays the same step fast. Whenever the recording presses Next in an assisted
  setup, put the steps up to and including its first Next in `prepare`. When the source shows
  another step that imports or downloads on first use, do the same for it.
  - `prepare` starts on `start.pageId`, like `steps`. It has its own `runtimeId`s: add a
    `page-shown` in `prepare` for each page it opens, and never refer to a `prepare` id from `steps`.
  - Only steps that are safe to play twice: opening a page, Next on a page that asks for nothing.
    No `input`, no row pick, no Finish, nothing that creates or changes a record the video shows.
  - `prepare` steps get no narration, and narration indexes count `steps` only.
- Write no step for "switch to edit mode" (the pencil on a card): the first `input` makes the card
  editable. There is no action to invoke for it, and a step that names one fails the video.

### 2. `narration.yml`

One or two short spoken sentences per step the viewer should hear about, keyed by the step's
index in `recording.yml` (0-based), taken from the script's "Say:" lines:

```yaml
steps:
  0: Choose New to create a bank account.
  2: Enter the IBAN. Continia Banking looks up the bank and fills in the details.
```

Say what a page is when it opens: narrate the step that opens a page (or the first step on it), in
one sentence, also for a page the flow only passes through. The viewer then knows why it appeared
before it closes again.

The voice starts with the picture: narrate step 0, so the video does not open in silence. Where
`filter` and filter `input` steps find a record, key the sentence about opening it to the first of
those steps, not to the `invoke` that opens it.

### 3. Check until it passes

Run the `recording-check` tool after writing `recording.yml`, fix every problem it reports, and
run it again until it prints `recording.yml OK`. It checks step structure and every name against
the symbols, and when clean it writes `recording.staging.yml` (which FastTab holds each field)
itself. Don't finish with a recording that hasn't passed the check.

Result fields:
- `status`: `success` once the check passes, otherwise `failed` with the remaining problems in
  `errorMessage`.
- `notes`: anything a reviewer of the video should know. They are posted on the work item. Name
  every part of the recording script that is not in the recording, each with its reason, one note
  per part. Leave it empty when the recording covers the whole script.
