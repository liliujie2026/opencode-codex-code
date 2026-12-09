// read_file 工具声明了模型可以传入的参数，并在工作区内读取文本文件。

import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

// 工具结果会进入下一次模型请求，因此给单次读取设置 16 KiB 的上限。
const MAX_BYTES = 16 * 1024;

/** 暴露给模型的函数工具定义，parameters 是描述输入形状的 JSON Schema。 */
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

/** 成功时返回请求的路径和文本，失败时返回可供模型调整请求的原因。 */
export type ReadFileResult = { path: string; text: string } | { error: string };

/** 校验模型给出的相对路径，并读取工作区中的 UTF-8 普通文件。 */
export async function readFile(root: string, input: unknown): Promise<ReadFileResult> {
  // 模型传来的字段可能缺失或类型不符，使用路径之前先检查其类型。
  if (!input || typeof input !== "object" || !("path" in input) || typeof input.path !== "string") {
    return { error: "Expected a path string." };
  }
  const path = input.path;
  // 限制为相对路径。Windows 上的冒号还可用于盘符相对路径和备用数据流。
  if (!path.trim() || isAbsolute(path) || (process.platform === "win32" && path.includes(":"))) {
    return { error: "Use a non-empty path relative to the workspace." };
  }

  // 先解析路径，再计算它相对根目录的位置，以识别上级目录和跨盘路径。
  const localPath = relative(root, resolve(root, path));
  if (localPath === ".." || localPath.startsWith(`..${sep}`) || isAbsolute(localPath)) {
    return { error: "The path is outside the workspace." };
  }
  if (!localPath) return { error: "Expected a file path." };

  const parts = localPath.split(sep);
  // Windows 可能规范化路径段末尾的点或空格，拒绝这些写法以保持路径含义一致。
  if (process.platform === "win32" && parts.some((part) => /[. ]$/.test(part))) {
    return { error: "Windows path segments must not end in a dot or space." };
  }

  // 逐级用 lstat 检查目录项，可以在进入符号链接或目录联接之前发现它们。
  let target = root;
  let info: Stats | undefined;
  for (const part of parts) {
    target = join(target, part);
    info = await lstat(target).catch(() => undefined);
    if (!info) return { error: "File is missing or unreadable." };
    if (info.isSymbolicLink()) return { error: "Symbolic links are disabled for read_file." };
  }
  // 用最终目录项的元数据确认它是普通文件，并在读取前检查文件大小。
  if (!info?.isFile()) return { error: "Expected a readable regular file." };
  if (info.size > MAX_BYTES) return { error: `File exceeds ${MAX_BYTES} bytes.` };

  try {
    // 多读一个字节，以发现文件在大小检查后增长并超出限制的情况。
    const bytes = await Bun.file(target).slice(0, MAX_BYTES + 1).bytes();
    if (bytes.length > MAX_BYTES) return { error: `File exceeds ${MAX_BYTES} bytes.` };
    // 以 NUL 字节筛查二进制内容，并让无效的 UTF-8 编码触发读取错误。
    if (bytes.includes(0)) return { error: "Expected a UTF-8 text file." };
    return { path, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { error: "Could not read the file as UTF-8 text." };
  }
}
