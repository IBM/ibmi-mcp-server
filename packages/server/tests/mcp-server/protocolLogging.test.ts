/**
 * Tests the protocol logging hook: who called, and the errors the SDK
 * answers without running a handler.
 *
 * Serves a test server through the real Hono app (HTTP, both protocol eras)
 * and through serveStdio over an in-memory transport. The server registers
 * one tool through each tool handler factory (built-in `defineTool` and the
 * YAML `createHandlerFromDefinition`), with stub logic, so no IBM i is
 * needed. Log lines are captured from the logger.
 *
 * @module tests/mcp-server/protocolLogging.test
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Client,
  InMemoryTransport,
  StreamableHTTPClientTransport,
  type ClientOptions,
} from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import {
  serveStdio,
  type StdioServerHandle,
} from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { config } from "../../src/config/index.js";
import { createHandlerFromDefinition } from "../../src/ibmi-mcp-server/utils/config/toolDefinitions.js";
import {
  attachProtocolLogging,
  logProtocolError,
} from "../../src/mcp-server/protocolLogging.js";
import {
  defineTool,
  registerToolFromDefinition,
} from "../../src/mcp-server/tools/utils/tool-factory.js";
import { createHttpApp } from "../../src/mcp-server/transports/http/httpTransport.js";
import { McpError, JsonRpcErrorCode } from "../../src/types-global/errors.js";
import { logger, requestContextService } from "../../src/utils/index.js";

const HOST = "localhost:3010";
const CLIENT_INFO = { name: "log-test-client", version: "1.2.3" };

const ERAS: Array<[string, ClientOptions["versionNegotiation"]]> = [
  ["2025 initialize handshake", { mode: "legacy" }],
  ["pinned 2026-07-28", { mode: { pin: "2026-07-28" } }],
];

interface LogLine {
  level: string;
  fields: Record<string, unknown>;
  message: string;
}

let lines: LogLine[] = [];

const linesWith = (message: string) =>
  lines.filter((line) => line.message === message);

const builtinEcho = defineTool({
  name: "builtin_echo",
  description: "Echoes the message back.",
  inputSchema: z.object({ message: z.string() }),
  outputSchema: z.object({ message: z.string() }),
  logic: async ({ message }) => ({ message }),
});

const builtinFail = defineTool({
  name: "builtin_fail",
  description: "Always fails.",
  inputSchema: z.object({}),
  outputSchema: z.object({}),
  logic: async () => {
    throw new McpError(JsonRpcErrorCode.ValidationError, "tool failed");
  },
});

const builtinBadOutput = defineTool({
  name: "builtin_bad_output",
  description: "Returns a result that fails its output schema.",
  inputSchema: z.object({}),
  outputSchema: z.object({ message: z.string() }),
  logic: async () => ({ message: 42 }) as unknown as { message: string },
});

const yamlEcho = createHandlerFromDefinition({
  name: "yaml_echo",
  description: "Echoes the message back.",
  inputSchema: z.object({ message: z.string() }),
  outputSchema: z.object({ message: z.string() }),
  logic: async ({ message }) => ({ message }),
});

async function createTestServer(): Promise<McpServer> {
  const server = new McpServer(
    { name: "protocol-logging-test", version: "0.0.0" },
    { capabilities: { tools: {} } },
  );
  attachProtocolLogging(server);
  await registerToolFromDefinition(server, builtinEcho);
  await registerToolFromDefinition(server, builtinFail);
  await registerToolFromDefinition(server, builtinBadOutput);
  server.registerTool(
    "yaml_echo",
    {
      description: "Echoes the message back.",
      inputSchema: z.object({ message: z.string() }),
      outputSchema: z.object({ message: z.string() }),
    },
    yamlEcho,
  );
  return server;
}

const savedConfig = {
  mcpAllowedHosts: config.mcpAllowedHosts,
  mcpHttpHost: config.mcpHttpHost,
  mcpAuthMode: config.mcpAuthMode,
  rateLimitEnabled: config.rateLimit.enabled,
  ibmiHttpAuthEnabled: config.ibmiHttpAuth.enabled,
};

function buildApp() {
  return createHttpApp(
    createMcpHandler(createTestServer),
    requestContextService.createRequestContext({ operation: "test" }),
    null,
  );
}

let app: ReturnType<typeof buildApp>;

async function connectHttp(
  versionNegotiation: ClientOptions["versionNegotiation"],
): Promise<Client> {
  const client = new Client(CLIENT_INFO, { versionNegotiation });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://${HOST}/mcp`), {
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set("host", HOST);
        headers.set("user-agent", "log-test-agent");
        return app.request(url, { ...init, headers });
      },
    }),
  );
  return client;
}

beforeEach(() => {
  config.mcpAllowedHosts = undefined;
  config.mcpHttpHost = "127.0.0.1";
  config.mcpAuthMode = "none";
  config.rateLimit.enabled = false;
  config.ibmiHttpAuth.enabled = false;
  app = buildApp();

  lines = [];
  for (const level of ["debug", "info", "warning", "error"] as const) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      const [fields, message] = args as [Record<string, unknown>, string];
      lines.push({ level, fields, message });
    });
  }
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(config, {
    mcpAllowedHosts: savedConfig.mcpAllowedHosts,
    mcpHttpHost: savedConfig.mcpHttpHost,
    mcpAuthMode: savedConfig.mcpAuthMode,
  });
  config.rateLimit.enabled = savedConfig.rateLimitEnabled;
  config.ibmiHttpAuth.enabled = savedConfig.ibmiHttpAuthEnabled;
});

describe.each(ERAS)("protocol logging over HTTP (%s)", (_era, negotiation) => {
  const modern = negotiation?.mode !== "legacy";
  let client: Client;

  afterEach(async () => {
    await client?.close();
  });

  it.each(["builtin_echo", "yaml_echo"])(
    "logs %s's execution with the caller and the MCP request",
    async (toolName) => {
      client = await connectHttp(negotiation);
      const result = await client.callTool({
        name: toolName,
        arguments: { message: "hi" },
      });
      expect(result.isError).toBeFalsy();

      const [finished] = linesWith("Tool execution finished.");
      expect(finished?.fields).toMatchObject({
        transport: "http",
        clientAddress: "unknown_ip",
        userAgent: "log-test-agent",
        mcpMethod: "tools/call",
        toolName,
        performance: expect.objectContaining({ toolName, isSuccess: true }),
      });
      // Tool arguments can hold SQL text or personal data: not at info.
      expect(JSON.stringify(finished?.fields)).not.toContain('"hi"');
      // A 2025-era tools/call carries no client info: only `initialize` does.
      if (modern) {
        expect(finished?.fields).toMatchObject({
          clientName: CLIENT_INFO.name,
          clientVersion: CLIENT_INFO.version,
          mcpProtocolVersion: "2026-07-28",
        });
      }
    },
  );

  it("logs the client when a 2025-era client initializes", async () => {
    client = await connectHttp(negotiation);
    const initialized = linesWith("MCP client initialized.");
    if (!modern) {
      expect(initialized).toHaveLength(1);
      expect(initialized[0]).toMatchObject({
        level: "info",
        fields: expect.objectContaining({
          clientName: CLIENT_INFO.name,
          clientVersion: CLIENT_INFO.version,
          mcpProtocolVersion: expect.any(String),
          transport: "http",
        }),
      });
    } else {
      expect(initialized).toHaveLength(0);
    }
  });

  it("logs a call to an unknown tool at warning", async () => {
    client = await connectHttp(negotiation);
    await expect(
      client.callTool({ name: "no_such_tool", arguments: {} }),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.InvalidParams });

    expect(linesWith("MCP request failed.")).toEqual([
      expect.objectContaining({
        level: "warning",
        fields: expect.objectContaining({
          mcpMethod: "tools/call",
          toolName: "no_such_tool",
          code: JsonRpcErrorCode.InvalidParams,
        }),
      }),
    ]);
  });

  it("logs arguments that fail the input schema at warning", async () => {
    client = await connectHttp(negotiation);
    const result = await client.callTool({
      name: "builtin_echo",
      arguments: { message: 42 },
    });
    expect(result.isError).toBe(true);

    expect(linesWith("Tool call rejected before execution.")).toEqual([
      expect.objectContaining({
        level: "warning",
        fields: expect.objectContaining({
          toolName: "builtin_echo",
          errorMessage: expect.stringContaining("Input validation error"),
        }),
      }),
    ]);
    expect(linesWith("Tool execution finished.")).toHaveLength(0);
  });

  it("does not report a failure the tool handler already logged", async () => {
    client = await connectHttp(negotiation);
    const result = await client.callTool({
      name: "builtin_fail",
      arguments: {},
    });
    expect(result.isError).toBe(true);

    expect(linesWith("Tool call rejected before execution.")).toHaveLength(0);
    expect(linesWith("MCP request failed.")).toHaveLength(0);
    expect(linesWith("Tool execution finished.")[0]?.fields).toMatchObject({
      mcpMethod: "tools/call",
      performance: expect.objectContaining({ isSuccess: false }),
    });
  });

  it("logs a result the SDK rejects against the output schema", async () => {
    client = await connectHttp(negotiation);
    const result = await client.callTool({
      name: "builtin_bad_output",
      arguments: {},
    });
    expect(result.isError).toBe(true);

    expect(linesWith("Tool result rejected after execution.")).toEqual([
      expect.objectContaining({
        level: "warning",
        fields: expect.objectContaining({
          toolName: "builtin_bad_output",
          errorMessage: expect.stringContaining("Output validation error"),
        }),
      }),
    ]);
    expect(linesWith("Tool call rejected before execution.")).toHaveLength(0);
  });
});

describe("protocol logging over HTTP (raw requests)", () => {
  it("logs an unknown method at warning", async () => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: {
        host: HOST,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "no/such" }),
    });
    expect(res.status).toBeLessThan(500);

    expect(linesWith("MCP request failed.")).toEqual([
      expect.objectContaining({
        level: "warning",
        fields: expect.objectContaining({
          mcpMethod: "no/such",
          mcpRequestId: 7,
          code: JsonRpcErrorCode.MethodNotFound,
          transport: "http",
        }),
      }),
    ]);
  });

  it("clips client-supplied strings", async () => {
    await app.request("/mcp", {
      method: "POST",
      headers: {
        host: HOST,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "x".repeat(1000), version: "1" },
        },
      }),
    });
    const [initialized] = linesWith("MCP client initialized.");
    expect(initialized?.fields.clientName).toHaveLength(256);
  });

  it("clips the method and a string request id", async () => {
    await app.request("/mcp", {
      method: "POST",
      headers: {
        host: HOST,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "i".repeat(1000),
        method: "m".repeat(1000),
      }),
    });
    const [failed] = linesWith("MCP request failed.");
    expect(failed?.fields.mcpMethod).toHaveLength(256);
    expect(failed?.fields.mcpRequestId).toHaveLength(256);
  });

  it("takes clientInfo in params only from initialize", async () => {
    await app.request("/mcp", {
      method: "POST",
      headers: {
        host: HOST,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "no/such",
        params: { clientInfo: { name: "spoofed", version: "9" } },
      }),
    });
    const [failed] = linesWith("MCP request failed.");
    expect(failed?.fields.clientName).toBeUndefined();
  });
});

describe.each(ERAS)("protocol logging over stdio (%s)", (_era, negotiation) => {
  let client: Client;
  let handle: StdioServerHandle;

  beforeEach(async () => {
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    handle = serveStdio(createTestServer, { transport: serverTransport });
    client = new Client(CLIENT_INFO, { versionNegotiation: negotiation });
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    await handle.close();
  });

  it("names the client on every tool call of the connection", async () => {
    await client.callTool({
      name: "builtin_echo",
      arguments: { message: "a" },
    });
    await client.callTool({ name: "yaml_echo", arguments: { message: "b" } });

    const finished = linesWith("Tool execution finished.");
    expect(finished).toHaveLength(2);
    for (const line of finished) {
      expect(line.fields).toMatchObject({
        clientName: CLIENT_INFO.name,
        clientVersion: CLIENT_INFO.version,
        mcpMethod: "tools/call",
      });
    }
  });

  it("logs arguments that fail the input schema once", async () => {
    await client.callTool({ name: "builtin_echo", arguments: {} });
    expect(linesWith("Tool call rejected before execution.")).toHaveLength(1);
  });
});

describe("logProtocolError", () => {
  it.each([undefined, null, "text", 42])(
    "logs a thrown non-object (%s) without throwing",
    (value) => {
      expect(() =>
        logProtocolError(
          value,
          requestContextService.createRequestContext({ operation: "test" }),
          "MCP handler reported an error.",
        ),
      ).not.toThrow();
      expect(linesWith("MCP handler reported an error.")).toHaveLength(1);
    },
  );

  it("logs an error reported twice once", () => {
    const error = new Error("twice");
    const context = requestContextService.createRequestContext({
      operation: "test",
    });
    logProtocolError(error, context, "MCP protocol error.");
    logProtocolError(error, context, "MCP protocol error.");
    expect(linesWith("MCP protocol error.")).toHaveLength(1);
  });
});

describe("attachProtocolLogging", () => {
  it("logs nothing for an instance that is never connected", async () => {
    await (await createTestServer()).close();
    expect(
      lines.filter((line) => line.level === "warning" || line.level === "info"),
    ).toEqual([]);
  });
});
