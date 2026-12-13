async function main(): Promise<void> {
    console.log("Building Lambda...");
}

main().catch((err) => {
    console.error("Build Lambda failed:", err);
    process.exitCode = 1;
});