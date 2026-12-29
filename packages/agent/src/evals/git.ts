import { execFileSync } from "node:child_process";

/** The current commit, with "+dirty" if there are uncommitted changes. */
export function gitCommit(): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      encoding: "utf8",
    }).trim();
    const dirty =
      execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" })
        .length > 0;
    return dirty ? `${sha}+dirty` : sha;
  } catch {
    return "unknown";
  }
}
