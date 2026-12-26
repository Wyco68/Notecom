// Long text in parts that each fit one tool result: a converted lecture file
// (sources.ts) or a long saved document (library.ts). Shared by both
// transports, so it has no file or process imports.

/** One part: about 10k tokens, well inside a tool result. */
export const PART_CHARS = 40_000;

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
