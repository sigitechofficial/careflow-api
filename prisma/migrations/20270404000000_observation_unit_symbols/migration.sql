-- U18 (carer app): observation units were stored as upper-case codes in a display field
-- (unitLabel, and the unit copied onto each observation). Carers and the office saw "C", "MMHG".
-- Store the symbols people read. Only these exact codes change; anything an office typed stays.
WITH m(code, symbol) AS (
  VALUES ('KG', 'kg'), ('RPM', 'breaths/min'), ('MMOL/L', 'mmol/L'), ('MMHG', 'mmHg'),
         ('C', '°C'), ('BPM', 'bpm'), ('0-10', '0–10')
)
UPDATE service_users."ObservationType" t SET "unitLabel" = m.symbol FROM m WHERE t."unitLabel" = m.code;

WITH m(code, symbol) AS (
  VALUES ('KG', 'kg'), ('RPM', 'breaths/min'), ('MMOL/L', 'mmol/L'), ('MMHG', 'mmHg'),
         ('C', '°C'), ('BPM', 'bpm'), ('0-10', '0–10')
)
UPDATE service_users."ServiceUserObservation" o SET unit = m.symbol FROM m WHERE o.unit = m.code;
