// Lecture files on this machine: finding the ones a request is about, and
// reading one in full.
//
// Reading never summarises. A file is converted to Markdown with markitdown
// (the converter the app's /lect runs use) and handed back verbatim, split
// into parts at slide/page boundaries only so each part fits one tool result.
// Its pictures are pulled out with the app's own extractor
// (lib/generate/media.ts) into a staging folder, under the names a lesson
// uses for them; saving a lesson uploads the ones it places.

import { execFile } from "child_process";
import { createHash } from "crypto";
import { existsSync } from "fs";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";
import { extractSlideImages, imageIndex, readZip, type SlideImage } from "@/lib/generate/media";
import { convertLegacyOffice, isLegacyOffice } from "@/lib/generate/convert";

const run = promisify(execFile);

export const DOWNLOADS = process.env.NOTECOM_SOURCES_DIR ?? path.join(os.homedir(), "Downloads");
const STAGING = path.join(process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"), "notecom-mcp", "sources");

const LECTURE_EXT = new Set([".pdf", ".pptx", ".ppt", ".docx", ".doc", ".md", ".txt", ".xlsx", ".xls"]);
const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "Telegram Desktop", "__pycache__"]);
const MAX_DEPTH = 4;
const MAX_FILES = 2000;
/** One part of a converted file: about 10k tokens, well inside a tool result. */
export const PART_CHARS = 40_000;

// --- finding ------------------------------------------------------------------

const STOP = new Set(["a", "an", "and", "the", "of", "for", "to", "in", "on", "notes", "note", "lesson", "lessons", "generate", "lecture", "lectures", "slides", "my", "all", "course", "class"]);

function words(s: string): string[] {
  return s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** "information systems" → "is"; "human computer interaction" → "hci". */
function acronym(terms: string[]): string | null {
  return terms.length >= 2 ? terms.map((t) => t[0]).join("") : null;
}

const ORDER_RE = /(?:^|[^a-z])(?:lecture|lect|lec|week|wk|chapter|chap|ch|unit|module|mod|topic|lesson|session|part|class|l|w|c)\s*[-_.#]?\s*(\d{1,3})(?!\d)/i;

/** The chapter/week/lecture number a file name carries, or null. */
export function orderOf(name: string): number | null {
  const stem = name.replace(/\.[^.]+$/, "");
  const m = ORDER_RE.exec(stem);
  if (m) return Number(m[1]);
  const bare = /(?:^|[\s_-])(\d{1,2})(?:[\s_-]|$)/.exec(stem);
  return bare && Number(bare[1]) > 0 ? Number(bare[1]) : null;
}

/** Name with version noise removed, to spot the same deck saved twice. */
function variantKey(name: string): string {
  return name
    .replace(/\.[^.]+$/, "")
    .replace(/\.(pptx?|docx?)$/i, "")
    .toLowerCase()
    .replace(/\s*\(\d+\)/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(?:copy|final|submission|submitted|draft|v\d+)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function walk(root: string): Promise<string[]> {
  const out: string[] = [];
  async function go(dir: string, depth: number) {
    if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) await go(full, depth + 1);
      } else if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (LECTURE_EXT.has(ext) || IMAGE_EXT.has(ext)) out.push(full);
      }
    }
  }
  await go(root, 0);
  return out;
}

const peekCache = new Map<string, string>();

/** The first few pages' text, cheaply — enough to tell what a file is about. */
async function peek(file: string): Promise<string> {
  const st = await stat(file);
  const key = `${file}:${st.mtimeMs}`;
  const hit = peekCache.get(key);
  if (hit !== undefined) return hit;
  let text = "";
  const ext = path.extname(file).toLowerCase();
  try {
    if (ext === ".pdf") {
      text = (await run("pdftotext", ["-l", "3", "-q", file, "-"], { timeout: 15_000, maxBuffer: 4 << 20 })).stdout;
    } else if (ext === ".pptx" || ext === ".docx" || ext === ".xlsx") {
      const zip = readZip(await readFile(file));
      const names = [...zip.keys()]
        .filter((n) => /^ppt\/slides\/slide\d+\.xml$|^word\/document\.xml$|^xl\/sharedStrings\.xml$/.test(n))
        .sort((a, b) => Number(/\d+/.exec(a)?.[0] ?? 0) - Number(/\d+/.exec(b)?.[0] ?? 0))
        .slice(0, 4);
      text = names.map((n) => zip.get(n)!().toString("utf8").replace(/<[^>]+>/g, " ")).join(" ");
    } else if (ext === ".md" || ext === ".txt") {
      text = (await readFile(file, "utf8")).slice(0, 6000);
    }
  } catch {
    text = "";
  }
  text = text.replace(/\s+/g, " ").slice(0, 6000);
  peekCache.set(key, text);
  return text;
}

export interface Candidate {
  path: string;
  name: string;
  folder: string;
  order: number | null;
  /** "name": the file or its folder is named for the subject; "content":
   *  only its first pages mention it (a cover page's program name counts) */
  tier: "name" | "content";
  /** how often the subject appears in the first pages */
  hits: number;
  matched: string[];
  size: number;
  modified: string;
  /** other files that look like the same document saved again */
  variants: string[];
}

function count(haystack: string, needle: string): number {
  return haystack.match(new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "g"))?.length ?? 0;
}

const byTeachingOrder = (a: Candidate, b: Candidate) =>
  (a.order ?? 1e9) - (b.order ?? 1e9) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/**
 * Lecture files under `root` about a subject. Files or folders named for it
 * come first, in teaching order (week/chapter/lecture number, then name);
 * files that only mention it in their first pages come after, most mentions
 * first — on their own they are often a different subject's cover page.
 */
export async function findSources(
  query: string,
  root = DOWNLOADS,
  includeImages = false
): Promise<{ named: Candidate[]; mentioned: Candidate[] }> {
  const terms = words(query).filter((w) => !STOP.has(w));
  if (!terms.length) throw new Error("say what the notes are about, e.g. \"information systems\"");
  const acro = acronym(terms);
  const phrase = terms.join(" ");

  const files = (await walk(root)).filter((f) => includeImages || !IMAGE_EXT.has(path.extname(f).toLowerCase()));
  const found: Candidate[] = [];
  for (const file of files) {
    const rel = path.relative(root, file);
    const nameWords = words(rel);
    const nameText = nameWords.join(" ");
    const matched: string[] = [];

    // Every term in the name (or the subject's acronym as a word of it).
    const nameHits = terms.filter((t) => nameWords.some((w) => w === t || (t.length >= 4 && w.startsWith(t))));
    const byName = nameHits.length === terms.length || (acro !== null && nameWords.includes(acro));
    if (byName) matched.push(`name: ${nameHits.length === terms.length ? nameHits.join(" ") : acro!.toUpperCase()}`);

    const content = (await peek(file)).toLowerCase();
    let hits = terms.length > 1 ? count(content, phrase) : count(content, terms[0]);
    if (acro && acro.length >= 3) hits += count(content, acro);
    if (hits) matched.push(`first pages mention it ${hits}×`);
    if (!byName && !hits) continue;

    const st = await stat(file);
    found.push({
      path: file,
      name: path.basename(file),
      folder: path.dirname(rel),
      order: orderOf(path.basename(file)),
      tier: byName ? "name" : "content",
      hits,
      matched,
      size: st.size,
      modified: st.mtime.toISOString().slice(0, 10),
      variants: [],
    });
  }

  // Fold re-saves of one document into one entry: prefer slides over a PDF
  // export (they carry pictures and speaker text), then the newest.
  const rank = (c: Candidate) => ({ ".pptx": 0, ".ppt": 1, ".docx": 2, ".pdf": 3 } as Record<string, number>)[path.extname(c.name).toLowerCase()] ?? 4;
  const groups = new Map<string, Candidate[]>();
  for (const c of found) {
    const key = `${c.folder}|${variantKey(c.name)}`;
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const kept: Candidate[] = [];
  for (const group of groups.values()) {
    group.sort((a, b) => Number(b.tier === "name") - Number(a.tier === "name") || rank(a) - rank(b) || b.modified.localeCompare(a.modified));
    const [best, ...rest] = group;
    best.variants = rest.map((r) => r.path);
    best.hits = Math.max(...group.map((g) => g.hits));
    kept.push(best);
  }

  return {
    named: kept.filter((c) => c.tier === "name").sort(byTeachingOrder),
    mentioned: kept.filter((c) => c.tier === "content").sort((a, b) => b.hits - a.hits || byTeachingOrder(a, b)),
  };
}

// --- reading ------------------------------------------------------------------

export interface Source {
  id: string;
  file: string;
  name: string;
  dir: string;
  markdown: string;
  parts: string[];
  pictures: SlideImage[];
}

function findMarkitdown(): string {
  const candidates = [
    process.env.MARKITDOWN_BIN,
    ...(process.env.PATH ?? "").split(path.delimiter).map((d) => path.join(d, "markitdown")),
    path.join(os.homedir(), ".local/share/uv/tools/markitdown-mcp/bin/markitdown"),
    path.join(os.homedir(), ".local/share/uv/tools/markitdown/bin/markitdown"),
    path.join(os.homedir(), ".local/pipx/venvs/markitdown/bin/markitdown"),
  ].filter(Boolean) as string[];
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error("markitdown is not installed (pip install 'markitdown[all]', or set MARKITDOWN_BIN)");
  return found;
}

/** Splits at slide/page markers, then blank lines; never inside a line. */
export function splitParts(markdown: string, limit = PART_CHARS): string[] {
  if (markdown.length <= limit) return [markdown];
  const blocks = markdown.split(/(?=^<!-- Slide number: \d+ -->)|(?=\f)|(?<=\n\n)/m);
  const parts: string[] = [];
  let cur = "";
  for (const block of blocks) {
    if (cur && cur.length + block.length > limit) {
      parts.push(cur);
      cur = "";
    }
    if (block.length > limit) {
      // One enormous slide or paragraph: cut at line ends.
      for (const line of block.split(/(?<=\n)/)) {
        if (cur && cur.length + line.length > limit) {
          parts.push(cur);
          cur = "";
        }
        cur += line;
      }
    } else cur += block;
  }
  if (cur) parts.push(cur);
  return parts;
}

const sources = new Map<string, Source>();

function sourceId(file: string, mtimeMs: number): string {
  return createHash("sha256").update(`${file}\0${mtimeMs}`).digest("hex").slice(0, 12);
}

/** Converts `file` (once per version of it) and pulls out its pictures. */
export async function openSource(file: string): Promise<Source> {
  const abs = path.resolve(file.replace(/^~(?=$|\/)/, os.homedir()));
  const st = await stat(abs).catch(() => null);
  if (!st?.isFile()) throw new Error(`no such file: ${abs}`);
  const id = sourceId(abs, st.mtimeMs);
  const cached = sources.get(id);
  if (cached) return cached;

  const dir = path.join(STAGING, id);
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.join(dir, "pictures"), { recursive: true });

  // Work on a copy: converting an old .ppt/.doc replaces the file it is given.
  let work = path.join(dir, `source${path.extname(abs).toLowerCase()}`);
  await copyFile(abs, work);
  if (isLegacyOffice(work)) work = await convertLegacyOffice(work, path.basename(abs));

  const ext = path.extname(work).toLowerCase();
  let markdown: string;
  if (IMAGE_EXT.has(ext)) {
    markdown = `(${path.basename(abs)} is a picture, not text: look at it directly at ${abs} and write the lesson from what it shows.)`;
  } else if (ext === ".md" || ext === ".txt") {
    markdown = await readFile(work, "utf8");
  } else {
    const { stdout } = await run(findMarkitdown(), [work], { timeout: 5 * 60_000, maxBuffer: 256 << 20 });
    markdown = stdout;
  }
  if (!markdown.trim()) markdown = "(markitdown found no text in this file: every slide is a picture — read the pictures below.)";

  const pictures = await extractSlideImages(work, path.join(dir, "pictures"));
  const source: Source = { id, file: abs, name: path.basename(abs), dir, markdown, parts: splitParts(markdown), pictures };
  await writeFile(path.join(dir, "source.json"), JSON.stringify({ file: abs, name: source.name, pictures }));
  sources.set(id, source);
  return source;
}

/** A source read earlier, by id — from memory, or the staging folder after a restart. */
export async function sourceById(id: string): Promise<Source | null> {
  if (!/^[0-9a-f]{12}$/.test(id)) return null;
  const hit = sources.get(id);
  if (hit) return hit;
  try {
    const meta = JSON.parse(await readFile(path.join(STAGING, id, "source.json"), "utf8"));
    return { id, file: meta.file, name: meta.name, dir: path.join(STAGING, id), markdown: "", parts: [], pictures: meta.pictures };
  } catch {
    return null;
  }
}

/** Staging copies of files read but never saved, older than a week. */
export async function sweepStaging(maxAgeMs = 7 * 24 * 3600_000) {
  const entries = await readdir(STAGING).catch(() => [] as string[]);
  for (const id of entries) {
    const st = await stat(path.join(STAGING, id)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > maxAgeMs) await rm(path.join(STAGING, id), { recursive: true, force: true });
  }
}

export async function dropSource(id: string) {
  sources.delete(id);
  await rm(path.join(STAGING, id), { recursive: true, force: true });
}

export function pictureList(source: Source): string {
  if (!source.pictures.length) return "No pictures in this file worth offering.";
  return [
    "name\tslide\tsize\tpath (open it with Read to look at it)",
    ...imageIndex(source.pictures)
      .split("\n")
      .map((line, i) => `${line}\t${source.pictures[i].path}`),
  ].join("\n");
}
