import { readFileSync, writeFileSync } from "node:fs";
const at = path => new URL("../" + path, import.meta.url);
const css = ["base","shell","review","surfaces","workspace"].map(name =>
  readFileSync(at("src/styles/" + name + ".css"), "utf8").trimEnd()).join("\n\n") + "\n";
writeFileSync(at("styles.css"), css);
