# Pixel font for the Orca build

Pixel Agents ships FS Pixel Sans as a 1 MB TTF. The Orca panel inlines every font into its one HTML file,
so `office/scripts/build-plugin.mjs` uses this WOFF2 copy instead: the same font in 71 KB. The VS Code
extension and CLI builds still use the TTF.

- Font: FS Pixel Sans Unicode Regular by NZWStudios2024,
  <https://fontstruct.com/fontstructions/show/2606508/fs-pixel-sans-unicode-regular>
- License: SIL Open Font License 1.1, in [OFL.txt](OFL.txt). The build copies it into the panel next to
  the MIT notice.
- Made with fontTools 4.69.1 and brotli 1.2.1. Every glyph and table matches the TTF, except the TTF's
  empty 8-byte `DSIG` table, which WOFF2 drops.

If upstream changes the TTF, `npm run build:plugin` stops with an error. Regenerate the copy, then put the
new TTF hash in `WOFF2_COPIES` in `build-plugin.mjs`:

```sh
pip install fonttools brotli
fonttools ttLib.woff2 compress -o office/fonts/FSPixelSansUnicode-Regular.woff2 \
  webview-ui/public/fonts/FSPixelSansUnicode-Regular.ttf
sha256sum webview-ui/public/fonts/FSPixelSansUnicode-Regular.ttf
```
