/**
 * Unit tests for tool-factory.ts
 *
 * @feature 001-tool-factory
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { z } from "zod";
import {
  SpanStatusCode,
  trace,
  type Span,
  type Tracer,
} from "@opentelemetry/api";
import {
  createHandler,
  defineTool,
  ToolDefinitionSchema,
} from "../../src/mcp-server/tools/utils/tool-factory.js";
import { JsonRpcErrorCode, McpError } from "../../src/types-global/errors.js";
import { logger } from "../../src/utils/internal/logger.js";

describe("Tool Factory", () => {
  describe("ToolDefinitionSchema validation", () => {
    it("should validate a valid tool definition", () => {
      const validDef = {
        name: "test_tool",
        description: "A test tool",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async ({ query }: { query: string }) => ({
          result: `processed: ${query}`,
        }),
      };

      expect(() => ToolDefinitionSchema.parse(validDef)).not.toThrow();
    });

    it("should reject tool name that is not snake_case", () => {
      const invalidDef = {
        name: "TestTool", // camelCase, not snake_case
        description: "A test tool",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async () => ({ result: "test" }),
      };

      expect(() => ToolDefinitionSchema.parse(invalidDef)).toThrow(
        /snake_case/,
      );
    });

    it("should reject tool name starting with number", () => {
      const invalidDef = {
        name: "1_test_tool",
        description: "A test tool",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async () => ({ result: "test" }),
      };

      expect(() => ToolDefinitionSchema.parse(invalidDef)).toThrow(
        /snake_case/,
      );
    });

    it("should reject empty tool name", () => {
      const invalidDef = {
        name: "",
        description: "A test tool",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async () => ({ result: "test" }),
      };

      expect(() => ToolDefinitionSchema.parse(invalidDef)).toThrow(/required/);
    });

    it("should reject empty description", () => {
      const invalidDef = {
        name: "test_tool",
        description: "",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async () => ({ result: "test" }),
      };

      expect(() => ToolDefinitionSchema.parse(invalidDef)).toThrow(/required/);
    });

    it("should reject non-Zod-object inputSchema", () => {
      const invalidDef = {
        name: "test_tool",
        description: "A test tool",
        inputSchema: z.string(), // Not a ZodObject
        outputSchema: z.object({ result: z.string() }),
        logic: async () => ({ result: "test" }),
      };

      expect(() => ToolDefinitionSchema.parse(invalidDef)).toThrow(
        /must be a Zod object schema/,
      );
    });

    it("should reject non-Zod-object outputSchema", () => {
      const invalidDef = {
        name: "test_tool",
        description: "A test tool",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.string(), // Not a ZodObject
        logic: async () => ({ result: "test" }),
      };

      expect(() => ToolDefinitionSchema.parse(invalidDef)).toThrow(
        /must be a Zod object schema/,
      );
    });

    it("should accept optional fields (title, responseFormatter, annotations, enabled)", () => {
      const validDefWithOptionals = {
        name: "test_tool",
        description: "A test tool",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async ({ query }: { query: string }) => ({
          result: `processed: ${query}`,
        }),
        title: "Test Tool",
        responseFormatter: (result: { result: string }) => ({
          content: [{ type: "text", text: result.result }],
        }),
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
        },
        enabled: true,
      };

      expect(() =>
        ToolDefinitionSchema.parse(validDefWithOptionals),
      ).not.toThrow();
    });

    it("should accept enabled as function", () => {
      const validDef = {
        name: "test_tool",
        description: "A test tool",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async () => ({ result: "test" }),
        enabled: () => true,
      };

      expect(() => ToolDefinitionSchema.parse(validDef)).not.toThrow();
    });
  });

  describe("defineTool()", () => {
    it("should return the same definition object", () => {
      const definition = {
        name: "test_tool",
        description: "A test tool",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async ({ query }: { query: string }) => ({
          result: `processed: ${query}`,
        }),
      };

      const result = defineTool(definition);
      expect(result).toBe(definition);
    });

    it("should validate definition and throw on invalid input", () => {
      const invalidDefinition = {
        name: "InvalidName", // camelCase
        description: "Test",
        inputSchema: z.object({ query: z.string() }),
        outputSchema: z.object({ result: z.string() }),
        logic: async () => ({ result: "test" }),
      };

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect(() => defineTool(invalidDefinition as any)).toThrow(/snake_case/);
    });
  });

  describe("createHandler()", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    function spyOnTelemetry() {
      const span = {
        setAttribute: vi.fn(),
        setAttributes: vi.fn(),
        setStatus: vi.fn(),
        recordException: vi.fn(),
        end: vi.fn(),
      };
      vi.spyOn(trace, "getTracer").mockReturnValue({
        startActiveSpan: <T>(_name: string, fn: (s: Span) => T) =>
          fn(span as unknown as Span),
      } as unknown as Tracer);
      const infoSpy = vi.spyOn(logger, "info").mockImplementation(() => {});
      return { span, infoSpy };
    }

    it("flags a result that reports success: false as an error", async () => {
      const { span, infoSpy } = spyOnTelemetry();
      const failure = {
        success: false,
        error: { code: "-32010", message: "SQL0204 - NOPE not found" },
      };
      const handler = createHandler("test_tool", async () => failure);

      const result = await handler({}, {} as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual(failure);
      expect(span.setStatus).toHaveBeenCalledWith({
        code: SpanStatusCode.ERROR,
        message: "SQL0204 - NOPE not found",
      });
      expect(span.setAttributes).toHaveBeenCalledWith(
        expect.objectContaining({ "mcp.tool.success": false }),
      );
      expect(span.setAttribute).toHaveBeenCalledWith(
        "mcp.tool.error_code",
        -32010,
      );
      expect(infoSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          performance: expect.objectContaining({
            toolName: "test_tool",
            isSuccess: false,
            errorCode: -32010,
          }),
        }),
        "Tool execution finished.",
      );
    });

    it("does not flag a successful result", async () => {
      const { span, infoSpy } = spyOnTelemetry();
      const handler = createHandler("test_tool", async () => ({
        success: true,
        data: [],
      }));

      const result = await handler({}, {} as never);

      expect(result.isError).toBeUndefined();
      expect(span.setStatus).toHaveBeenCalledWith({ code: SpanStatusCode.OK });
      expect(span.setAttributes).toHaveBeenCalledWith(
        expect.objectContaining({ "mcp.tool.success": true }),
      );
      expect(infoSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          performance: expect.objectContaining({
            toolName: "test_tool",
            isSuccess: true,
          }),
        }),
        "Tool execution finished.",
      );
    });

    it("records a thrown McpError code as a number", async () => {
      const { span, infoSpy } = spyOnTelemetry();
      vi.spyOn(logger, "error").mockImplementation(() => {});
      const handler = createHandler("test_tool", async () => {
        throw new McpError(JsonRpcErrorCode.DatabaseError, "query failed");
      });

      const result = await handler({}, {} as never);

      expect(result.isError).toBe(true);
      expect(span.setAttribute).toHaveBeenCalledWith(
        "mcp.tool.error_code",
        JsonRpcErrorCode.DatabaseError,
      );
      expect(infoSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          performance: expect.objectContaining({
            isSuccess: false,
            errorCode: JsonRpcErrorCode.DatabaseError,
          }),
        }),
        "Tool execution finished.",
      );
    });

    it("preserves a numeric soft-failure code of 0", async () => {
      const { span, infoSpy } = spyOnTelemetry();
      const handler = createHandler("test_tool", async () => ({
        success: false,
        error: { code: 0, message: "zero code" },
      }));

      await handler({}, {} as never);

      expect(span.setAttribute).toHaveBeenCalledWith("mcp.tool.error_code", 0);
      expect(infoSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          performance: expect.objectContaining({
            isSuccess: false,
            errorCode: 0,
          }),
        }),
        "Tool execution finished.",
      );
    });

    it("omits non-finite soft-failure codes from telemetry", async () => {
      const { span, infoSpy } = spyOnTelemetry();
      const handler = createHandler("test_tool", async () => ({
        success: false,
        error: { code: Number.NaN, message: "bad code" },
      }));

      await handler({}, {} as never);

      expect(span.setAttribute).not.toHaveBeenCalledWith(
        "mcp.tool.error_code",
        expect.anything(),
      );
      expect(infoSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          performance: expect.objectContaining({
            isSuccess: false,
            errorCode: undefined,
          }),
        }),
        "Tool execution finished.",
      );
    });
  });
});
