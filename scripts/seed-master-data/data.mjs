/**
 * Synthetic master data for an Indonesian outpatient clinic (IDR, Bahasa names), used by
 * scripts/seed-master-data.mjs. Everything here is invented: names, licence numbers, payers,
 * phone numbers and addresses do not belong to real people or companies. E-mail addresses use
 * the reserved `.example` top-level domain (RFC 2606), so an invitation e-mail reaches nobody.
 * Phone numbers start with +62 000, which is not a dialable Indonesian number: no message
 * can reach a real person. Prices are rupiah (major units) and only indicative.
 */

/** A small seeded PRNG (mulberry32): the same --seed gives the same data. */
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min, max) => min + Math.floor(next() * (max - min + 1));
  const pick = (arr) => arr[Math.floor(next() * arr.length)];
  const chance = (p) => next() < p;
  return { next, int, pick, chance };
}

// ---- staff ------------------------------------------------------------------------------------

/**
 * Staff accounts. `role` is a role template key (apps/api/src/authz/permissions.ts);
 * `profession` registers the person as a practitioner (FR-ADM-010); `schedule` gives doctors
 * weekly sessions (weekday 1 = Monday … 7 = Sunday).
 */
export const STAFF = [
  { local: 'andi.pratama', name: 'dr. Andi Pratama', role: 'doctor', profession: 'physician', schedule: { days: [1, 2, 3, 4, 5, 6], start: '08:00', end: '12:00', slot: 15, capacity: 1 } },
  { local: 'sari.wulandari', name: 'dr. Sari Wulandari', role: 'doctor', profession: 'physician', schedule: { days: [1, 2, 3, 4, 5], start: '16:00', end: '20:00', slot: 15, capacity: 1 } },
  { local: 'bayu.nugroho', name: 'dr. Bayu Nugroho', role: 'doctor', profession: 'physician', schedule: { days: [1, 3, 5, 6], start: '13:00', end: '17:00', slot: 15, capacity: 1 } },
  { local: 'maya.lestari', name: 'drg. Maya Lestari', role: 'doctor', profession: 'dentist', schedule: { days: [2, 4, 6], start: '09:00', end: '14:00', slot: 30, capacity: 1 } },
  { local: 'rina.kusuma', name: 'Rina Kusuma, A.Md.Kep.', role: 'nurse', profession: 'nurse' },
  { local: 'dewi.anggraini', name: 'Dewi Anggraini, A.Md.Kep.', role: 'nurse', profession: 'nurse' },
  { local: 'fajar.hidayat', name: 'Ns. Fajar Hidayat, S.Kep.', role: 'nurse', profession: 'nurse' },
  // The doctor role: it may sign encounters, which a midwife does for antenatal visits.
  { local: 'nur.aisyah', name: 'Bd. Nur Aisyah, A.Md.Keb.', role: 'doctor', profession: 'midwife', schedule: { days: [1, 3, 5], start: '08:00', end: '12:00', slot: 20, capacity: 1 } },
  { local: 'hendra.saputra', name: 'apt. Hendra Saputra, S.Farm.', role: 'pharmacy', profession: 'pharmacist' },
  { local: 'lina.marlina', name: 'Lina Marlina, A.Md.Farm.', role: 'pharmacy' },
  { local: 'putri.ramadhani', name: 'Putri Ramadhani', role: 'registration' },
  { local: 'agus.setiawan', name: 'Agus Setiawan', role: 'registration' },
  { local: 'wahyu.firmansyah', name: 'Wahyu Firmansyah', role: 'cashier' },
  { local: 'intan.permata', name: 'Intan Permata', role: 'cashier' },
  { local: 'budi.santoso', name: 'Budi Santoso, S.E., M.M.', role: 'manager' },
];

/** Invented licence numbers (SIP-style), one per practitioner, stable for a given seed. */
export function licenceFor(r, profession, index) {
  const kind = { physician: 'SIP-DU', dentist: 'SIP-DG', nurse: 'SIPP', midwife: 'SIPB', pharmacist: 'SIPA' }[profession] ?? 'SIP';
  return {
    licenseNumber: `${kind}/DEMO/${String(r.int(1000, 9999))}/${String(index + 1).padStart(2, '0')}/2025`,
    licenseIssuer: 'Dinas Kesehatan Kota Demo (fiktif)',
    licenseExpiresOn: `${r.int(2028, 2030)}-${String(r.int(1, 12)).padStart(2, '0')}-28`,
  };
}

/** Diagnoses a general practice codes every day (ICD-10 WHO), offered as favourites to doctors. */
export const FAVOURITE_DIAGNOSES = ['J06.9', 'J00', 'J02.9', 'A09', 'K30', 'K29.7', 'I10', 'E11.9', 'E78.5', 'M79.1', 'M54.5', 'R50.9', 'R51', 'L30.9', 'B35.4', 'N39.0', 'H10.9', 'K04.0', 'K02.9', 'Z00.0'];

// ---- services and prices ---------------------------------------------------------------------

/** [code, name, category, unit, self-pay price in IDR, add to every encounter] */
export const SERVICES = [
  ['ADM-REG', 'Patient registration (new card)', 'administrative', 'visit', 10000, false],
  ['ADM-MCERT', 'Medical certificate (fit to work / school)', 'administrative', 'document', 50000, false],
  ['ADM-SICK', 'Sick leave letter', 'administrative', 'document', 25000, false],
  ['ADM-REFER', 'Referral letter', 'administrative', 'document', 25000, false],
  ['ADM-MRCOPY', 'Copy of medical record summary', 'administrative', 'document', 50000, false],
  ['CONS-GP', 'General practitioner consultation', 'consultation', 'visit', 75000, false],
  ['CONS-GP-CTRL', 'General practitioner follow-up visit', 'consultation', 'visit', 50000, false],
  ['CONS-DENT', 'Dental consultation', 'consultation', 'visit', 100000, false],
  ['CONS-ANC', 'Antenatal care visit (midwife)', 'consultation', 'visit', 75000, false],
  ['CONS-KB', 'Family planning counselling', 'consultation', 'visit', 50000, false],
  ['CONS-NIGHT', 'Out-of-hours consultation surcharge', 'consultation', 'visit', 50000, false],
  ['PROC-WOUND', 'Wound dressing, small', 'procedure', 'procedure', 50000, false],
  ['PROC-WOUND-L', 'Wound dressing, large', 'procedure', 'procedure', 100000, false],
  ['PROC-SUTURE', 'Suturing (up to 5 stitches)', 'procedure', 'procedure', 150000, false],
  ['PROC-SUTURE-R', 'Suture removal', 'procedure', 'procedure', 50000, false],
  ['PROC-NEBU', 'Nebulizer therapy', 'procedure', 'session', 75000, false],
  ['PROC-INJ', 'Intramuscular injection (administration)', 'procedure', 'procedure', 30000, false],
  ['PROC-IV', 'IV line insertion', 'procedure', 'procedure', 100000, false],
  ['PROC-ECG', 'Electrocardiogram (12-lead)', 'procedure', 'procedure', 100000, false],
  ['PROC-EAR', 'Ear irrigation (cerumen removal)', 'procedure', 'procedure', 100000, false],
  ['PROC-INCISION', 'Incision and drainage of abscess', 'procedure', 'procedure', 200000, false],
  ['PROC-CIRC', 'Circumcision', 'procedure', 'procedure', 1000000, false],
  ['PROC-IUD', 'IUD insertion', 'procedure', 'procedure', 250000, false],
  ['PROC-IMPLANT', 'Contraceptive implant insertion', 'procedure', 'procedure', 250000, false],
  ['DENT-EXT', 'Tooth extraction, simple', 'procedure', 'tooth', 150000, false],
  ['DENT-EXT-C', 'Tooth extraction, complicated', 'procedure', 'tooth', 350000, false],
  ['DENT-FILL', 'Composite filling', 'procedure', 'tooth', 200000, false],
  ['DENT-SCALE', 'Scaling, both jaws', 'procedure', 'visit', 300000, false],
  ['LAB-CBC', 'Complete blood count', 'laboratory', 'test', 75000, false],
  ['LAB-GDS', 'Random blood glucose', 'laboratory', 'test', 25000, false],
  ['LAB-GDP', 'Fasting blood glucose', 'laboratory', 'test', 25000, false],
  ['LAB-HBA1C', 'HbA1c', 'laboratory', 'test', 175000, false],
  ['LAB-CHOL', 'Total cholesterol', 'laboratory', 'test', 40000, false],
  ['LAB-LIPID', 'Lipid profile', 'laboratory', 'test', 150000, false],
  ['LAB-UA', 'Uric acid', 'laboratory', 'test', 35000, false],
  ['LAB-URIN', 'Urinalysis', 'laboratory', 'test', 40000, false],
  ['LAB-HCG', 'Urine pregnancy test', 'laboratory', 'test', 30000, false],
  ['LAB-WIDAL', 'Widal test', 'laboratory', 'test', 60000, false],
  ['LAB-NS1', 'Dengue NS1 antigen', 'laboratory', 'test', 150000, false],
  ['LAB-SGOT', 'SGOT / SGPT', 'laboratory', 'test', 70000, false],
  ['IMG-USG', 'Obstetric ultrasound', 'imaging', 'examination', 200000, false],
  ['SUP-KIT', 'Minor procedure kit', 'supply', 'pack', 25000, false],
];

/**
 * Payers (all invented) and their price lists. A payer's price list is the self-pay price
 * times `factor`, rounded to whole hundreds of rupiah.
 */
export const PAYERS = [
  { code: 'INS-SEHAT', name: 'Asuransi Sehat Sentosa (fiktif)', kind: 'insurer', priceList: 'insurer_std', factor: 1.1, contact: 'Rudi Hartono', covered: ['consultation', 'procedure', 'laboratory', 'imaging', 'medication'] },
  { code: 'INS-MANDIRI', name: 'Asuransi Mandiri Jaya (fiktif)', kind: 'insurer', priceList: 'insurer_std', factor: 1.1, contact: 'Sinta Dewi', covered: ['consultation', 'procedure', 'laboratory', 'medication'] },
  { code: 'TPA-MEDIKA', name: 'Medika Admin TPA (fiktif)', kind: 'tpa', priceList: 'insurer_std', factor: 1.1, contact: 'Yusuf Maulana', covered: ['consultation', 'laboratory', 'medication'] },
  { code: 'CORP-NUSANTARA', name: 'PT Nusantara Tekstil Demo (karyawan)', kind: 'corporate', priceList: 'corporate', factor: 0.95, contact: 'HRD — Ratna Sari', covered: ['consultation', 'procedure', 'laboratory', 'imaging', 'supply', 'administrative', 'other', 'medication'] },
  { code: 'CORP-SURYA', name: 'CV Surya Logistik Demo (karyawan)', kind: 'corporate', priceList: 'corporate', factor: 0.95, contact: 'HRD — Taufik', covered: ['consultation', 'laboratory', 'medication'] },
  { code: 'SOC-YAYASAN', name: 'Yayasan Peduli Sehat (fiktif)', kind: 'other', priceList: 'self_pay', factor: 1, contact: 'Ibu Fatimah', covered: ['consultation', 'medication'] },
];

// ---- tests and partner labs ------------------------------------------------------------------

/**
 * The test catalog an order is made from (FR-ORD-002, 005): a clinic's common laboratory and radiology
 * tests with the measures each one reports. Ranges are single adult ranges (the catalog has no age or sex
 * variants) and only indicative. LOINC codes are the common ones, typed here as a clinic would type them
 * (UCMS bundles only the LOINC Universal Lab Orders Value Set, not the whole table). A test with no LOINC code of its own
 * (kidney and liver function report only some measures of a panel) is left without one, and so is a dipstick measure for
 * which that set has no presence code. Every LOINC code of a laboratory test or measure below is one of the codes of the
 * value set bundled with UCMS (apps/api/test/clinical/loinc.spec.ts checks it); the radiology codes are not in that set
 * (LOINC's radiology codes are another file) and are the ones to check by hand against the LOINC table.
 * Shape: { code, name, category, loincCode, analytes: [{ name, loincCode, unit, refLow, refHigh, refText }] }.
 * A measure with a text reference ("negative") takes a text result and is flagged by the person who reports it.
 */
const m = (name, loincCode, unit, refLow, refHigh, refText = null) => ({ name, loincCode, unit, refLow, refHigh, refText });
export const DIAGNOSTIC_TESTS = [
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
  // Imaging: the result is a written finding (a line with its own name), not a measure.
  { code: 'RAD-CXR', name: 'Chest X-ray (2 views)', category: 'radiology', loincCode: '36643-5', analytes: [] },
  { code: 'RAD-US-ABD', name: 'Ultrasound, abdomen', category: 'radiology', loincCode: '24558-9', analytes: [] },
  { code: 'RAD-US-OB', name: 'Ultrasound, obstetric', category: 'radiology', loincCode: '11525-3', analytes: [] },
  { code: 'RAD-DENTAL', name: 'Dental panoramic X-ray', category: 'radiology', loincCode: null, analytes: [] },
];

/** Outside laboratories an order can be sent to (FR-ORD-003). Invented; the phone numbers are not dialable. */
export const PARTNER_LABS = [
  { name: 'Laboratorium Rujukan Demo (fiktif)', contact: 'Layanan klinik rujukan · +62 000 21 5550 0101 · layanan@lab-rujukan.example' },
  { name: 'Lab Klinik Cahaya Demo (fiktif)', contact: 'Kurir hasil harian · +62 000 21 5550 0202 · hasil@lab-cahaya.example' },
];

// ---- drugs and consumables -------------------------------------------------------------------

/**
 * [name, generic, form, strength, dispense unit, route, item type, min stock, price per unit (IDR)]
 * Generic names only; no brand names.
 */
export const DRUGS = [
  ['Paracetamol 500 mg tablet', 'paracetamol', 'tablet', '500 mg', 'tablet', 'oral', 'drug', 500, 500],
  ['Paracetamol syrup 120 mg/5 mL', 'paracetamol', 'syrup', '120 mg/5 mL', 'bottle', 'oral', 'drug', 20, 15000],
  ['Ibuprofen 400 mg tablet', 'ibuprofen', 'tablet', '400 mg', 'tablet', 'oral', 'drug', 300, 700],
  ['Mefenamic acid 500 mg tablet', 'mefenamic acid', 'tablet', '500 mg', 'tablet', 'oral', 'drug', 300, 600],
  ['Sodium diclofenac 50 mg tablet', 'diclofenac sodium', 'tablet', '50 mg', 'tablet', 'oral', 'drug', 200, 800],
  ['Amoxicillin 500 mg capsule', 'amoxicillin', 'capsule', '500 mg', 'capsule', 'oral', 'drug', 500, 1000],
  ['Amoxicillin dry syrup 125 mg/5 mL', 'amoxicillin', 'dry syrup', '125 mg/5 mL', 'bottle', 'oral', 'drug', 20, 12000],
  ['Cefadroxil 500 mg capsule', 'cefadroxil', 'capsule', '500 mg', 'capsule', 'oral', 'drug', 200, 2500],
  ['Ciprofloxacin 500 mg tablet', 'ciprofloxacin', 'tablet', '500 mg', 'tablet', 'oral', 'drug', 200, 1500],
  ['Azithromycin 500 mg tablet', 'azithromycin', 'tablet', '500 mg', 'tablet', 'oral', 'drug', 60, 6000],
  ['Metronidazole 500 mg tablet', 'metronidazole', 'tablet', '500 mg', 'tablet', 'oral', 'drug', 200, 700],
  ['Cotrimoxazole 480 mg tablet', 'sulfamethoxazole + trimethoprim', 'tablet', '400/80 mg', 'tablet', 'oral', 'drug', 200, 600],
  ['Chlorpheniramine 4 mg tablet', 'chlorpheniramine maleate', 'tablet', '4 mg', 'tablet', 'oral', 'drug', 300, 300],
  ['Cetirizine 10 mg tablet', 'cetirizine', 'tablet', '10 mg', 'tablet', 'oral', 'drug', 200, 800],
  ['Loratadine 10 mg tablet', 'loratadine', 'tablet', '10 mg', 'tablet', 'oral', 'drug', 100, 900],
  ['Dexamethasone 0.5 mg tablet', 'dexamethasone', 'tablet', '0.5 mg', 'tablet', 'oral', 'drug', 300, 300],
  ['Methylprednisolone 4 mg tablet', 'methylprednisolone', 'tablet', '4 mg', 'tablet', 'oral', 'drug', 200, 1200],
  ['Ambroxol 30 mg tablet', 'ambroxol', 'tablet', '30 mg', 'tablet', 'oral', 'drug', 300, 400],
  ['Ambroxol syrup 15 mg/5 mL', 'ambroxol', 'syrup', '15 mg/5 mL', 'bottle', 'oral', 'drug', 20, 10000],
  ['Guaifenesin 100 mg tablet', 'guaifenesin', 'tablet', '100 mg', 'tablet', 'oral', 'drug', 300, 300],
  ['Salbutamol 2 mg tablet', 'salbutamol', 'tablet', '2 mg', 'tablet', 'oral', 'drug', 200, 300],
  ['Salbutamol nebule 2.5 mg/2.5 mL', 'salbutamol', 'nebule', '2.5 mg/2.5 mL', 'nebule', 'inhalation', 'drug', 50, 6000],
  ['Antacid suspension', 'aluminium hydroxide + magnesium hydroxide', 'suspension', '200/200 mg/5 mL', 'bottle', 'oral', 'drug', 20, 9000],
  ['Omeprazole 20 mg capsule', 'omeprazole', 'capsule', '20 mg', 'capsule', 'oral', 'drug', 200, 1000],
  ['Lansoprazole 30 mg capsule', 'lansoprazole', 'capsule', '30 mg', 'capsule', 'oral', 'drug', 100, 1500],
  ['Domperidone 10 mg tablet', 'domperidone', 'tablet', '10 mg', 'tablet', 'oral', 'drug', 200, 600],
  ['Loperamide 2 mg tablet', 'loperamide', 'tablet', '2 mg', 'tablet', 'oral', 'drug', 100, 500],
  ['Oral rehydration salts sachet', 'oral rehydration salts', 'powder', '200 mL', 'sachet', 'oral', 'drug', 100, 1500],
  ['Zinc 20 mg dispersible tablet', 'zinc sulfate', 'tablet', '20 mg', 'tablet', 'oral', 'drug', 200, 700],
  ['Amlodipine 5 mg tablet', 'amlodipine', 'tablet', '5 mg', 'tablet', 'oral', 'drug', 300, 500],
  ['Amlodipine 10 mg tablet', 'amlodipine', 'tablet', '10 mg', 'tablet', 'oral', 'drug', 200, 800],
  ['Captopril 25 mg tablet', 'captopril', 'tablet', '25 mg', 'tablet', 'oral', 'drug', 200, 300],
  ['Lisinopril 10 mg tablet', 'lisinopril', 'tablet', '10 mg', 'tablet', 'oral', 'drug', 100, 1500],
  ['Candesartan 8 mg tablet', 'candesartan', 'tablet', '8 mg', 'tablet', 'oral', 'drug', 100, 2500],
  ['Bisoprolol 5 mg tablet', 'bisoprolol', 'tablet', '5 mg', 'tablet', 'oral', 'drug', 100, 1500],
  ['Hydrochlorothiazide 25 mg tablet', 'hydrochlorothiazide', 'tablet', '25 mg', 'tablet', 'oral', 'drug', 100, 300],
  ['Metformin 500 mg tablet', 'metformin', 'tablet', '500 mg', 'tablet', 'oral', 'drug', 500, 400],
  ['Glimepiride 2 mg tablet', 'glimepiride', 'tablet', '2 mg', 'tablet', 'oral', 'drug', 200, 900],
  ['Simvastatin 20 mg tablet', 'simvastatin', 'tablet', '20 mg', 'tablet', 'oral', 'drug', 200, 600],
  ['Atorvastatin 20 mg tablet', 'atorvastatin', 'tablet', '20 mg', 'tablet', 'oral', 'drug', 100, 2000],
  ['Allopurinol 100 mg tablet', 'allopurinol', 'tablet', '100 mg', 'tablet', 'oral', 'drug', 200, 400],
  ['Vitamin B complex tablet', 'vitamin B complex', 'tablet', '-', 'tablet', 'oral', 'drug', 300, 200],
  ['Vitamin C 500 mg tablet', 'ascorbic acid', 'tablet', '500 mg', 'tablet', 'oral', 'drug', 300, 400],
  ['Ferrous sulfate + folic acid tablet', 'ferrous sulfate + folic acid', 'tablet', '200/0.25 mg', 'tablet', 'oral', 'drug', 300, 300],
  ['Calcium lactate 500 mg tablet', 'calcium lactate', 'tablet', '500 mg', 'tablet', 'oral', 'drug', 200, 200],
  ['Albendazole 400 mg tablet', 'albendazole', 'tablet', '400 mg', 'tablet', 'oral', 'drug', 50, 1500],
  ['Fluconazole 150 mg capsule', 'fluconazole', 'capsule', '150 mg', 'capsule', 'oral', 'drug', 50, 3000],
  ['Acyclovir 400 mg tablet', 'acyclovir', 'tablet', '400 mg', 'tablet', 'oral', 'drug', 100, 1200],
  ['Miconazole 2% cream', 'miconazole nitrate', 'cream', '2%', 'tube', 'topical', 'drug', 20, 8000],
  ['Hydrocortisone 1% cream', 'hydrocortisone', 'cream', '1%', 'tube', 'topical', 'drug', 20, 7000],
  ['Gentamicin 0.1% cream', 'gentamicin', 'cream', '0.1%', 'tube', 'topical', 'drug', 20, 8000],
  ['Chloramphenicol 1% eye ointment', 'chloramphenicol', 'eye ointment', '1%', 'tube', 'ophthalmic', 'drug', 10, 9000],
  ['Povidone-iodine 10% solution 30 mL', 'povidone-iodine', 'solution', '10%', 'bottle', 'topical', 'drug', 20, 12000],
  ['Lidocaine 2% injection 2 mL', 'lidocaine', 'injection', '2%', 'ampoule', 'infiltration', 'drug', 50, 3000],
  ['Dexamethasone 5 mg/mL injection', 'dexamethasone', 'injection', '5 mg/mL', 'ampoule', 'intramuscular', 'drug', 30, 5000],
  ['Ketorolac 30 mg/mL injection', 'ketorolac', 'injection', '30 mg/mL', 'ampoule', 'intramuscular', 'drug', 30, 8000],
  ['Ondansetron 4 mg/2 mL injection', 'ondansetron', 'injection', '4 mg/2 mL', 'ampoule', 'intravenous', 'drug', 20, 10000],
  ['Ringer lactate 500 mL infusion', 'ringer lactate', 'infusion', '500 mL', 'bag', 'intravenous', 'drug', 20, 15000],
  ['Medroxyprogesterone 150 mg/mL injection', 'medroxyprogesterone acetate', 'injection', '150 mg/mL', 'vial', 'intramuscular', 'drug', 20, 15000],
  ['Disposable syringe 3 mL', '', 'syringe', '3 mL', 'piece', '', 'consumable', 200, 2000],
  ['Disposable syringe 5 mL', '', 'syringe', '5 mL', 'piece', '', 'consumable', 200, 2500],
  ['IV catheter 22G', '', 'catheter', '22G', 'piece', '', 'consumable', 50, 12000],
  ['Infusion set, adult', '', 'set', '', 'piece', '', 'consumable', 30, 10000],
  ['Sterile gauze 16 x 16 cm', '', 'gauze', '16 x 16 cm', 'pack', '', 'consumable', 100, 3000],
  ['Adhesive tape 1 inch', '', 'tape', '1 inch', 'roll', '', 'consumable', 20, 8000],
  ['Examination gloves, medium', '', 'gloves', 'M', 'pair', '', 'consumable', 200, 1500],
  ['Alcohol swab', '', 'swab', '', 'piece', '', 'consumable', 500, 200],
  ['Suture silk 3-0', '', 'suture', '3-0', 'piece', '', 'consumable', 20, 15000],
  ['Elastic bandage 4 inch', '', 'bandage', '4 inch', 'roll', '', 'consumable', 20, 10000],
];

// ---- patients ----------------------------------------------------------------------------------

const FEMALE = ['Siti', 'Dewi', 'Ayu', 'Rina', 'Fitri', 'Lestari', 'Wulan', 'Nur', 'Indah', 'Putri', 'Sri', 'Ratna', 'Yuni', 'Rahmawati', 'Anisa', 'Dian', 'Eka', 'Mega', 'Novi', 'Tika', 'Kartika', 'Aulia', 'Nabila', 'Salsabila', 'Zahra', 'Citra', 'Maya', 'Lina', 'Endang', 'Suryani'];
const MALE = ['Budi', 'Agus', 'Andi', 'Joko', 'Bambang', 'Hendra', 'Rizky', 'Dimas', 'Fajar', 'Arif', 'Eko', 'Wahyu', 'Yusuf', 'Rudi', 'Teguh', 'Slamet', 'Iwan', 'Dedi', 'Hadi', 'Bayu', 'Ilham', 'Farhan', 'Reza', 'Galih', 'Aditya', 'Rafi', 'Taufik', 'Hasan', 'Imam', 'Sutrisno'];
const FAMILY = ['Pratama', 'Saputra', 'Wijaya', 'Santoso', 'Hidayat', 'Nugroho', 'Kurniawan', 'Setiawan', 'Lestari', 'Wulandari', 'Rahmawati', 'Susanto', 'Siregar', 'Nasution', 'Harahap', 'Simanjuntak', 'Sitompul', 'Tanjung', 'Lubis', 'Hutapea', 'Manurung', 'Sinaga', 'Purba', 'Ginting', 'Tarigan', 'Putra', 'Permana', 'Firmansyah', 'Gunawan', 'Halim', 'Kusuma', 'Ramadhan', 'Maulana', 'Syahputra', 'Fauzi', ''];
const PLACES = [
  ['Bandung', 'Jawa Barat', '40'],
  ['Cimahi', 'Jawa Barat', '405'],
  ['Bekasi', 'Jawa Barat', '171'],
  ['Bogor', 'Jawa Barat', '161'],
  ['Jakarta Selatan', 'DKI Jakarta', '12'],
  ['Jakarta Timur', 'DKI Jakarta', '13'],
  ['Depok', 'Jawa Barat', '164'],
  ['Tangerang', 'Banten', '151'],
  ['Semarang', 'Jawa Tengah', '50'],
  ['Yogyakarta', 'DI Yogyakarta', '55'],
  ['Surabaya', 'Jawa Timur', '60'],
  ['Malang', 'Jawa Timur', '65'],
];
const STREETS = ['Jl. Merdeka', 'Jl. Sudirman', 'Jl. Diponegoro', 'Jl. Ahmad Yani', 'Jl. Gatot Subroto', 'Jl. Pahlawan', 'Jl. Kenanga', 'Jl. Melati', 'Jl. Mawar', 'Jl. Cempaka', 'Jl. Anggrek', 'Jl. Flamboyan', 'Jl. Pemuda', 'Jl. Veteran', 'Jl. Siliwangi', 'Gg. Masjid', 'Jl. Raya Timur', 'Jl. Kebon Jeruk'];

const pad = (n, w = 2) => String(n).padStart(w, '0');

/**
 * Birth dates count from a fixed year, not from today: the same seed gives the same patients
 * next year too, so a re-run still recognises them.
 */
const BASE_YEAR = 2026;

/** Patients as rows of the patients import file (apps/api/src/imports/import-specs.ts). */
export function patients(r, count) {
  const year = BASE_YEAR;
  const out = [];
  const seen = new Set();
  for (let guard = 0; out.length < count && guard < count * 20; guard++) {
    const female = r.chance(0.55);
    // An outpatient mix: children, many adults, some elderly.
    const band = r.next();
    const age = band < 0.18 ? r.int(0, 12) : band < 0.28 ? r.int(13, 19) : band < 0.82 ? r.int(20, 59) : r.int(60, 88);
    const dob = `${year - age - 1}-${pad(r.int(1, 12))}-${pad(r.int(1, 28))}`;
    const [city, region, postal] = r.pick(PLACES);
    const given = r.pick(female ? FEMALE : MALE);
    const family = r.pick(FAMILY);
    const phone = age >= 15 && r.chance(0.85) ? `+62 000 ${r.int(1000, 9999)} ${r.int(1000, 9999)}` : '';
    const row = {
      given_name: given,
      family_name: family,
      sex: female ? 'female' : 'male',
      date_of_birth: dob,
      birth_date_estimated: age >= 60 && r.chance(0.2) ? 'yes' : 'no',
      phone,
      email: phone && r.chance(0.3) ? `${given}.${family || 'pasien'}${r.int(1, 99)}`.toLowerCase() + '@pasien.example' : '',
      address_line1: `${r.pick(STREETS)} No. ${r.int(1, 150)}`,
      address_line2: r.chance(0.6) ? `RT ${pad(r.int(1, 15), 3)}/RW ${pad(r.int(1, 12), 3)}` : '',
      city,
      region,
      postal_code: (postal + String(r.int(0, 99999))).slice(0, 5).padEnd(5, '1'),
      country: 'ID',
      identity_incomplete: 'no',
    };
    // Two synthetic people with the same name and birthday would look like one person entered twice.
    if (seen.has(patientKey(row))) continue;
    seen.add(patientKey(row));
    out.push(row);
  }
  return out;
}

/**
 * The clinic's own rules (Settings → Regulatory: required patient fields; required identifier
 * types): a field it requires is never left empty. Filled from the row itself (not from the
 * random stream), so the same seed still gives the same patients. No synthetic national ID is
 * made up (it could be a real person's): when the clinic requires an identifier, the record is
 * imported marked "identity incomplete", to be completed like any such record (FR-PAT-012).
 */
export function applyPatientRules(rows, rules) {
  const required = new Set(rules?.requiredFields ?? []);
  const needsId = required.has('identifier') || (rules?.identifierTypes ?? []).some((t) => t.required);
  const named = FAMILY.filter(Boolean);
  const h = (text) => [...text].reduce((a, c) => (Math.imul(a, 31) + c.charCodeAt(0)) >>> 0, 7);
  return rows.map((p) => {
    const row = { ...p };
    const k = h(`${p.given_name}|${p.date_of_birth}|${p.address_line1}`);
    if (required.has('family_name') && !row.family_name) row.family_name = named[k % named.length];
    if (required.has('phone') && !row.phone) row.phone = `+62 000 ${1000 + (k % 9000)} ${1000 + ((k >>> 13) % 9000)}`;
    row.identity_incomplete = needsId ? 'yes' : 'no';
    return row;
  });
}

/** Patient identity for "is this one already there" checks on a re-run. */
export const patientKey = (p) => `${p.given_name}|${p.family_name}|${p.date_of_birth}`.toLowerCase();
