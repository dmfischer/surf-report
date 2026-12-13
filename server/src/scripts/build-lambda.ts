// `npm run build:lambda` [-- <output dir>]
//
// Builds the API Lambda's code into server/build/api/ (gitignored), ready to zip:
//   index.js, index.js.map  the Express server bundled by esbuild (AWS SDK left out: the runtime has it)
//   run.sh                  what the Lambda Web Adapter starts (the function's handler setting)
//   snapshot/               copied from server/snapshot/, which `npm run snapshot` writes first
// run.sh isn't marked executable here (Windows can't); Terraform's archive_file sets that in the zip.
import { cp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const SERVER_DIR = path.join(__dirname, "..", "..");
const DEFAULT_OUTPUT_DIR = path.join(SERVER_DIR, "build", "api");
const SNAPSHOT_DIR = path.join(SERVER_DIR, "snapshot");

// LF line endings on purpose: Linux would read "#!/bin/sh\r" as a program named "sh\r" and fail.
// `exec` replaces the shell with node, so Lambda's shutdown signal reaches node directly.
const RUN_SH = "#!/bin/sh\nexec node --enable-source-maps index.js\n";

async function main(): Promise<void> {
    console.log("Building Lambda...");

    const outputDir = path.resolve(process.argv[2] ?? DEFAULT_OUTPUT_DIR);

    await rm(outputDir, { recursive: true, force: true });

    await build({
        entryPoints: [path.join(__dirname, "..", "index.ts")],
        bundle: true,
        platform: "node",
        target: "node26",
        format: "cjs",
        sourcemap: true,
        external: ["@aws-sdk/*"],
        outfile: path.join(outputDir, "index.js"),
        logLevel: "info",
    });

    await writeFile(path.join(outputDir, "run.sh"), RUN_SH);
    await cp(SNAPSHOT_DIR, path.join(outputDir, "snapshot"), { recursive: true });

    console.log(`Lambda build written to ${outputDir}`);
}

main().catch((err) => {
    console.error("Build Lambda failed:", err);
    process.exitCode = 1;
});