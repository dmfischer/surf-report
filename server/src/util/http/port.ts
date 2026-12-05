// The port the server listens on. Locally nothing sets PORT, so it's 3001 (the Vite proxy expects
// that). On AWS Lambda the Lambda Web Adapter forwards requests to the port in PORT (8080 by default).
export const DEFAULT_PORT = 3001;

// Environment variables are always strings (or undefined), so parse and check the value. A typo like
// PORT=30o1 would otherwise become NaN, and listen(NaN) quietly picks a random port.
export function parsePort(value: string | undefined): number {
    if (value === undefined || value.trim() === "") {
        return DEFAULT_PORT;
    }
    const port = Number(value);
    // Valid TCP ports are whole numbers 1-65535 (0 means "any free port", which we never want).
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        console.warn(`Ignoring invalid PORT "${value}", using ${DEFAULT_PORT}`);
        return DEFAULT_PORT;
    }
    return port;
}
