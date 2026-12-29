/**
 * Runs the mock Ollama server as a standalone process for end-to-end tests:
 *   MOCK_OLLAMA_PORT=3198 tsx src/testing/serve-ollama.ts
 * It starts with no models; "downloading" one installs it in a second or so.
 */
import { startMockOllama } from './mock-ollama.js';

const mock = await startMockOllama({
  port: Number(process.env.MOCK_OLLAMA_PORT ?? 3198),
  stepDelayMs: 300,
});
console.log(`mock ollama listening on ${mock.url}`);
const stop = () => void mock.close().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
