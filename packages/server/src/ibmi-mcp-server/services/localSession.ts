/**
 * @fileoverview IBM i connection that runs as the current user, with no
 * credentials (used when `DB2i_AS_CURRENT=true`).
 *
 * The process must run on IBM i. mapepire's `local-single` transport starts
 * mapepire-server as a child process, and the SQL job it opens belongs to the
 * user profile of the job that started this process.
 *
 * @module src/ibmi-mcp-server/services/localSession
 */

import pkg from "@ibm/mapepire-js";
import type { JDBCOptions } from "@ibm/mapepire-js";
import { JsonRpcErrorCode, McpError } from "@/types-global/errors.js";
import type { PoolLike } from "./baseConnectionPool.js";

const { SQLJob } = pkg;
type SQLJobInstance = InstanceType<typeof SQLJob>;

/**
 * Time allowed for the JVM to start and connect. mapepire's default (10s) is
 * about what a cold JVM start takes on IBM i, so it is raised here.
 */
const LOCAL_STARTUP_TIMEOUT_MS = 60_000;

/** Throws unless the process runs on IBM i. */
export function assertRunningOnIBMi(): void {
  // Node's Platform type does not list IBM i ("os400")
  if ((process.platform as string) !== "os400") {
    throw new McpError(
      JsonRpcErrorCode.ConfigurationError,
      `Connecting as the current user (DB2i_AS_CURRENT) only works when running on IBM i; this platform is "${process.platform}".`,
    );
  }
}

/**
 * One `local-single` SQL job; what `BaseConnectionPool` holds in place of
 * mapepire's `Pool`. To the pool manager it is a pool with one connection
 * that cannot grow: `jobs` is empty once the job has ended, which makes the
 * manager end this session and start a new one on the next statement.
 */
class LocalSession implements PoolLike {
  private job: SQLJobInstance | null = null;

  constructor(private readonly jdbcOptions: JDBCOptions | undefined) {}

  async init(): Promise<void> {
    assertRunningOnIBMi();
    const job = SQLJob.withConfig(
      {
        transport: "local-single",
        localSingle: { startupTimeout: LOCAL_STARTUP_TIMEOUT_MS },
      },
      this.jdbcOptions,
    );
    try {
      await job.connect();
    } catch (error) {
      await job.close().catch(() => undefined);
      throw error;
    }
    this.job = job;
  }

  /** The connections of this "pool": the job, or none. */
  get jobs(): SQLJobInstance[] {
    return this.job && this.job.getStatus() !== "ended" ? [this.job] : [];
  }

  /** One job: the pool never grows. */
  hasSpace(): boolean {
    return false;
  }

  async waitForJob(): Promise<SQLJobInstance> {
    const [job] = this.jobs;
    if (!job) {
      throw new McpError(
        JsonRpcErrorCode.DatabaseError,
        "IBM i local session is not available. It will be re-established on the next request.",
        { reconnectOnNextCall: true },
      );
    }
    return job;
  }

  /** Closes the job, which also ends the mapepire-server child process. */
  end(): void {
    const job = this.job;
    this.job = null;
    void job?.close().catch(() => undefined);
  }
}

/** Create a pool-like session that runs SQL as the current IBM i user. */
export function createLocalSession(jdbcOptions?: JDBCOptions): PoolLike {
  return new LocalSession(jdbcOptions);
}
