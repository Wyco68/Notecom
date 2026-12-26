// A Notecom document as Markdown, for agents that build something else from
// it (a report, slides): the lesson contract's tags only, so a handful of
// rules cover it. Nothing is dropped: tables stay tables, callouts stay
// quotes, pictures keep their alt text, caption and stored address.

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decode = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (e) => ENTITIES[e]);
const inline = (s: string) =>
  decode(
    s
      .replace(/<strong>([\s\S]*?)<\/strong>/g, "**$1**")
      .replace(/<em>([\s\S]*?)<\/em>/g, "*$1*")
      .replace(/<code>([\s\S]*?)<\/code>/g, "`$1`")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\s+/g, " ")
    .trim();

function table(html: string): string {
  const rows = [...html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)].map((r) =>
    [...r[1].matchAll(/<t[hd]>([\s\S]*?)<\/t[hd]>/g)].map((c) => inline(c[1]).replace(/\|/g, "\\|"))
  );
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
  return [line(rows[0]), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
}

export function htmlToMarkdown(html: string, base = ""): string {
  const blocks: string[] = [];
  const re =
    /<(h[1-3])>([\s\S]*?)<\/\1>|<p>([\s\S]*?)<\/p>|<(ul|ol)>([\s\S]*?)<\/\4>|<table>([\s\S]*?)<\/table>|<blockquote>([\s\S]*?)<\/blockquote>|<pre><code>([\s\S]*?)<\/code><\/pre>|<figure>\s*<img\s([^>]*)>\s*<figcaption>([\s\S]*?)<\/figcaption>\s*<\/figure>|<div class="(mermaid|viz-[a-z-]+)">([\s\S]*?)<\/div>/g;
  for (const m of html.matchAll(re)) {
    if (m[1]) blocks.push(`${"#".repeat(Number(m[1][1]))} ${inline(m[2])}`);
    else if (m[3] !== undefined) blocks.push(inline(m[3]));
    else if (m[4]) {
      const items = [...m[5].matchAll(/<li>([\s\S]*?)<\/li>/g)];
      blocks.push(items.map((li, i) => `${m[4] === "ol" ? `${i + 1}.` : "-"} ${inline(li[1])}`).join("\n"));
    } else if (m[6]) blocks.push(table(m[6]));
    else if (m[7]) blocks.push(`> ${inline(m[7])}`);
    else if (m[8] !== undefined) blocks.push("```\n" + decode(m[8]).trim() + "\n```");
    else if (m[9]) {
      const src = /\bsrc="([^"]*)"/.exec(m[9])?.[1] ?? "";
      const alt = decode(/\balt="([^"]*)"/.exec(m[9])?.[1] ?? "");
      blocks.push(`![${alt}](${src.startsWith("/") ? base + src : src})\n*${inline(m[10])}*`);
    } else if (m[11]) blocks.push(`\`\`\`${m[11] === "mermaid" ? "mermaid" : `json ${m[11]}`}\n${decode(m[12]).trim()}\n\`\`\``);
  }
  return blocks.join("\n\n");
}
