# swiftmap agent skills

Official skills that teach AI coding agents (Claude Code, Codex, Cursor, GitHub Copilot,
Gemini CLI, and anything else that reads `SKILL.md` folders) to use swiftmap well.

**They are free.** They are written by the swiftmap project, ship inside the `swiftmap`
wheel and the `swiftmap-core` npm package, and are covered by the same MIT license as the
rest of swiftmap. You never need to buy a swiftmap skill from a marketplace: anything sold
as one is, at best, a copy of what is here, and may be out of date with the version you
have installed. The copy in your installed package always matches your installed version.

| Skill | Teaches |
| --- | --- |
| [`swiftmap`](swiftmap/SKILL.md) | The core authoring API: layers, styling, sidebar, legend, popups, select/hide/highlight, clicks, drawing, time, basemaps, export. Start here. Includes copy-paste [recipes](swiftmap/references/recipes.md). |
| [`swiftmap-data`](swiftmap-data/SKILL.md) | Every input shape: pandas, polars, GeoPandas, GeoJSON, WKT, H3/geohash, coordinate lists, long tables, MVT, WFS, rasters, hexbin. |
| [`swiftmap-hosts`](swiftmap-hosts/SKILL.md) | Jupyter, Shiny, Streamlit, React (`swiftmap-core`), static HTML, custom hosts. |
| [`swiftmap-performance`](swiftmap-performance/SKILL.md) | Millions of points, packed layers, batching, live feeds, what does not scale. |
| [`swiftmap-troubleshooting`](swiftmap-troubleshooting/SKILL.md) | What to check, in order, when a map looks wrong: CRS, axis order, missing layers, basemaps, saved views, popups, and how to screenshot a map. |

## Install

```bash
python -m swiftmap.skills install                 # into ~/.claude/skills
python -m swiftmap.skills install --project       # into ./.claude/skills
python -m swiftmap.skills install --agent codex   # or cursor, copilot, gemini, agents
python -m swiftmap.skills install --dir PATH      # anywhere
python -m swiftmap.skills list
python -m swiftmap.skills uninstall
npx swiftmap-core skills install                  # same flags, from npm
```

Or copy the folders by hand: each subdirectory with a `SKILL.md` is one skill.

## Contributing

Skills are documentation, held to the same bar as the README: every code block must run
against the current API. If you change a public method, update the skill that shows it.
Frontmatter `name` must equal the folder name; keep `description` under 1024 characters.
`swiftmap/references/api.md` is generated from the live signatures; regenerate it rather
than hand-editing when signatures change.
