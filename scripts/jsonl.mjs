/**
 * 逐行解析子进程 stdout 里的 JSON-RPC 消息。
 * 任何一行不是合法 JSON 都必须带行号与原文抛错：裸 JSON.parse 的 SyntaxError
 * 只会说「Unexpected token」，排查时既不知道是第几行、也不知道桥接脚本打印了什么。
 */
export function parseJsonLines(stdout) {
  const lines = String(stdout ?? "")
    .trim()
    .split("\n")
    .filter(Boolean);
  const parsed = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    try {
      parsed.push(JSON.parse(line));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`第 ${index + 1} 行不是合法 JSON：${line.slice(0, 200)}（${reason}）`);
    }
  }
  return parsed;
}
