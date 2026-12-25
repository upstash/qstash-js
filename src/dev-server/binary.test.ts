import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test";
import { ensureBinary } from "./binary";
import { nativeGet } from "./http";
import { execFile, execFileSync } from "node:child_process";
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
const STALE_LOCK_AGE_S = 60;
const DOWNLOAD_DELAY_MS = 300;
const STALL_TIMEOUT_MS = 200;
const CHILD_PROCESSES = 4;
const CHILD_TEST_TIMEOUT_MS = 30_000;
const PLATFORM_DIRECTORY = `${process.platform}-${process.arch}`;
const EXECUTABLE = 0o755;
const SYSTEM_PATH = "/usr/bin:/bin";
const FAKE_BINARY =
  '#!/bin/sh\nif [ "$1" = version ]; then echo 2.44.2; else echo "fake qstash $@"; fi\n';
const CORRUPT_VERSION = "9.9.9";
const UNINSTALLABLE_VERSION = "1.13.0";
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
let downloadDelayMs: number;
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

const versionsRoot = () => join(process.env.QSTASH_DEV_CACHE_DIR ?? "", PLATFORM_DIRECTORY);

const childScript = join(workDirectory, "ensure-binary-child.ts");

const ensureBinaryInChildren = (count: number) =>
  Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<string>((resolve, reject) => {
          execFile(
            process.execPath,
            [childScript, JSON.stringify(urls)],
            { env: { ...process.env } },
            (error, stdout, stderr) => {
              if (error) {
                reject(new Error(`${error.message}\n${stderr}`));
                return;
              }
              resolve(stdout.trim().split("\n").at(-1) ?? "");
            }
          );
        })
    )
  );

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
  writeFileSync(
    childScript,
    `import { ensureBinary } from ${JSON.stringify(join(import.meta.dir, "binary.ts"))};\n` +
      "console.log(await ensureBinary(JSON.parse(process.argv[2])));\n"
  );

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
    const corrupt = version === CORRUPT_VERSION || version === UNINSTALLABLE_VERSION;
    setTimeout(() => {
      response.writeHead(HTTP_OK);
      response.end(corrupt ? "not an archive" : archive);
    }, downloadDelayMs);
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
  downloadDelayMs = 0;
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

describe("nativeGet", () => {
  test("times out when the body stalls", async () => {
    const stalling = http.createServer((_request, response) => {
      response.writeHead(HTTP_OK);
      response.write("partial");
    });
    await new Promise<void>((resolve) => {
      stalling.listen(0, "127.0.0.1", resolve);
    });
    const { port } = stalling.address() as { port: number };
    try {
      const error = await rejection(
        nativeGet(`http://127.0.0.1:${port}/`, undefined, STALL_TIMEOUT_MS)
      );
      expect(error.message).toBe("Request timed out");
    } finally {
      stalling.closeAllConnections();
      stalling.close();
    }
  });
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

  test("takes over a lock that is no longer refreshed", async () => {
    const lockPath = join(versionsRoot(), "1.0.0.lock");
    mkdirSync(versionsRoot(), { recursive: true });
    writeFileSync(lockPath, "");
    const staleTime = Date.now() / MS_PER_SECOND - STALE_LOCK_AGE_S;
    utimesSync(lockPath, staleTime, staleTime);
    process.env.QSTASH_DEV_VERSION = "1.0.0";

    expect(await ensureBinary(urls)).toEndWith(`/${PLATFORM_DIRECTORY}/1.0.0/qstash`);
    expect(existsSync(lockPath)).toBe(false);
  });

  test(
    "downloads once across processes",
    async () => {
      downloadDelayMs = DOWNLOAD_DELAY_MS;

      const paths = await ensureBinaryInChildren(CHILD_PROCESSES);

      expect(new Set(paths).size).toBe(1);
      expect(existsSync(paths[0])).toBe(true);
      expect(hits("1.10.0")).toBe(1);
    },
    { timeout: CHILD_TEST_TIMEOUT_MS }
  );

  test(
    "processes racing for a stale lock all end with a working install",
    async () => {
      const lockPath = join(versionsRoot(), "1.10.0.lock");
      mkdirSync(versionsRoot(), { recursive: true });
      writeFileSync(lockPath, "");
      const staleTime = Date.now() / MS_PER_SECOND - STALE_LOCK_AGE_S;
      utimesSync(lockPath, staleTime, staleTime);
      downloadDelayMs = DOWNLOAD_DELAY_MS;

      const paths = await ensureBinaryInChildren(CHILD_PROCESSES);

      expect(new Set(paths).size).toBe(1);
      expect(execFileSync(paths[0], ["dev"], { encoding: "utf8" })).toContain("fake qstash dev");
    },
    { timeout: CHILD_TEST_TIMEOUT_MS }
  );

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

  test("checks again when the last check is dated in the future", async () => {
    const cacheRoot = process.env.QSTASH_DEV_CACHE_DIR ?? "";
    await ensureBinary(urls);
    writeFileSync(
      join(cacheRoot, "latest.json"),
      JSON.stringify({ version: "1.10.0", checkedAt: Date.now() + TWO_DAYS_MS })
    );
    listedVersions = [...listedVersions, "1.12.0"];

    expect(await ensureBinary(urls)).toEndWith("/1.12.0/qstash");
  });

  test("keeps using the cached version when a newer one fails to install", async () => {
    const cacheRoot = process.env.QSTASH_DEV_CACHE_DIR ?? "";
    await ensureBinary(urls);
    rmSync(join(cacheRoot, "latest.json"));
    listedVersions = [...listedVersions, UNINSTALLABLE_VERSION];

    expect(await ensureBinary(urls)).toEndWith("/1.10.0/qstash");
    expect(existsSync(join(cacheRoot, "latest.json"))).toBe(false);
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

  test("does not download an archive again after it failed to extract", async () => {
    process.env.QSTASH_DEV_VERSION = CORRUPT_VERSION;

    const first = await rejection(ensureBinary(urls));
    expect(await rejection(ensureBinary(urls))).toBe(first);
    expect(hits(CORRUPT_VERSION)).toBe(1);
    expect(existsSync(join(versionsRoot(), CORRUPT_VERSION))).toBe(false);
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

  test("skips a qstash on PATH that does not start", async () => {
    const shimDirectory = join(workDirectory, "path-shim");
    mkdirSync(shimDirectory, { recursive: true });
    makeExecutable(join(shimDirectory, "qstash"), "#!/bin/sh\nexit 1\n");
    process.env.PATH = `${shimDirectory}:${SYSTEM_PATH}`;

    expect(await ensureBinary(urls)).toEndWith(`/${PLATFORM_DIRECTORY}/1.10.0/qstash`);
  });

  test.each(["echo 2.20.10", "echo 'Usage: qstash-cli [command]'"])(
    "skips a qstash on PATH that is too old: %s",
    async (command) => {
      const oldDirectory = mkdtempSync(join(workDirectory, "path-old-"));
      makeExecutable(join(oldDirectory, "qstash"), `#!/bin/sh\n${command}\n`);
      process.env.PATH = `${oldDirectory}:${SYSTEM_PATH}`;

      expect(await ensureBinary(urls)).toEndWith(`/${PLATFORM_DIRECTORY}/1.10.0/qstash`);
    }
  );

  test("skips a qstash on PATH built for another platform", async () => {
    const foreignDirectory = join(workDirectory, "path-foreign");
    mkdirSync(foreignDirectory, { recursive: true });
    makeExecutable(join(foreignDirectory, "qstash"), "\u007FELF not for this machine");
    process.env.PATH = `${foreignDirectory}:${SYSTEM_PATH}`;

    expect(await ensureBinary(urls)).toEndWith(`/${PLATFORM_DIRECTORY}/1.10.0/qstash`);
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

    const workspace = join(project, "apps", "web");
    mkdirSync(workspace, { recursive: true });
    process.chdir(workspace);
    expect(await ensureBinary(urls)).toEndWith("/node_modules/@upstash/qstash-cli/bin/qstash");
  });

  test("removes versions unused for 30 days after an install", async () => {
    for (const version of ["0.9.0", "0.9.1"]) {
      mkdirSync(join(versionsRoot(), version), { recursive: true });
      makeExecutable(join(versionsRoot(), version, "qstash"));
    }
    const monthAgo = Date.now() / MS_PER_SECOND - THIRTY_ONE_DAYS_S;
    utimesSync(join(versionsRoot(), "0.9.0"), monthAgo, monthAgo);
    process.env.QSTASH_DEV_VERSION = "1.0.0";

    await ensureBinary(urls);

    expect(existsSync(join(versionsRoot(), "0.9.0"))).toBe(false);
    expect(existsSync(join(versionsRoot(), "0.9.1"))).toBe(true);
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
