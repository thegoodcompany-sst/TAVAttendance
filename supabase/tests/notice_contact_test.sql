BEGIN;
SET LOCAL plpgsql.check_asserts = on;
SET LOCAL ROLE anon;

DO $$
DECLARE
    notice TEXT;
BEGIN
    SELECT body INTO STRICT notice
    FROM public.policy_documents
    WHERE doc_type = 'data_protection_notice' AND is_current;

    ASSERT notice !~* '\m(draft|placeholder|TBD|TBC|to be completed|HUMANS\.md)\M|___',
        'public notice contains unfinished text';
    ASSERT notice ~* '\m(Data Protection Officer|DPO)\M[^@\n]*[[:blank:]][a-z0-9_+-]+(\.[a-z0-9_+-]+)*@talentbeacon\.org\.?([[:space:],;)]|$)',
        'public notice must identify the DPO and give a Talent Beacon email on the same line';
END;
$$;

ROLLBACK;
