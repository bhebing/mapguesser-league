import { readFileSync } from "node:fs";

/**
 * The text of a file in public/. Imported as a macro, so it runs while the code
 * is bundled and the text ends up inside a compiled binary.
 */
export function publicFile(name) {
  return readFileSync(new URL(`../public/${name}`, import.meta.url), "utf8");
}
