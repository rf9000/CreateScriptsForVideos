# Demo seam

Files the pipeline copies into a throwaway checkout of a product (never into the product repository itself) so a demo extension can answer HTTP calls. Each product has a subfolder named in its profile (`demoSeam.files` in `products/<key>.json`).

The files are compiled with the product, so they must pass the product ruleset. AA0072 is an error there.

Design: `docs/superpowers/specs/2026-12-03-demo-seam-design.md`.
