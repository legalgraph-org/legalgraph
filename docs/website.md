# The website

[site/](../site) is an [Astro](https://astro.build) site that makes the graph browsable: a page for
every country, act, provision, quote, translation, source document and vocabulary term, a
comparison matrix (which information item each country's law requires), a checklist, and an
interactive graph (Cytoscape.js). Quotes are shown next to their English translation, line by line.

Each law text has a reading page (`/id/<act>-source`): the annotated sections of the official text,
paragraph by paragraph, with the provisions in the graph highlighted and paired with their English,
the information items each line names as labels on that line, and the annotated XML of the section.

## Run and build

Requires [bun](https://bun.sh) 1.5 (the version in `site/package.json`) and Node.js 24: the Worker tests
run Wrangler's local Worker under Node, which Bun cannot host yet.

```sh
make serve       # http://localhost:4321, reloads on changes to site/ (rerun after data changes)
make site        # data + Astro build, split as it is deployed
make site-lint   # bun fmt --check and bun lint (type-aware, no warnings; after make site); cd site && bun run format fixes layout
make site-check  # translations, format and lint, type check, tests (of the built site too, after make site)
```

Bun does all the TypeScript tooling: `bun fmt` (configured in `bunfig.toml`, 120 columns like ruff),
`bun lint` (rules in `.oxlintrc.json`), `bun check` for the `.ts` files with `astro check` for the
components, and `bun test`.

Python writes the data (`site/src/data/*.json`, one Turtle file per resource in `site/public/id/`
and `site/public/vocab/`, downloads, and copies of the law texts); Astro loads it as content
collections with Zod schemas, so a mismatch fails the build. Generated files are not committed.

## The site's languages

The site's own prose (home, about, articles, legal pages, navigation) is in English and German, under
`/en/…` and `/de/…`. The old unprefixed addresses redirect to `/en`. What comes from the graph
(names, citations, quotes, rules) stays in its original language, at one unprefixed address
(`/id/…`, `/vocab/…`, `/checklist`).

Translation uses gettext: pages call `t("English text")`, and `make i18n-extract` collects the
messages into `site/locales/messages.pot` and merges them into `site/locales/de.po` (needs GNU
gettext: `brew install gettext`). `make i18n-check` fails on any missing or fuzzy translation, and
`make site` runs it first. Articles and legal pages are Markdown per language (`name.md`,
`name.de.md`).

## How it is served

Every resource has several files (its page, its Turtle, its data for the graph view), far more than
a Cloudflare Worker may have as static assets. So `make site` splits the build:

- `site/dist`: the site's own pages, styles and scripts, a few hundred files: static assets;
- `site/dist-r2`: everything that grows with the graph (`id/`, `vocab/`, `sources/`, `downloads/`,
  `graph-node/`, `graph-text/`). These files are stored in Cloudflare R2, each under the SHA-256 of
  its content, and are never overwritten.

A manifest maps each address to its content. It is part of each Worker version, in 256 small assets
(`/_m/00.json` … `/_m/ff.json`), so a deploy or a rollback switches all pages at once. The build
fails if `site/dist` gets more than 2,000 files.

[site/worker/index.ts](../site/worker/index.ts) serves the files in R2, with content negotiation:
`/id/DE-DDG` returns the HTML page to browsers and Turtle to clients sending `Accept: text/turtle`.
The identifiers live on legalgraph.org (`https://legalgraph.org/id/DE-DDG`), so the site is served
from that domain's root for each identifier to resolve to its page.

GitHub Actions deploys every push to `main` that passes the checks.

## Search engines

The build writes `/sitemap.xml` (an index of `/sitemap-0.xml`, `-1` …; every page, with its English
and German versions linked as alternates) and a `/robots.txt` naming it. For Google Search Console,
add legalgraph.org as a *domain* property, verify it with the TXT record Google gives you, and
submit `https://legalgraph.org/sitemap.xml`. Nothing is added to the pages, and visitors are not
tracked.
