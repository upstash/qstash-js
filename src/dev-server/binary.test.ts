import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test";
import { ensureBinary } from "./binary";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import * as http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const CONCURRENT_CALLS = 4;
const TWO_DAYS_MS = 172_800_000;
const THIRTY_ONE_DAYS_S = 2_678_400;
const DEAD_PID = 2_147_483_000;
const EXECUTABLE = 0o755;
const SYSTEM_PATH = "/usr/bin:/bin";
const FAKE_BINARY = '#!/bin/sh\necho "fake qstash $@"\n';
const CORRUPT_VERSION = "9.9.9";
const MS_PER_SECOND = 1000;
const EXPECTED_VERSION_CHECKS = 2;
const EXPECTED_USER_AGENTS = 4;

const ENV_KEYS = [
  "QSTASH_DEV_CACHE_DIR",
  "QSTASH_DEV_VERSION",
  "QSTASH_DEV_BINARY",
  "CI",
  "PATH",
] as const;

const workDirectory = mkdtempSync(join(tmpdir(), "qstash-binary-test-"));

let server: http.Server;
let urls: { binaryUrlBase: string; listUrl: string };
let archive: Buffer;
let listedVersions: string[];
let listStatus: number;
const archiveHits = new Map<string, number>();
const userAgents: string[] = [];

const hits = (version: string) => archiveHits.get(version) ?? 0;
let listHits = 0;

const makeExecutable = (path: string, content = FAKE_BINARY) => {
  writeFileSync(path, content);
  chmodSync(path, EXECUTABLE);
};

let cacheCounter = 0;
const rejection = async (promise: Promise<unknown>): Promise<Error> => {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a rejection");
};

const freshCacheDirectory = () => {
  cacheCounter += 1;
  const directory = join(workDirectory, `cache-${cacheCounter}`);
  process.env.QSTASH_DEV_CACHE_DIR = directory;
  return directory;
};

beforeAll(async () => {
  const sourceDirectory = join(workDirectory, "archive-source");
  mkdirSync(sourceDirectory);
  makeExecutable(join(sourceDirectory, "qstash"));
  const archivePath = join(workDirectory, "archive.tar.gz");
  execFileSync("tar", ["-czf", archivePath, "-C", sourceDirectory, "qstash"]);
  archive = readFileSync(archivePath);

  server = http.createServer((request, response) => {
    userAgents.push(request.headers["user-agent"] ?? "");
    const url = request.url ?? "";
    if (url === "/list") {
      listHits += 1;
      const prefixes = listedVersions
        .map((v) => `<CommonPrefixes><Prefix>qstash/versions/${v}/</Prefix></CommonPrefixes>`)
        .join("");
      response.writeHead(listStatus);
      response.end(`<ListBucketResult>${prefixes}</ListBucketResult>`);
      return;
    }
    const match = /^\/versions\/([^/]+)\//.exec(url);
    if (!match) {
      response.writeHead(HTTP_NOT_FOUND);
      response.end();
      return;
    }
    const version = match[1];
    archiveHits.set(version, hits(version) + 1);
    response.writeHead(HTTP_OK);
    response.end(version === CORRUPT_VERSION ? "not an archive" : archive);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address() as { port: number };
  urls = {
    binaryUrlBase: `http://127.0.0.1:${port}/versions`,
    listUrl: `http://127.0.0.1:${port}/list`,
  };
});

afterAll(() => {
  server.close();
  rmSync(workDirectory, { recursive: true, force: true });
});

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
const savedWorkingDirectory = process.cwd();

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  delete process.env.QSTASH_DEV_VERSION;
  delete process.env.QSTASH_DEV_BINARY;
  delete process.env.CI;
  process.env.PATH = SYSTEM_PATH;
  freshCacheDirectory();
  listedVersions = ["1.0.0", "1.2.0", "1.10.0", "1.11.0-rc.1"];
  listStatus = HTTP_OK;
  archiveHits.clear();
  userAgents.length = 0;
  listHits = 0;
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  process.chdir(savedWorkingDirectory);
});

describe("ensureBinary", () => {
  test("downloads the latest stable version once and reuses it without checking again", async () => {
    const first = await ensureBinary(urls);
    const second = await ensureBinary(urls);

    expect(first).toEndWith("/1.10.0/qstash");
    expect(second).toBe(first);
    expect(execFileSync(first, ["dev"], { encoding: "utf8" })).toContain("fake qstash dev");
    expect(hits("1.10.0")).toBe(1);
    expect(listHits).toBe(1);
  });

  test("downloads once when several calls race", async () => {
    const paths = await Promise.all(
      Array.from({ length: CONCURRENT_CALLS }, () => ensureBinary(urls))
    );

    expect(new Set(paths).size).toBe(1);
    expect(hits("1.10.0")).toBe(1);
  });

  test("waits out a lock left by a dead process", async () => {
    const cacheRoot = process.env.QSTASH_DEV_CACHE_DIR ?? "";
    mkdirSync(cacheRoot, { recursive: true });
    writeFileSync(join(cacheRoot, "1.0.0.lock"), String(DEAD_PID));
    process.env.QSTASH_DEV_VERSION = "1.0.0";

    expect(await ensureBinary(urls)).toEndWith("/1.0.0/qstash");
    expect(existsSync(join(cacheRoot, "1.0.0.lock"))).toBe(false);
  });

  test("uses QSTASH_DEV_VERSION without listing versions", async () => {
    process.env.QSTASH_DEV_VERSION = "v1.0.0";

    expect(await ensureBinary(urls)).toEndWith("/1.0.0/qstash");
    expect(listHits).toBe(0);
  });

  test("rejects an invalid QSTASH_DEV_VERSION", async () => {
    process.env.QSTASH_DEV_VERSION = "../1.0.0";

    const error = await rejection(ensureBinary(urls));
    expect(error.message).toContain("Invalid QSTASH_DEV_VERSION");
  });

  test("checks for a newer version again after a day", async () => {
    const cacheRoot = process.env.QSTASH_DEV_CACHE_DIR ?? "";
    await ensureBinary(urls);
    writeFileSync(
      join(cacheRoot, "latest.json"),
      JSON.stringify({ version: "1.10.0", checkedAt: Date.now() - TWO_DAYS_MS })
    );
    listedVersions = [...listedVersions, "1.12.0"];

    expect(await ensureBinary(urls)).toEndWith("/1.12.0/qstash");
    expect(listHits).toBe(EXPECTED_VERSION_CHECKS);
  });

  test("in CI, uses the cached version without checking for a newer one", async () => {
    const cacheRoot = process.env.QSTASH_DEV_CACHE_DIR ?? "";
    await ensureBinary(urls);
    rmSync(join(cacheRoot, "latest.json"));
    listedVersions = [...listedVersions, "1.12.0"];
    process.env.CI = "true";

    expect(await ensureBinary(urls)).toEndWith("/1.10.0/qstash");
    expect(listHits).toBe(1);
  });

  test("falls back to the cached version when the check fails", async () => {
    const cacheRoot = process.env.QSTASH_DEV_CACHE_DIR ?? "";
    await ensureBinary(urls);
    rmSync(join(cacheRoot, "latest.json"));
    listStatus = HTTP_SERVER_ERROR;

    expect(await ensureBinary(urls)).toEndWith("/1.10.0/qstash");
  });

  test("does not download again after a failed install", async () => {
    const cacheRoot = process.env.QSTASH_DEV_CACHE_DIR ?? "";
    process.env.QSTASH_DEV_VERSION = CORRUPT_VERSION;

    const first = await rejection(ensureBinary(urls));
    expect(await rejection(ensureBinary(urls))).toBe(first);
    expect(hits(CORRUPT_VERSION)).toBe(1);
    expect(existsSync(join(cacheRoot, CORRUPT_VERSION))).toBe(false);
  });

  test("identifies itself with a User-Agent", async () => {
    await ensureBinary(urls);
    process.env.CI = "1";
    freshCacheDirectory();
    await ensureBinary(urls);

    expect(userAgents).toHaveLength(EXPECTED_USER_AGENTS);
    expect(userAgents[0]).toMatch(/^upstash-qstash-js@\S+ dev-server ci=0$/);
    expect(userAgents[1]).toMatch(/^upstash-qstash-js@\S+ dev-server ci=0$/);
    expect(userAgents[2]).toMatch(/^upstash-qstash-js@\S+ dev-server ci=1$/);
  });

  test("uses QSTASH_DEV_BINARY as is", async () => {
    const binary = join(workDirectory, "explicit-qstash");
    makeExecutable(binary);
    process.env.QSTASH_DEV_BINARY = binary;

    expect(await ensureBinary(urls)).toBe(binary);
    expect(listHits).toBe(0);

    process.env.QSTASH_DEV_BINARY = join(workDirectory, "missing-qstash");
    const error = await rejection(ensureBinary(urls));
    expect(error.message).toContain("QSTASH_DEV_BINARY");
  });

  test("uses a qstash binary on PATH, skipping an empty placeholder", async () => {
    const emptyDirectory = join(workDirectory, "path-empty");
    const binDirectory = join(workDirectory, "path-bin");
    mkdirSync(emptyDirectory, { recursive: true });
    mkdirSync(binDirectory, { recursive: true });
    makeExecutable(join(emptyDirectory, "qstash"), "");
    makeExecutable(join(binDirectory, "qstash"));
    process.env.PATH = `${emptyDirectory}:${binDirectory}:${SYSTEM_PATH}`;

    expect(await ensureBinary(urls)).toBe(join(binDirectory, "qstash"));
    expect(listHits).toBe(0);

    process.env.QSTASH_DEV_VERSION = "1.0.0";
    expect(await ensureBinary(urls)).toEndWith("/1.0.0/qstash");
  });

  test("uses the binary of an installed @upstash/qstash-cli", async () => {
    const project = join(workDirectory, "project");
    const cliPackage = join(project, "node_modules", "@upstash", "qstash-cli");
    mkdirSync(join(cliPackage, "bin"), { recursive: true });
    writeFileSync(join(project, "package.json"), "{}");
    writeFileSync(join(cliPackage, "package.json"), '{"name":"@upstash/qstash-cli"}');
    makeExecutable(join(cliPackage, "bin", "qstash"), "");
    process.chdir(project);

    expect(await ensureBinary(urls)).toEndWith("/1.10.0/qstash");

    makeExecutable(join(cliPackage, "bin", "qstash"));
    expect(await ensureBinary(urls)).toEndWith("/node_modules/@upstash/qstash-cli/bin/qstash");
  });

  test("removes versions unused for 30 days after an install", async () => {
    const cacheRoot = process.env.QSTASH_DEV_CACHE_DIR ?? "";
    for (const version of ["0.9.0", "0.9.1"]) {
      mkdirSync(join(cacheRoot, version), { recursive: true });
      makeExecutable(join(cacheRoot, version, "qstash"));
    }
    const monthAgo = Date.now() / MS_PER_SECOND - THIRTY_ONE_DAYS_S;
    utimesSync(join(cacheRoot, "0.9.0"), monthAgo, monthAgo);
    process.env.QSTASH_DEV_VERSION = "1.0.0";

    await ensureBinary(urls);

    expect(existsSync(join(cacheRoot, "0.9.0"))).toBe(false);
    expect(existsSync(join(cacheRoot, "0.9.1"))).toBe(true);
  });

  test(
    "downloads a working binary from the artifact bucket",
    async () => {
      const binaryPath = await ensureBinary();

      const output = execFileSync(binaryPath, ["--help"], { encoding: "utf8" });
      expect(output).toContain("qstash");
    },
    { timeout: 60_000 }
  );
});
