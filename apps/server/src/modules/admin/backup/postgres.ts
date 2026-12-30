import { spawn, type ChildProcess } from 'node:child_process'

/** A database address for the PostgreSQL tools, with the password in the environment, where `ps` does not show it. */
export function toolConnection(databaseUrl: string): { target: string; env: NodeJS.ProcessEnv } {
  const url = new URL(databaseUrl)
  // Like libpq, a password in the query wins over the one before the host.
  const password = url.searchParams.get('password') ?? decodeURIComponent(url.password)
  url.password = ''
  url.searchParams.delete('password')
  return { target: `--dbname=${url}`, env: { ...process.env, ...(password ? { PGPASSWORD: password } : {}) } }
}

export class ToolError extends Error {}

/** Waits for a tool and turns a missing program or a failure into a readable error. */
export function finished(child: ChildProcess, tool: string): Promise<void> {
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000) })
  return new Promise((resolve, reject) => {
    child.once('error', (error: NodeJS.ErrnoException) => reject(new ToolError(error.code === 'ENOENT'
      ? `${tool} was not found. Install the PostgreSQL client tools on the server (the Docker image has them).`
      : `${tool} could not run: ${error.message}`)))
    child.once('close', (code, signal) => {
      if (code === 0) resolve()
      else reject(new ToolError(`${tool} failed: ${stderr.trim() || (signal ?? `exit code ${code}`)}`))
    })
  })
}

/** Runs a tool and answers what it printed. For small outputs only. */
export async function output(tool: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const child = spawn(tool, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
  const chunks: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
  await finished(child, tool)
  return Buffer.concat(chunks).toString('utf8')
}
