/* eslint-disable no-console */
import { VERSION } from "../../version";
import {
  ARTIFACTS_LIST_URL,
  BINARY_URL_BASE,
  DEV_PREFIX,
  importFs,
  importChildProcess,
  importModule,
  importOs,
} from "./constants";
import { nativeGet } from "./http";

const LATEST_CHECK_INTERVAL_MS = 86_400_000;
const UNUSED_VERSION_TTL_MS = 2_592_000_000;
const STALE_LOCK_MS = 600_000;
const LOCK_POLL_MS = 200;
const EXECUTABLE_PERMISSION = 0o755;
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;
const PINNABLE_VERSION = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/;

type Env = Record<string, string | undefined>;
type ArtifactUrls = { binaryUrlBase: string; listUrl: string };
const DEFAULT_URLS: ArtifactUrls = { binaryUrlBase: BINARY_URL_BASE, listUrl: ARTIFACTS_LIST_URL };
type LatestCheck = { version: string; checkedAt: number };
type ProcessLike = {
  env?: Env;
  cwd?: () => string;
  pid?: number;
  kill?: (pid: number, signal: number) => boolean;
};

// Dynamic key so the Next.js Edge Runtime analyzer doesn't flag process.cwd() (see index.ts).
const _process = (): ProcessLike => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return
  return (globalThis as any)["pro" + "cess"] ?? {};
};

// Failures after a successful download repeat on retry, so they are never downloaded twice.
const failedInstalls = new Map<string, Error>();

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
  const version = pinnedVersion ?? (await resolveVersion(cacheRoot, urls.listUrl, userAgent, ci));
  return installVersion(version, cacheRoot, urls.binaryUrlBase, userAgent);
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
    if (await isUsableBinary(candidate)) return candidate;
  }
  return undefined;
};

const findCliPackageDirectory = async (): Promise<string | undefined> => {
  const workingDirectory = _process().cwd?.();
  if (!workingDirectory) return undefined;
  try {
    const { createRequire } = await importModule();
    const manifestPath = createRequire(`${workingDirectory}/package.json`).resolve(
      "@upstash/qstash-cli/package.json"
    );
    return manifestPath.slice(0, -"/package.json".length);
  } catch {
    return undefined;
  }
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

const resolveVersion = async (
  cacheRoot: string,
  listUrl: string,
  userAgent: string,
  ci: boolean
): Promise<string> => {
  const installedVersions = await listInstalledVersions(cacheRoot);
  const newestInstalled = installedVersions.at(-1);
  if (ci && newestInstalled) return newestInstalled;

  const latestCheck = await readLatestCheck(cacheRoot);
  if (latestCheck && Date.now() - latestCheck.checkedAt < LATEST_CHECK_INTERVAL_MS) {
    return latestCheck.version;
  }

  let latest: string;
  try {
    latest = await fetchLatestVersion(listUrl, userAgent);
  } catch (error) {
    if (newestInstalled) {
      console.log(`${DEV_PREFIX} Offline, using local v${newestInstalled}`);
      return newestInstalled;
    }
    throw error;
  }
  await writeLatestCheck(cacheRoot, latest);
  return latest;
};

const listInstalledVersions = async (cacheRoot: string): Promise<string[]> => {
  const fs = await importFs();
  const binaryName = await getBinaryName();
  let entries: string[];
  try {
    entries = await fs.promises.readdir(cacheRoot);
  } catch {
    return [];
  }

  const versions: string[] = [];
  for (const entry of entries) {
    if (
      STABLE_VERSION.test(entry) &&
      (await isUsableBinary(`${cacheRoot}/${entry}/${binaryName}`))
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
  const { ok, statusCode, body } = await nativeGet(listUrl, { "User-Agent": userAgent });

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
  cacheRoot: string,
  binaryUrlBase: string,
  userAgent: string
): Promise<string> => {
  const fs = await importFs();
  const versionDirectory = `${cacheRoot}/${version}`;
  const binaryPath = `${versionDirectory}/${await getBinaryName()}`;

  if (!(await isUsableBinary(binaryPath))) {
    const failure = failedInstalls.get(version);
    if (failure) throw failure;

    await withLock(`${cacheRoot}/${version}.lock`, async () => {
      if (await isUsableBinary(binaryPath)) return;
      await downloadVersion(version, cacheRoot, binaryUrlBase, userAgent);
      await pruneUnusedVersions(cacheRoot, version);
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

const withLock = async (lockPath: string, run: () => Promise<void>): Promise<void> => {
  const fs = await importFs();
  for (;;) {
    try {
      await fs.promises.writeFile(lockPath, String(_process().pid ?? ""), { flag: "wx" });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }

    await ((await isStaleLock(lockPath))
      ? fs.promises.rm(lockPath, { force: true })
      : new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS)));
  }

  try {
    await run();
  } finally {
    await fs.promises.rm(lockPath, { force: true });
  }
};

const isStaleLock = async (lockPath: string): Promise<boolean> => {
  const fs = await importFs();
  try {
    const stats = await fs.promises.stat(lockPath);
    if (Date.now() - stats.mtimeMs > STALE_LOCK_MS) return true;
    const holder = Number.parseInt(await fs.promises.readFile(lockPath, "utf8"), 10);
    return Number.isInteger(holder) && !isProcessAlive(holder);
  } catch {
    return false;
  }
};

const isProcessAlive = (pid: number): boolean => {
  try {
    _process().kill?.(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const downloadVersion = async (
  version: string,
  cacheRoot: string,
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

  console.log(`${DEV_PREFIX} Downloading dev server v${version}...`);
  const { ok, statusCode, body } = await nativeGet(`${binaryUrlBase}/${version}/${archiveName}`, {
    "User-Agent": userAgent,
  });
  if (!ok) {
    throw new Error(`[QStash Dev] Failed to download binary: HTTP ${statusCode}`);
  }

  // Renamed into place so an interrupted install never leaves a complete-looking version directory.
  const versionDirectory = `${cacheRoot}/${version}`;
  const temporaryDirectory = `${cacheRoot}/.tmp-${version}-${_process().pid ?? 0}-${Date.now()}`;
  try {
    await fs.promises.mkdir(temporaryDirectory, { recursive: true });
    const archivePath = `${temporaryDirectory}/${archiveName}`;
    await fs.promises.writeFile(archivePath, new Uint8Array(body));
    childProcess.execFileSync("tar", ["-xf", archivePath, "-C", temporaryDirectory], {
      stdio: "pipe",
    });
    await fs.promises.rm(archivePath, { force: true });
    if (!isWindows) {
      await fs.promises.chmod(`${temporaryDirectory}/qstash`, EXECUTABLE_PERMISSION);
    }
    await fs.promises.rm(versionDirectory, { recursive: true, force: true });
    await fs.promises.rename(temporaryDirectory, versionDirectory);
  } catch (error) {
    failedInstalls.set(version, error instanceof Error ? error : new Error(String(error)));
    throw error;
  } finally {
    await fs.promises.rm(temporaryDirectory, { recursive: true, force: true });
  }
};

const pruneUnusedVersions = async (cacheRoot: string, keep: string): Promise<void> => {
  const fs = await importFs();
  let entries: string[];
  try {
    entries = await fs.promises.readdir(cacheRoot);
  } catch {
    return;
  }

  for (const entry of entries) {
    const isOtherVersion = PINNABLE_VERSION.test(entry) && entry !== keep;
    const isLeftover = entry.startsWith(".tmp-");
    if (!isOtherVersion && !isLeftover) continue;

    const path = `${cacheRoot}/${entry}`;
    try {
      const stats = await fs.promises.stat(path);
      const maxAge = isOtherVersion ? UNUSED_VERSION_TTL_MS : STALE_LOCK_MS;
      if (Date.now() - stats.mtimeMs > maxAge) {
        await fs.promises.rm(path, { recursive: true, force: true });
      }
    } catch {
      // Removed concurrently, or still in use on Windows: retried on the next install.
    }
  }
};
