/** BM-R1 (run 19): whether a carer may add an update to a record of this type (BODY_MAP_CARER_UPDATES). */
export function carerMayUpdateBodyMapRecord(recordType: string, rule: string): boolean {
  if (rule === 'WOUND_AND_PRESSURE') return recordType === 'WOUND' || recordType === 'PRESSURE';
  if (rule === 'ALL_EXCEPT_SAFEGUARDING') return recordType !== 'SAFEGUARDING';
  return true;
}
