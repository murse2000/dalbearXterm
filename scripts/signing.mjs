import { execFileSync } from 'node:child_process';

export function signingIdentity(version) {
  const thumbprint = process.env.DALBEAR_SIGN_THUMBPRINT?.trim();
  if (thumbprint && !/^[0-9a-f]{40}$/i.test(thumbprint)) throw new Error('코드 서명 인증서 지문을 확인하세요.');
  if ((Number(version.split('.')[0]) >= 1 || process.env.DALBEAR_REQUIRE_SIGNING === '1') && !thumbprint)
    throw new Error('코드 서명 인증서가 필요합니다.');
  return thumbprint;
}

export function verifySignatures(version, output) {
  if (signingIdentity(version)) execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive',
    '-File', 'scripts/verify-signatures.ps1', '-OutputDir', output, '-Version', version], { stdio: 'inherit' });
}
