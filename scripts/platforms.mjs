/**
 * The platforms the native addons are built for. Each addon goes to npm as one package
 * a platform, `@cosys/<package>-<os>-<cpu>`, which the package names as an optional dependency: npm
 * installs the one whose `os`, `cpu` and `libc` fit and skips the rest.
 */
export const PLATFORMS = [
  { os: 'linux', cpu: 'x64', libc: 'glibc' },
  { os: 'linux', cpu: 'arm64', libc: 'glibc' },
  { os: 'darwin', cpu: 'arm64' },
  { os: 'darwin', cpu: 'x64' },
  { os: 'win32', cpu: 'x64' },
];

/** The packages with an addon, and the addon's file name in each. */
export const ADDONS = {
  parquet: 'parquet',
  'arrow-flight': 'flight',
  datafusion: 'datafusion',
  piroh: 'piroh',
};
