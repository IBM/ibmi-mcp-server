/**
 * @fileoverview Utilities for creating and managing request contexts.
 * A request context is an object carrying a unique ID, timestamp, and other
 * relevant data for logging, tracing, and processing.
 * @module src/utils/internal/requestContext
 */
import { trace } from "@opentelemetry/api";
import { generateShortAlphanumericId } from "../security/idGenerator.js";

/**
 * Defines the core structure for context information associated with a request or operation.
 * This is fundamental for logging, tracing, and passing operational data.
 */
export interface RequestContext {
  requestId: string;
  timestamp: string;
  [key: string]: unknown;
}

/**
 * Fields that say who made a request and which MCP request it is. A child
 * context inherits them from its parent, so every log line of a request
 * names its caller.
 */
const INHERITED_FIELDS = [
  "transport",
  "clientAddress",
  "userAgent",
  "clientId",
  "subject",
  "clientName",
  "clientVersion",
  "mcpMethod",
  "mcpRequestId",
  "mcpProtocolVersion",
  "toolName",
] as const;

/**
 * Options for creating a new RequestContext.
 */
export interface CreateRequestContextOptions {
  /**
   * An optional parent context. If provided, the new context inherits the
   * parent's `requestId`, `traceId` and the caller fields in
   * `INHERITED_FIELDS`, creating a logical link.
   */
  parentContext?: RequestContext | Record<string, unknown>;
  /**
   * Allows for arbitrary additional context information.
   */
  [key: string]: unknown;
}

/**
 * Creates a new {@link RequestContext} instance.
 * Each context is assigned a unique `requestId` and a current `timestamp`.
 * It automatically injects OpenTelemetry trace and span IDs if an active span exists.
 * If a `parentContext` is provided, it inherits the `requestId` for continuity.
 *
 * @param options - An optional object containing a `parentContext` and other
 *   key-value pairs to be included in the created request context.
 * @returns A new `RequestContext` object.
 */
export function createRequestContext(
  options: CreateRequestContextOptions = {},
): RequestContext {
  const { parentContext, ...additionalContext } = options;

  const baseRequestId =
    parentContext && typeof parentContext.requestId === "string"
      ? parentContext.requestId
      : generateShortAlphanumericId();

  const inherited: Record<string, unknown> = {};
  for (const field of INHERITED_FIELDS) {
    if (parentContext?.[field] !== undefined) {
      inherited[field] = parentContext[field];
    }
  }

  const context: RequestContext = {
    requestId: baseRequestId,
    timestamp: new Date().toISOString(),
    ...inherited,
    ...additionalContext,
  };
  // A field passed as undefined does not erase the inherited value.
  for (const field of INHERITED_FIELDS) {
    if (context[field] === undefined && inherited[field] !== undefined) {
      context[field] = inherited[field];
    }
  }

  const activeSpan = trace.getActiveSpan();
  if (activeSpan) {
    const spanContext = activeSpan.spanContext();
    context.traceId = spanContext.traceId;
    context.spanId = spanContext.spanId;
  } else if (parentContext && typeof parentContext.traceId === "string") {
    // Inherit traceId from parent if not in an active span
    context.traceId = parentContext.traceId;
  }

  return context;
}

/**
 * A service object for managing request context operations.
 */
export const requestContextService = {
  createRequestContext,
};
