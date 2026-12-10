/**
 * @fileoverview Unit tests for the local session (DB2i_AS_CURRENT, one
 * local-single SQLJob that runs as the current IBM i user). mapepire-js is
 * mocked; no child process is started.
 */

import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

const { mockWithConfig, makeJob } = vi.hoisted(() => {
  const makeJob = () => {
    const job = {
      status: "ready",
      connect: vi.fn().mockResolvedValue({}),
      close: vi.fn().mockResolvedValue(undefined),
      getStatus: vi.fn(() => job.status),
    };
    return job;
  };
  return { mockWithConfig: vi.fn(), makeJob };
});

vi.mock("@ibm/mapepire-js", () => ({
  default: { SQLJob: { withConfig: mockWithConfig } },
}));

import { createLocalSession } from "../../src/ibmi-mcp-server/services/localSession.js";

const originalPlatform = process.platform;
function setPlatform(platform: string): void {
  Object.defineProperty(process, "platform", { value: platform });
}
const jobsOf = (session: unknown) => (session as { jobs: unknown[] }).jobs;

describe("local session", () => {
  let job: ReturnType<typeof makeJob>;

  beforeEach(() => {
    vi.clearAllMocks();
    job = makeJob();
    mockWithConfig.mockReturnValue(job);
    setPlatform("os400");
  });

  afterEach(() => {
    setPlatform(originalPlatform);
  });

  it("refuses to start when not running on IBM i", async () => {
    setPlatform("linux");
    await expect(createLocalSession().init()).rejects.toThrow(/IBM i/);
    expect(mockWithConfig).not.toHaveBeenCalled();
  });

  it("opens one local-single job with the JDBC options and no credentials", async () => {
    const session = createLocalSession({ naming: "system" });
    await session.init();

    expect(mockWithConfig).toHaveBeenCalledTimes(1);
    const [mapepireConfig, jdbcOptions] = mockWithConfig.mock.calls[0]!;
    expect(mapepireConfig.transport).toBe("local-single");
    expect(mapepireConfig.daemon).toBeUndefined();
    expect(jdbcOptions).toEqual({ naming: "system" });
    expect(job.connect).toHaveBeenCalledTimes(1);
    expect(jobsOf(session)).toEqual([job]);
    expect(session.hasSpace()).toBe(false);
    await expect(session.waitForJob()).resolves.toBe(job);
  });

  it("closes the job when connecting fails", async () => {
    job.connect.mockRejectedValue(new Error("JVM did not start"));
    const session = createLocalSession();
    await expect(session.init()).rejects.toThrow("JVM did not start");
    expect(job.close).toHaveBeenCalledTimes(1);
    expect(jobsOf(session)).toEqual([]);
  });

  it("has no job once the job has ended", async () => {
    const session = createLocalSession();
    await session.init();
    job.status = "ended";
    expect(jobsOf(session)).toEqual([]);
    await expect(session.waitForJob()).rejects.toThrow(/not available/);
  });

  it("end() closes the job, which stops the child process", async () => {
    const session = createLocalSession();
    await session.init();
    session.end();
    expect(job.close).toHaveBeenCalledTimes(1);
    expect(jobsOf(session)).toEqual([]);
  });
});
