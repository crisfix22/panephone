export interface ApkPolicyInput {
  packageName: string;
  debuggable: boolean;
}

export interface ApkPolicy {
  /** When set, uploads must use this package. Empty means any package is accepted. */
  expectedPackage: string;
  /** When false, debug builds are rejected. */
  allowDebug: boolean;
}

/** Returns an error message, or null when the APK may be stored. */
export function apkPolicyError(info: ApkPolicyInput, policy: ApkPolicy): string | null {
  const expected = policy.expectedPackage.trim();
  if (expected && info.packageName !== expected) {
    return `The APK is ${info.packageName}, not ${expected}`;
  }
  if (!policy.allowDebug && info.debuggable) {
    return "Debug builds are rejected. Build a release APK, or set ALLOW_DEBUG_APKS=true.";
  }
  return null;
}
