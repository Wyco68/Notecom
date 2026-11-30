// The output contracts, enforced by the app on what the CLI hands back.
//
// Generation used to end with the CLI running scripts/validate-*.mjs on the
// file it had just written, and trusting it to fix what failed. The CLI writes
// nothing now, so the check moved to the one place that decides whether a
// document is saved at all: nothing reaches Supabase without passing here.
// Rules: docs/html-output-contract.md (lessons), docs/quiz-guidelines.md
// (quizzes).

import { MEDIA_SRC } from "@/lib/vault/media-src";

const LESSON_TAGS = new Set([
  "h1", "h2", "h3",
  "p", "ul", "ol", "li",
  "table", "thead", "tbody", "tr", "td", "th",
  "pre", "code", "blockquote",
  "strong", "em", "div",
  "figure", "img", "figcaption",
]);
const QUIZ_TAGS = new Set([...LESSON_TAGS].filter((t) => !["h3", "figure", "img", "figcaption"].includes(t)));

const FORBIDDEN_H2 = new Set(["Concept", "Exam Tips", "Remember", "Diagram", "Self Check"]);
const CALLOUT_LABELS = ["Key Idea", "Common Mistake", "Exam Tip", "Remember", "Answer"];

const calloutText = (html: string) =>
  [...html.matchAll(/<blockquote>([\s\S]*?)<\/blockquote>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, "").trim()
  );

// Opening tags only, each reported once: a closing tag would double-report.
function disallowedTags(html: string, allowed: Set<string>, contract: string): string[] {
  const bad = new Set<string>();
  for (const m of html.matchAll(/<([a-zA-Z0-9]+)(?:\s[^>]*)?>/g)) {
    const tag = m[1].toLowerCase();
    if (!allowed.has(tag)) bad.add(tag);
  }
  return [...bad].map((t) => `disallowed tag <${t}> — not in the ${contract} allowlist`);
}

function oneH1(html: string, what: string): string[] {
  const n = (html.match(/<h1>/g) ?? []).length;
  return n === 1 ? [] : [`expected exactly one <h1> (${what} title), found ${n}`];
}

/**
 * `pictures`: the names of the slide pictures the run was offered. A picture
 * is either one of those (a run's reply) or an app path to one already saved
 * (a stored lesson) — never a URL from anywhere else.
 */
export function checkLesson(html: string, pictures: ReadonlySet<string> = new Set()): string[] {
  const errors = [
    ...disallowedTags(html, LESSON_TAGS, "html-output-contract"),
    ...oneH1(html, "lesson"),
    ...figureIssues(html, pictures),
  ];
  if (/<h[4-6]>/.test(html)) {
    errors.push("found a heading deeper than h3 — contract caps headings at h3");
  }
  for (const m of html.matchAll(/<h2>([^<]*)<\/h2>/g)) {
    const text = m[1].trim();
    if (FORBIDDEN_H2.has(text)) {
      errors.push(
        text === "Concept"
          ? `bare "Concept" heading with no name — must be "Concept: <Specific Name>"`
          : `standalone "${text}" heading — contract says never emit this heading`
      );
    }
  }
  for (const text of calloutText(html)) {
    if (!CALLOUT_LABELS.some((l) => text.startsWith(`${l}:`))) {
      errors.push(
        `callout doesn't start with one of ${CALLOUT_LABELS.join(", ")}: "${text.slice(0, 60)}..."`
      );
    }
  }
  return errors;
}

// --- the lesson frame (fresh generations only) -------------------------------
// Overview first; Summary, Key Terms, Check Yourself last; topic sections in
// between, named by their content. Lessons saved under the old per-concept
// scheme don't have this frame, so it is checked only on a new lesson — never
// on a saved one that picture mode adds to.

const FRAME_START = "Overview";
const FRAME_END = ["Summary", "Key Terms", "Check Yourself"];
const BARE_H2 = new Set([
  "how it works", "example", "examples", "gotcha", "diagram", "exam tip", "exam tips", "remember",
  "introduction", "conclusion", "details", "notes", "key idea", "self check",
]);

const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

interface Section {
  heading: string;
  body: string;
}

/** The lesson cut at every <h2>: what precedes the first one, then each section. */
function sections(html: string): { lead: string; list: Section[] } {
  const parts = html.split("<h2>");
  const list = parts.slice(1).map((part) => {
    const close = part.indexOf("</h2>");
    return close === -1
      ? { heading: plain(part), body: "" }
      : { heading: plain(part.slice(0, close)), body: part.slice(close + 5) };
  });
  return { lead: parts[0], list };
}

function frameIssues(html: string): string[] {
  const errors: string[] = [];
  const { lead, list } = sections(html);
  const heads = list.map((s) => s.heading);

  if (plain(lead.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, ""))) {
    errors.push(`content between the <h1> and Overview — the lesson starts straight with <h2>${FRAME_START}</h2>`);
  }
  if (heads[0] !== FRAME_START) {
    errors.push(`the first <h2> must be "${FRAME_START}", found "${(heads[0] ?? "none").slice(0, 60)}"`);
  }
  const tail = heads.slice(-FRAME_END.length);
  if (tail.join("|") !== FRAME_END.join("|")) {
    errors.push(`the lesson must end with the <h2> sections ${FRAME_END.join(", ")}, in that order — found ${tail.map((h) => `"${h.slice(0, 40)}"`).join(", ") || "none"}`);
  }
  for (const name of [FRAME_START, ...FRAME_END]) {
    const n = heads.filter((h) => h === name).length;
    if (n > 1) errors.push(`"${name}" appears ${n} times — it is one section of the frame`);
  }
  const frame = new Set([FRAME_START, ...FRAME_END]);
  const topics = list.filter((s) => !frame.has(s.heading));
  if (!topics.length) errors.push("no topic section between Overview and Summary");
  for (const { heading } of topics) {
    if (/^concept\b/i.test(heading)) {
      errors.push(`"${heading.slice(0, 60)}": name the topic by what it is about, with no "Concept" label`);
    } else if (BARE_H2.has(heading.toLowerCase())) {
      errors.push(`"${heading}" is a bare label, not a topic — name the section by what it is about`);
    }
  }

  // The old skeleton, under new headings: one part name in every section.
  const parts = new Map<string, number>();
  for (const m of html.matchAll(/<h3>([\s\S]*?)<\/h3>/g)) {
    const key = plain(m[1]).toLowerCase();
    parts.set(key, (parts.get(key) ?? 0) + 1);
  }
  for (const [part, n] of parts) {
    if (n >= 3) {
      errors.push(`the part heading "${part.slice(0, 60)}" repeats ${n} times — name each part by its own content instead of repeating one skeleton`);
    }
  }

  for (const { heading, body } of list) {
    const labels = calloutText(body).map((t) => CALLOUT_LABELS.find((l) => t.startsWith(`${l}:`)) ?? "");
    if (heading === "Check Yourself") {
      const answers = labels.filter((l) => l === "Answer").length;
      if (labels.length !== answers) errors.push(`Check Yourself holds only questions and their Answer: callouts`);
      if (answers < 4) errors.push(`Check Yourself has ${answers} answered question(s) — four to six, each a <p> then an Answer: callout`);
      continue;
    }
    if (labels.includes("Answer")) {
      errors.push(`"${heading.slice(0, 60)}": an Answer: callout belongs only in Check Yourself`);
    }
    for (const label of CALLOUT_LABELS) {
      const n = labels.filter((l) => l === label).length;
      if (label !== "Answer" && n > 1) {
        errors.push(`"${heading.slice(0, 60)}": ${n} ${label}: callouts — at most one of each kind per section`);
      }
    }
    if (heading === "Summary") {
      const lines = (body.match(/<li>/g) ?? []).length;
      if (lines < topics.length) {
        errors.push(`Summary has ${lines} line(s) for ${topics.length} topic sections — one <li> per topic`);
      }
    }
    if (heading === "Key Terms" && !body.includes("<table>")) {
      errors.push("Key Terms needs a <table> with a Term | Meaning header and one row per term");
    }
  }
  return errors;
}

/**
 * A lesson a run just wrote: the whole contract, frame included. `checkLesson`
 * alone is what a saved lesson must still pass.
 */
export function checkNewLesson(html: string, pictures: ReadonlySet<string> = new Set()): string[] {
  return [...checkLesson(html, pictures), ...frameIssues(html)];
}

const FIGURE = /<figure>\s*<img\s[^>]*>\s*<figcaption>[^<]*(?:<(?:strong|em|code)>[^<]*<\/(?:strong|em|code)>[^<]*)*<\/figcaption>\s*<\/figure>/g;

function figureIssues(html: string, pictures: ReadonlySet<string>): string[] {
  const errors: string[] = [];
  const imgs = [...html.matchAll(/<img\s([^>]*)>/g)];
  const figures = (html.match(FIGURE) ?? []).length;
  if (imgs.length !== figures || (html.match(/<figure>/g) ?? []).length !== figures) {
    errors.push("every picture must be exactly <figure><img src=\"...\" alt=\"...\"><figcaption>...</figcaption></figure>, and a <figure> holds nothing else");
  }
  for (const [, attrs] of imgs) {
    const src = /\bsrc="([^"]*)"/.exec(attrs)?.[1] ?? "";
    const alt = /\balt="([^"]*)"/.exec(attrs)?.[1] ?? "";
    if (!pictures.has(src) && !MEDIA_SRC.test(src)) {
      errors.push(`<img src="${src.slice(0, 60)}"> is not one of the slide pictures offered (${pictures.size ? [...pictures].slice(0, 3).join(", ") + ", ..." : "none were offered"})`);
    }
    if (!alt.trim()) errors.push(`<img src="${src.slice(0, 60)}"> has no alt text — say what the picture shows`);
  }
  return errors;
}

export function checkQuiz(html: string): string[] {
  const errors = [
    ...disallowedTags(html, QUIZ_TAGS, "quiz-guidelines"),
    ...oneH1(html, "quiz"),
  ];
  if (/<h[3-6]>/.test(html)) {
    errors.push("found h3+ — quiz scheme is flat, one <h2> per question only");
  }

  const questions = [...html.matchAll(/<h2>\s*Q(\d+)\.[^<]*<\/h2>/g)];
  if (questions.length !== (html.match(/<h2>/g) ?? []).length) {
    errors.push(`found an <h2> that isn't "Q<n>. ..." — every h2 must be a question heading`);
  }
  questions.forEach((m, i) => {
    if (Number(m[1]) !== i + 1) {
      errors.push(`question numbering out of order: expected Q${i + 1}, found Q${m[1]}`);
    }
  });

  // Each question: its h2, then a Reasoning: and an Answer: callout, in order.
  for (const block of html.split(/(?=<h2>)/).filter((b) => b.startsWith("<h2>"))) {
    const label = block.match(/<h2>\s*(Q\d+\..*?)<\/h2>/)?.[1].trim() ?? "unknown question";
    const callouts = calloutText(block);
    if (callouts.length !== 2) {
      errors.push(`"${label}": expected exactly 2 callouts (Reasoning, Answer), found ${callouts.length}`);
      continue;
    }
    if (!callouts[0].startsWith("Reasoning:")) {
      errors.push(`"${label}": first callout must start with "Reasoning:"`);
    }
    if (!callouts[1].startsWith("Answer:")) {
      errors.push(`"${label}": second callout must start with "Answer:"`);
    }
  }
  return errors;
}

/**
 * The document out of the CLI's final reply. Asked for bare HTML, but a model
 * that wraps it in a code fence or a stray sentence shouldn't fail the run for
 * that alone — everything from the <h1> through the last closing tag is the
 * document, and the contract check decides the rest.
 */
export function extractHtml(reply: string): string | null {
  const start = reply.search(/<h1[\s>]/);
  if (start === -1) return null;
  const tail = reply.slice(start);
  const end = tail.lastIndexOf("</");
  if (end === -1) return null;
  const close = tail.indexOf(">", end);
  return close === -1 ? null : tail.slice(0, close + 1).trim();
}

/** Plain text of the one <h1> — the title always comes from the content. */
export function titleOf(html: string): string {
  const inner = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] ?? "";
  return inner
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

// --- cheatsheets -------------------------------------------------------------
// Rules: docs/cheatsheet-guidelines.md. A sheet is a flat fragment the app
// wraps in its own page, so beyond the wording rules the check is about what
// may not reach that page: no script, no style, no link, no handler.

const SHEET_TAGS = new Set([
  "h2", "h3", "p", "ul", "ol", "li",
  "table", "thead", "tbody", "tr", "th", "td",
  "pre", "code", "b", "strong", "i", "em", "sup", "sub", "span", "br",
  // a tinted box (only with one of the box classes) and the dashed rule
  // inside a comparison box
  "div", "hr",
  "svg", "g", "rect", "line", "path", "polyline", "polygon", "circle", "ellipse", "text", "tspan",
  // a slide picture a lesson already shows, by the same app path
  "img",
]);
const SHEET_ATTRS = new Set([
  "class", "colspan", "rowspan", "start", "src", "alt",
  "viewbox", "x", "y", "x1", "y1", "x2", "y2", "dx", "dy", "width", "height",
  "cx", "cy", "r", "rx", "ry", "d", "points", "transform", "text-anchor", "xmlns",
]);
const SHEET_CLASSES = new Set([
  "ex", "warn", "key", "f", "c", "d", "box-b", "box-g", "box-y", "box-r", "box-w",
  "box", "cmp", "bt", "box-warn", "box-key", "box-ex", "box-pink", "box-yellow", "box-q",
]);
// Study talk and assistant voice. Case-insensitive, whole words where it matters.
// A rule marked `source` gives way when the chapters themselves use the word:
// "SNMP trap", "IP address assignment" and "robust" are terms there, and the
// sheet keeps every term as the source spells it. Dashes, study talk and
// labels never give way.
const SHEET_BANNED: Array<[RegExp, string, "source"?]> = [
  [/[–—]/, "em or en dash"],
  [/\bexams?\b/i, '"exam"'],
  [/\bquiz(zes)?\b/i, '"quiz"'],
  [/\bassignments?\b/i, '"assignment"', "source"],
  [/\btraps?\b/i, '"trap"', "source"],
  [/\btip:/i, '"tip:"'],
  [/\bQ&(amp;)?A\b/i, '"Q&A"'],
  [/\bnote that\b/i, '"note that"'],
  [/\b(key idea|summary|takeaway|ask|mistake|pro tip):/i, "a label such as Key idea:, Summary:, Ask:, Mistake:"],
  [/\b(this section|in summary|worth noting|let's)\b/i, "assistant phrasing"],
  [/\b(crucial|key role|vital role|delve|leverage|robust|seamless(ly)?)\b/i, "assistant phrasing", "source"],
  [/\bredrawn\b/i, '"redrawn"'],
];

/** The fragment out of the CLI's reply: from the first <h2> to the last closing tag. */
export function extractSheet(reply: string): string | null {
  const start = reply.search(/<h2[\s>]/);
  if (start === -1) return null;
  const tail = reply.slice(start);
  const end = tail.lastIndexOf("</");
  if (end === -1) return null;
  const close = tail.indexOf(">", end);
  return close === -1 ? null : tail.slice(0, close + 1).trim();
}

export interface ScannedTag {
  name: string;
  attrs: Array<{ name: string; value: string }>;
}

/**
 * Every tag in `html` with its attributes, split the way a browser's tokenizer
 * splits them — a "/" separates attributes as whitespace does, so
 * `<iframe/src=...>` is an iframe with a src, not text. A regex keyed on
 * whitespace misses exactly those. Comments, doctypes and processing
 * instructions are refused outright (null): a sheet needs none, and they are
 * where tokenizer edge cases live.
 */
export function scanTags(html: string): ScannedTag[] | null {
  if (html.includes("\0")) return null;
  const tags: ScannedTag[] = [];
  let i = 0;
  while ((i = html.indexOf("<", i)) !== -1) {
    const next = html[i + 1] ?? "";
    if (next === "!" || next === "?") return null;
    const closing = next === "/";
    const nameStart = closing ? i + 2 : i + 1;
    if (!/[a-zA-Z]/.test(html[nameStart] ?? "")) {
      // A bare "<" in text: the tokenizer reads it as text too.
      i++;
      continue;
    }
    let j = nameStart;
    while (j < html.length && !/[\s/>]/.test(html[j])) j++;
    const tag: ScannedTag = { name: html.slice(nameStart, j).toLowerCase(), attrs: [] };
    // Attributes, up to the closing ">".
    for (;;) {
      while (j < html.length && /[\s/]/.test(html[j])) j++;
      if (j >= html.length) return null;
      if (html[j] === ">") break;
      let k = j;
      while (k < html.length && !/[\s/>=]/.test(html[k])) k++;
      // The tokenizer takes a leading "=" into the name; so do we.
      if (k === j) k++;
      const name = html.slice(j, k).toLowerCase();
      let value = "";
      j = k;
      while (j < html.length && /\s/.test(html[j])) j++;
      if (html[j] === "=") {
        j++;
        while (j < html.length && /\s/.test(html[j])) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const close = html.indexOf(q, j + 1);
          if (close === -1) return null;
          value = html.slice(j + 1, close);
          j = close + 1;
        } else {
          k = j;
          while (k < html.length && !/[\s>]/.test(html[k])) k++;
          value = html.slice(j, k);
          j = k;
        }
      }
      if (!closing) tag.attrs.push({ name, value });
    }
    if (!closing) tags.push(tag);
    i = j + 1;
  }
  return tags;
}

/** Tags, attributes and classes outside an allowlist, as violations. */
function markupIssues(
  html: string,
  allow: { tags: Set<string>; attrs: Set<string>; classes: Set<string>; style?: RegExp },
  contract: string
): string[] {
  const tags = scanTags(html);
  if (!tags) return ["markup the tokenizer refuses: a comment, doctype or unterminated tag"];
  const badTags = new Set<string>();
  const badAttrs = new Set<string>();
  const badClasses = new Set<string>();
  for (const t of tags) {
    if (!allow.tags.has(t.name)) badTags.add(t.name);
    for (const a of t.attrs) {
      if (a.name === "style" && allow.style?.test(a.value.trim())) continue;
      if (!allow.attrs.has(a.name)) badAttrs.add(a.name);
      if (a.name === "class") {
        for (const c of a.value.split(/\s+/).filter(Boolean)) {
          if (!allow.classes.has(c)) badClasses.add(c);
        }
      }
    }
  }
  const errors = [...badTags].map((t) => `disallowed tag <${t}> — not in the ${contract} allowlist`);
  // A picture loads only from the app's own picture path, and src/alt mean
  // nothing anywhere else.
  for (const t of tags) {
    const src = t.attrs.find((a) => a.name === "src");
    if (t.name === "img" && (!src || !MEDIA_SRC.test(src.value))) {
      errors.push(`<img src="${(src?.value ?? "").slice(0, 60)}"> — a picture's src is the /api/media/... path its lesson uses, copied exactly`);
    } else if (t.name !== "img" && t.attrs.some((a) => a.name === "src" || a.name === "alt")) {
      badAttrs.add(t.attrs.some((a) => a.name === "src") ? "src" : "alt");
    }
  }
  if (badAttrs.size) errors.push(`disallowed attribute(s): ${[...badAttrs].join(", ")}`);
  if (badClasses.size) errors.push(`unknown class(es): ${[...badClasses].join(", ")}`);
  return errors;
}

/**
 * The laid-out pages the browser sends to be printed (see
 * app/api/sheet/[id]/pdf): the sheet's own markup plus the page boxes the
 * paginator wrapped it in, and nothing else — the PDF renderer runs with file
 * access, so this is its input filter, not a style check.
 */
export function checkSheetPages(html: string): string[] {
  return markupIssues(
    html,
    {
      tags: SHEET_TAGS,
      attrs: SHEET_ATTRS,
      classes: new Set([...SHEET_CLASSES, "page", "cols", "pno"]),
      // The paginator's one inline style: a heading pushed to the next column.
      style: /^break-before:\s*column;?$/,
    },
    "printed sheet"
  );
}

/** `sourceText`: the chapters' plain text, for the rules a source term may override. */
const BOX_CLASSES = new Set(["box", "cmp", "box-warn", "box-key", "box-ex", "box-pink", "box-yellow", "box-q"]);

/**
 * The part of the sheet contract that guards the page rather than the
 * wording: allowlisted tags, attributes and classes, and a <div> only as one
 * of the boxes. A reply that fails this is never saved; one that passes is
 * saved even with other problems open, so a run that runs out of tokens
 * later still leaves a sheet behind (see lib/generate/sheet.ts).
 */
export function sheetMarkupIssues(html: string): string[] {
  const errors = markupIssues(
    html,
    { tags: SHEET_TAGS, attrs: SHEET_ATTRS, classes: SHEET_CLASSES },
    "cheatsheet-guidelines"
  );
  const tags = scanTags(html) ?? [];
  if (tags.some((t) => t.name === "div" && !t.attrs.some((a) => a.name === "class" && a.value.split(/\s+/).some((c) => BOX_CLASSES.has(c))))) {
    errors.push(`a <div> without a box class — a div is only ever one of: ${[...BOX_CLASSES].join(", ")}`);
  }
  return errors;
}

export function checkSheet(
  html: string,
  chapters: { from: number; to: number },
  sourceText = ""
): string[] {
  const errors = sheetMarkupIssues(html);

  const heads = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, "").trim()
  );
  if (!heads.length) errors.push("no <h2> — every chapter opens with a numbered <h2>");
  for (const h of heads) {
    const n = Number(/^(\d+)\./.exec(h)?.[1]);
    if (!n) errors.push(`<h2> "${h.slice(0, 60)}" does not start with its chapter number, like "3. Title"`);
    else if (n < chapters.from || n > chapters.to) {
      errors.push(`<h2> "${h.slice(0, 60)}" is outside chapters ${chapters.from}-${chapters.to}`);
    }
  }

  const text = html.replace(/<[^>]+>/g, " ");
  for (const [re, what, give] of SHEET_BANNED) {
    const m = re.exec(text);
    if (m && !(give && re.test(sourceText))) {
      const at = text.slice(Math.max(0, m.index - 30), m.index + m[0].length + 30).replace(/\s+/g, " ").trim();
      errors.push(`banned wording (${what}): "...${at}..."`);
    }
  }
  return errors;
}
