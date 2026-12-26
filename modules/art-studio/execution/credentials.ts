import { execFileSync } from 'node:child_process'

export const CIVITAI_CREDENTIAL_TARGET = 'DSS-Art-Studio-Civitai'
export const VISION_CREDENTIAL_TARGET = 'DSS-Art-Studio-VisionAPI'

let cachedKey: string | null | undefined = undefined
let cachedSource: 'env' | 'windows-credential' | 'none' = 'none'
let cachedVisionKey: string | null | undefined = undefined
let cachedVisionSource: 'env' | 'windows-credential' | 'none' = 'none'

function readWindowsGenericCredential(targetName: string): string | null {
  if (process.platform !== 'win32') return null
  const script = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DssCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree(IntPtr buffer);
  public static string Read(string target) {
    IntPtr ptr;
    if (!CredRead(target, 1, 0, out ptr)) return "";
    try {
      var c = Marshal.PtrToStructure<CREDENTIAL>(ptr);
      if (c.CredentialBlob == IntPtr.Zero || c.CredentialBlobSize == 0) return "";
      return Marshal.PtrToStringUni(c.CredentialBlob, (int)(c.CredentialBlobSize / 2));
    } finally {
      CredFree(ptr);
    }
  }
}
"@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[DssCred]::Read('${targetName.replace(/'/g, "''")}')
`
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 5000,
      windowsHide: true,
      encoding: 'utf-8'
    }).trim()
    return out || null
  } catch {
    return null
  }
}

export function refreshCivitaiApiKey(): { configured: boolean; source: 'env' | 'windows-credential' | 'none'; targetName: string } {
  const envKey = (process.env.CIVITAI_API_KEY || process.env.CIVITAI_TOKEN || '').trim()
  if (envKey) {
    cachedKey = envKey
    cachedSource = 'env'
    return { configured: true, source: 'env', targetName: CIVITAI_CREDENTIAL_TARGET }
  }
  const winKey = readWindowsGenericCredential(CIVITAI_CREDENTIAL_TARGET)
  if (winKey) {
    cachedKey = winKey
    cachedSource = 'windows-credential'
    return { configured: true, source: 'windows-credential', targetName: CIVITAI_CREDENTIAL_TARGET }
  }
  cachedKey = null
  cachedSource = 'none'
  return { configured: false, source: 'none', targetName: CIVITAI_CREDENTIAL_TARGET }
}

export function getCivitaiApiKey(): string | null {
  if (cachedKey === undefined) {
    refreshCivitaiApiKey()
  }
  return cachedKey ?? null
}

export function getCivitaiAuthStatus(): { configured: boolean; source: 'env' | 'windows-credential' | 'none'; targetName: string } {
  if (cachedKey === undefined) {
    return refreshCivitaiApiKey()
  }
  return {
    configured: Boolean(cachedKey),
    source: cachedSource,
    targetName: CIVITAI_CREDENTIAL_TARGET
  }
}

export function refreshVisionApiKey(): { configured: boolean; source: 'env' | 'windows-credential' | 'none'; targetName: string } {
  const envKey = (process.env.VISION_API_KEY || process.env.OPENAI_API_KEY || '').trim()
  if (envKey) {
    cachedVisionKey = envKey
    cachedVisionSource = 'env'
    return { configured: true, source: 'env', targetName: VISION_CREDENTIAL_TARGET }
  }
  const winKey = readWindowsGenericCredential(VISION_CREDENTIAL_TARGET)
  if (winKey) {
    cachedVisionKey = winKey
    cachedVisionSource = 'windows-credential'
    return { configured: true, source: 'windows-credential', targetName: VISION_CREDENTIAL_TARGET }
  }
  cachedVisionKey = null
  cachedVisionSource = 'none'
  return { configured: false, source: 'none', targetName: VISION_CREDENTIAL_TARGET }
}

export function getVisionApiKey(): string | null {
  if (cachedVisionKey === undefined) refreshVisionApiKey()
  return cachedVisionKey ?? null
}

export function getVisionAuthStatus(): { configured: boolean; source: 'env' | 'windows-credential' | 'none'; targetName: string } {
  if (cachedVisionKey === undefined) return refreshVisionApiKey()
  return {
    configured: Boolean(cachedVisionKey),
    source: cachedVisionSource,
    targetName: VISION_CREDENTIAL_TARGET
  }
}
