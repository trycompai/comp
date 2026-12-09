import { TrustFramework, type Trust } from '@db';

type NativeFrameworkFlag =
  | 'iso27001'
  | 'iso42001'
  | 'gdpr'
  | 'hipaa'
  | 'soc3'
  | 'soc2type1'
  | 'soc2type2'
  | 'pci_dss'
  | 'nen7510'
  | 'iso9001'
  | 'pipeda'
  | 'ccpa';

const NATIVE_FRAMEWORK_FLAG: Record<TrustFramework, NativeFrameworkFlag> = {
  [TrustFramework.iso_27001]: 'iso27001',
  [TrustFramework.iso_42001]: 'iso42001',
  [TrustFramework.gdpr]: 'gdpr',
  [TrustFramework.hipaa]: 'hipaa',
  [TrustFramework.soc2_type1]: 'soc2type1',
  [TrustFramework.soc2_type2]: 'soc2type2',
  [TrustFramework.soc3]: 'soc3',
  [TrustFramework.pci_dss]: 'pci_dss',
  [TrustFramework.nen_7510]: 'nen7510',
  [TrustFramework.iso_9001]: 'iso9001',
  [TrustFramework.pipeda]: 'pipeda',
  [TrustFramework.ccpa]: 'ccpa',
};

export type TrustFrameworkFlags = Pick<Trust, NativeFrameworkFlag | 'soc2'>;

/** Whether the organization currently shows a native framework on its trust portal. */
export function isNativeFrameworkShown({
  trust,
  framework,
}: {
  trust: TrustFrameworkFlags | null;
  framework: TrustFramework;
}): boolean {
  if (!trust) return false;
  // The legacy `soc2` column is folded into soc2type2 in the portal settings.
  if (framework === TrustFramework.soc2_type2 && trust.soc2) return true;
  return Boolean(trust[NATIVE_FRAMEWORK_FLAG[framework]]);
}
