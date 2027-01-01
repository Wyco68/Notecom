// The pure half of a cheatsheet step: a sheet's chapter sections, the app's
// own checks, the source files a step reads, what a web step asks, and how
// each step changes the stored meta. Shared by the CLI's /sheet loop
// (lib/generate/sheet.ts) and the web worker (lib/jobs/kinds/sheet.ts), and
// free of I/O so the Go generator's port (tools/generator/internal/sheet) is
// held to it by tools/generator/testdata/parity.json.

import { checkSheet } from "@/lib/generate/validate";
import {
  LAYOUTS,
  layoutLabel,
  pageLimitText,
  reviewOf,
  visibleChars,
  type SheetMessage,
  type SheetMeta,
  type SheetSpec,
  type SourceRef,
} from "./layout";
import { sourceIssues } from "./sources";

// One block per line: the CLI's Read cuts very long lines, and a lesson is
// often stored as one.
export function blockPerLine(html: string): string {
  return html.replace(/(<(?:h[1-6]|p|li|tr|table|ul|ol|pre|blockquote|div|figure)[\s>])/g, "\n$1");
}

// --- sections -----------------------------------------------------------------

/** A sheet's chapter sections, by chapter number, each from its <h2> on. */
export function sectionsOf(html: string): Map<number, string> {
  const out = new Map<number, string>();
  const starts = [...html.matchAll(/<h2[\s>]/g)].map((m) => m.index!);
  starts.forEach((start, i) => {
    const part = html.slice(start, starts[i + 1] ?? html.length).trim();
    const seq = Number(/^<h2[^>]*>\s*(?:<[^>]+>\s*)*(\d+)\./.exec(part)?.[1]);
    if (seq) out.set(seq, part);
  });
  return out;
}

export function withSection(html: string, seq: number, section: string): string {
  const parts = sectionsOf(html);
  parts.set(seq, section.trim());
  return [...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s).join("\n");
}

/** Chapters whose section reads differently — whitespace between tags, which
 *  a writer reflows freely, doesn't count. */
export function changedSections(before: string, after: string): number[] {
  const norm = (s?: string) => (s ?? "").replace(/>\s+</g, "><").replace(/\s+/g, " ").trim();
  const a = sectionsOf(before);
  const b = sectionsOf(after);
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => norm(a.get(k)) !== norm(b.get(k)));
}

// --- checks -------------------------------------------------------------------

/** What a sheet's checks are run against: each source's plain text. */
export interface CheckedSources {
  chapters: Array<{ seq: number; text: string }>;
  docs: Array<{ text: string }>;
  uploads: string[];
}

/** What the app's own checks say about a whole sheet, saved with it. */
export function sheetChecks(spec: SheetSpec, src: CheckedSources, html: string, unwritten: number[] = []): string[] {
  const allText = [...src.chapters.map((c) => c.text), ...src.docs.map((d) => d.text)].join(" ");
  const written = src.chapters.filter((c) => !unwritten.includes(c.seq));
  const issues = [
    ...checkSheet(html, spec, allText),
    ...sourceIssues(
      html,
      written.map((c) => ({ seq: c.seq, text: c.text })),
      src.uploads.length > 0,
      src.docs.map((d) => d.text)
    ).hard,
  ];
  if (spec.pages) {
    const room = LAYOUTS[spec.layout].budget * spec.pages;
    const chars = visibleChars(html);
    if (chars > room * 1.25) {
      issues.push(`too long: about ${chars} visible characters for ${pageLimitText(spec.pages)}, room for about ${room}`);
    }
  }
  return issues;
}

/** A chapter's share of a page-limited sheet, by how long its notes are. */
export function chapterBudget(spec: SheetSpec, chapterText: string, allChapters: string[]): number | undefined {
  const total = allChapters.reduce((n, t) => n + t.length, 0) || 1;
  return spec.pages ? Math.round((LAYOUTS[spec.layout].budget * spec.pages * chapterText.length) / total) : undefined;
}

/** The checks on one chapter's section, as it is written. */
export function chapterChecks(
  html: string,
  seq: number,
  chapterText: string,
  docTexts: string[],
  hasUploads: boolean,
  budget?: number
): string[] {
  const issues = [
    ...checkSheet(html, { from: seq, to: seq }, [chapterText, ...docTexts].join(" ")),
    ...sourceIssues(html, [{ seq, text: chapterText }], hasUploads, docTexts).hard,
  ];
  if (budget) {
    const chars = visibleChars(html);
    if (chars > budget * 1.3) {
      issues.push(`too long for its share: about ${chars} visible characters, room for about ${budget}; cut about ${Math.ceil((1 - budget / chars) * 100)} percent`);
    }
  }
  return issues;
}

// --- source files ------------------------------------------------------------------

const escapeText = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

/** The slide pictures a lesson shows, by their app path, first appearance first. */
export function lessonPictures(html: string): string[] {
  return [...new Set([...html.matchAll(/<img\s[^>]*\bsrc="(\/api\/media\/[^"]+)"/g)].map((m) => m[1]))];
}

/**
 * A chapter's source file: its lesson under a numbered <h1>. `pictures` are
 * "src = file" lines naming the slide pictures it shows; the run places a
 * picture on the sheet by the lesson's own src.
 */
export function chapterFile(seq: number, title: string, html: string, pictures: string[] = []): string {
  const shown = pictures.length ? `<!-- slide pictures (src = file to look at):\n${pictures.join("\n")}\n-->\n` : "";
  return `<!-- chapter ${seq} -->\n${shown}<h1>${seq}. ${escapeText(title)}</h1>\n${blockPerLine(html)}\n`;
}

/** A document added beyond the chapter range, as a source file. */
export function addedFile(kind: SourceRef["kind"], title: string, html: string): string {
  return `<!-- ${kind}: ${escapeText(title)} -->\n<h1>${escapeText(title)}</h1>\n${blockPerLine(html)}\n`;
}

// --- prompts (web steps) ---------------------------------------------------------

/** What a web step's prompt says about its sources, by the names they are attached under. */
export interface PromptSources {
  chapters: Array<{ name: string }>;
  docs: Array<{ ref: SourceRef; name: string }>;
  uploads: string[];
}

export function sourcesLine(src: PromptSources, only?: number): string {
  const more = [...src.docs.map((d) => `${d.name} (${d.ref.kind}: ${d.ref.title})`), ...src.uploads.map((u) => `the uploaded "${u}"`)];
  return (
    (more.length ? `Other sources: ${more.join(", ")}` + (only ? `; use only what belongs to chapter ${only}. ` : `. `) : "") +
    `Ground every fact strictly in these sources; if one cannot be read, stop and say so instead of guessing. `
  );
}

export function paperLine(spec: SheetSpec, budget?: number): string {
  const L = LAYOUTS[spec.layout];
  return spec.pages
    ? `Page limit ${pageLimitText(spec.pages)}, ${layoutLabel(spec)}, about ${L.font}pt` +
        (budget ? `; character budget for this part: about ${budget.toLocaleString("en-US")} visible characters, whitespace excluded, aim for 90 to 100 percent of it. ` : `. `)
    : `No page limit, ${layoutLabel(spec)}: cover every fact in full, as many pages as it takes, still in the compressed note style and without padding. `;
}

export function chapterAsk(spec: SheetSpec, seq: number, chapterName: string, src: PromptSources, budget?: number): string {
  return (
    `/sheet Chapter mode. This is one part of a cheatsheet covering chapters ${spec.from} to ${spec.to}; the other chapters are written separately. ` +
    `Write only the section for chapter ${seq}, from its chapter file ${chapterName}. ` +
    sourcesLine(src, seq) +
    paperLine(spec, budget) +
    `Reply with one line starting "NOTE:" that tells the reader in plain words what this chapter covers or had to leave out, then the section, starting at <h2>${seq}. …</h2>, with no other <h2>.`
  );
}

export function editAsk(spec: SheetSpec, src: PromptSources): string {
  return (
    `/sheet Edit mode. The current cheatsheet for chapters ${spec.from} to ${spec.to} is current-sheet.html. ` +
    `The reader's request is request.txt, and the conversation so far is conversation.txt. ` +
    `Chapter files, in order: ${src.chapters.map((c) => c.name).join(", ")}. ` +
    sourcesLine(src) +
    paperLine(spec, spec.pages ? LAYOUTS[spec.layout].budget * spec.pages : undefined) +
    `Change what the request asks and keep everything else; every rule of the cheatsheet guidelines still applies, and nothing may come from outside the sources. ` +
    `If the request asks for something the sources do not support, leave that part alone and say so. ` +
    `Reply with one line starting "NOTE:" that tells the reader in plain words what you changed, then the complete fragment, starting at the first <h2>.`
  );
}

export function reviewAsk(seq: number, chapterName: string, docNames: string[], unverified: string[]): string {
  return (
    `/sheet Review mode. Review the section for chapter ${seq} in review-ch${seq}.html. Its sources are the chapter file ${chapterName}` +
    (docNames.length ? ` and ${docNames.join(", ")} (use only what belongs to chapter ${seq})` : "") +
    `. ` +
    (unverified.length ? `These numbers in the section are not in the sources; check each: ${unverified.slice(0, 30).join(", ")}. ` : "") +
    `Follow the review section of the /sheet command. Reply with only a JSON object and nothing else, of the form {"issues":[{"kind":"wrong|unsupported|missing|unclear","where":"a short exact quote from the section","fix":"what the sources say"}]}. An empty list means the section is correct and complete.`
  );
}

export function fixAsk(problems: string[]): string {
  return (
    `The app found these problems: ${problems.slice(0, 12).map((v) => v.slice(0, 240)).join("; ")}. ` +
    `Fix exactly these, change nothing else, and reply with one NOTE: line and the complete corrected fragment, starting at the first <h2>.`
  );
}

/** The edit conversation so far, as the step's conversation.txt. */
export function conversationText(history: SheetMessage[]): string {
  return history.slice(-12).map((m) => `${m.role === "user" ? "Reader" : "You"}: ${m.text}`).join("\n\n") || "(none)";
}

export function sheetNote(reply: string): string | undefined {
  const head = reply.slice(0, Math.max(0, reply.search(/<h2[\s>]/)));
  return /NOTE:\s*([^\n]+)/i.exec(head)?.[1]?.trim().slice(0, 600);
}

/** A review's findings out of its JSON reply; null when it can't be read. */
export function parseIssues(reply: string): string[] | null {
  const a = reply.indexOf("{");
  const b = reply.lastIndexOf("}");
  if (a === -1 || b <= a) return null;
  try {
    const parsed = JSON.parse(reply.slice(a, b + 1));
    if (!Array.isArray(parsed?.issues)) return null;
    return parsed.issues
      .filter((x: any) => x && typeof x === "object")
      .map((x: any) => `${String(x.kind ?? "issue")}: "${String(x.where ?? "").slice(0, 160)}" → ${String(x.fix ?? "").slice(0, 300)}`);
  } catch {
    return null;
  }
}

// --- the stored meta -------------------------------------------------------------

/** A sheet's meta as a step finds it: the stored one over a fresh one, older shapes included. */
export function sheetMetaOf(stored: Partial<SheetMeta> | null | undefined, spec: SheetSpec): SheetMeta {
  const fresh: SheetMeta = { spec, review: { reviewed: [], issues: {} }, checks: [], pending: [], messages: [] };
  if (!stored) return fresh;
  return { ...fresh, ...stored, spec: stored.spec ?? spec, review: reviewOf(stored as SheetMeta) };
}

/** After a chapter is written: its review starts again, and the last one says what was done. */
export function metaAfterWrite(
  m: SheetMeta,
  o: { spec: SheetSpec; seq: number; rest: number[]; checks: string[]; notes: string[]; at: string }
): SheetMeta {
  const review = reviewOf(m);
  return {
    ...m,
    spec: o.spec,
    pending: o.rest,
    checks: o.checks,
    review: { reviewed: review.reviewed.filter((n) => n !== o.seq), issues: { ...review.issues, [o.seq]: [] } },
    messages: o.rest.length
      ? m.messages
      : [
          ...m.messages,
          {
            role: "assistant",
            text: o.notes.length ? o.notes.join("\n") : `Wrote chapters ${o.spec.from} to ${o.spec.to}.`,
            at: o.at,
          },
        ],
  };
}

/** After an edit: new sources kept, changed chapters need reviewing again, the exchange recorded. */
export function metaAfterEdit(
  m: SheetMeta,
  o: { addRefs: SourceRef[]; open: string[]; changed: number[]; request: string; requestAt: string; note?: string; at: string }
): SheetMeta {
  const review = reviewOf(m);
  const extra = [...(m.spec.extra ?? [])];
  for (const r of o.addRefs) if (!extra.some((e) => e.kind === r.kind && e.id === r.id)) extra.push(r);
  return {
    ...m,
    spec: { ...m.spec, extra },
    checks: o.open,
    review: {
      reviewed: review.reviewed.filter((n) => !o.changed.includes(n)),
      issues: Object.fromEntries(Object.entries(review.issues).filter(([k]) => !o.changed.includes(Number(k)))),
    },
    messages: [
      ...m.messages,
      { role: "user", text: o.request, at: o.requestAt },
      { role: "assistant", text: o.note || "Done.", at: o.at },
    ],
  };
}

/** After one chapter is reviewed: its findings, and the last one sums up. */
export function metaAfterReview(
  m: SheetMeta,
  o: { seq: number; issues: string[]; count: number; total: number; last: boolean; at: string }
): SheetMeta {
  const review = reviewOf(m);
  return {
    ...m,
    review: {
      reviewed: [...new Set([...review.reviewed, o.seq])].sort((a, b) => a - b),
      issues: { ...review.issues, [o.seq]: o.issues },
    },
    messages: o.last
      ? [
          ...m.messages,
          {
            role: "assistant",
            text: o.total
              ? `Reviewed ${o.count} chapter(s) against the sources: ${o.total} finding(s), listed with the checks.`
              : `Reviewed ${o.count} chapter(s) against the sources: nothing to fix.`,
            at: o.at,
          },
        ]
      : m.messages,
  };
}
