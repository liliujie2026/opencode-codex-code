/**
 * 定义 read_file 的工具描述和执行函数。模型通过描述了解参数与大小限制，
 * Agent 在收到调用后执行 readFile，依次检查参数、路径、目录项和文件内容。
 */

import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

// 工具返回的文本会参加下一次模型请求。按 16 KiB 的字节上限限制单次读取，
// 可以控制一次工具结果占用的内存和消息体积。
const MAX_BYTES = 16 * 1024;

/**
 * 发给模型的 Chat Completions 工具定义。
 * name 是模型发起调用时使用的名称，description 描述适用场景和读取限制。
 * parameters 指导模型如何构造 JSON 参数，readFile 在访问磁盘前仍会校验实际收到的值。
 */
export const readFileTool = {
  type: "function",
  function: {
    name: "read_file",
    description: `Read a UTF-8 text file in the current workspace, up to ${MAX_BYTES} bytes.`,
    // JSON Schema 声明参数是对象，必须含字符串 path，并把属性范围限制为这一项。
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Path relative to the workspace." } },
      required: ["path"],
      additionalProperties: false,
    },
  },
};

/**
 * 成功对象保留模型原来传入的相对路径和解码后的文本，便于模型引用文件。
 * 失败对象含有 error，Agent 会把它作为同一次工具调用的结果回传。
 */
export type ReadFileResult = { path: string; text: string } | { error: string };

/**
 * 读取工作区内大小受限的 UTF-8 普通文件。
 *
 * @param root 由 Agent 传入的工作区绝对路径。
 * @param input 对工具参数做 JSON 解析后得到的值，预期含有字符串 path。
 * @returns 文件路径和文本。参数、路径、大小检查或读取失败时返回含 error 字段的对象。
 */
export async function readFile(root: string, input: unknown): Promise<ReadFileResult> {
  // JSON 可以解析成不同类型。先确认 input 是可访问的对象，且包含字符串 path，
  // 这样后面的路径处理函数才会收到预期的数据。
  if (!input || typeof input !== "object" || !("path" in input) || typeof input.path !== "string") {
    return { error: "Expected a path string." };
  }
  const path = input.path;
  // trim 用来判空，后续仍使用原路径，以保留文件名里的空格。
  // 工具只接受相对路径。Windows 上的冒号还可用于盘符相对路径和备用数据流。
  if (!path.trim() || isAbsolute(path) || (process.platform === "win32" && path.includes(":"))) {
    return { error: "Use a non-empty path relative to the workspace." };
  }

  // resolve 以 root 拼出目标并处理 . 与 ..，relative 再计算该目标相对 root 的位置。
  // 结果的第一段为 .. 或结果本身为绝对路径时，目标落在工作区外。
  const localPath = relative(root, resolve(root, path));
  if (localPath === ".." || localPath.startsWith(`..${sep}`) || isAbsolute(localPath)) {
    return { error: "The path is outside the workspace." };
  }
  // 目标就是工作区根目录时，relative 返回空字符串。读取需要一个具体文件。
  if (!localPath) return { error: "Expected a file path." };

  // sep 给出当前平台的路径分隔符，用来拆出待检查的各级目录项。
  const parts = localPath.split(sep);
  // Windows 打开文件时可能忽略路径段末尾的点或空格。
  // 拒绝这类路径，以免字符串检查和实际打开的文件使用不同的路径含义。
  if (process.platform === "win32" && parts.some((part) => /[. ]$/.test(part))) {
    return { error: "Windows path segments must not end in a dot or space." };
  }

  // 从 root 开始逐段构造目标路径，info 保存当前目录项的元数据。
  // lstat 能查看链接本身，所以即使链接位于中间目录，也能在继续向下前识别它。
  let target = root;
  let info: Stats | undefined;
  for (const part of parts) {
    target = join(target, part);
    // 文件不存在、目录不可访问等情况统一转成工具错误，供模型在下一轮处理。
    info = await lstat(target).catch(() => undefined);
    if (!info) return { error: "File is missing or unreadable." };
    // 遇到符号链接（包括 Windows 目录联接）即停止，避免沿链接读到另一个位置。
    if (info.isSymbolicLink()) return { error: "Symbolic links are disabled for read_file." };
  }
  // 循环结束时，info 对应最终目标。用 isFile 筛出普通文件，在读取前拦截已超限的文件。
  if (!info?.isFile()) return { error: "Expected a readable regular file." };
  if (info.size > MAX_BYTES) return { error: `File exceeds ${MAX_BYTES} bytes.` };

  try {
    // 分片读取最多 MAX_BYTES + 1 字节。如果文件在元数据检查后变大，
    // 额外的这一个字节可以用于判定超限，避免把截断的内容当成完整结果。
    const bytes = await Bun.file(target).slice(0, MAX_BYTES + 1).bytes();
    if (bytes.length > MAX_BYTES) return { error: `File exceeds ${MAX_BYTES} bytes.` };
    // NUL 字节用于初步筛查二进制内容。TextDecoder 的 fatal 选项会让无效的 UTF-8 字节序列触发异常。
    if (bytes.includes(0)) return { error: "Expected a UTF-8 text file." };
    return { path, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    // 读取或解码出错时返回 error 对象，Agent 可以继续消费这次工具结果。
    return { error: "Could not read the file as UTF-8 text." };
  }
}
