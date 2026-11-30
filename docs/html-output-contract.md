# HTML Output Contract

Loaded by `/lect` only. Enforced two ways — keep all three in sync when
this contract changes:
- [components/viewer/HtmlRenderer.tsx](../components/viewer/HtmlRenderer.tsx)
  renders only the tag allowlist (anything else is dropped, its text kept),
  and a picture only from the app's own `/api/media/...` path.
- [lib/generate/validate.ts](../lib/generate/validate.ts) checks every
  generated lesson against the rules below (frame, headings, callouts, tags)
  before the app saves it, and sends violations back to the `/lect`
  session to fix — see [lect.md](../.claude/commands/lect.md). The Go
  generator's port (`tools/generator/internal/contract`) must agree with it:
  re-run `tools/generator/testdata/parity.mjs` after changing either.
  Lessons saved before this frame existed (the per-concept
  `Concept: …` / How it Works / Example / Gotcha scheme) stay valid for
  everything but a fresh generation; picture mode adds to them as they are.

## Format (strict)
Generated lesson content is **semantic HTML only** — never Markdown, never
a file path, never a filename decision (naming stays with the app's save
path, not with content generation). Allowed tags only:

```
h1 h2 h3 p ul ol li
table thead tbody tr td th
pre code blockquote strong em
figure img figcaption   (a slide picture only — see below)
div class="mermaid"
div class="viz-process-flow"
div class="viz-timeline"
div class="viz-layer-stack"
div class="viz-block-diagram"
```

- No inline styles, no `<style>`, no `<script>`.
- No custom classes except the visualization classes listed above.
- No styling decisions at all — presentation belongs entirely to React
  (colors, spacing, typography, callouts, tables, code blocks, diagrams,
  animation, dark mode). See [ui-guidelines.md](ui-guidelines.md) for how
  the app renders this.

**Mermaid diagrams** (for sequences, state machines, decision trees, and
complex connected graphs): Mermaid source inside `<div class="mermaid">...</div>`.
Write standard Mermaid syntax only. Never include `style`, `classDef`,
`linkStyle`, `%%{init`, theme directives, or colors — the app sets all
styling. Hydrated client-side by the React Mermaid component.

**Structured visualization components** (for everything else): a `<div>`
with one of the four viz classes listed above, containing only a JSON
object as its text content — no HTML inside, no line breaks. The React
component parses the JSON and owns all presentation.

| Class | Best for | JSON shape |
|---|---|---|
| `viz-process-flow` | Sequential chains, request/response flow, algorithms | `{"steps":["A","B","C"]}` or `{"steps":[{"label":"A","desc":"tooltip"}],"direction":"vertical","title":"optional"}` |
| `viz-timeline` | Boot sequences, scheduling, ordered events | `{"title":"optional","items":[{"label":"Step","desc":"detail"}]}` |
| `viz-layer-stack` | OSI model, TCP/IP, memory hierarchy, software stacks | `{"title":"optional","layers":[{"name":"Application","detail":"HTTP, FTP"},...]}` — first element renders at the top |
| `viz-block-diagram` | CPU components, hardware blocks, peer components | `{"title":"optional","blocks":["ALU","CU"],"columns":2}` or `{"blocks":[{"label":"A","desc":"detail"}]}` |

Use `viz-*` when the concept maps cleanly to one of those shapes.
Use Mermaid when the diagram needs arrows between arbitrary nodes,
subgraphs, or genuine sequence/state/decision-tree logic.
Use a `<table>` for comparisons — never a diagram.

## Slide pictures (strict)
The run is offered the pictures inside the upload — every slide's diagram,
figure, photo or screenshot — as files named by slide (`slide-07-1.png`),
listed with their size in the prompt's picture list. A lesson shows the real
picture instead of describing around it.

```
<figure><img src="slide-07-1.png" alt="What the picture shows, in one line"><figcaption>One or two sentences: what to read off it.</figcaption></figure>
```

- **Exactly that shape**: a `<figure>` holds one `<img>` and one
  `<figcaption>`, nothing else, at the top level of the lesson (never inside
  a list, table or callout). `src` is the offered file name, copied exactly;
  `alt` is required. No `width`, `height`, `class` or any other attribute —
  the app adds the size when it saves the picture and gives it its stored
  address.
- **Only where it teaches.** Place a picture when the slide's figure carries
  something the text can't say as well: a structure, a layout, a flow with
  many parts, a screenshot of real output, a photo of the hardware. Skip
  logos, decoration, photos of people and pictures that only repeat a
  slide's own bullets. Open a picture with Read before placing it — the name
  says where it is, not what it shows.
- **Where it belongs**: inside the topic it illustrates, right after the
  sentence it supports. The sentence before it says what to look at; the
  caption says what to take away. A picture and a diagram can both appear:
  the diagram is the lesson's own simplified view, the picture is the
  source's.
- **Never write that a slide "is only a picture"**, "shows a figure" or "has
  no text". If the picture teaches, show it and explain it from what it
  shows; if it doesn't, leave it out without a word.
- Every fact in the explanation still comes from the source; read labels and
  values off the picture itself only when they are legible.

## Lesson frame (strict — headings never deeper than `h3`, no emoji)
Every lesson has the same frame at the start and the end, so a student
always knows where to look; the middle is shaped by the material
([teaching-guidelines.md](teaching-guidelines.md), "Follow the content").

```
h1  Lesson title                      (from the source)
h2  Overview                          always first
h2  <Topic name>                      one per topic, as many as the source needs
h3  <Part name>                       optional, inside a topic
...
h2  Summary                           the last three, in this order
h2  Key Terms
h2  Check Yourself
```

- **Overview**: two to four sentences on what the lecture is about and why
  it matters, then a `<ul>` of what the student will be able to do or explain
  by the end (two to five items). A diagram of how the topics connect may
  follow when the lecture has a clear structure.
- **Topic headings** (`h2`) and **part headings** (`h3`) are named by what
  they are about — "Three-Way Handshake", "Why Prices Rose", "Worked Example:
  Subnetting 192.168.1.0/24". Never a bare label: not `Concept`, `Concept:
  …`, `How it Works`, `Example`, `Gotcha`, `Diagram`, `Exam Tips`, `Remember`,
  `Introduction`, `Conclusion`, `Details` or `Notes` as an `h2`.
- **No repeated skeleton.** The same `h3` text may not appear in three or
  more sections — a lesson whose every topic has an "Example" and a "How it
  Works" part is the old template, not this one. Name each part for its
  content ("Example: A Lost ACK" rather than "Example").
- **Summary**: a `<ul>`, one `<li>` per topic section, in order.
- **Key Terms**: a `<table>` with the header row `Term | Meaning`, one row
  per term the lesson defines.
- **Check Yourself**: four to six questions. Each is a `<p>` holding the
  question (starting `<strong>Q1.</strong>`, `<strong>Q2.</strong>`, …)
  followed by one `Answer:` callout. No other content in this section.

Nothing between the `<h1>` and `Overview`.

## Callouts (strict)
Five callout types only, rendered as coloured boxes by React. Emit each as
a `<blockquote>` whose text begins with the label:

- `Key Idea:` — the one sentence a topic section hinges on
- `Common Mistake:` — a specific, real confusion and the correct version
- `Exam Tip:` — a likely question and its answer
- `Remember:` — a mnemonic or memory hook
- `Answer:` — only in Check Yourself, one after each question

Use each where it earns its place, never by habit
([teaching-guidelines.md](teaching-guidelines.md), "Revision aids"):
**at most one of each kind per topic section** (Answer aside), no heading
above a callout (its label is its title), and no emoji prefix. A section
with no callout is normal.

## Formatting rules (strict)
- **Emphasis:** `<strong>` only for key terms or the single most important
  phrase — never whole sentences. `<code>` for commands, protocols,
  keywords, filenames, variables, ports, config values.
- **Lists:** `<ul>` for related-but-unordered ideas, `<ol>` for ordered
  processes — each `<li>` = one action only.
- **Tables:** use a `<table>` whenever comparing 2+ concepts/protocols/
  terms — never compare inside prose. Keep cells short.
- **Diagrams:** only where the shape of the idea is the point (a flow,
  layers, a timeline, connected parts, a cycle) — never one per section by
  habit, never for what a list already says. Place it inside its topic,
  followed by one or two lines saying how to read it. Pick the simplest type
  that works: prefer `viz-layer-stack` over a `flowchart TD` chain,
  `viz-process-flow` over a simple `flowchart LR`, `viz-timeline` over a
  numbered list when order and progression matter.
- **Code:** `<pre><code>` for code/commands, kept small and focused.
