// Runs right after esbuild has bundled a Lambda (NodejsFunction `commandHooks.afterBundling`).
// It adds the extra files the function needs next to the bundled index.js, inside the folder CDK
// will zip and upload as the Lambda's code.
//
// Usage: node after-bundling.js <serverDir> <outputDir> <api|writeup>
//
// Why a Node script instead of `cp`/`chmod` in the hook itself? CDK runs hook commands with
// bash on Linux/macOS but with cmd.exe on Windows, so shell commands differ by OS. `node script.js`
// works the same everywhere.
//
// Plain JavaScript (not TypeScript) so it runs with just `node`, with no compile step.

const fs = require("fs");
const path = require("path");

const [serverDir, outputDir, kind] = process.argv.slice(2);
if (!serverDir || !outputDir || (kind !== "api" && kind !== "writeup")) {
  console.error("Usage: node after-bundling.js <serverDir> <outputDir> <api|writeup>");
  process.exit(1);
}

// 1. The startup snapshot (stations.json, buoys.json) from `npm run snapshot` in server/.
//    Both Lambdas read it via SNAPSHOT_DIR=/var/task/snapshot instead of downloading ~3,500 NOAA
//    stations and the NDBC lists on every cold start. If it's missing the server falls back to a
//    live fetch (slower cold start, not a crash), so we copy it when present and otherwise carry on.
//    The CDK app itself warns (or fails, with -c requireSnapshot=true) before bundling starts.
const snapshotSrc = path.join(serverDir, "snapshot");
if (fs.existsSync(snapshotSrc)) {
  fs.cpSync(snapshotSrc, path.join(outputDir, "snapshot"), { recursive: true });
}

// 2. For the API only: run.sh, the "handler" the Lambda Web Adapter starts.
//    How the adapter works: with AWS_LAMBDA_EXEC_WRAPPER=/opt/bootstrap, Lambda runs the adapter's
//    bootstrap (from the layer) instead of the normal Node runtime. The bootstrap executes the file
//    named by the function's handler setting (run.sh), which starts our Express server as an
//    ordinary long-running process listening on PORT. The adapter waits until GET /health answers,
//    then turns each Lambda event (an API Gateway request) into a real HTTP request to localhost.
//    So the bundled index.js never exports a handler: it just calls app.listen(), like in dev.
if (kind === "api") {
  const runSh = [
    "#!/bin/sh",
    // `exec` replaces the shell with node, so signals from Lambda reach node directly.
    // --enable-source-maps makes stack traces point at the original .ts lines (we ship index.js.map).
    "exec node --enable-source-maps index.js",
    "",
  ].join("\n"); // LF line endings even on Windows: "#!/bin/sh\r" would fail on Linux.
  const runShPath = path.join(outputDir, "run.sh");
  fs.writeFileSync(runShPath, runSh);
  // Must be executable. On Windows chmod has no effect (NTFS has no exec bit), which is why
  // deploys go through CI on Linux; see infra/README.md.
  fs.chmodSync(runShPath, 0o755);
}
