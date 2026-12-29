<img src="logo.gif" alt="Recipe Enhancements" width="520">

# Branding

The logo, banners, section headers and badges for Recipe Enhancements. They are
all drawn in code, from the HTML pages in [`src/`](src), and rendered to GIF and
PNG with Chromium, so they stay crisp and can be re-rendered when something
changes.

## Assets

| File | Size | Used for |
| --- | --- | --- |
| [`icon.gif`](icon.gif) | 512 × 512 | Project avatar on CurseForge |
| [`logo.gif`](logo.gif) | 1090 × 304 | Icon and wordmark, transparent background |
| [`banner.gif`](banner.gif) | 1600 × 512 | Hero banner at the top of the README and the CurseForge page |
| [`showcase.gif`](showcase.gif) | 1600 × 710 | Six of the recipes, on cards |
| [`footer.gif`](footer.gif) | 1600 × 208 | Closing banner |
| [`headers/`](headers) | 1600 × 160 | Section headers |
| [`badges/`](badges) | 80 px high | Download, loader, version and license badges. Show them at `height="40"` |
| [`../src/main/resources/recipe_enhancements.png`](../src/main/resources/recipe_enhancements.png) | 256 × 256 | The in-game mod icon (mod list, Mod Menu) |

The full-width images share the same width, so they line up when shown at 100%.
The badges are rendered at twice their display size so they stay sharp on
high-density screens.

Every GIF has a PNG of the same name next to it: its first frame, for places
that don't show GIFs. Don't delete those, because older versions of the
CurseForge page load them.

## Where they're used

- [`README.md`](../README.md) uses relative paths.
- [`curseforge.html`](../curseforge.html) (pasted into CurseForge's description
  editor in source mode) loads the images from
  `https://raw.githubusercontent.com/ISenseHostility/Recipe-Enhancements/HEAD/branding/…`
  (`HEAD` is the repository's default branch), so they only show up once this
  folder is on the default branch.

## Rendering

```bash
cd branding
npm install
npx playwright install chromium
npm run render              # everything
npm run render -- headers/  # only outputs whose path contains "headers/"
npm run render -- .gif      # only what moves
npm run render -- sprites   # a preview sheet of every sprite, in build/
```

[`render.js`](render.js) lists every output: to add a section header, add a line
to its `headers` list and run the render again.

| Source | What it draws |
| --- | --- |
| [`src/lib/pixel.js`](src/lib/pixel.js) | Palette, block textures, sprites and helpers for movement, dithered gradients, glows, blueprint grids and frames. The 32 × 32 mod icon is `PX.icon()` |
| [`src/lib/base.css`](src/lib/base.css) | Fonts, the wordmark styles and chips |
| [`src/icon.html`](src/icon.html) | The mod icon, `?scale=` sets the size |
| [`src/logo.html`](src/logo.html) | Icon and wordmark |
| [`src/banner.html`](src/banner.html) | The hero banner (a 200 × 64 pixel workshop at 8×) |
| [`src/showcase.html`](src/showcase.html) | The recipe cards |
| [`src/header.html`](src/header.html) | Section headers, `?title=…&icon=…` |
| [`src/badge.html`](src/badge.html) | Badges, `?kind=platform\|loader\|minecraft\|license\|requires` |
| [`src/footer.html`](src/footer.html) | The footer |
| [`src/sprites.html`](src/sprites.html) | A preview sheet of every sprite (not published) |

## Movement

A page that moves hands its drawing to `show` in [`pixel.js`](src/lib/pixel.js),
which draws one frame at a time. `clock` holds the current frame, and everything
that moves reads it, mostly through `sway`, `loop`, `during` and `flicker`. A
frame takes 80 ms.

- The first frame has to be the picture without any movement, because it's also
  the PNG.
- Use a multiple of 24 frames, so that everything is back in its place at the end
  of the loop.
- To add movement to a page, list it with `moving` in [`render.js`](render.js).

## Palette

| Name | Hex | Use |
| --- | --- | --- |
| Ink | `#0b111c` | Outlines |
| Blueprint | `#0e2038` to `#24669c` | Walls, panels, headers, badges |
| Chalk | `#eaf4ff` | Text, "Recipe" in the wordmark |
| Cyan | `#4fd0ff` | Accent colour, "Enhancements" in the wordmark, the plus in the icon |
| Plank | `#d8a86a` | Crafting tables, the workshop floor |
| Flame | `#ff8a2b` | Furnace fires, the lantern |

## Credits

- Fonts: [Jersey 10](https://fonts.google.com/specimen/Jersey+10),
  [Silkscreen](https://fonts.google.com/specimen/Silkscreen) and
  [Pixelify Sans](https://fonts.google.com/specimen/Pixelify+Sans), under the
  SIL Open Font License 1.1 (see [`src/fonts/OFL.txt`](src/fonts/OFL.txt)).
- CurseForge and GitHub glyphs: [Simple Icons](https://simpleicons.org/) (CC0).
  The names and logos belong to their owners.
- Everything else (pixel art, layouts) is part of Recipe Enhancements, under the
  [MIT License](../LICENSE). None of it uses Minecraft's own textures.
