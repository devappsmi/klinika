<script setup lang="ts">
import type { ClinicIdentity } from '~/composables/usePrint';
import { usePaper, type DocumentHeader, type VisitSummaryTemplate } from '~/composables/useDocumentTemplates';
import type { EncounterView, RxItem, Vital, VitalKind } from '~/composables/useClinical';
import { UNIT_LABEL } from '~/composables/useClinical';

/**
 * FR-CLN-010: the visit summary, built from the latest SIGNED version (never live rows), on the
 * clinic's letterhead with the sections its template prints (FR-ADM-011).
 */
definePageMeta({ layout: 'print' });
const { t } = useI18n();
const route = useRoute();
const { fmt } = useLocalization();
const describe = useClinicalErrors();
interface Summary {
  template: { header: DocumentHeader; document: VisitSummaryTemplate };
  clinic: ClinicIdentity;
  site: { name: string; address: Record<string, string | null> | null; phone: string | null } | null;
  version: number;
  kind: 'final' | 'correction';
  signedAt: string;
  signedBy: string | null;
  content: Pick<EncounterView, 'encounter' | 'patient' | 'allergies' | 'diagnoses' | 'procedures' | 'vitals' | 'prescriptions'>;
  addenda: { text: string; createdAt: string; authorName: string }[];
}
const { data, error } = useApi<Summary>(`/v1/encounters/${String(route.params.id)}/summary`);
const doc = computed(() => data.value?.template.document);
const title = computed(() => doc.value?.title || t('clinical.print.visitSummary'));
useHead({ title });
usePaper(computed(() => doc.value?.paper));
const SECTIONS = computed(() => (['subjective', 'objective', 'assessment', 'plan', 'education'] as const).filter((x) => x !== 'plan' || doc.value?.showPlan !== false));
function vital(v: Vital) {
  if (v.kind === 'temperature') return fmt.value.temperature(v.value);
  if (v.kind === 'weight') return fmt.value.weight(v.value);
  if (v.kind === 'height') return fmt.value.height(v.value);
  return `${fmt.value.number(v.value)} ${UNIT_LABEL[v.unit] ?? v.unit}`;
}
const latestVitals = computed(() => {
  const by = new Map<VitalKind, Vital>();
  for (const v of data.value?.content.vitals ?? []) by.set(v.kind, v); // ordered by time: last wins
  return by;
});
const bp = computed(() => {
  const s = latestVitals.value.get('bp_systolic');
  const d = latestVitals.value.get('bp_diastolic');
  return s && d ? `${fmt.value.number(s.value)}/${fmt.value.number(d.value)} mmHg` : null;
});
const vitalLine = computed(() => [
  bp.value ? `${t('clinical.vitals.kinds.blood_pressure')} ${bp.value}` : null,
  ...[...latestVitals.value].filter(([k]) => !k.startsWith('bp_')).map(([k, v]) => `${t(`clinical.vitals.kinds.${k}`)} ${vital(v)}`),
].filter(Boolean).join(' · '));
const rxLine = (i: RxItem) => [i.medicationName, i.strength, i.dose ? `${fmt.value.number(i.dose)} ${i.doseUnit ?? ''}`.trim() : null, i.frequency, i.instructions].filter(Boolean).join(' · ');
</script>

<template>
  <p v-if="error">{{ describe(error) }}</p>
  <article v-else-if="data" data-testid="print-summary">
    <PrintHeader :clinic="data.clinic" :site="data.site" :header="data.template.header" :title="title" :lines="[fmt.date(data.content.encounter.startedAt), data.version > 1 ? t('clinical.print.correctedVersion', { n: data.version }) : null]" />
    <table v-if="data.content.patient">
      <tbody>
        <tr>
          <th>{{ t('clinical.print.patient') }}</th><td>{{ data.content.patient.displayName }}</td>
          <th>{{ t('clinical.patient.mrn') }}</th><td>{{ data.content.patient.mrn }}</td>
        </tr>
        <tr>
          <th>{{ t('clinical.patient.fields.sex') }}</th><td>{{ t(`clinical.sex.${data.content.patient.sex}`) }}</td>
          <th>{{ t('clinical.patient.fields.date_of_birth') }}</th><td>{{ data.content.patient.dateOfBirth ? fmt.date(`${data.content.patient.dateOfBirth}T12:00:00Z`) : '' }}</td>
        </tr>
      </tbody>
    </table>

    <h2>{{ t('clinical.allergy.title') }}</h2>
    <p v-if="data.content.allergies.length">{{ data.content.allergies.map((a) => `${a.substance} (${t(`clinical.allergy.severity.${a.severity}`)})`).join(', ') }}</p>
    <p v-else>{{ t(`clinical.allergy.status.${data.content.patient?.allergyStatus ?? 'unknown'}`) }}</p>

    <template v-if="data.content.encounter.chiefComplaint">
      <h2>{{ t('clinical.encounter.fields.chiefComplaint') }}</h2>
      <p>{{ data.content.encounter.chiefComplaint }}</p>
    </template>
    <template v-if="latestVitals.size && doc?.showVitals !== false">
      <h2>{{ t('clinical.vitals.title') }}</h2>
      <p>{{ vitalLine }}</p>
    </template>
    <template v-for="s in SECTIONS" :key="s">
      <template v-if="data.content.encounter.note[s]">
        <h2>{{ t(`clinical.encounter.fields.${s}`) }}</h2>
        <p style="white-space: pre-wrap">{{ data.content.encounter.note[s] }}</p>
      </template>
    </template>
    <template v-if="data.content.diagnoses.length && doc?.showDiagnoses !== false">
      <h2>{{ t('clinical.dx.title') }}</h2>
      <ul class="pl-5">
        <li v-for="d in data.content.diagnoses" :key="d.id">{{ d.code ? `${d.code} ` : '' }}{{ d.display }}<span v-if="d.rank === 'primary'" class="muted"> — {{ t('clinical.dx.primary') }}</span></li>
      </ul>
    </template>
    <template v-if="data.content.procedures.length && doc?.showProcedures !== false">
      <h2>{{ t('clinical.proc.title') }}</h2>
      <ul class="pl-5"><li v-for="p in data.content.procedures" :key="p.id">{{ p.code ? `${p.code} ` : '' }}{{ p.display }}</li></ul>
    </template>
    <template v-if="data.content.prescriptions.filter((p) => p.status === 'finalized').length && doc?.showPrescriptions !== false">
      <h2>{{ t('clinical.rx.title') }}</h2>
      <ul class="pl-5">
        <template v-for="p in data.content.prescriptions.filter((x) => x.status === 'finalized')" :key="p.id">
          <li v-for="(i, n) in p.items" :key="n">{{ rxLine(i) }}</li>
        </template>
      </ul>
    </template>
    <template v-if="(data.content.encounter.note.followUp?.when || data.content.encounter.note.followUp?.instructions) && doc?.showFollowUp !== false">
      <h2>{{ t('clinical.encounter.followUp') }}</h2>
      <p>{{ [data.content.encounter.note.followUp?.when, data.content.encounter.note.followUp?.instructions].filter(Boolean).join(' — ') }}</p>
    </template>
    <template v-if="data.addenda.length">
      <h2>{{ t('clinical.encounter.addenda') }}</h2>
      <p v-for="(a, n) in data.addenda" :key="n"><span class="muted">{{ fmt.dateTime(a.createdAt) }} · {{ a.authorName }}:</span> {{ a.text }}</p>
    </template>
    <div class="rule mt-8" />
    <div class="d-flex justify-space-between">
      <div>{{ t('clinical.print.practitioner') }}: <span class="font-weight-bold">{{ data.signedBy }}</span></div>
      <div class="muted">{{ t('clinical.print.signedElectronically', { time: fmt.dateTime(data.signedAt) }) }}</div>
    </div>
    <p v-if="doc?.footer" class="print-footer" data-testid="print-footer">{{ doc.footer }}</p>
  </article>
</template>
