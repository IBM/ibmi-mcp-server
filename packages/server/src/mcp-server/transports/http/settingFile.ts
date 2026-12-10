/**
 * @fileoverview Reads a file that a setting names.
 * @module src/mcp-server/transports/http/settingFile
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { JsonRpcErrorCode, McpError } from "@/types-global/errors.js";

/**
 * Expands a leading `~` to the home directory so cert/key paths match shell
 * conventions for every caller (pools, OAuth, CLI).
 */
export function expandSettingPath(filePath: string): string {
  if (filePath.startsWith("~/") || filePath === "~") {
    return path.join(homedir(), filePath.slice(1));
  }
  return filePath;
}

/**
 * Reads the file a setting points at.
 *
 * @param name - The environment variable, for the error message.
 * @throws {McpError} `ConfigurationError` naming the variable when the file
 *   cannot be read.
 */
export function readSettingFile(name: string, filePath: string): Buffer {
  const resolved = expandSettingPath(filePath);
  try {
    return readFileSync(resolved);
  } catch (error) {
    throw new McpError(
      JsonRpcErrorCode.ConfigurationError,
      `${name}: cannot read ${resolved} (${(error as NodeJS.ErrnoException).code ?? "unreadable"}). Set ${name} to a file this process can read.`,
    );
  }
}
