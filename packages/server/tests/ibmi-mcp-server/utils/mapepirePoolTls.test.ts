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
  mapepireTlsContradiction,
} from "../../../src/ibmi-mcp-server/utils/mapepirePoolTls.js";
import { generateCertificates } from "../oauth/fakeMapepire.js";

const ENV_PEM = generateCertificates(["env.example.com"]).caPem;
const SOURCE_PEM = generateCertificates(["source.example.com"]).caPem;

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

describe("mapepireTlsContradiction", () => {
  it("names the certificate setting that contradicts DB2i_IGNORE_UNAUTHORIZED", () => {
    expect(
      mapepireTlsContradiction({
        DB2i_IGNORE_UNAUTHORIZED: "true",
        DB2i_CA_FILE: "/tmp/ca.pem",
      }),
    ).toMatch(/DB2i_CA_FILE contradict/);
    expect(
      mapepireTlsContradiction({
        DB2i_IGNORE_UNAUTHORIZED: "1",
        DB2i_SERVER_CERT_FILE: "/tmp/server.pem",
      }),
    ).toMatch(/DB2i_SERVER_CERT_FILE contradict/);
  });

  it("is undefined when verification is on or no certificate file is set", () => {
    expect(
      mapepireTlsContradiction({ DB2i_CA_FILE: "/tmp/ca.pem" }),
    ).toBeUndefined();
    expect(
      mapepireTlsContradiction({ DB2i_IGNORE_UNAUTHORIZED: "true" }),
    ).toBeUndefined();
    expect(
      mapepireTlsContradiction({
        DB2i_IGNORE_UNAUTHORIZED: "true",
        DB2i_CA_FILE: " ",
      }),
    ).toBeUndefined();
  });
});

describe("mapepireCaPem / mapepireCaPemFromEnv", () => {
  let dir: string | undefined;

  /** Writes `content` to a new file in a temporary directory. */
  function pemFile(name: string, content: string): string {
    dir ??= mkdtempSync(path.join(tmpdir(), "mapepire-tls-"));
    const file = path.join(dir, name);
    writeFileSync(file, content);
    return file;
  }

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
    expect(
      mapepireCaPemFromEnv({
        DB2i_IGNORE_UNAUTHORIZED: "false",
        DB2i_CA_FILE: pemFile("ca.pem", ENV_PEM),
      }),
    ).toBe(ENV_PEM);
  });

  it("loads DB2i_SERVER_CERT_FILE PEM when verifying", () => {
    expect(
      mapepireCaPemFromEnv({
        DB2i_SERVER_CERT_FILE: pemFile("server.pem", ENV_PEM),
      }),
    ).toBe(ENV_PEM);
  });

  it("loads a bundle of several certificates", () => {
    const bundle = ENV_PEM + SOURCE_PEM;
    expect(
      mapepireCaPemFromEnv({ DB2i_CA_FILE: pemFile("bundle.pem", bundle) }),
    ).toBe(bundle);
  });

  it("refuses an empty certificate file", () => {
    expect(() =>
      mapepireCaPemFromEnv({ DB2i_CA_FILE: pemFile("empty.pem", "") }),
    ).toThrow(/DB2i_CA_FILE: .*does not hold a PEM certificate/);
  });

  it("refuses a file that is not a PEM certificate, naming the source field", () => {
    expect(() =>
      mapepireCaPem({ paths: { caFile: pemFile("junk.pem", "not a cert") } }),
    ).toThrow(/ca-file: .*does not hold a PEM certificate/);
  });

  it("applies the env PEM to DB2i_HOST only when a host is given", () => {
    const env = {
      DB2i_HOST: "IBMI.example.com",
      DB2i_CA_FILE: pemFile("ca.pem", ENV_PEM),
    };

    expect(mapepireCaPemFromEnv(env, "ibmi.example.com")).toBe(ENV_PEM);
    expect(mapepireCaPemFromEnv(env, "other.example.com")).toBeUndefined();
    expect(mapepireCaPemFromEnv(env)).toBe(ENV_PEM);
  });

  it("applies the env PEM to every host when DB2i_HOST is not set", () => {
    expect(
      mapepireCaPemFromEnv(
        { DB2i_CA_FILE: pemFile("ca.pem", ENV_PEM) },
        "other.example.com",
      ),
    ).toBe(ENV_PEM);
  });

  it("uses per-source ca-file and ignores env", () => {
    expect(
      mapepireCaPem({
        paths: { caFile: pemFile("source-ca.pem", SOURCE_PEM) },
        env: { DB2i_CA_FILE: pemFile("env-ca.pem", ENV_PEM) },
      }),
    ).toBe(SOURCE_PEM);
  });

  it("uses source ca-file even when DB2i_SERVER_CERT_FILE is set", () => {
    expect(
      mapepireCaPem({
        paths: { caFile: pemFile("source-ca.pem", SOURCE_PEM) },
        env: { DB2i_SERVER_CERT_FILE: pemFile("env-server.pem", ENV_PEM) },
      }),
    ).toBe(SOURCE_PEM);
  });

  it("does not inherit env PEM when source paths are both unset", () => {
    expect(
      mapepireCaPem({
        paths: {},
        env: { DB2i_CA_FILE: pemFile("env-ca.pem", ENV_PEM) },
      }),
    ).toBeUndefined();
  });
});
