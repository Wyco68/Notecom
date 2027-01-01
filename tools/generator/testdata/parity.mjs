// Produces parity.json: what the app's own TypeScript says about a set of
// lessons, quizzes, cheatsheets and replies — the contract checks, the
// extracted HTML and title, the search chunks, the document slug, a sheet's
// sections, source checks, prompts and meta changes, picture placements, the
// pictures pulled out of a deck, and a hash of every system prompt — plus a
// key encrypted the way the app's key vault did before plans (migration
// 0039; the Go generator still reads that format without ANTHROPIC_API_KEY).
// The Go tests replay it, so the two implementations can't drift apart
// unnoticed.
//
//   node tools/generator/testdata/parity.mjs
//
// Run it again after changing any of the files it copies below, or the docs
// and command files the prompts are built from, and commit the result.

import { createCipheriv, createHash, hkdfSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");

// The TypeScript sources, copied side by side with their "@/" and "./"
// imports pointed at the copies, so Node can load them with its built-in
// type stripping. Every file name below is unique.
const tmp = mkdtempSync(path.join(tmpdir(), "notecom-parity-"));
const sources = [
  "lib/vault/media-src.ts",
  "lib/generate/validate.ts",
  "lib/search/chunker.ts",
  "lib/vault/slug.ts",
  "lib/sheet/layout.ts",
  "lib/sheet/sources.ts",
  "lib/sheet/sections.ts",
  "lib/generate/place.ts",
  "lib/generate/convert.ts",
  "lib/generate/media.ts",
  "lib/generate/template.ts",
];
for (const from of sources) {
  const text = readFileSync(path.join(repo, from), "utf8").replace(/from "(?:@\/lib\/[\w-]+\/|\.\/)([\w-]+)"/g, 'from "./$1.ts"');
  writeFileSync(path.join(tmp, path.basename(from)), text);
}
const load = (name) => import(pathToFileURL(path.join(tmp, name)).href);
const validate = await load("validate.ts");
const chunker = await load("chunker.ts");
const { slugify } = await load("slug.ts");
const layout = await load("layout.ts");
const sheetSources = await load("sources.ts");
const sections = await load("sections.ts");
const place = await load("place.ts");
const media = await load("media.ts");
process.env.REPO_ROOT = repo;
const template = await load("template.ts");

const MEDIA = "/api/media/0d6f2a8e-4c1b-4f7e-9a3d-2b5c8e1f0a11/" + "ab".repeat(32) + ".png";

const fixtures = {
  "lesson-valid": `<h1>Routing Basics &amp; Tables</h1>
<p>A <strong>router</strong> forwards <strong>packets</strong> between networks.</p>
<h2>Concept: Routing Table</h2>
<p>Each entry maps a <code>prefix</code> to a next hop. The router picks the longest match. This is called <strong>longest prefix match</strong>.</p>
<blockquote><strong>Key Idea:</strong> the most specific route wins.</blockquote>
<h3>How it Works</h3>
<ul><li>Look up the destination.</li><li>Pick the longest prefix.</li></ul>
<table><thead><tr><th>Prefix</th><th>Next hop</th></tr></thead><tbody><tr><td>10.0.0.0/8</td><td>R1</td></tr></tbody></table>
<h3>How it Works</h3>
<pre><code>show ip route</code></pre>
<div class="mermaid">graph LR; A--&gt;B</div>
<h2>Concept: Static vs Dynamic</h2>
<p>Static routes are typed by hand; dynamic ones are learned with a <strong>routing protocol</strong>.</p>
<blockquote>Common Mistake: thinking static routes update themselves.</blockquote>
<figure><img src="${MEDIA}" alt="A routing table"><figcaption>The <strong>routing table</strong> on R1.</figcaption></figure>`,

  "lesson-violations": `<h1>One</h1><h1>Two</h1>
<h2>Concept</h2><h2>Exam Tips</h2><h2>Remember</h2>
<h4>Too deep</h4>
<p>Some <span>span</span> and <script>alert(1)</script> and <SPAN>again</SPAN>.</p>
<blockquote>Note: this is not a label but goes on and on for quite a while, more than sixty characters 😀 long.</blockquote>
<blockquote><strong>Exam Tip:</strong> fine.</blockquote>
<img src="https://example.com/x.png" alt="">
<figure><img src="slide-01-1.png" alt="x"><figcaption>cap</figcaption><p>extra</p></figure>`,

  "lesson-frame-valid": `<h1>Herzberg and Motivation</h1>
<h2>Overview</h2>
<p>Why some rewards motivate and others only stop complaints.</p>
<ul><li>Tell hygiene factors from motivators.</li></ul>
<h2>Herzberg's Two-Factor Theory</h2>
<p>Satisfaction and dissatisfaction have <strong>different causes</strong>.</p>
<h3>Hygiene Factors</h3>
<ul><li>Pay</li><li>Working conditions</li></ul>
<blockquote><strong>Key Idea:</strong> fixing pay removes unhappiness, not apathy.</blockquote>
<h2>Applying the Theory at Work</h2>
<p>Managers give recognition, not only raises.</p>
<blockquote>Exam Tip: Q: is pay a motivator? A: no, a hygiene factor.</blockquote>
<h2>Summary</h2>
<ul><li><strong>Two factors:</strong> separate causes.</li><li><strong>At work:</strong> recognition motivates.</li></ul>
<h2>Key Terms</h2>
<table><thead><tr><th>Term</th><th>Meaning</th></tr></thead><tbody><tr><td>Hygiene factor</td><td>Prevents dissatisfaction</td></tr></tbody></table>
<h2>Check Yourself</h2>
<p><strong>Q1.</strong> Name a motivator.</p>
<blockquote>Answer: recognition.</blockquote>
<p><strong>Q2.</strong> Is pay a motivator?</p>
<blockquote>Answer: no.</blockquote>
<p><strong>Q3.</strong> Why does a raise stop complaints?</p>
<blockquote>Answer: it fixes a hygiene factor.</blockquote>
<p><strong>Q4.</strong> Link the theory to practice.</p>
<blockquote>Answer: recognise good work.</blockquote>`,

  "lesson-frame-violations": `<h1>Old Habits</h1>
<p>Intro before the overview.</p>
<h2>Concept: Routing</h2>
<h3>How it Works</h3><p>a</p>
<blockquote>Key Idea: one.</blockquote>
<blockquote>Key Idea: two.</blockquote>
<blockquote>Answer: misplaced.</blockquote>
<h2>Gotcha</h2>
<h3>How it Works</h3><p>b</p>
<h2>Overview</h2>
<h3>How   <em>it</em> Works</h3><p>c</p>
<h2>Summary</h2>
<ul><li>one</li></ul>
<h2>Check Yourself</h2>
<p><strong>Q1.</strong> Only one.</p>
<blockquote>Answer: yes.</blockquote>
<blockquote>Remember: stray.</blockquote>
<h2>Key Terms</h2>
<p>No table.</p>
<h2>Summary</h2>`,

  "lesson-frame-empty": `<h1>No Sections</h1>`,

  "quiz-valid": `<h1>Routing Quiz</h1>
<h2>Q1. What does a router do?</h2>
<ol><li>Forwards packets</li><li>Prints pages</li></ol>
<blockquote>Reasoning: routers forward between networks.</blockquote>
<blockquote><strong>Answer:</strong> 1</blockquote>
<h2>Q2. Which route wins?</h2>
<blockquote>Reasoning: longest match.</blockquote>
<blockquote>Answer: the most specific</blockquote>`,

  "quiz-violations": `<h1>Bad Quiz</h1>
<h2>Q1. First</h2>
<blockquote>Answer: wrong order</blockquote>
<blockquote>Reasoning: second</blockquote>
<h2>Q3. Skipped two</h2>
<blockquote>Reasoning: only one</blockquote>
<h2>Summary</h2>
<h3>Deep</h3>
<figure><img src="${MEDIA}" alt="x"><figcaption>c</figcaption></figure>`,

  "reply-fenced": "Here is the lesson you asked for:\n\n```html\n<h1 class=\"t\">Fenced <em>Title</em></h1>\n<p>Body &lt;tag&gt; &quot;quoted&quot; it&#39;s.</p>\n</p>\n```\n\nLet me know if you need changes.",

  "reply-no-h1": "CANNOT READ SOURCE: the PDF is scanned images only.",

  "reply-h1-no-close": "<h1>Never closed",

  "unicode-long": `Intro text before any heading, with &nbsp;spaces&nbsp; and an &AMP; entity.
<h1>การกำหนดเส้นทาง — Routing 🚀</h1>
<p>${"เราเตอร์ส่งต่อแพ็กเก็ตระหว่างเครือข่าย ".repeat(6)}This sentence ends here. ${"Another clause without an end ".repeat(5)}</p>
<H2 ID="x">Upper Case Heading</H2>
<p>${"Word ".repeat(70)}Final.</p>
<h3>Unclosed heading
<p>Still the same section? <strong>Alpha</strong> <strong>alpha</strong> <code>Beta</code> <strong>${"x".repeat(61)}</strong> <strong>  </strong></p>
<h3>Keywords</h3>
<p>${Array.from({ length: 20 }, (_, i) => `<strong>term${i}</strong>`).join(" ")} <code>multi
line</code> <strong>nested <code>inner</code> outer</strong></p>
<h2>Empty</h2>
<h2>Last</h2><p>Done 🎉.</p>`,
};

const out = { media: MEDIA, cases: [], slugs: [], vault: null };
for (const [name, input] of Object.entries(fixtures)) {
  const html = validate.extractHtml(input);
  const chunked = chunker.chunkHTML(input);
  out.cases.push({
    name,
    input,
    checkLesson: validate.checkLesson(input),
    checkNewLesson: validate.checkNewLesson(input),
    checkQuiz: validate.checkQuiz(input),
    extractHtml: html,
    titleOf: validate.titleOf(input),
    chunkTitle: chunked.title,
    chunks: chunked.chunks.map((c, idx) => ({
      idx,
      topic: c.topic,
      heading: c.heading,
      heading_index: c.headingIndex,
      summary: c.summary,
      keywords: c.keywords,
      body: c.body,
      html: c.html,
    })),
  });
}

for (const title of ["Routing Basics & Tables", "  --Hello, World!--  ", "การกำหนดเส้นทาง", "", "TCP/IP: Layer 4 (Transport)", "a".repeat(10)]) {
  out.slugs.push({ title, slug: slugify(title).toLowerCase() });
}

// The pre-0039 vault's encryptKey, with a fixed secret and IV.
const secret = Buffer.alloc(32, 7);
const key = Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), "notecom ai keys v1", 32));
const iv = Buffer.alloc(12, 3);
const owner = "11111111-2222-3333-4444-555555555555";
const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
cipher.setAAD(Buffer.from(`${owner}|anthropic`));
const body = Buffer.concat([cipher.update("sk-ant-test-0123456789", "utf8"), cipher.final()]);
out.vault = {
  secret: secret.toString("base64"),
  owner,
  service: "anthropic",
  stored: ["v1", iv.toString("base64"), body.toString("base64"), cipher.getAuthTag().toString("base64")].join(":"),
  plain: "sk-ant-test-0123456789",
};

// --- cheatsheets -----------------------------------------------------------------

const PIC = "/api/media/0d6f2a8e-4c1b-4f7e-9a3d-2b5c8e1f0a11/" + "cd".repeat(32) + ".png";
const NBSP = String.fromCharCode(0xa0);

const sheetFixtures = {
  "sheet-valid": {
    from: 3,
    to: 4,
    source: "",
    input: `<h2>3. Routing</h2>
<p><b>Router</b>: forwards packets between networks; picks the longest prefix.</p>
<div class="box key"><h3>Static vs dynamic</h3><ul><li>static: typed by hand</li><li>dynamic: learned</li></ul></div>
<table><thead><tr><th>Prefix</th><th>Next hop</th></tr></thead><tbody><tr><td>10.0.0.0/8</td><td colspan="1">R1</td></tr></tbody></table>
<svg viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg"><rect x="1" y="1" width="8" height="8"/><text x="2" y="6" text-anchor="start">A</text></svg>
<img src="${PIC}" alt="diagram">
<h2>4. Switching</h2><p>MAC table, 300 s aging.</p>`,
  },
  "sheet-violations": {
    from: 3,
    to: 3,
    source: "",
    input: `<h2>Routing</h2>
<h2>9. Out of range</h2>
<p onclick="x()">An exam tip: this section is crucial — note that traps exist; Q&amp;A follows.</p>
<script>alert(1)</script>
<div>bare div</div><div class="box-q weird">ok</div>
<span src="x" alt="y" style="color:red">s</span>
<img src="https://evil.example/x.png" alt="x"><img alt="no src">
<iframe/src="javascript:alert(1)"></iframe>
<p>Key idea: one. Summary: two. Delve deeper, it was redrawn.</p>`,
  },
  "sheet-source-words": {
    from: 1,
    to: 1,
    source: "The SNMP trap is sent. Assignment of addresses is robust.",
    input: `<h2>1. SNMP</h2><p>An SNMP trap; IP address assignment; robust design.</p>`,
  },
  "sheet-comment": { from: 1, to: 1, source: "", input: `<h2>1. X</h2><!-- hidden --><p>x</p>` },
  "sheet-unterminated": { from: 1, to: 1, source: "", input: `<h2>1. X</h2><p class="ex>broken` },
  "sheet-tokenizer": {
    from: 1,
    to: 1,
    source: "",
    input: `<h2 class=ex>1. <b>Nested</b> heading</h2><p   class = 'c d'   data-x=1 =odd>t</p><br/><hr><p>a < b and c<d</p><P CLASS="EX">caps</P><p class="${NBSP}ex">nb</p>`,
  },
  "sheet-dash-context": { from: 2, to: 2, source: "", input: `<h2>2. Dashes</h2><p>${"word ".repeat(10)}one – two ${"more ".repeat(10)}</p>` },
  "sheet-no-h2": { from: 1, to: 1, source: "", input: `<p>No heading here.</p>` },
  "sheet-zero": { from: 0, to: 5, source: "", input: `<h2>0. Zero</h2><h2>00012. Twelve</h2><h2>5.Five</h2>` },
};

const replies = {
  "reply-note": "NOTE: covers routing, left out the history.\n\nSure, here it is:\n```html\n<h2>3. Routing</h2>\n<p>text</p>\n```\nThanks",
  "reply-no-h2": "NOTE: nothing\n<p>no section</p>",
  "reply-no-close": "<h2>3. x",
  "reply-note-after": "<h2>1. A</h2><p>NOTE: inside</p>",
  "reply-note-multiline": "Intro\nnote:\n   the real note line   \n<h2 class=\"x\">1. A</h2></p>",
  "reply-note-long": `NOTE: ${"long ".repeat(200)}\n<h2>1. A</h2><p>a</p>`,
};

const lessonText = (seq, title, html) => sheetSources.plainText(sections.chapterFile(seq, title, html));

const sourceFixtures = [
  {
    name: "numbers-hard",
    html: `<h2>3. Ports</h2><p>HTTP uses 80, HTTPS 443, SSH 22; timer 1,000 ms; 802.1Q; 10:30; 2/3; v4.</p><h2>5. Extra</h2><p>no fact</p>`,
    chapters: [
      { seq: 3, text: lessonText(3, "Ports", "<p>HTTP 80 and 443, timer 1000 ms, 802.1Q, 10:30, IPv4</p>") },
      { seq: 4, text: "nothing here" },
    ],
    hasExtras: false,
    extraTexts: ["SSH on 22"],
  },
  {
    name: "numbers-unverified",
    html: `<h2>3. Ports</h2><p>Port 8080 and 3/4 and 1,234,567 and 12,34 and 1,2345.</p>`,
    chapters: [{ seq: 3, text: "port 80" }],
    hasExtras: true,
    extraTexts: [],
  },
  {
    name: "heading-forms",
    html: `<h2><b>3.</b> Bold number</h2><h2>${NBSP} 4. Spaced</h2><h2 id="x">  007. Bond</h2><p>7 and 3 and 4</p>`,
    chapters: [{ seq: 3, text: "3" }, { seq: 4, text: "4" }, { seq: 7, text: "7" }],
    hasExtras: false,
    extraTexts: [],
  },
];

const plainInputs = [
  `<script>x 99</script><STYLE>y</style> a&nbsp;b &amp;lt; <img src="x" ALT="Fig 7"> ${NBSP} tab\tend &quot;q&quot; &#39;s`,
  `<IMG alt="no src first" class="c">\n\n<p>multi   space</p>`,
];

const LESSON = `<h1>Routing</h1><h2>Overview</h2><p>A router forwards packets.</p><ul><li>one</li><li>two</li></ul><table><tr><td>x</td></tr></table><pre>code</pre><blockquote>Key Idea: q</blockquote><div class="mermaid">g</div><figure><img src="${PIC}" alt="a"><figcaption>c</figcaption></figure><h3>Deep</h3><p>${PIC}</p><img  src="${PIC}"><img src="/api/media/other">`;

const SHEET = `<h2>1. One</h2>\n<p>a</p>\n<h2 class="x"><b>2.</b> Two</h2><p>b</p>  \n<h2>Untitled</h2><p>c</p><h2>1. One again</h2><p>d</p><h2>0. Zero</h2><h2\n>5. Five</h2>`;

const CHANGED = `<h2>1. One</h2> <p>a</p><h2>2. Two</h2><p>b changed</p><h2>4. New</h2>`;
const VISIBLE = [LESSON, `a &amp; b &#39; ${NBSP}🚀 c\n\td`];
const spec = (o) => ({ from: 1, to: 3, pages: 0, layout: "roomy", title: "t", ...o });
const src = {
  chapters: [
    { seq: 1, name: "ch01.html", text: lessonText(1, "Intro & <Basics>", "<p>The 1st chapter: 10 hosts, 2 routers.</p>") },
    { seq: 2, name: "ch02.html", text: lessonText(2, "Routing", "<p>Routing tables hold 200 routes; OSPF cost 10.</p>") },
    { seq: 3, name: "ch03.html", text: lessonText(3, "Switching", `<p>${"MAC tables age entries after 300 seconds. ".repeat(40)}</p>`) },
  ],
  docs: [{ ref: { kind: "quiz", id: "01-quiz", title: "Quiz One" }, name: "added-1.html", text: "Quiz: 5 questions" }],
  uploads: ["slides.pdf"],
};
const noExtra = { chapters: src.chapters, docs: [], uploads: [] };
const longSheet = `<h2>1. Intro</h2><p>${"x".repeat(14000)}</p><h2>2. Routing</h2><p>200 routes, cost 10.</p>`;

const history = Array.from({ length: 14 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `message ${i}`, at: "2026-12-01T00:00:00.000Z" }));

const issueReplies = [
  `Here: {"issues":[{"kind":"wrong","where":"${"w".repeat(170)}","fix":"${"f".repeat(310)}"},{"kind":7,"where":null,"fix":true},[1,2],null,"str",{"where":"no kind"},{"kind":[1,[2,null],"a"],"fix":{"a":1}}]} done`,
  `{"issues":[]}`,
  `{"issues":"none"}`,
  `no json here`,
  `{"issues":[{"kind":"wrong"}]`,
  `[{"issues":[]}]`,
];

const storedMeta = {
  spec: { from: 1, to: 3, pages: 0, layout: "roomy", title: "t", extra: [{ kind: "lesson", id: "07-x", title: "X" }] },
  review: { reviewed: [3, 1, 3, "2"], issues: { 1: ["a"], 3: ["b"], " 2": ["c"], x: ["d"] } },
  checks: ["old"],
  pending: [],
  messages: [{ role: "user", text: "hi", at: "2026-11-01T00:00:00.000Z" }],
  layout: { key: "k", html: "<div class=\"page\"></div>", pages: 1, font: 5.5, columns: 3, fill: 0.9, issues: [], at: "2026-11-01T00:00:00.000Z" },
};
const AT = "2026-12-07T06:30:07.639Z";
const jobSpec = spec({ to: 2 });

out.sheet = {
  contract: Object.entries(sheetFixtures).map(([name, f]) => ({
    name,
    ...f,
    check: validate.checkSheet(f.input, { from: f.from, to: f.to }, f.source),
    markup: validate.sheetMarkupIssues(f.input),
    tags: validate.scanTags(f.input),
  })),
  replies: Object.entries(replies).map(([name, reply]) => ({
    name,
    reply,
    extract: validate.extractSheet(reply),
    note: sections.sheetNote(reply) ?? "",
  })),
  plain: plainInputs.map((input) => ({ input, plain: sheetSources.plainText(input), numbers: [...sheetSources.numberTokens(input + " 1,000,000 12,345x 1,234.5")] })),
  sources: sourceFixtures.map((f) => ({ ...f, result: sheetSources.sourceIssues(f.html, f.chapters, f.hasExtras, f.extraTexts) })),
  sections: {
    html: SHEET,
    lesson: LESSON,
    picture: PIC,
    entries: [...sections.sectionsOf(SHEET).entries()],
    with3: sections.withSection(SHEET, 3, "  <h2>3. Three</h2><p>new</p> "),
    with1: sections.withSection(SHEET, 1, "<h2>1. Replaced</h2>"),
    after: CHANGED,
    changed: sections.changedSections(SHEET, CHANGED),
    blocks: sections.blockPerLine(LESSON),
    visibleInputs: VISIBLE,
    visible: VISIBLE.map((h) => layout.visibleChars(h)),
    pictures: sections.lessonPictures(LESSON),
    chapterFile: sections.chapterFile(7, `A & B <C> "D"`, LESSON, [`${PIC} = pictures/x.png`]),
    chapterFileBare: sections.chapterFile(12, "Plain", "<p>x</p>"),
    addedFile: sections.addedFile("quiz", "Quiz <1> & more", "<h2>Q1. a</h2>"),
  },
  checks: [
    { name: "whole", spec: spec({ pages: 1, layout: "dense", to: 3 }), src, html: longSheet, unwritten: [3] },
    { name: "whole-no-limit", spec: spec(), src: noExtra, html: longSheet, unwritten: [] },
    { name: "roomy-limited", spec: spec({ pages: 1 }), src: noExtra, html: longSheet + "<h2>3. Switching</h2><p>300 seconds</p>", unwritten: [] },
  ].map((c) => ({ ...c, result: sections.sheetChecks(c.spec, c.src, c.html, c.unwritten) })),
  chapters: [
    { name: "share", spec: spec({ pages: 1, layout: "dense" }), seq: 1, html: `<h2>1. Intro</h2><p>${"y".repeat(3000)} 10 hosts — 2 routers</p>`, hasUploads: false },
    { name: "share-uploads", spec: spec({ pages: 2, layout: "dense" }), seq: 2, html: `<h2>2. Routing</h2><p>999 routes</p>`, hasUploads: true },
    { name: "no-limit", spec: spec(), seq: 3, html: `<h2>3. Switching</h2><p>MAC tables, 300 seconds, exam</p>`, hasUploads: false },
  ].map((c) => {
    const ch = src.chapters.find((x) => x.seq === c.seq);
    const budget = sections.chapterBudget(c.spec, ch.text, src.chapters.map((x) => x.text));
    return {
      ...c,
      budget: budget ?? 0,
      result: sections.chapterChecks(c.html, c.seq, ch.text, src.docs.map((d) => d.text), c.hasUploads, budget),
      ask: sections.chapterAsk(c.spec, c.seq, ch.name, src, budget),
    };
  }),
  prompts: {
    src,
    paper: [
      { spec: spec(), budget: 0 },
      { spec: spec({ columns: 4 }), budget: 0 },
      { spec: spec({ columns: 9 }), budget: 0 },
      { spec: spec({ pages: 2, layout: "dense" }), budget: 1234567 },
      { spec: spec({ pages: 1, layout: "dense" }), budget: 0 },
      { spec: spec({ pages: 3 }), budget: 999 },
    ].map((p) => ({ ...p, line: sections.paperLine(p.spec, p.budget || undefined) })),
    sourcesLine: [sections.sourcesLine(src), sections.sourcesLine(src, 2), sections.sourcesLine(noExtra, 2)],
    edit: [sections.editAsk(spec({ pages: 2 }), src), sections.editAsk(spec(), noExtra)],
    review: [
      sections.reviewAsk(2, "ch02.html", ["added-1.html", "added-3.html"], Array.from({ length: 35 }, (_, i) => String(i))),
      sections.reviewAsk(1, "ch01.html", [], []),
    ],
    fix: sections.fixAsk([...Array.from({ length: 14 }, (_, i) => `problem ${i}`), "z".repeat(300)]),
    conversation: [sections.conversationText(history), sections.conversationText([])],
    history,
  },
  issues: issueReplies.map((reply) => ({ reply, issues: sections.parseIssues(reply) })),
  meta: {
    stored: storedMeta,
    spec: jobSpec,
    fresh: sections.sheetMetaOf(null, jobSpec),
    of: sections.sheetMetaOf(storedMeta, jobSpec),
    ofNoSpec: sections.sheetMetaOf({ messages: [], review: null }, jobSpec),
    write: sections.metaAfterWrite(sections.sheetMetaOf(storedMeta, jobSpec), { spec: jobSpec, seq: 3, rest: [4, 5], checks: ["c1"], notes: [], at: AT }),
    writeLast: sections.metaAfterWrite(sections.sheetMetaOf(storedMeta, jobSpec), { spec: jobSpec, seq: 1, rest: [], checks: [], notes: ["Chapter 1: n1", "Chapter 2: n2"], at: AT }),
    writeLastNoNotes: sections.metaAfterWrite(sections.sheetMetaOf(null, jobSpec), { spec: jobSpec, seq: 2, rest: [], checks: [], notes: [], at: AT }),
    edit: sections.metaAfterEdit(sections.sheetMetaOf(storedMeta, jobSpec), {
      addRefs: [{ kind: "lesson", id: "07-x", title: "X again" }, { kind: "quiz", id: "02-q", title: "Q" }],
      open: ["o1"],
      changed: [3, 2],
      request: "make it shorter",
      requestAt: "2026-12-07T06:00:00.000Z",
      note: undefined,
      at: AT,
    }),
    review: sections.metaAfterReview(sections.sheetMetaOf(storedMeta, jobSpec), { seq: 2, issues: ["wrong: x"], count: 3, total: 2, last: true, at: AT }),
    reviewMid: sections.metaAfterReview(sections.sheetMetaOf(storedMeta, jobSpec), { seq: 1, issues: [], count: 3, total: 0, last: false, at: AT }),
    reviewLastClean: sections.metaAfterReview(sections.sheetMetaOf(null, jobSpec), { seq: 1, issues: [], count: 1, total: 0, last: true, at: AT }),
  },
};

// --- picture mode -------------------------------------------------------------------

const PLACE_LESSON = `<h1>Routing</h1>
<h2>Overview</h2>
<p>A router forwards packets between networks using its table.</p>
<ul><li>The slide is only a picture of the topology.</li><li>Second item stays here.</li></ul>
<p>The routing table maps each prefix to a next hop.</p>
<p>This paragraph is only a picture of the lab setup.</p>
<table><tr><td>Longest prefix match wins every time.</td></tr></table>
<p>Two sentences live here. And this one is the &amp; second sentence.</p>`;
const OFFERED = ["slide-01-1.png", "slide-02-1.jpg", "slide-03-1.png", "slide-04-1.gif"];
const placements = (list) => JSON.stringify(list);
const placeReplies = {
  good: `Here you go:\n${placements([
    { picture: "slide-01-1.png", after: "a router forwards packets between networks", alt: "A <router> & \"link\"", caption: "Packets <move> & go" },
    { picture: "slide-02-1.jpg", replaces: "The slide is only a picture of the topology.", alt: "Topology", caption: "The topology" },
    { picture: "slide-03-1.png", replaces: "This paragraph is only a picture of the lab setup.", alt: "Lab", caption: "The lab" },
    { picture: "slide-04-1.gif", after: "A router forwards packets between networks using its table.", alt: "Second after", caption: "Order kept" },
  ])}\nThanks`,
  bad: placements([
    { picture: "slide-09-1.png", after: "The routing table maps each prefix to a next hop.", alt: "", caption: " " },
    { picture: "slide-01-1.png", alt: "x", caption: "y" },
    { picture: "slide-01-1.png", after: "short", alt: "x", caption: "y" },
    { picture: "slide-01-1.png", after: "This sentence is nowhere in the lesson at all.", alt: "x", caption: "y" },
    { picture: "slide-02-1.jpg", replaces: "Longest prefix match wins every time.", alt: "x", caption: "y" },
    { picture: "slide-03-1.png", replaces: "Two sentences live here.", alt: "x", caption: "y" },
    { picture: "slide-04-1.gif", replaces: "Two sentences live here.", alt: "x", caption: "y" },
    { picture: "slide-04-1.gif", replaces: "", after: "The routing table maps each prefix to a next hop.", alt: "x", caption: "y" },
  ]),
  "cut-half": placements([{ picture: "slide-01-1.png", replaces: "Two sentences live here.", alt: "x", caption: "y" }]),
  "odd-values": `[{"picture": 12, "after": 5, "replaces": null, "alt": ["a", null, 2], "caption": {"x": 1}}, null, "s"]`,
  "not-json": "[not json]",
  object: `{"picture": "x"}`,
  none: "no brackets",
};

out.place = {
  lesson: PLACE_LESSON,
  offered: OFFERED,
  cases: Object.entries(placeReplies).map(([name, reply]) => {
    const parsed = place.parsePlacements(reply);
    const placed = parsed ? place.placePictures(PLACE_LESSON, parsed, new Set(OFFERED)) : null;
    return {
      name,
      reply,
      parsed,
      html: placed?.html ?? null,
      errors: placed?.errors ?? null,
      check: placed && !placed.errors.length ? validate.checkLesson(placed.html, new Set(OFFERED)) : null,
    };
  }),
  checks: [
    `<h1>T</h1><figure><img src="slide-01-1.png" alt="ok"><figcaption>c</figcaption></figure><figure><img src="slide-77-1.png" alt=""><figcaption>c</figcaption></figure><figure><img src="${PIC}" alt="m"><figcaption>c</figcaption></figure>`,
  ].map((html) => ({ html, offered: OFFERED, none: validate.checkLesson(html), with: validate.checkLesson(html, new Set(OFFERED)) })),
  line: place.pictureLine({ name: "slide-07-1.png", slide: 7, width: 640, height: 480 }),
  ask: place.PICTURES_ASK,
  fix: place.placementsFix([...Array.from({ length: 11 }, (_, i) => `p${i}`), "q".repeat(250)]),
};

// --- slide pictures out of a deck ------------------------------------------------------

// Pictures only as far as their headers: that is all the extraction reads.
const fill = (b, from) => {
  for (let i = from; i < b.length; i++) b[i] = (i * 31 + 7) % 251;
  return b;
};
const png = (w, h, size = 7000) => {
  const b = fill(Buffer.alloc(size), 24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b, 0);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const jpeg = (w, h, size = 8000) => {
  const b = fill(Buffer.alloc(size), 0);
  b[0] = 0xff; b[1] = 0xd8;
  b[2] = 0xff; b[3] = 0xe0; b.writeUInt16BE(16, 4);
  b[20] = 0xff; b[21] = 0xc2; b.writeUInt16BE(17, 22); b[24] = 8; b.writeUInt16BE(h, 25); b.writeUInt16BE(w, 27);
  return b;
};
const gif = (w, h, size = 6500) => {
  const b = fill(Buffer.alloc(size), 10);
  b.write("GIF89a", 0, "ascii");
  b.writeUInt16LE(w, 6);
  b.writeUInt16LE(h, 8);
  return b;
};
const webp = (kind, w, h, size = 9000) => {
  const b = fill(Buffer.alloc(size), 16);
  b.write("RIFF", 0, "ascii"); b.writeUInt32LE(size - 8, 4); b.write("WEBP", 8, "ascii"); b.write(kind, 12, "ascii");
  if (kind === "VP8X") { b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); }
  if (kind === "VP8 ") { b.writeUInt16LE(w, 26); b.writeUInt16LE(h, 28); }
  if (kind === "VP8L") { b[20] = 0x2f; b.writeUInt32LE(((w - 1) & 0x3fff) | (((h - 1) & 0x3fff) << 14), 21); }
  return b;
};

// A zip as Office writes one: deflated entries, a central directory. The
// deck names a vector picture (.emf) without holding one: a machine with
// LibreOffice would turn a real one into a PNG, and CI has none.
const zip = (entries) => {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name);
    const body = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    locals.push(local, n, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, n);
    offset += 30 + n.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
};
const rels = (...targets) =>
  Buffer.from(`<?xml version="1.0"?><Relationships>${targets.map((t, i) => `<Relationship Id="rId${i}" Target="../media/${t}"/>`).join("")}</Relationships>`);
const slide = (text) => Buffer.from(`<p:sld><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:sld>`);

const deck = zip([
  ["ppt/slides/slide1.xml", slide("One")],
  ["ppt/slides/_rels/slide3.xml.rels", rels("logo.png", "image3.gif", "image4.emf", "image5.png")],
  ["ppt/slides/_rels/slide1.xml.rels", rels("image1.png", "logo.png", "image7.webp")],
  ["ppt/slides/_rels/slide2.xml.rels", rels("image2.jpeg", "logo.png", "image5.png", "image6.png", "image8.webp", "image8.webp")],
  ["ppt/slides/_rels/slide4.xml.rels", rels("logo.png", "image9.webp")],
  ["ppt/slides/_rels/slide10.xml.rels", rels("image11.png")],
  ["ppt/media/image1.png", png(640, 480)],
  ["ppt/media/image2.jpeg", jpeg(800, 600)],
  ["ppt/media/image3.gif", gif(300, 300, 100)],
  ["ppt/media/image5.png", png(200, 130)],
  ["ppt/media/image6.png", png(100, 500)],
  ["ppt/media/image7.webp", webp("VP8X", 1024, 768)],
  ["ppt/media/image8.webp", webp("VP8 ", 400, 300)],
  ["ppt/media/image9.webp", webp("VP8L", 333, 222)],
  ["ppt/media/logo.png", png(500, 500)],
  ["ppt/media/image11.png", png(130, 7000, 6 * 1024 - 1)],
  ["ppt/media/unused.png", png(900, 900)],
]);
const doc = zip([
  ["word/document.xml", Buffer.from("<w:p><w:t>Doc</w:t></w:p>")],
  ["word/media/image10.png", png(300, 300)],
  ["word/media/image2.png", png(301, 300)],
  ["word/media/Image1.jpeg", jpeg(302, 300)],
  ["word/media/image1b.png", png(303, 300)],
]);
const files = [
  ["deck.pptx", deck],
  ["doc.DOCX", doc],
  ["photo.PNG", png(1000, 1000, 20000)],
  ["tiny.png", png(1000, 1000, 100)],
  ["notes.pdf", Buffer.from("%PDF-1.7\n")],
  ["broken.pptx", Buffer.from("not a zip at all")],
];
const work = path.join(tmp, "media");
out.uploads = [];
for (const [name, data] of files) {
  const dir = path.join(work, name);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, data);
  const images = await media.extractSlideImages(file, path.join(dir, "out"));
  out.uploads.push({
    name,
    data: data.toString("base64"),
    images: images.map((i) => ({
      name: i.name,
      slide: i.slide,
      width: i.width,
      height: i.height,
      mime: i.mime,
      sha256: createHash("sha256").update(readFileSync(i.path)).digest("hex"),
    })),
  });
}

// --- system prompts -------------------------------------------------------------------

const hash = (s) => createHash("sha256").update(s).digest("hex");
out.prompts = {
  lect: hash(template.systemPrompt("lect")),
  quiz: hash(template.systemPrompt("quiz")),
  pictures: hash(template.picturesSystemPrompt()),
  sheet: hash(template.sheetSystemPrompt()),
};

writeFileSync(path.join(here, "parity.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`wrote ${out.cases.length} cases, ${out.slugs.length} slugs, ${out.sheet.contract.length} sheets, ${out.place.cases.length} placements, ${out.uploads.length} uploads`);
