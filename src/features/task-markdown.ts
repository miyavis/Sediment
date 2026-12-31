/** Yield original positions, excluding YAML and fenced examples. Never use a rendered offset for a write target. */
export function* taskMarkdownLines(markdown: string): Generator<{line: string; number: number}> {
  let fence = "", frontmatter = false;

  const lines = markdown.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!index && line.replace(/^\uFEFF/, "").trim() === "---") { frontmatter = true; continue; }
    if (frontmatter) { if (/^(---|\.\.\.)\s*$/.test(line)) frontmatter = false; continue; }
    if (fence) {
      const close = line.match(/^\s*(`+|~+)\s*$/);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = "";
      continue;
    }
    const start = line.match(/^\s*(`{3,}|~{3,})/);
    if (start) { fence = start[1]; continue; }
    yield { line, number: index + 1 };
  }
}
