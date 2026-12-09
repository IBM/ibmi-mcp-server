/**
 * @fileoverview Unit tests for Mapepire pool TLS env helpers.
 */

import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  mapepireCaPem,
  mapepireCaPemFromEnv,
  mapepireIgnoreUnauthorizedFromEnv,
} from "../../../src/ibmi-mcp-server/utils/mapepirePoolTls.js";

describe("mapepireIgnoreUnauthorizedFromEnv", () => {
  it("is false when unset or not an explicit true/1", () => {
    expect(mapepireIgnoreUnauthorizedFromEnv({})).toBe(false);
    expect(
      mapepireIgnoreUnauthorizedFromEnv({ DB2i_IGNORE_UNAUTHORIZED: "false" }),
    ).toBe(false);
    expect(
      mapepireIgnoreUnauthorizedFromEnv({ DB2i_IGNORE_UNAUTHORIZED: "yes" }),
    ).toBe(false);
  });

  it("is true only for true or 1", () => {
    expect(
      mapepireIgnoreUnauthorizedFromEnv({ DB2i_IGNORE_UNAUTHORIZED: "true" }),
    ).toBe(true);
    expect(
      mapepireIgnoreUnauthorizedFromEnv({ DB2i_IGNORE_UNAUTHORIZED: "1" }),
    ).toBe(true);
  });
});

describe("mapepireCaPem / mapepireCaPemFromEnv", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it("returns undefined when verification is disabled", () => {
    expect(
      mapepireCaPemFromEnv({
        DB2i_IGNORE_UNAUTHORIZED: "true",
        DB2i_CA_FILE: "/unused.pem",
      }),
    ).toBeUndefined();
  });

  it("returns undefined when verifying with no cert files (Node trust store)", () => {
    expect(mapepireCaPemFromEnv({ DB2i_IGNORE_UNAUTHORIZED: "false" })).toBe(
      undefined,
    );
  });

  it("loads DB2i_CA_FILE PEM when verifying", () => {
    dir = mkdtempSync(path.join(tmpdir(), "mapepire-tls-"));
    const caPath = path.join(dir, "ca.pem");
    writeFileSync(
      caPath,
      "-----BEGIN CERTIFICATE-----\nCA\n-----END CERTIFICATE-----\n",
    );

    expect(
      mapepireCaPemFromEnv({
        DB2i_IGNORE_UNAUTHORIZED: "false",
        DB2i_CA_FILE: caPath,
      }),
    ).toContain("BEGIN CERTIFICATE");
  });

  it("loads DB2i_SERVER_CERT_FILE PEM when verifying", () => {
    dir = mkdtempSync(path.join(tmpdir(), "mapepire-tls-"));
    const certPath = path.join(dir, "server.pem");
    writeFileSync(
      certPath,
      "-----BEGIN CERTIFICATE-----\nPIN\n-----END CERTIFICATE-----\n",
    );

    expect(
      mapepireCaPemFromEnv({
        DB2i_SERVER_CERT_FILE: certPath,
      }),
    ).toContain("PIN");
  });

  it("uses per-source ca-file and ignores env", () => {
    dir = mkdtempSync(path.join(tmpdir(), "mapepire-tls-"));
    const envCa = path.join(dir, "env-ca.pem");
    const sourceCa = path.join(dir, "source-ca.pem");
    writeFileSync(
      envCa,
      "-----BEGIN CERTIFICATE-----\nENV\n-----END CERTIFICATE-----\n",
    );
    writeFileSync(
      sourceCa,
      "-----BEGIN CERTIFICATE-----\nSOURCE\n-----END CERTIFICATE-----\n",
    );

    expect(
      mapepireCaPem({
        paths: { caFile: sourceCa },
        env: { DB2i_CA_FILE: envCa },
      }),
    ).toContain("SOURCE");
  });

  it("uses source ca-file even when DB2i_SERVER_CERT_FILE is set", () => {
    dir = mkdtempSync(path.join(tmpdir(), "mapepire-tls-"));
    const envCert = path.join(dir, "env-server.pem");
    const sourceCa = path.join(dir, "source-ca.pem");
    writeFileSync(
      envCert,
      "-----BEGIN CERTIFICATE-----\nENV_SERVER\n-----END CERTIFICATE-----\n",
    );
    writeFileSync(
      sourceCa,
      "-----BEGIN CERTIFICATE-----\nSOURCE_CA\n-----END CERTIFICATE-----\n",
    );

    expect(
      mapepireCaPem({
        paths: { caFile: sourceCa },
        env: { DB2i_SERVER_CERT_FILE: envCert },
      }),
    ).toContain("SOURCE_CA");
  });

  it("does not inherit env PEM when source paths are both unset", () => {
    dir = mkdtempSync(path.join(tmpdir(), "mapepire-tls-"));
    const envCa = path.join(dir, "env-ca.pem");
    writeFileSync(
      envCa,
      "-----BEGIN CERTIFICATE-----\nENV\n-----END CERTIFICATE-----\n",
    );

    expect(
      mapepireCaPem({
        paths: {},
        env: { DB2i_CA_FILE: envCa },
      }),
    ).toBeUndefined();
  });
});
