# Video locales

One file per video language, named by its language tag (`da-DK.json`). It holds what the narration
of that language needs and the product's translation files do not give:

- `voice`, `speed`: the text-to-speech voice and its speed.
- `abbreviations`: written form -> spoken form, as `[pattern, spoken]`. `pattern` is a regular
  expression (Unicode, case-insensitive); `spoken` may use `$1`. Applied to the narration text
  before it is spoken, never to the subtitles.

A language without a file is spoken with the default voice and no abbreviations. English (`en-*`)
uses the table in `src/video/narration.ts`.

To add a language: this file, and the language in the product profile's `languages`
(`products/<key>.json`).
