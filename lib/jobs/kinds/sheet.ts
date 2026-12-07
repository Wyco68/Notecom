// Cheatsheet steps written by a web service: write (one chapter per step),
// edit (the whole sheet once), review (one chapter per step). The prompts,
// checks and meta changes are shared with the CLI's (lib/sheet/sections.ts);
// what differs is that the files are attached to the message instead of
// named by path, and that each step saves straight away — the worker already
// holds the reader's session, so there is no "ready, waiting for the client"
// stage. The Go generator (tools/generator/internal/worker/sheet.go) is the
// same steps on the VPS.

import { readFile, rm } from "fs/promises";
import path from "path";
import { extractSheet, sheetMarkupIssues } from "@/lib/generate/validate";
import { saveSheetVersion } from "@/lib/generate/save";
import { sheetSystemPrompt } from "@/lib/generate/template";
import { type SheetMessage, type SheetSpec, type SourceRef } from "@/lib/sheet/layout";
import { plainText, sourceIssues } from "@/lib/sheet/sources";
import {
  blockPerLine,
  changedSections,
  chapterAsk,
  chapterBudget,
  chapterChecks,
  conversationText,
  editAsk,
  fixAsk,
  metaAfterEdit,
  metaAfterReview,
  metaAfterWrite,
  parseIssues,
  reviewAsk,
  sectionsOf,
  sheetChecks,
  sheetNote,
  withSection,
} from "@/lib/sheet/sections";
import { writeSheetInputs } from "@/lib/sheet/inputs";
import { sourceParts } from "@/lib/ai/source";
import type { Part } from "@/lib/ai/core";
import { loadDoc } from "@/lib/vault/store";
import { readUpload, type Upload } from "../queue";
import { converse, fileBlock, type Check } from "../converse";
import type { JobContext } from "../context";

interface Sources {
  chapters: Array<{ seq: number; path: string; name: string; raw: string; text: string }>;
  docs: Array<{ ref: SourceRef; path: string; name: string; raw: string; text: string }>;
  uploads: string[];
  uploadParts: Part[];
  cleanup: () => Promise<void>;
}

async function loadSources(folder: string, spec: SheetSpec, uploads: Upload[]): Promise<Sources> {
  const inputs = await writeSheetInputs(folder, spec.from, spec.to, spec.extra ?? []);
  if (!inputs) throw new Error("the sheet's lessons are no longer in the folder");
  const read = async (p: string) => {
    const raw = await readFile(p, "utf8");
    return { path: p, name: path.basename(p), raw, text: plainText(raw) };
  };
  const chapters = await Promise.all(inputs.chapters.map(async (c) => ({ seq: c.seq, ...(await read(c.path)) })));
  const docs = await Promise.all(inputs.docs.map(async (d) => ({ ref: d.ref, ...(await read(d.path)) })));
  const uploadParts: Part[] = [];
  for (const u of uploads) {
    const { parts } = await sourceParts(await readUpload(u));
    uploadParts.push({ kind: "text", text: `Uploaded source "${u.name}":` }, ...parts);
  }
  return {
    chapters,
    docs,
    uploads: uploads.map((u) => u.name),
    uploadParts,
    cleanup: () => rm(inputs.dir, { recursive: true, force: true }).catch(() => {}),
  };
}

function sourceBlocks(src: Sources, chapters = src.chapters): Part[] {
  return [
    ...chapters.map((c) => fileBlock(c.name, c.raw)),
    ...src.docs.map((d) => fileBlock(d.name, d.raw)),
    ...src.uploadParts,
  ];
}

function sheetCheck(check: (html: string) => string[]): (reply: string) => Check<{ html: string; note?: string }> {
  return (reply) => {
    const html = extractSheet(reply);
    if (!html) return { problems: ["no cheatsheet came back — reply with one NOTE: line and the fragment, starting at the first <h2>"] };
    const open = check(html);
    return open.length ? { problems: open } : { ok: { html, note: sheetNote(reply) } };
  };
}

/** A reply that never passed every check may still be saved — if its markup is safe. */
function settle(ctx: JobContext, outcome: Awaited<ReturnType<typeof converse<{ html: string; note?: string }>>>) {
  if (outcome.kind === "accepted") return { html: outcome.value.html, note: outcome.value.note, open: [] as string[] };
  if (outcome.kind === "exhausted") {
    const html = extractSheet(outcome.reply);
    if (!html || sheetMarkupIssues(html).length) {
      ctx.fail("The markup still breaks the allowlist after two fixes, so nothing of this part is saved.");
      return null;
    }
    ctx.say(`Saving it with ${outcome.problems.length} open check(s) — they are listed with the sheet.`);
    return { html, note: sheetNote(outcome.reply), open: outcome.problems };
  }
  if (outcome.kind === "cut") ctx.fail("The reply hit the model's output limit and was cut off. Try a model with a larger output limit.");
  return null;
}

// --- write -----------------------------------------------------------------------

export async function sheetWriteStep(ctx: JobContext): Promise<void> {
  const folder: string = ctx.job.params.folder;
  const spec: SheetSpec = ctx.job.params.spec;
  const order: number[] = ctx.job.params.order;
  const uploads: Upload[] = ctx.job.params.uploads ?? [];
  const i: number = ctx.state.i ?? 0;
  const docKey: string | undefined = ctx.state.docKey ?? ctx.job.params.docKey;
  const seq = order[i];

  const src = await loadSources(folder, spec, uploads);
  try {
    const ch = src.chapters.find((c) => c.seq === seq);
    if (!ch) {
      ctx.say(`Chapter ${seq} is no longer in the folder — skipped.`);
      ctx.state.i = i + 1;
      if (ctx.state.i >= order.length) await finishWrite(ctx, folder, docKey, uploads);
      return;
    }
    if (ctx.state.announced !== i) {
      ctx.state.announced = i;
      ctx.say(`Writing chapter ${seq} (${i + 1} of ${order.length}).`);
    }
    const budget = chapterBudget(spec, ch.text, src.chapters.map((c) => c.text));
    const docTexts = src.docs.map((d) => d.text);

    const outcome = await converse(ctx, "write", {
      system: sheetSystemPrompt(),
      first: async () => [...sourceBlocks(src, [ch]), { kind: "text", text: chapterAsk(spec, seq, ch.name, src, budget) }],
      check: sheetCheck((html) => chapterChecks(html, seq, ch.text, docTexts, src.uploads.length > 0, budget)),
      fix: fixAsk,
    });
    if (outcome.kind === "retry") {
      ctx.say(`Checks failed — asking ${ctx.label} to fix it (round ${ctx.state.write.round + 1} of 3).`);
      return;
    }
    const part = settle(ctx, outcome);
    if (!part) {
      ctx.say(i > 0 || docKey ? `Stopped at chapter ${seq}. What was written before it is saved — use Continue writing on the sheet.` : `Stopped at chapter ${seq}; nothing was saved yet.`);
      return;
    }

    const current = docKey ? (await loadDoc(folder, docKey, "sheet")).html : "";
    const html = withSection(current, seq, part.html);
    const rest = order.slice(i + 1);
    const notes: string[] = [...(ctx.state.notes ?? []), ...(part.note ? [`Chapter ${seq}: ${part.note}`] : [])];
    const checks = sheetChecks(spec, src, html, rest);
    const saved = await saveSheetVersion(folder, docKey, html, spec, (m) =>
      metaAfterWrite(m, { spec, seq, rest, checks, notes, at: new Date().toISOString() })
    );
    ctx.state.docKey = saved.id;
    ctx.state.notes = notes;
    ctx.state.i = i + 1;
    ctx.result = saved;
    ctx.say(`Saved chapter ${seq}${rest.length ? `; ${rest.length} to go` : ""}.`);
    if (!rest.length) await finishWrite(ctx, folder, saved.id, uploads, saved.title);
  } finally {
    await src.cleanup();
  }
}

async function finishWrite(ctx: JobContext, folder: string, docKey: string | undefined, uploads: Upload[], title?: string) {
  if (!docKey) {
    ctx.fail("No chapter could be written; nothing was saved.");
    return;
  }
  ctx.done({ id: docKey, title: title ?? ctx.result?.title ?? "Cheatsheet" }, `Cheatsheet written in "${folder}".`);
}

// --- edit --------------------------------------------------------------------------

export async function sheetEditStep(ctx: JobContext): Promise<void> {
  const folder: string = ctx.job.params.folder;
  const docKey: string = ctx.job.params.docKey;
  const request: string = ctx.job.params.request;
  const history: SheetMessage[] = ctx.job.params.history ?? [];
  const addRefs: SourceRef[] = ctx.job.params.addRefs ?? [];
  const uploads: Upload[] = ctx.job.params.uploads ?? [];
  const stored = await loadDoc(folder, docKey, "sheet");
  const spec: SheetSpec = { ...ctx.job.params.spec, extra: [...(ctx.job.params.spec.extra ?? []), ...addRefs.filter((r) => !(ctx.job.params.spec.extra ?? []).some((e: SourceRef) => e.kind === r.kind && e.id === r.id))] };
  const before: string = ctx.state.before ?? stored.html;
  ctx.state.before = before;

  const src = await loadSources(folder, spec, uploads);
  try {
    if (!ctx.state.started) {
      ctx.state.started = true;
      ctx.say("Editing the cheatsheet…");
    }
    const outcome = await converse(ctx, "edit", {
      system: sheetSystemPrompt(),
      first: async () => [
        fileBlock("current-sheet.html", blockPerLine(before)),
        fileBlock("request.txt", request),
        fileBlock("conversation.txt", conversationText(history)),
        ...sourceBlocks(src),
        { kind: "text", text: editAsk(spec, src) },
      ],
      check: sheetCheck((html) => sheetChecks(spec, src, html)),
      fix: fixAsk,
    });
    if (outcome.kind === "retry") {
      ctx.say(`Checks failed — asking ${ctx.label} to fix it (round ${ctx.state.edit.round + 1} of 3).`);
      return;
    }
    const result = settle(ctx, outcome);
    if (!result) return;

    const changed = changedSections(before, result.html);
    const saved = await saveSheetVersion(folder, docKey, result.html, spec, (m) =>
      metaAfterEdit(m, {
        addRefs,
        open: result.open,
        changed,
        request,
        requestAt: ctx.job.created_at,
        note: result.note,
        at: new Date().toISOString(),
      })
    );
    ctx.done(saved, `Saved the change (${changed.length ? `chapter(s) ${changed.join(", ")}` : "no section changed"}).`);
  } finally {
    await src.cleanup();
  }
}

// --- review --------------------------------------------------------------------------

export async function sheetReviewStep(ctx: JobContext): Promise<void> {
  const folder: string = ctx.job.params.folder;
  const docKey: string = ctx.job.params.docKey;
  const spec: SheetSpec = ctx.job.params.spec;
  const order: number[] = ctx.job.params.order;
  const i: number = ctx.state.i ?? 0;
  const seq = order[i];
  const stored = await loadDoc(folder, docKey, "sheet");
  const section = sectionsOf(stored.html).get(seq);

  const src = await loadSources(folder, spec, []);
  try {
    const ch = src.chapters.find((c) => c.seq === seq);
    let issues: string[];
    if (!ch) issues = [`missing: chapter ${seq}'s lesson is no longer in the folder, so it can't be checked`];
    else if (!section) issues = [`missing: the sheet has no section for chapter ${seq}`];
    else {
      ctx.say(`Reviewing chapter ${seq} (${i + 1} of ${order.length}).`);
      const unverified = sourceIssues(section, [], true, [ch.text, ...src.docs.map((d) => d.text)]).unverified;
      const result = await ctx.ask(sheetSystemPrompt(), [
        {
          role: "user",
          parts: [
            fileBlock(`review-ch${seq}.html`, blockPerLine(section)),
            fileBlock(ch.name, ch.raw),
            ...src.docs.map((d) => fileBlock(d.name, d.raw)),
            { kind: "text", text: reviewAsk(seq, ch.name, src.docs.map((d) => d.name), unverified) },
          ],
        },
      ]);
      const parsed = parseIssues(result.text);
      if (!parsed) {
        if (!ctx.state.retried) {
          ctx.state.retried = true;
          ctx.say("The review answered in a shape that can't be read — asking again.");
          return;
        }
        ctx.fail(`The review stopped at chapter ${seq}.${i > 0 ? " The chapters before it are saved — run the review again to continue." : ""}`);
        return;
      }
      ctx.state.retried = false;
      issues = parsed;
    }

    const total = (ctx.state.total ?? 0) + issues.length;
    const last = i === order.length - 1;
    ctx.say(`Chapter ${seq}: ${issues.length ? `${issues.length} finding(s): ${issues.join("; ")}` : "nothing to fix"}.`);
    const saved = await saveSheetVersion(folder, docKey, null, spec, (m) =>
      metaAfterReview(m, { seq, issues, count: order.length, total, last, at: new Date().toISOString() })
    );
    ctx.state.i = i + 1;
    ctx.state.total = total;
    ctx.result = saved;
    if (last) ctx.done(saved, "Review finished — findings are with the sheet.");
  } finally {
    await src.cleanup();
  }
}
