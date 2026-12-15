#!/usr/bin/env node
/**
 * Validate IBM i MCP Server YAML tool files against the SQL tools JSON schema,
 * plus the checks the schema can't express (source/toolset references and
 * :param bindings). Mirrors how the server loads YAML: ${VAR} is replaced from
 * the environment inside string values, after parsing.
 *
 * Usage:
 *   node validate-tools.mjs <file-or-dir> [more...] [--schema <path>]
 *   node --env-file=.env validate-tools.mjs tools/my-tools.yaml
 *
 * Exit codes: 0 = valid (warnings allowed), 1 = errors found, 2 = usage/setup error.
 */

import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { resolve, join, extname, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_SCHEMA = join(SCRIPT_DIR, "../assets/sql-tools-config.json");

let Ajv, yaml;
try {
  Ajv = (await import("ajv")).default;
  yaml = await import("js-yaml");
} catch {
  console.error(
    `Missing dependencies (ajv, js-yaml). Run: npm install --prefix "${SCRIPT_DIR}"`,
  );
  process.exit(2);
}

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: { schema: { type: "string", default: DEFAULT_SCHEMA } },
});

if (positionals.length === 0) {
  console.error(
    "Usage: node validate-tools.mjs <file-or-dir> [more...] [--schema <path>]",
  );
  process.exit(2);
}
if (!existsSync(opts.schema)) {
  console.error(`Schema not found: ${opts.schema} (pass --schema <path>)`);
  process.exit(2);
}

const ajv = new Ajv({ allErrors: true, strict: false });
const validateSchema = ajv.compile(
  JSON.parse(readFileSync(opts.schema, "utf8")),
);

function collectYamlFiles(target) {
  const path = resolve(target);
  if (!existsSync(path)) throw new Error(`Path not found: ${target}`);
  if (statSync(path).isFile()) return [path];
  return readdirSync(path, { recursive: true })
    .map((p) => join(path, p))
    .filter((p) => [".yaml", ".yml"].includes(extname(p)) && statSync(p).isFile());
}

// Same substitution the server performs (configParser.interpolateEnvironmentVariables),
// in string values of the parsed document. The server refuses to load a file
// that references an unset variable; here it keeps its ${VAR} placeholder and
// is reported at the end, so a file can be checked without credentials.
// With DB2i_SSH_KEY set, every source connects over SSH and its password is not
// used, so the server also accepts an unset variable in sources.<name>.password.
function interpolate(value, unsetVars, path = []) {
  if (typeof value === "string") {
    const unusedPassword =
      path[0] === "sources" && path[2] === "password" && process.env.DB2i_SSH_KEY;
    return value.replace(/\$\{([^}]+)\}/g, (match, name) => {
      if (process.env[name] !== undefined) return process.env[name];
      if (!unusedPassword) unsetVars.add(name);
      return match;
    });
  }
  if (Array.isArray(value)) {
    return value.map((v, i) => interpolate(v, unsetVars, [...path, String(i)]));
  }
  if (value?.constructor === Object) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, interpolate(v, unsetVars, [...path, k])]),
    );
  }
  return value;
}

function formatAjvError(err) {
  const where = err.instancePath || "(root)";
  if (err.keyword === "additionalProperties") {
    return `${where}: unknown property "${err.params.additionalProperty}"`;
  }
  if (err.keyword === "enum") {
    return `${where}: ${err.message} (${err.params.allowedValues.join(", ")})`;
  }
  return `${where}: ${err.message}`;
}

// Same masking the server applies before it looks for parameter markers
// (sqlTextMask.ts): string literals, delimited identifiers and comments become
// spaces, so offsets in the result match offsets in the statement.
const codeOnly = (sql) =>
  sql.replace(
    /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|'(?:[^']|'')*(?:'|$)|"(?:[^"]|"")*(?:"|$)/g,
    (m) => m.replace(/[^\n\r]/g, " "),
  );

function checkStatement(toolName, tool, report, sources = {}) {
  const { statement } = tool;
  const params = tool.parameters ?? [];
  const at = `tools.${toolName}`;

  // The server looks for markers with /:(\w+)/g (parameterProcessor.ts) after
  // masking literals and comments, so we do too. With no parameters it sends
  // the SQL as-is.
  const code = codeOnly(statement);
  if (params.length === 0) {
    for (const m of code.matchAll(/:([A-Za-z_]\w*)/g)) {
      report.error(
        `${at}: statement uses ":${m[1]}" but the tool declares no parameters (the SQL would be sent unbound)`,
      );
    }
  }

  const placeholders = [...code.matchAll(/:(\w+)/g)].map((m) => ({
    name: m[1],
    index: m.index,
  }));
  const used = new Set(placeholders.map((p) => p.name));
  const declared = new Map(params.map((p) => [p.name, p]));

  for (const name of params.length ? used : []) {
    if (/^\d/.test(name)) {
      report.error(
        `${at}: ":${name}" is rejected by the server (named parameters must start with a letter); avoid ':' followed by a digit outside string literals and comments`,
      );
    } else if (!declared.has(name)) {
      report.error(`${at}: ":${name}" is not declared in parameters`);
    }
  }

  for (const [name, p] of declared) {
    if (!used.has(name)) {
      report.warn(`${at}: parameter "${name}" is declared but never used in the statement`);
      continue;
    }
    // An omitted optional parameter without a default is bound as SQL NULL.
    if (
      p.default !== undefined &&
      new RegExp(`:${name}\\s+IS\\s+(NOT\\s+)?NULL`, "i").test(code)
    ) {
      report.warn(
        `${at}: ":${name} IS [NOT] NULL" is constant; "${name}" has a default, so it is never bound as NULL`,
      );
    }
    if (p.type === "array") {
      for (const ph of placeholders.filter((x) => x.name === name)) {
        if (!/\(\s*$/.test(statement.slice(0, ph.index))) {
          report.warn(
            `${at}: array parameter ":${name}" expands to "?, ?, ..." and should be wrapped in parentheses, e.g. IN (:${name})`,
          );
        }
      }
    }
  }

  if (/\?/.test(code)) {
    if (placeholders.length > 0) {
      report.error(
        `${at}: statement mixes named (:name) and positional (?) parameter markers; the server refuses to load it`,
      );
    } else {
      report.warn(`${at}: positional "?" placeholders found; prefer named :params`);
    }
  }

  if (tool.security && Object.prototype.hasOwnProperty.call(tool.security, "readOnly")) {
    report.error(
      `${at}: security.readOnly was removed in 0.8.0; the server refuses to load the file. Basic-query-only is set on the source: sources.${tool.source}.basic-query-only (default true)`,
    );
  }

  // On a basic-query-only source, mapepire-server allows only SELECT / WITH
  // over tables and views with unqualified built-in functions.
  const basicQueryOnly = sources[tool.source]?.["basic-query-only"] !== false;
  const firstWord = codeOnly(statement).trim().split(/\s+/)[0].toUpperCase();
  if (basicQueryOnly && !["SELECT", "WITH"].includes(firstWord)) {
    report.warn(
      `${at}: statement starts with ${firstWord} on a basic-query-only source; mapepire-server will refuse it. Point the tool at a source with basic-query-only: false if it needs to write or CALL`,
    );
  } else if (basicQueryOnly && /\b[A-Z_][A-Z0-9_#$@]*\.[A-Z_][A-Z0-9_#$@]*\s*\(/i.test(codeOnly(statement))) {
    report.warn(
      `${at}: statement calls a schema-qualified function (for example TABLE(QSYS2....())) on a basic-query-only source; mapepire-server will refuse it. Use a catalog view, or a source with basic-query-only: false`,
    );
  }
}

const files = positionals.flatMap(collectYamlFiles);
const configs = [];
const unsetVars = new Set();
let errorCount = 0;
let warnCount = 0;

for (const file of files) {
  const rel = relative(process.cwd(), file);
  const errors = [];
  const warnings = [];
  const report = { error: (m) => errors.push(m), warn: (m) => warnings.push(m) };

  let config;
  try {
    config = interpolate(yaml.load(readFileSync(file, "utf8")), unsetVars);
  } catch (e) {
    errors.push(`YAML parse error: ${e.message}`);
  }

  if (config !== undefined && errors.length === 0) {
    if (!config || typeof config !== "object") {
      errors.push("file is empty or not a YAML mapping");
    } else if (!validateSchema(config)) {
      errors.push(...validateSchema.errors.map(formatAjvError));
    } else if (!config.sources && !config.tools && !config.toolsets) {
      errors.push("must contain at least one of: sources, tools, toolsets");
    } else {
      for (const [name, source] of Object.entries(config.sources ?? {})) {
        // The schema cannot say this: it depends on DB2i_SSH_KEY. The server
        // refuses such a source when it loads the file.
        if (!source.password && !source["ssh-key"] && !process.env.DB2i_SSH_KEY) {
          report.error(
            `sources.${name}: needs a password, or an SSH key (ssh-key on the source, or DB2i_SSH_KEY in the environment)`,
          );
        }
      }
      for (const [name, tool] of Object.entries(config.tools ?? {})) {
        checkStatement(name, tool, report, config.sources ?? {});
      }
      configs.push({ rel, config });
    }
  }

  const status = errors.length ? "FAIL" : warnings.length ? "WARN" : "OK";
  console.log(`${status.padEnd(4)}  ${rel}`);
  errors.forEach((m) => console.log(`      error: ${m}`));
  warnings.forEach((m) => console.log(`      warn:  ${m}`));
  errorCount += errors.length;
  warnCount += warnings.length;
}

// Cross-file references: the server merges every file passed via --tools.
const sources = new Set(configs.flatMap((c) => Object.keys(c.config.sources ?? {})));
const tools = new Set(configs.flatMap((c) => Object.keys(c.config.tools ?? {})));
const crossErrors = [];
for (const { rel, config } of configs) {
  for (const [name, tool] of Object.entries(config.tools ?? {})) {
    if (!sources.has(tool.source)) {
      crossErrors.push(`${rel}: tools.${name} references unknown source "${tool.source}"`);
    }
  }
  for (const [name, ts] of Object.entries(config.toolsets ?? {})) {
    for (const t of ts.tools) {
      if (!tools.has(t)) crossErrors.push(`${rel}: toolsets.${name} references unknown tool "${t}"`);
    }
  }
}
if (crossErrors.length) {
  console.log("FAIL  cross-file references");
  crossErrors.forEach((m) => console.log(`      error: ${m}`));
  errorCount += crossErrors.length;
}

if (unsetVars.size > 0) {
  console.log(
    `\nnote: unset environment variables left as \${...}: ${[...unsetVars].join(", ")} (the server refuses to start without them; try node --env-file=.env ...)`,
  );
}

console.log(
  `\n${files.length} file(s), ${tools.size} tool(s): ${errorCount} error(s), ${warnCount} warning(s)`,
);
process.exit(errorCount > 0 ? 1 : 0);
