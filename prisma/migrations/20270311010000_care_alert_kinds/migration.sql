-- RC4 / RC15 / RC16: alert kinds for care events that had no way to reach the office
-- (critical observations, NEWS2 bands, body-map safeguarding, urgent handovers).
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'OBSERVATION_WARNING';
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'OBSERVATION_CRITICAL';
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'NEWS2_URGENT';
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'NEWS2_EMERGENCY';
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'BODY_MAP_SAFEGUARDING';
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'BODY_MAP_HIGH_RISK';
ALTER TYPE scheduling."EcmExceptionKind" ADD VALUE IF NOT EXISTS 'HANDOVER_URGENT';
