/**
 * @fileoverview SQL Security Validator: a tool's maximum query length and
 * forbidden keywords. Uses the vscode-db2i tokenizer, with regex patterns as
 * fallback.
 *
 * These are extra checks. Which statements may run at all is decided by
 * mapepire-server on basic-query-only connections (see
 * services/basicQueryOnly.ts), not here.
 *
 * @module src/utils/security/sqlSecurityValidator
 */

import { logger } from "@/utils/internal/logger.js";
import { RequestContext } from "@/utils/internal/requestContext.js";
import { JsonRpcErrorCode, McpError } from "@/types-global/errors.js";
import { SqlToolSecurityConfig } from "../../schemas/index.js";
import SQLTokeniser from "@/ibmi-mcp-server/utils/language/tokens.js";
import { SqlSecurityValidatorFallback } from "./sqlSecurityValidatorFallback.js";

/**
 * Security validation result
 */
export interface SecurityValidationResult {
  /** Whether the validation passed */
  isValid: boolean;
  /** List of security violations found */
  violations: string[];
  /** Validation method used */
  validationMethod: "regex" | "combined";
}

/**
 * SQL Security Validator: maximum query length and forbidden keywords
 * Uses token-based validation with vscode-db2i tokenizer as primary method
 */
export class SqlSecurityValidator {
  private static tokeniser = new SQLTokeniser();

  /**
   * Truncate query string for error messages and logging
   * @param query - SQL query to truncate
   * @param maxLength - Maximum length before truncation (default: 100)
   * @returns Truncated query with ellipsis if needed
   * @private
   */
  private static truncateQuery(query: string, maxLength = 100): string {
    return query.length > maxLength
      ? query.substring(0, maxLength) + "..."
      : query;
  }

  /**
   * Throw validation error with standardized format
   * @param message - Error message
   * @param violations - List of violations
   * @param context - Additional context for error
   * @param query - SQL query being validated
   * @throws McpError with ValidationError code
   * @private
   */
  private static throwValidationError(
    message: string,
    violations: string[],
    context: Record<string, unknown>,
    query: string,
  ): never {
    throw new McpError(JsonRpcErrorCode.ValidationError, message, {
      violations,
      ...context,
      query: this.truncateQuery(query),
    });
  }

  /**
   * Validate forbidden keywords using token-based approach
   * This method uses the vscode-db2i tokenizer to precisely identify SQL keywords
   * @param query - SQL query to validate
   * @param forbiddenKeywords - List of forbidden keywords
   * @returns Security validation result
   * @private
   */
  private static validateForbiddenKeywordsToken(
    query: string,
    forbiddenKeywords: string[],
  ): SecurityValidationResult {
    const tokens = this.tokeniser.tokenise(query);
    const violations: string[] = [];

    // Use Set for O(1) lookup performance
    const forbiddenSet = new Set(
      forbiddenKeywords.map((kw) => kw.toUpperCase()),
    );

    for (const token of tokens) {
      // Skip string literals - only check actual SQL keywords
      if (token.type === "string") continue;

      const value = token.value?.toUpperCase();
      if (value && forbiddenSet.has(value)) {
        violations.push(`Forbidden keyword: ${value}`);
      }
    }

    return {
      isValid: violations.length === 0,
      violations,
      validationMethod: "combined",
    };
  }

  /**
   * Validate SQL query against security configuration
   * @param query - SQL query to validate
   * @param securityConfig - Security configuration
   * @param context - Request context for logging
   * @throws {McpError} If validation fails
   */
  static validateQuery(
    query: string,
    securityConfig: SqlToolSecurityConfig,
    context: RequestContext,
  ): void {
    logger.debug(
      {
        ...context,
        queryLength: query.length,
        maxQueryLength: securityConfig.maxQueryLength,
      },
      "Starting SQL security validation",
    );

    // 1. Check query length limit
    this.validateQueryLength(query, securityConfig);

    // 2. Validate forbidden keywords. Which statements may run at all is
    // decided by mapepire-server on basic-query-only connections, not here.
    this.validateForbiddenKeywords(query, securityConfig, context);

    logger.debug(
      {
        ...context,
      },
      "SQL security validation passed",
    );
  }

  /**
   * Validate query length against configured limits
   * @param query - SQL query to validate
   * @param securityConfig - Security configuration
   * @private
   */
  private static validateQueryLength(
    query: string,
    securityConfig: SqlToolSecurityConfig,
  ): void {
    const maxLength = securityConfig.maxQueryLength ?? 10000;
    if (query.length > maxLength) {
      throw new McpError(
        JsonRpcErrorCode.ValidationError,
        `Query exceeds maximum length of ${maxLength} characters`,
        {
          queryLength: query.length,
          maxLength,
          query: this.truncateQuery(query),
        },
      );
    }
  }

  /**
   * Validate forbidden keywords using token-based approach with regex fallback
   * @param query - SQL query to validate
   * @param securityConfig - Security configuration
   * @param context - Request context for logging
   * @private
   */
  private static validateForbiddenKeywords(
    query: string,
    securityConfig: SqlToolSecurityConfig,
    context: RequestContext,
  ): void {
    if (
      !securityConfig.forbiddenKeywords ||
      securityConfig.forbiddenKeywords.length === 0
    ) {
      return;
    }

    try {
      // Try token-based validation first (more precise)
      const tokenResult = this.validateForbiddenKeywordsToken(
        query,
        securityConfig.forbiddenKeywords,
      );

      if (!tokenResult.isValid) {
        this.throwValidationError(
          `Forbidden keywords detected: ${tokenResult.violations.join(", ")}`,
          tokenResult.violations,
          {
            forbiddenKeywords: securityConfig.forbiddenKeywords,
            validatedBy: "token",
          },
          query,
        );
      }

      logger.debug(
        { ...context, validatedBy: "token" },
        "Forbidden keywords validation passed",
      );
    } catch (tokenError) {
      // If tokenization fails, fall back to regex validation
      logger.debug(
        { ...context, error: String(tokenError) },
        "Token validation failed, falling back to regex",
      );

      const regexResult =
        SqlSecurityValidatorFallback.validateForbiddenKeywords(
          query,
          securityConfig.forbiddenKeywords,
          context,
        );

      if (!regexResult.isValid) {
        this.throwValidationError(
          `Forbidden keywords detected: ${regexResult.violations.join(", ")}`,
          regexResult.violations,
          {
            forbiddenKeywords: securityConfig.forbiddenKeywords,
            validatedBy: "regex-fallback",
          },
          query,
        );
      }
    }
  }
}
