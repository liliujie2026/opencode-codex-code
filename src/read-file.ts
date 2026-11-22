import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const MAX_BYTES = 16 * 1024;

export const readFileTool = {
  type: "function",
  function: {
    name: "read_file",
    description: `Read a UTF-8 text file in the current workspace, up to ${MAX_BYTES} bytes.`,
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Path relative to the workspace." } },
      required: ["path"],
      additionalProperties: false,
    },
  },
};

export type ReadFileResult = { path: string; text: string } | { error: string };

export async function readFile(root: string, input: unknown): Promise<ReadFileResult> {
  if (!input || typeof input !== "object" || !("path" in input) || typeof input.path !== "string") {
    return { error: "Expected a path string." };
  }
  const path = input.path;
  if (!path.trim() || isAbsolute(path) || (process.platform === "win32" && path.includes(":"))) {
    return { error: "Use a non-empty path relative to the workspace." };
  }

  const localPath = relative(root, resolve(root, path));
  if (localPath === ".." || localPath.startsWith(`..${sep}`) || isAbsolute(localPath)) {
    return { error: "The path is outside the workspace." };
  }
  if (!localPath) return { error: "Expected a file path." };

  const parts = localPath.split(sep);
  if (process.platform === "win32" && parts.some((part) => /[. ]$/.test(part))) {
    return { error: "Windows path segments must not end in a dot or space." };
  }

  let target = root;
  let info: Stats | undefined;
  for (const part of parts) {
    target = join(target, part);
    info = await lstat(target).catch(() => undefined);
    if (!info) return { error: "File is missing or unreadable." };
    if (info.isSymbolicLink()) return { error: "Symbolic links are disabled for read_file." };
  }
  if (!info?.isFile()) return { error: "Expected a readable regular file." };
  if (info.size > MAX_BYTES) return { error: `File exceeds ${MAX_BYTES} bytes.` };

  try {
    const bytes = await Bun.file(target).slice(0, MAX_BYTES + 1).bytes();
    if (bytes.length > MAX_BYTES) return { error: `File exceeds ${MAX_BYTES} bytes.` };
    if (bytes.includes(0)) return { error: "Expected a UTF-8 text file." };
    return { path, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { error: "Could not read the file as UTF-8 text." };
  }
}
