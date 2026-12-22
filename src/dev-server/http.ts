import { importHttp, importHttps } from "./constants";

const HTTP_OK = 200;
const HTTP_MULTI_CHOICE = 300;

/**
 * Make an HTTP/HTTPS GET request using node:http/node:https.
 *
 * We intentionally avoid global fetch here because frameworks like Next.js
 * patch it with caching behavior that breaks dev server operations:
 * - Next.js tried to cache the ~12MB binary download, hit a 2MB limit, and errored
 * - Health checks returned stale cached 200s from previous runs, causing the SDK
 *   to skip starting a new server when the old one was dead
 *
 * node:http/node:https bypass all framework fetch patching.
 */
export const nativeGet = async (
  url: string,
  headers?: Record<string, string>,
  timeoutMs?: number
): Promise<{ ok: boolean; statusCode: number; body: Buffer }> => {
  const parsedUrl = new URL(url);
  const httpModule = parsedUrl.protocol === "https:" ? await importHttps() : await importHttp();

  return new Promise((resolve, reject) => {
    // Not request.setTimeout: Bun does not apply it once the headers have arrived.
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const restartIdleTimer = () => {
      clearTimeout(idleTimer);
      if (!timeoutMs) return;
      idleTimer = setTimeout(() => {
        const error = new Error("Request timed out");
        reject(error);
        request.destroy(error);
      }, timeoutMs);
    };
    const fail = (error: Error) => {
      clearTimeout(idleTimer);
      reject(error);
    };

    const request = httpModule.get(url, { headers }, (response) => {
      const chunks: Uint8Array[] = [];
      restartIdleTimer();
      response.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        restartIdleTimer();
      });
      response.on("end", () => {
        clearTimeout(idleTimer);
        const statusCode = response.statusCode ?? 0;
        resolve({
          ok: statusCode >= HTTP_OK && statusCode < HTTP_MULTI_CHOICE,
          statusCode,
          body: Buffer.concat(chunks),
        });
      });
      response.on("error", fail);
    });

    restartIdleTimer();
    request.on("error", fail);
  });
};
