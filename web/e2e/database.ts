// Direct writes to the run's Postgres, for state that no route makes any more.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { control } from "./stack.ts";

/** Runs one SQL statement as the database's owner; needs `psql` on the PATH. */
export async function sql(statement: string): Promise<void> {
  await promisify(execFile)("psql", [
    "--no-psqlrc",
    "--set=ON_ERROR_STOP=1",
    "--command",
    statement,
    control.databaseUrl,
  ]);
}
