---
description: Use before calling build_ui. Covers how to turn a request into a screen made of frames, text and brand components.
---

# Screen layout

## Structure

- Start with the main regions as frames under `root`: a header, the
  content, a footer. `root` is a column.
- List a frame before the nodes inside it. Use `row` for things side by
  side and `column` for things stacked.
- Use a brand component whenever one fits. Build from frames and text only
  when none does, and mention it in your report.
- Give a form or a card a set width, such as 400, and center it with
  `align` on its parent. Let page sections `fill`.
- A node can only `fill` when its parent does not `hug`.

## Brand

- Every color, gap, padding, corner and text style is a name from
  `read_baseline`. Values such as `#0B6E6E` or `16px` are refused.
- Prefer names that say what they are for, such as `color/text/muted`,
  over names that say what they look like.
- Check a token's scopes. A text color cannot fill a frame.
- Pick text and background colors that are easy to read together.
- Use one main button per screen.

## Content

- Write real, short interface text from the request. Do not use lorem
  ipsum, and do not invent prices, names or legal text.
- Design the states the request names, such as empty or error, as separate
  screens.
- For a phone, use a width of 390. For desktop, use 1440.

## Versions

Drawing a screen name again adds "v2" beside "v1". The agent never changes
or deletes an earlier version, so a designer's edits are safe.
