# Accessibility

Panephone is a self-hosted lab. The documentation site and the lab UI are separate.

## Documentation site

The pages in `site/` are static HTML with headings, lists, and a language switcher. Links are normal anchors, so they work with a keyboard and a screen reader.

## Lab UI

- Login, setup, and admin forms use visible labels.
- The emulator screen can take focus. With the screen focused, the keyboard sends text and navigation keys to the emulator.
- Toolbar buttons have labels. Icon-only controls use `aria-label`.
- Dialogs use `role="alertdialog"`.

## Known limitations

- Driving the emulator is built around pointer input: tap, drag, and scroll. Keyboard input works after the screen is focused, but it does not replace every touch gesture.
- Video decoding needs WebCodecs. Use a current Chrome or Edge.
- The lab interface is in Spanish. The public docs are in English and Spanish.
- Screen readers can reach the lab chrome. They cannot inspect the Android UI inside the video stream.

## Report a barrier

Open a GitHub issue and describe the page, the browser, and what you could not do. Do not include passwords or private recordings.
