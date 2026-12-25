import type { DeviceRow } from '../../api/contracts';
import type { SoftwarePackage } from './SoftwareEditorDialog';

export function normalizeDeploymentPlatform(raw = '') {
  const platform = raw.toLowerCase().trim();
  if (/mac|darwin/.test(platform)) return 'macos';
  if (platform.includes('win')) return 'windows';
  if (/linux|kylin|uos|ubuntu|debian|centos|麒麟|统信/.test(platform)) return 'linux';
  return platform || 'all';
}

export function normalizeDeploymentArch(raw = '') {
  const arch = raw.toLowerCase().trim();
  if (/^(amd64|x86_64|x64|win64)$/.test(arch)) return 'amd64';
  if (/^(arm64|aarch64)$/.test(arch)) return 'arm64';
  if (/^(loong64|loongarch64)$/.test(arch)) return 'loong64';
  if (/^(386|i386|i686|x86|win32)$/.test(arch)) return '386';
  if (arch === 'noarch' || arch === 'any') return 'all';
  return arch || 'all';
}

export function matchesDeploymentPackage(pkg: SoftwarePackage, device: DeviceRow, customCommand = '') {
  if (customCommand.trim()) return true;
  const platform = normalizeDeploymentPlatform(device.osName);
  const arch = normalizeDeploymentArch(device.architecture);
  const matchingScript = pkg.installScripts?.some((script) => {
    const hasInstallHook = [script.prepare, script.preInstall, script.script, script.postInstall, script.verify]
      .some((hook) => hook?.trim());
    const scriptPlatform = normalizeDeploymentPlatform(script.platform);
    const scriptArch = normalizeDeploymentArch(script.arch);
    return hasInstallHook && (
      (scriptPlatform === platform && (scriptArch === arch || scriptArch === 'all')) ||
      (scriptPlatform === 'all' && scriptArch === 'all')
    );
  });
  if (matchingScript) return true;
  if (pkg.artifacts?.length) return pkg.artifacts.some((artifact) => {
    const artifactPlatform = normalizeDeploymentPlatform(artifact.platform);
    const artifactArch = normalizeDeploymentArch(artifact.arch);
    return (artifactPlatform === 'all' || artifactPlatform === platform) &&
      (artifactArch === 'all' || arch === 'all' || artifactArch === arch);
  });
  const packagePlatform = normalizeDeploymentPlatform(pkg.platform);
  const packageArch = normalizeDeploymentArch(pkg.arch);
  return (packagePlatform === 'all' || platform === 'all' || packagePlatform === platform) &&
    (packageArch === 'all' || arch === 'all' || packageArch === arch);
}
