import type { VisitTimelineEventType } from './visit-timeline.types';

/**
 * RC12 (X20): every carer-app write on a visit, and what it puts in the visit log.
 *
 * A write either records a timeline event (`logs`), or is listed as `notLogged` with the reason.
 * `visit-timeline.contract.spec.ts` reads the controllers and fails when a write endpoint is missing
 * here, so a new feature can't leave the visit log out by accident (SOS and consent once did).
 */
export type VisitWriteTimelineRule =
  | { logs: VisitTimelineEventType[] }
  | { notLogged: string };

export const VISIT_WRITE_TIMELINE_CONTRACT: Record<
  string,
  Record<string, VisitWriteTimelineRule>
> = {
  EmployeeAppVisitsController: {
    saveCareConsent: { logs: ['consent'] },
    reportAreaPresence: { logs: ['presence'] },
    sendSos: { logs: ['sos'] },
    requestCheckInMethod: {
      notLogged:
        'A request before clock-in: the office answers it on the live board (with its own audit), and the clock-in that uses it is logged.',
    },
    checkIn: { logs: ['clock_in'] },
    reportNfcTagMismatch: {
      notLogged:
        'A failed scan before clock-in: raised as an office alert (NFC_TAG_MISMATCH) with its own audit; the clock-in is logged.',
    },
    unableToStart: { logs: ['concern'] },
    setCoCarerPresence: { logs: ['presence'] },
    saveTasks: { logs: ['task'] },
    saveTask: { logs: ['task'] },
    recordMedicationAdministration: { logs: ['medication'] },
    createObservation: { logs: ['observation'] },
    updateObservation: { logs: ['observation'] },
    addObservationPhoto: {
      notLogged:
        'A photo attached to an observation already in the log (shown with it).',
    },
    createLogNote: { logs: ['visit_note'] },
    createLogHandover: { logs: ['handover'] },
    createLogConcern: { logs: ['concern'] },
    addLogVoiceNote: {
      notLogged:
        'A voice recording attached to a note, handover or concern already in the log.',
    },
    saveVoiceNoteLinks: {
      notLogged:
        'Links voice recordings to log entries that are already in the log.',
    },
    createIncident: { logs: ['incident'] },
    addIncidentAttachment: {
      notLogged: 'A photo attached to an incident already in the log.',
    },
    recordIdentity: { logs: ['identity'] },
    acknowledgeHandover: { logs: ['handover'] },
    complete: { logs: ['clock_out'] },
  },
  EmployeeAppBodyMapController: {
    submitWizard: { logs: ['body_map'] },
    createRecord: { logs: ['body_map'] },
    addReview: {
      notLogged:
        'A review of a body map record already in the log (kept on the record).',
    },
    uploadVideo: {
      notLogged: 'A video attached to a body map record already in the log.',
    },
    uploadPhoto: {
      notLogged: 'A photo attached to a body map record already in the log.',
    },
  },
};
