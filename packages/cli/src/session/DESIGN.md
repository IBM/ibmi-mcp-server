# Session design notes

How CLI sessions work inside, for people changing this code. The user page is `docs/cli/sessions.mdx`.

Opening a connection to an IBM i takes time: about a second for the Mapepire daemon (a WebSocket, TLS and a database sign-on), and a few seconds over SSH (SSH, a Java start and the database connection). So that only the first command pays for it, the CLI keeps a **session** open for each system, whichever way it connects:

- The first command on the system opens the session. It starts a small background process, the session host, that holds the connection and its SQL jobs.
- Later commands send their SQL to the session host. On a Mapepire system a command that took about 1.2 s then takes about 0.4 s, most of which is starting Node.js.
- A session closes after 5 minutes with no command (`IBMI_SESSION_IDLE_SECONDS` changes this), or with `ibmi system disconnect`. When its connection to the IBM i is lost, a Mapepire session reconnects for the next command, and an SSH session closes.
- Changed connection settings (host, port, user, password, TLS verification, certificate file, SSH key, `timeout`, `DB2i_JDBC_OPTIONS`, the `IBMI_PAGINATION_*` limits, `IBMI_SESSION_POOL_SIZE`), or a new CLI version, open a new session. The old one closes when it is idle.

## Commands that run at the same time

A session on a Mapepire system holds a pool of SQL jobs, so that commands started at the same time, such as the parallel tool calls of an agent or the commands of several users on one server, run side by side instead of waiting for each other. The session starts with one job and opens another one when a command arrives while every job is busy, up to four jobs (`IBMI_SESSION_POOL_SIZE` changes this). A command that finds every job busy waits up to 5 seconds for a job being opened for it, and after that for a busy one.

When a statement times out, the session closes the job it ran on, which ends the statement on the IBM i, and the commands on the other jobs carry on. When no other job answered while that statement ran, the connection itself may be lost, so the session closes all its jobs, and the next command opens new ones.

A command you stop with Ctrl+C while its statement runs leaves that statement running on its job until it ends or runs longer than the system's `timeout` (60 seconds by default; `MCP_POOL_QUERY_TIMEOUT_MS` in the environment overrides it). The other jobs stay free for other commands.

An SSH session has a single SQL job, because the SSH connection runs one `mapepire-server` with one database connection. Commands on an SSH system run one at a time: a command started while another one's statement runs waits for it. A statement that times out, or a command stopped with Ctrl+C while its statement runs, closes the SSH session, which ends the statement, and the next command opens a new session. Set `IBMI_SESSION_POOL_SIZE=1` to make a Mapepire session behave the same way.

```bash
ibmi system status            # the transport and session of each system
ibmi system disconnect dev    # close the session of dev
ibmi system disconnect --all  # close all sessions
ibmi sql "VALUES 1" --fresh   # connect for this command only
```

Treat every command as independent. A later command may run on the same SQL job as an earlier one or on another, so do not rely on what a command leaves on its job, and do not let a later command trip over it: a table created in `QTEMP` stays there for whichever command next runs on that job. With the default JDBC options statements are committed as they run, so no uncommitted changes are left behind; if `DB2i_JDBC_OPTIONS` turns auto commit off, uncommitted changes stay on whichever job ran them. Use `--fresh` for a command that needs a new job, or set `keepSession: false` (or `system add --no-keep-session`) to open a new connection for every command.

The session host listens on a socket in `~/.ibmi/run/` that only your OS user can open (directory `0700`, socket `0600`). For an SSH system it gets the host, user and key path, and no password. For a Mapepire system the starting command passes the password once on the host's standard input, so it never appears in the host's arguments or environment, where other processes could read it; the host keeps it in memory until the session closes. Its log, in the same directory, records when it starts and stops and any connection error, never SQL or a password.

While a session is open, any process running as your OS user can send SQL to it, as it could with your SSH key or a password stored in the config file. For a system whose password you type at each prompt, this is a change: the open session runs SQL for up to 5 minutes after the last command without that password. Set `keepSession: false` on such a system if that matters to you. A command on that system still asks for the password, because the CLI finds the session by its settings, password included.

Not covered by sessions: `ibmi sql --system a,b` runs on several systems, which open their own connections, and `ibmi system test`, which always opens a new connection.
