export interface ControlRef {
  readonly framework: 'SOC 2' | 'GDPR' | 'ISO 27001';
  readonly id: string;
  readonly title: string;
}

const soc2 = (id: string, title: string): ControlRef => ({ framework: 'SOC 2', id, title });
const gdpr = (id: string, title: string): ControlRef => ({ framework: 'GDPR', id, title });
const iso = (id: string, title: string): ControlRef => ({ framework: 'ISO 27001', id, title });

const CC6_1 = soc2('CC6.1', 'Logical access security over protected information assets');
const CC6_2 = soc2('CC6.2', 'Registration and authorization of users before access');
const CC6_3 = soc2('CC6.3', 'Role-based access, least privilege and segregation of duties');
const CC6_5 = soc2('CC6.5', 'Disposal of protected information when no longer required');
const CC7_2 = soc2('CC7.2', 'Monitoring of system components for anomalies');
const ART5_2 = gdpr('Art. 5(2)', 'Accountability');
const ART17 = gdpr('Art. 17', 'Right to erasure');
const ART25 = gdpr('Art. 25', 'Data protection by design and by default');
const ART30 = gdpr('Art. 30', 'Records of processing activities');
const ART32 = gdpr('Art. 32', 'Security of processing');
const A5_12 = iso('A.5.12', 'Classification of information');
const A5_15 = iso('A.5.15', 'Access control');
const A5_17 = iso('A.5.17', 'Authentication information');
const A5_18 = iso('A.5.18', 'Access rights');
const A5_34 = iso('A.5.34', 'Privacy and protection of personal identifiable information');
const A8_3 = iso('A.8.3', 'Information access restriction');
const A8_5 = iso('A.8.5', 'Secure authentication');
const A8_10 = iso('A.8.10', 'Information deletion');
const A8_15 = iso('A.8.15', 'Logging');
const A8_16 = iso('A.8.16', 'Monitoring activities');

/** Section id to the controls it is evidence for. A section without an entry is written without controls. */
export const CONTROL_MAP: Readonly<Record<string, readonly ControlRef[]>> = Object.freeze({
  'access-matrix': [CC6_1, CC6_3, ART25, ART32, A5_15, A5_18, A8_3],
  'entry-points': [CC6_1, A8_3],
  'data-map': [ART30, A5_12, A5_34],
  // A read log evidences accountability, not the record of processing activities (Art. 30), which data-map holds.
  'personal-reads': [ART5_2, ART32, CC7_2, A8_15],
  deletions: [ART17, A8_10, CC6_5],
  denials: [CC6_1, CC7_2, A8_15, A8_16],
  security: [CC6_2, CC7_2, A5_17, A8_5, A8_15],
  integrity: [CC7_2, A8_15],
});

export const controlsOf = (section: string): readonly ControlRef[] => (Object.hasOwn(CONTROL_MAP, section) ? CONTROL_MAP[section] : []);
