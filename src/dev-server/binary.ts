/* eslint-disable no-console */
import { VERSION } from "../../version";
import {
  ARTIFACTS_LIST_URL,
  BINARY_URL_BASE,
  DEV_PREFIX,
  importFs,
  importChildProcess,
  importOs,
} from "./constants";
import { nativeGet } from "./http";

const LATEST_CHECK_INTERVAL_MS = 86_400_000;
const UNUSED_VERSION_TTL_MS = 2_592_000_000;
const LEFTOVER_TTL_MS = 3_600_000;
const BAD_ARCHIVE_TTL_MS = 600_000;
const LOCK_STALE_MS = 10_000;
const LOCK_HEARTBEAT_MS = 2000;
const LOCK_POLL_MS = 200;
const LOCK_MAX_WAIT_MS = 120_000;
const LIST_TIMEOUT_MS = 10_000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;
const PROBE_TIMEOUT_MS = 10_000;
const RENAME_ATTEMPTS = 5;
const RENAME_RETRY_MS = 200;
const EXECUTABLE_PERMISSION = 0o755;
// Older dev servers generate new signing keys on every start instead of using DEV_CREDENTIALS.
const MIN_LOCAL_VERSION = "2.21.0";
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;
const PINNABLE_VERSION = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;
const RETRYABLE_RENAME_CODES = new Set(["ENOTEMPTY", "EEXIST", "EPERM", "EBUSY", "EACCES"]);

type Env = Record<string, string | undefined>;
type ArtifactUrls = { binaryUrlBase: string; listUrl: string };
const DEFAULT_URLS: ArtifactUrls = { binaryUrlBase: BINARY_URL_BASE, listUrl: ARTIFACTS_LIST_URL };
type LatestCheck = { version: string; checkedAt: number };
type ProcessLike = {
  env?: Env;
  cwd?: () => string;
  pid?: number;
};

// Dynamic key so the Next.js Edge Runtime analyzer doesn't flag process.cwd() (see index.ts).
const _process = (): ProcessLike => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
  return (globalThis as any)["pro" + "cess"] ?? {};
};

const badArchives = new Map<string, { error: Error; at: number }>();

// eslint-disable-next-line @typescript-eslint/no-empty-function
const ignoreError = () => {};

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export const ensureBinary = async (urls: ArtifactUrls = DEFAULT_URLS): Promise<string> => {
  const env = _process().env ?? {};

  const explicitBinary = env.QSTASH_DEV_BINARY;
  if (explicitBinary) {
    if (!(await isUsableBinary(explicitBinary))) {
      throw new Error(
        `[QStash Dev] QSTASH_DEV_BINARY is not an executable file: ${explicitBinary}`
      );
    }
    return explicitBinary;
  }

  const pinnedVersion = parsePinnedVersion(env.QSTASH_DEV_VERSION);
  if (!pinnedVersion) {
    const localBinary = await findLocalBinary(env);
    if (localBinary) {
      console.log(`${DEV_PREFIX} Using ${localBinary}`);
      return localBinary;
    }
  }

  const ci = isCI(env);
  const userAgent = `upstash-qstash-js@${VERSION} dev-server ci=${ci ? 1 : 0}`;
  const cacheRoot = await findCacheRoot(env);
  const versionsRoot = await findVersionsRoot(cacheRoot);
  const install = (version: string) =>
    installVersion(version, versionsRoot, urls.binaryUrlBase, userAgent);

  if (pinnedVersion) return install(pinnedVersion);

  const installedVersions = await listInstalledVersions(versionsRoot);
  const newestInstalled = installedVersions.at(-1);
  if (ci && newestInstalled) {
    console.log(
      `${DEV_PREFIX} Using cached v${newestInstalled}. CI does not check for newer versions, set QSTASH_DEV_VERSION to choose one.`
    );
    return install(newestInstalled);
  }

  const latestCheck = await readLatestCheck(cacheRoot);
  const checkAge = latestCheck ? Date.now() - latestCheck.checkedAt : -1;
  const freshCheck = checkAge >= 0 && checkAge < LATEST_CHECK_INTERVAL_MS ? latestCheck : undefined;

  let latest: string;
  if (freshCheck) {
    latest = freshCheck.version;
  } else {
    try {
      latest = await fetchLatestVersion(urls.listUrl, userAgent);
    } catch (error) {
      if (!newestInstalled) throw error;
      console.log(`${DEV_PREFIX} Offline, using local v${newestInstalled}`);
      return install(newestInstalled);
    }
  }

  let binaryPath: string;
  try {
    binaryPath = await install(latest);
  } catch (error) {
    if (!newestInstalled) throw error;
    console.warn(
      `${DEV_PREFIX} Could not install v${latest}, using local v${newestInstalled}:`,
      error
    );
    return install(newestInstalled);
  }
  if (!freshCheck) await writeLatestCheck(cacheRoot, latest);
  return binaryPath;
};

const parsePinnedVersion = (value: string | undefined): string | undefined => {
  const version = value?.trim().replace(/^v/, "");
  if (!version) return undefined;
  if (!PINNABLE_VERSION.test(version)) {
    throw new Error(`[QStash Dev] Invalid QSTASH_DEV_VERSION: ${value}`);
  }
  return version;
};

const isCI = (env: Env): boolean => {
  const value = env.CI;
  return value !== undefined && value !== "" && value !== "false" && value !== "0";
};

const getBinaryName = async (): Promise<string> => {
  const os = await importOs();
  return os.platform() === "win32" ? "qstash.exe" : "qstash";
};

const isUsableBinary = async (path: string): Promise<boolean> => {
  const fs = await importFs();
  try {
    const stats = await fs.promises.stat(path);
    if (!stats.isFile() || stats.size === 0) return false;
    await fs.promises.access(path, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const findLocalBinary = async (env: Env): Promise<string | undefined> => {
  const os = await importOs();
  const binaryName = await getBinaryName();
  const directories: string[] = [];

  const cliPackageDirectory = await findCliPackageDirectory();
  if (cliPackageDirectory) directories.push(`${cliPackageDirectory}/bin`);

  const pathDelimiter = os.platform() === "win32" ? ";" : ":";
  directories.push(...(env.PATH ?? "").split(pathDelimiter).filter(Boolean));

  for (const directory of directories) {
    const candidate = `${directory}/${binaryName}`;
    if ((await isUsableBinary(candidate)) && (await isSupportedQstash(candidate))) return candidate;
  }
  return undefined;
};

// Also rejects a pnpm shim of a CLI whose postinstall never ran, and builds too old to have a `version` command.
const isSupportedQstash = async (path: string): Promise<boolean> => {
  const childProcess = await importChildProcess();
  return new Promise((resolve) => {
    try {
      childProcess.execFile(path, ["version"], { timeout: PROBE_TIMEOUT_MS }, (error, stdout) => {
        const version = /^v?(\d+\.\d+\.\d+)/.exec(stdout.trim())?.[1];
        resolve(!error && version !== undefined && compareSemver(version, MIN_LOCAL_VERSION) >= 0);
      });
    } catch {
      // A binary for another platform throws ENOEXEC here instead of reaching the callback.
      resolve(false);
    }
  });
};

const findCliPackageDirectory = async (): Promise<string | undefined> => {
  const fs = await importFs();
  let directory = _process().cwd?.();
  // Not require.resolve: without a node_modules directory, Bun would install the CLI from npm.
  while (directory) {
    const candidate = `${directory}/node_modules/@upstash/qstash-cli`;
    if (fs.existsSync(`${candidate}/package.json`)) return candidate;
    directory = directory.replace(/[/\\]?[^/\\]*$/, "");
  }
  return undefined;
};

const findCacheRoot = async (env: Env): Promise<string> => {
  const fs = await importFs();
  const os = await importOs();

  let cacheRoot = env.QSTASH_DEV_CACHE_DIR;
  if (!cacheRoot) {
    const home = os.homedir();
    const platform = os.platform();
    const xdgCacheHome = env.XDG_CACHE_HOME;
    let base: string;
    if (platform === "darwin") {
      base = `${home}/Library/Caches`;
    } else if (platform === "win32") {
      base = env.LOCALAPPDATA ?? `${home}/AppData/Local`;
    } else {
      base = xdgCacheHome?.startsWith("/") ? xdgCacheHome : `${home}/.cache`;
    }
    // Not upstash/qstash-dev: older SDK versions delete that whole directory on every new release.
    cacheRoot = `${base}/upstash/qstash-server`;
  }

  await fs.promises.mkdir(cacheRoot, { recursive: true });
  return cacheRoot;
};

const findVersionsRoot = async (cacheRoot: string): Promise<string> => {
  const fs = await importFs();
  const os = await importOs();
  const versionsRoot = `${cacheRoot}/${os.platform()}-${os.arch()}`;
  await fs.promises.mkdir(versionsRoot, { recursive: true });
  return versionsRoot;
};

const listInstalledVersions = async (versionsRoot: string): Promise<string[]> => {
  const fs = await importFs();
  const binaryName = await getBinaryName();
  let entries: string[];
  try {
    entries = await fs.promises.readdir(versionsRoot);
  } catch {
    return [];
  }

  const versions: string[] = [];
  for (const entry of entries) {
    if (
      STABLE_VERSION.test(entry) &&
      (await isUsableBinary(`${versionsRoot}/${entry}/${binaryName}`))
    ) {
      versions.push(entry);
    }
  }
  return versions.sort(compareSemver);
};

const readLatestCheck = async (cacheRoot: string): Promise<LatestCheck | undefined> => {
  const fs = await importFs();
  try {
    const content = await fs.promises.readFile(`${cacheRoot}/latest.json`, "utf8");
    const parsed = JSON.parse(content) as Partial<LatestCheck>;
    if (
      typeof parsed.version === "string" &&
      STABLE_VERSION.test(parsed.version) &&
      typeof parsed.checkedAt === "number"
    ) {
      return { version: parsed.version, checkedAt: parsed.checkedAt };
    }
  } catch {
    // Missing or unreadable: check again.
  }
  return undefined;
};

const writeLatestCheck = async (cacheRoot: string, version: string): Promise<void> => {
  const fs = await importFs();
  const check: LatestCheck = { version, checkedAt: Date.now() };
  try {
    await fs.promises.writeFile(`${cacheRoot}/latest.json`, JSON.stringify(check));
  } catch {
    // A read-only cache only costs another check next time.
  }
};

const fetchLatestVersion = async (listUrl: string, userAgent: string): Promise<string> => {
  const { ok, statusCode, body } = await nativeGet(
    listUrl,
    { "User-Agent": userAgent },
    LIST_TIMEOUT_MS
  );

  if (!ok) {
    throw new Error(`[QStash Dev] Failed to fetch latest version: HTTP ${statusCode}`);
  }

  // Parse <CommonPrefixes><Prefix>qstash/versions/X.Y.Z/</Prefix></CommonPrefixes>
  const xml = body.toString();
  const versions: string[] = [];
  const re = /<Prefix>qstash\/versions\/([^/<]+)\/<\/Prefix>/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const v = match[1];
    // Skip pre-releases (e.g. 2.20.7-rc.1). Only stable X.Y.Z.
    if (STABLE_VERSION.test(v)) versions.push(v);
  }

  if (versions.length === 0) {
    throw new Error("[QStash Dev] No stable versions found in artifact bucket");
  }

  versions.sort(compareSemver);
  const latest = versions.at(-1);
  if (!latest) {
    throw new Error("[QStash Dev] No stable versions found in artifact bucket");
  }
  return latest;
};

const compareSemver = (a: string, b: string): number => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (const [index, part] of pa.entries()) {
    if (part !== pb[index]) return part - pb[index];
  }
  return 0;
};

const installVersion = async (
  version: string,
  versionsRoot: string,
  binaryUrlBase: string,
  userAgent: string
): Promise<string> => {
  const fs = await importFs();
  const versionDirectory = `${versionsRoot}/${version}`;
  const binaryPath = `${versionDirectory}/${await getBinaryName()}`;

  if (!(await isUsableBinary(binaryPath))) {
    const badArchive = badArchives.get(version);
    if (badArchive && Date.now() - badArchive.at < BAD_ARCHIVE_TTL_MS) throw badArchive.error;

    await withLock(`${versionsRoot}/${version}.lock`, version, async () => {
      if (await isUsableBinary(binaryPath)) return;
      await downloadVersion(version, versionsRoot, binaryUrlBase, userAgent);
      await pruneUnusedVersions(versionsRoot, version);
    });
  }

  // The directory's mtime is its last use, which pruning reads.
  const now = new Date();
  try {
    await fs.promises.utimes(versionDirectory, now, now);
  } catch {
    // Read-only cache: it is never pruned either.
  }
  return binaryPath;
};

// The lock only saves duplicate downloads: installs are safe without it, so a lost race costs a second download.
const withLock = async (
  lockPath: string,
  version: string,
  run: () => Promise<void>
): Promise<void> => {
  const fs = await importFs();
  const token = `${_process().pid ?? 0}-${Date.now()}-${Math.random()}`;
  const waitUntil = Date.now() + LOCK_MAX_WAIT_MS;
  let announced = false;
  for (;;) {
    try {
      await fs.promises.writeFile(lockPath, token, { flag: "wx" });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        await fs.promises.rm(lockPath, { force: true }).catch(ignoreError);
        throw error;
      }
    }

    if (await isStaleLock(lockPath)) {
      await fs.promises.rm(lockPath, { force: true });
      continue;
    }
    if (Date.now() > waitUntil) return run();
    if (!announced) {
      console.log(`${DEV_PREFIX} Waiting for another process to download v${version}...`);
      announced = true;
    }
    await sleep(LOCK_POLL_MS);
  }

  const heartbeat = setInterval(() => {
    const now = new Date();
    fs.promises.utimes(lockPath, now, now).catch(ignoreError);
  }, LOCK_HEARTBEAT_MS);

  try {
    (heartbeat as { unref?: () => void }).unref?.();
    await run();
  } finally {
    clearInterval(heartbeat);
    const holder = await fs.promises.readFile(lockPath, "utf8").catch(() => "");
    if (holder === token) await fs.promises.rm(lockPath, { force: true });
  }
};

const isStaleLock = async (lockPath: string): Promise<boolean> => {
  const fs = await importFs();
  try {
    const stats = await fs.promises.stat(lockPath);
    return Date.now() - stats.mtimeMs > LOCK_STALE_MS;
  } catch {
    return false;
  }
};

const rememberBadArchive = (version: string, cause: unknown): Error => {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  badArchives.set(version, { error, at: Date.now() });
  return error;
};

const downloadVersion = async (
  version: string,
  versionsRoot: string,
  binaryUrlBase: string,
  userAgent: string
): Promise<void> => {
  const fs = await importFs();
  const childProcess = await importChildProcess();
  const os = await importOs();

  const osPlatform = os.platform();
  const isWindows = osPlatform === "win32";
  const platform = isWindows ? "windows" : osPlatform === "darwin" ? "darwin" : "linux";
  const arch = os.arch() === "arm64" ? "arm64" : "amd64";
  const extension = isWindows ? "zip" : "tar.gz";
  const archiveName = `qstash-server_${version}_${platform}_${arch}.${extension}`;
  const binaryName = await getBinaryName();

  console.log(`${DEV_PREFIX} Downloading dev server v${version}...`);
  const { ok, statusCode, body } = await nativeGet(
    `${binaryUrlBase}/${version}/${archiveName}`,
    { "User-Agent": userAgent },
    DOWNLOAD_IDLE_TIMEOUT_MS
  );
  if (!ok) {
    throw new Error(`[QStash Dev] Failed to download binary: HTTP ${statusCode}`);
  }

  const versionDirectory = `${versionsRoot}/${version}`;
  const temporaryDirectory = `${versionsRoot}/.tmp-${version}-${_process().pid ?? 0}-${Date.now()}`;
  try {
    await fs.promises.mkdir(temporaryDirectory, { recursive: true });
    const archivePath = `${temporaryDirectory}/${archiveName}`;
    await fs.promises.writeFile(archivePath, new Uint8Array(body));
    try {
      childProcess.execFileSync("tar", ["-xf", archivePath, "-C", temporaryDirectory], {
        stdio: "pipe",
      });
    } catch (error) {
      throw rememberBadArchive(version, error);
    }
    await fs.promises.rm(archivePath, { force: true }).catch(ignoreError);

    const extractedBinary = `${temporaryDirectory}/${binaryName}`;
    if (!isWindows) {
      await fs.promises.chmod(extractedBinary, EXECUTABLE_PERMISSION).catch(ignoreError);
    }
    if (!(await isUsableBinary(extractedBinary))) {
      throw rememberBadArchive(
        version,
        new Error(`[QStash Dev] The v${version} archive has no ${binaryName}`)
      );
    }
    await placeVersion(temporaryDirectory, versionDirectory, `${versionDirectory}/${binaryName}`);
  } finally {
    await fs.promises
      .rm(temporaryDirectory, { recursive: true, force: true, maxRetries: RENAME_ATTEMPTS })
      .catch(ignoreError);
  }
};

// Renamed into place so an interrupted install never leaves a complete-looking version directory.
const placeVersion = async (
  temporaryDirectory: string,
  versionDirectory: string,
  binaryPath: string
): Promise<void> => {
  const fs = await importFs();
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.promises.rename(temporaryDirectory, versionDirectory);
      return;
    } catch (error) {
      if (await isUsableBinary(binaryPath)) return;
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!RETRYABLE_RENAME_CODES.has(code) || attempt >= RENAME_ATTEMPTS) throw error;
      // Without a usable binary the directory is a broken leftover (or Windows still holds it).
      await fs.promises.rename(versionDirectory, `${temporaryDirectory}-broken`).catch(ignoreError);
      await sleep(RENAME_RETRY_MS * attempt);
    }
  }
};

const pruneUnusedVersions = async (versionsRoot: string, keep: string): Promise<void> => {
  const fs = await importFs();
  let entries: string[];
  try {
    entries = await fs.promises.readdir(versionsRoot);
  } catch {
    return;
  }

  for (const entry of entries) {
    const isOtherVersion = PINNABLE_VERSION.test(entry) && entry !== keep;
    const isLeftover = entry.startsWith(".tmp-");
    if (!isOtherVersion && !isLeftover) continue;

    const path = `${versionsRoot}/${entry}`;
    try {
      const stats = await fs.promises.stat(path);
      const maxAge = isOtherVersion ? UNUSED_VERSION_TTL_MS : LEFTOVER_TTL_MS;
      if (Date.now() - stats.mtimeMs > maxAge) {
        await fs.promises.rm(path, { recursive: true, force: true, maxRetries: RENAME_ATTEMPTS });
      }
    } catch {
      // Removed concurrently, or still in use on Windows: retried on the next install.
    }
  }
};
