// The reader's home folder, looked up only while the app runs.
//
// Next's file tracing evaluates `homedir()` at build time and then scans the
// folder it names for files to ship. On a build machine whose checkout is
// outside the home folder (the Windows release runner) that walks the whole of
// it and the build fails on the first unreadable entry. Loading "os" this way
// is something the tracer can't evaluate, so always use this, not
// `os.homedir()`, in server code.
export function homeDir(): string {
  return process.getBuiltinModule("os").homedir();
}
