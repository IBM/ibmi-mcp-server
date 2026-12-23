/**
 * @fileoverview Tests for the requestContextService utility.
 * @module tests/utils/internal/requestContext.test
 */
import { describe, it, expect } from "vitest";
import { requestContextService } from "../../../src/utils/internal/requestContext.js";

describe("requestContextService", () => {
  describe("createRequestContext", () => {
    it("should create a context with an 8-character alphanumeric requestId and a timestamp", () => {
      const context = requestContextService.createRequestContext();
      const shortIdRegex = /^[A-Z0-9]{8}$/;

      expect(context).toHaveProperty("requestId");
      expect(context).toHaveProperty("timestamp");
      expect(typeof context.requestId).toBe("string");
      expect(context.requestId).toHaveLength(8);
      expect(context.requestId).toMatch(shortIdRegex);
      expect(typeof context.timestamp).toBe("string");
      // Check if timestamp is a valid ISO 8601 date string
      expect(new Date(context.timestamp).toISOString()).toBe(context.timestamp);
    });

    it("should include additional context properties", () => {
      const additionalContext = {
        userId: "user-123",
        operation: "testOperation",
      };
      const context =
        requestContextService.createRequestContext(additionalContext);
      expect(context).toMatchObject(additionalContext);
    });

    it("inherits the request id and the caller fields from a parent, but no other field", () => {
      const parent = requestContextService.createRequestContext({
        operation: "parent",
        transport: "http",
        clientAddress: "192.0.2.10",
        clientName: "client",
        mcpMethod: "tools/call",
        input: { secret: "x" },
      });
      const child = requestContextService.createRequestContext({
        parentContext: parent,
        operation: "child",
      });
      expect(child).toMatchObject({
        requestId: parent.requestId,
        operation: "child",
        transport: "http",
        clientAddress: "192.0.2.10",
        clientName: "client",
        mcpMethod: "tools/call",
      });
      expect(child).not.toHaveProperty("input");
    });

    it("lets the child's own fields win over inherited ones", () => {
      const child = requestContextService.createRequestContext({
        parentContext: { requestId: "PARENT01", mcpMethod: "initialize" },
        mcpMethod: "tools/call",
      });
      expect(child.mcpMethod).toBe("tools/call");
    });

    it("keeps an inherited field the child passes as undefined", () => {
      const child = requestContextService.createRequestContext({
        parentContext: { requestId: "PARENT01", clientName: "client" },
        clientName: undefined,
      });
      expect(child.clientName).toBe("client");
    });
  });
});
