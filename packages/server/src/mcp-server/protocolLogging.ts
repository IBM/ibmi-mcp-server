/**
 * @fileoverview Logs who calls the server and the protocol errors the SDK
 * answers on its own.
 *
 * The server is stateless: every HTTP request gets a fresh instance and
 * there is no session to tie log lines together. This hook sits between an
 * instance and its transport, so it sees every message for both protocol
 * eras and both transports. Each inbound request runs in a request context
 * that names the MCP method, the request id and the client, and tool
 * handlers inherit it. The SDK answers unknown methods, unknown tools,
 * arguments that fail the input schema and results that fail the output
 * schema on its own; this hook logs those answers, which otherwise leave no
 * trace on the server.
 *
 * @module src/mcp-server/protocolLogging
 */

import {
  CLIENT_INFO_META_KEY,
  isJSONRPCErrorResponse,
  isJSONRPCNotification,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  PROTOCOL_VERSION_META_KEY,
  type JSONRPCMessage,
  type JSONRPCRequest,
  type McpServer,
  type Transport,
} from "@modelcontextprotocol/server";
import {
  getRequestContext,
  logger,
  requestContextService,
  withRequestContext,
  type RequestContext,
} from "@/utils/index.js";

/** Client-supplied strings are cut to this length before they are logged. */
const MAX_LOGGED_LENGTH = 256;

/** Request contexts whose tool handler ran (see `markToolHandlerEntered`). */
const toolHandlerEntered = new WeakSet<RequestContext>();

/** Request contexts whose tool handler reported a failure itself. */
const toolHandlerFailed = new WeakSet<RequestContext>();

/** Errors already logged, so one reported on two paths is logged once. */
const loggedErrors = new WeakSet<object>();

interface InboundRequest {
  method: string;
  toolName?: string;
  context: RequestContext;
}

function clip(value: unknown): string | undefined {
  return typeof value === "string"
    ? value.slice(0, MAX_LOGGED_LENGTH)
    : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Tells the hook that a tool handler of this server is running for the
 * current request. Called by both tool handler factories before they set a
 * context of their own.
 *
 * @returns The request's context, to pass to `markToolHandlerFailed`.
 */
export function markToolHandlerEntered(): RequestContext | undefined {
  const context = getRequestContext();
  if (context) {
    toolHandlerEntered.add(context);
  }
  return context;
}

/**
 * Tells the hook that the tool handler reported the failure itself (and
 * logged it), so its error result is not logged again. An error result the
 * SDK makes after the handler returned, such as an output schema failure,
 * is still logged.
 *
 * @param context - What `markToolHandlerEntered` returned.
 */
export function markToolHandlerFailed(
  context: RequestContext | undefined,
): void {
  if (context) {
    toolHandlerFailed.add(context);
  }
}

/**
 * Logs an error reported by the SDK at `warning`, in the context of the
 * request being served when there is one. An error reported on more than one
 * path (stdio reports transport errors to both the entry and the instance)
 * is logged once.
 *
 * @param error - Usually an `Error`, but SDK transports forward whatever
 *   they caught.
 */
export function logProtocolError(
  error: unknown,
  fallbackContext: RequestContext,
  message: string,
): void {
  if (typeof error === "object" && error !== null) {
    if (loggedErrors.has(error)) {
      return;
    }
    loggedErrors.add(error);
  }
  logger.warning(
    { ...(getRequestContext() ?? fallbackContext), err: error },
    message,
  );
}

/**
 * Builds the context an inbound request runs in. The client name and the
 * protocol version come from the request's `_meta` envelope (protocol
 * revision 2026-07-28) or, on a 2025-era connection, from its `initialize`.
 */
function inboundContext(
  server: McpServer,
  message: JSONRPCRequest,
): InboundRequest {
  const params = record(message.params);
  const meta = record(params?._meta);
  const clientInfo =
    record(meta?.[CLIENT_INFO_META_KEY]) ??
    (message.method === "initialize"
      ? record(params?.clientInfo)
      : undefined) ??
    record(server.server.getClientVersion());
  const toolName =
    message.method === "tools/call" ? clip(params?.name) : undefined;
  const context = requestContextService.createRequestContext({
    parentContext: getRequestContext(),
    operation: "McpRequest",
    mcpMethod: clip(message.method),
    mcpRequestId:
      typeof message.id === "string" ? clip(message.id) : message.id,
    mcpProtocolVersion:
      clip(meta?.[PROTOCOL_VERSION_META_KEY]) ??
      server.server.getNegotiatedProtocolVersion(),
    clientName: clip(clientInfo?.name),
    clientVersion: clip(clientInfo?.version),
    ...(toolName !== undefined && { toolName }),
  });
  return { method: message.method, toolName, context };
}

/** Logs what the server is about to answer, when it is worth a log line. */
function logOutbound(
  message: JSONRPCMessage,
  inbound: InboundRequest | undefined,
): void {
  if (!inbound) {
    return;
  }
  if (isJSONRPCErrorResponse(message)) {
    logger.warning(
      {
        ...inbound.context,
        code: message.error.code,
        errorMessage: clip(message.error.message),
      },
      "MCP request failed.",
    );
    return;
  }
  if (!isJSONRPCResultResponse(message)) {
    return;
  }
  const result = record(message.result);
  if (inbound.method === "initialize") {
    logger.info(
      { ...inbound.context, mcpProtocolVersion: clip(result?.protocolVersion) },
      "MCP client initialized.",
    );
  } else if (
    inbound.method === "tools/call" &&
    result?.isError === true &&
    !toolHandlerFailed.has(inbound.context)
  ) {
    const content = Array.isArray(result.content) ? result.content : [];
    logger.warning(
      { ...inbound.context, errorMessage: clip(record(content[0])?.text) },
      toolHandlerEntered.has(inbound.context)
        ? "Tool result rejected after execution."
        : "Tool call rejected before execution.",
    );
  }
}

/**
 * Hooks logging into every transport the server is connected to.
 *
 * Wraps `server.server.connect`: both serving entries (`createMcpHandler`
 * and `serveStdio`) connect every instance through it. The SDK sets
 * `transport.onmessage` inside `connect`, so it is wrapped after `connect`
 * resolves and before the entry delivers the first message.
 */
export function attachProtocolLogging(server: McpServer): void {
  const protocol = server.server;
  const connect = protocol.connect.bind(protocol);

  protocol.onerror = (error) =>
    logProtocolError(
      error,
      requestContextService.createRequestContext({
        operation: "McpProtocol",
      }),
      "MCP protocol error.",
    );

  protocol.connect = async (transport: Transport) => {
    // A request leaves this map when it is answered, cancelled (the SDK
    // sends no answer then) or the transport closes. Stdio serves one
    // instance for the whole process, so nothing may stay behind.
    const inflight = new Map<string | number, InboundRequest>();
    const send = transport.send.bind(transport);
    transport.send = async (message, options) => {
      const id =
        isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)
          ? message.id
          : undefined;
      if (id !== undefined && id !== null) {
        const inbound = inflight.get(id);
        inflight.delete(id);
        try {
          logOutbound(message, inbound);
        } catch {
          // Logging never stops the answer.
        }
      }
      return send(message, options);
    };

    await connect(transport);

    const onclose = transport.onclose;
    transport.onclose = () => {
      inflight.clear();
      onclose?.();
    };

    const onmessage = transport.onmessage;
    transport.onmessage = (message, extra) => {
      if (!isJSONRPCRequest(message)) {
        if (
          isJSONRPCNotification(message) &&
          message.method === "notifications/cancelled"
        ) {
          const cancelledId = record(message.params)?.requestId;
          if (
            typeof cancelledId === "string" ||
            typeof cancelledId === "number"
          ) {
            inflight.delete(cancelledId);
          }
        }
        onmessage?.(message, extra);
        return;
      }
      const inbound = inboundContext(server, message);
      inflight.set(message.id, inbound);
      try {
        withRequestContext(inbound.context, () => onmessage?.(message, extra));
      } catch (error) {
        inflight.delete(message.id);
        throw error;
      }
    };
  };
}
