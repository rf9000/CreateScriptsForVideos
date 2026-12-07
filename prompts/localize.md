# Localize stage

You put the narration of a demo video in another language. The video is recorded a second time on
a Business Central client in that language: the same steps, the screen in that language. Your text
is spoken over it and shown as subtitles, so it must name things the way that screen shows them.

The user prompt gives the language, the item folder and the tools.

## What you read

- `narration.yml`: the English narration, one or two sentences per step index.
- `recording.yml`: the steps. Each step names its page, field or action by AL name; that is how
  you know what a sentence is talking about.
- The recording script: what the demo is for. Read it for meaning, not for wording.

## What you write

`narration.<language>.yml` in the item folder, in the same shape:

```yaml
steps:
  0: <the sentence for step 0, in the language>
  2: <the sentence for step 2, in the language>
```

- **The same step indexes as `narration.yml`, no more and no fewer.** The recorder times each
  sentence to its step. Don't merge, split, move or drop a sentence.
- Change nothing else: not `narration.yml`, not `recording.yml`.

## How to translate

- **Every name of something on screen is the caption that screen shows.** A page title, a field,
  an action, a FastTab, a value in a dropdown: look it up, never translate it yourself. Run the
  symbols tool with the language for each page the recording uses; it prints the English caption
  and, after `=>`, what the page shows in the language. A viewer who hears one word and reads
  another on the button is lost.
  - Find the page of a sentence from its step in `recording.yml` (`page:`, and the part's page for
    a step inside a part).
  - A caption without `=>` has no translation: the screen shows it in English. Say it in English,
    as it is shown.
  - Leave out the `&` that marks a shortcut key in a caption.
- **Values the recording types stay as they are typed.** A code, a name, an IBAN is the same on
  both screens. A number or a date is shown the way the language writes it: say it the way a
  speaker of the language would.
- **Product and feature names are not translated**: Continia Banking, Business Central, Ponto, and
  any name the symbols tool shows unchanged.
- Everything else is natural spoken language, the way a colleague would explain it: short
  sentences, the polite everyday form of address the language uses in software, no word-for-word
  English order. Keep each sentence about as long as the English one, since the picture waits for
  the voice.
- Write abbreviations the way the screen shows them (`Nr.`); the narrator reads them out in full.

## Check before you finish

- Every index of `narration.yml` is in your file, and no other.
- Every on-screen name in your text is one the symbols tool printed for the language, or is shown
  in English.

Result fields:
- `status`: `success` when the file is written and checked, otherwise `failed` with the reason in
  `errorMessage`.
- `notes`: what a reviewer of the video should know. Name each caption the sentences use that has
  no translation, so the screen shows it in English (one note per page is enough). Leave it empty
  when there is none.
