/**
 * The sample catalog of laboratory and radiology tests (FR-ORD-002, 005) and the invented partner labs a clinic can load with
 * one click in Tests & labs (POST /v1/diagnostic-tests/samples) or that the demo seed script loads through the same route.
 *
 * Ranges are single adult ranges (the catalog has no age or sex variants) and only indicative: a clinic checks them before
 * relying on them. LOINC codes are typed as a clinic would; UCMS bundles only the LOINC Universal Lab Orders Value Set, not
 * the whole table. A test with no LOINC code of its own (kidney and liver function report only some measures of a panel) is
 * left without one, and so is a dipstick measure for which that set has no presence code. Every LOINC code of a laboratory
 * test or measure below is a code of the value set bundled with UCMS (test/clinical/loinc.spec.ts checks it); the radiology
 * codes are not in that set (LOINC's radiology codes are another file) and are the ones to check by hand.
 * A measure with a text reference ("negative") takes a text result and is flagged by the person who reports it.
 * Partner lab names are invented; the phone numbers start with +62 000 and are not dialable, the e-mail domains are reserved.
 */
export interface SampleMeasure {
  name: string;
  loincCode: string | null;
  unit: string | null;
  refLow: number | null;
  refHigh: number | null;
  refText: string | null;
}
export interface SampleTest {
  code: string;
  name: string;
  category: 'laboratory' | 'radiology';
  loincCode: string | null;
  analytes: SampleMeasure[];
}
export interface SampleLab {
  name: string;
  contact: string;
}

const m = (name: string, loincCode: string | null, unit: string | null, refLow: number | null, refHigh: number | null, refText: string | null = null): SampleMeasure => ({ name, loincCode, unit, refLow, refHigh, refText });

export const SAMPLE_TESTS: SampleTest[] = [
  { code: 'LAB-CBC', name: 'Complete blood count', category: 'laboratory', loincCode: '58410-2', analytes: [m('Haemoglobin', '718-7', 'g/dL', 12, 17), m('Leukocytes', '6690-2', '10^3/µL', 4, 11), m('Platelets', '777-3', '10^3/µL', 150, 400), m('Haematocrit', '20570-8', '%', 36, 50), m('Erythrocytes', '789-8', '10^6/µL', 4, 5.9)] },
  { code: 'LAB-HB', name: 'Haemoglobin', category: 'laboratory', loincCode: '718-7', analytes: [m('Haemoglobin', '718-7', 'g/dL', 12, 17)] },
  { code: 'LAB-GLU-F', name: 'Fasting blood glucose', category: 'laboratory', loincCode: '1558-6', analytes: [m('Glucose, fasting', '1558-6', 'mg/dL', 70, 99)] },
  { code: 'LAB-GLU-R', name: 'Random blood glucose', category: 'laboratory', loincCode: '2345-7', analytes: [m('Glucose, random', '2345-7', 'mg/dL', 70, 140)] },
  { code: 'LAB-HBA1C', name: 'HbA1c', category: 'laboratory', loincCode: '17856-6', analytes: [m('HbA1c', '17856-6', '%', 4, 5.6)] },
  { code: 'LAB-LIPID', name: 'Lipid profile', category: 'laboratory', loincCode: '24331-1', analytes: [m('Total cholesterol', '2093-3', 'mg/dL', null, 200), m('LDL cholesterol', '2089-1', 'mg/dL', null, 130), m('HDL cholesterol', '2085-9', 'mg/dL', 40, null), m('Triglycerides', '2571-8', 'mg/dL', null, 150)] },
  { code: 'LAB-URIC', name: 'Uric acid', category: 'laboratory', loincCode: '3084-1', analytes: [m('Uric acid', '3084-1', 'mg/dL', 2.6, 7.2)] },
  { code: 'LAB-KIDNEY', name: 'Kidney function (BUN, creatinine)', category: 'laboratory', loincCode: null, analytes: [m('Blood urea nitrogen (BUN)', '3094-0', 'mg/dL', 7, 20), m('Creatinine', '2160-0', 'mg/dL', 0.6, 1.3)] },
  { code: 'LAB-LIVER', name: 'Liver function (SGOT, SGPT)', category: 'laboratory', loincCode: null, analytes: [m('SGOT (AST)', '1920-8', 'U/L', null, 40), m('SGPT (ALT)', '1742-6', 'U/L', null, 41)] },
  { code: 'LAB-URINE', name: 'Urinalysis (dipstick)', category: 'laboratory', loincCode: '24357-6', analytes: [m('pH', '5803-2', null, 5, 8), m('Protein', null, null, null, null, 'negative'), m('Glucose', '25428-4', null, null, null, 'negative'), m('Leukocyte esterase', null, null, null, null, 'negative')] },
  { code: 'LAB-HCG', name: 'Pregnancy test (urine hCG)', category: 'laboratory', loincCode: '2106-3', analytes: [m('hCG, urine', '2106-3', null, null, null, 'negative')] },
  { code: 'RAD-CXR', name: 'Chest X-ray (2 views)', category: 'radiology', loincCode: '36643-5', analytes: [] },
  { code: 'RAD-US-ABD', name: 'Ultrasound, abdomen', category: 'radiology', loincCode: '24558-9', analytes: [] },
  { code: 'RAD-US-OB', name: 'Ultrasound, obstetric', category: 'radiology', loincCode: '11525-3', analytes: [] },
  { code: 'RAD-DENTAL', name: 'Dental panoramic X-ray', category: 'radiology', loincCode: null, analytes: [] },
];

export const SAMPLE_PARTNER_LABS: SampleLab[] = [
  { name: 'Laboratorium Rujukan Demo (fiktif)', contact: 'Layanan klinik rujukan · +62 000 21 5550 0101 · layanan@lab-rujukan.example' },
  { name: 'Lab Klinik Cahaya Demo (fiktif)', contact: 'Kurir hasil harian · +62 000 21 5550 0202 · hasil@lab-cahaya.example' },
];
