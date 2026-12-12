BEGIN;
SET LOCAL plpgsql.check_asserts = on;

DO $$
DECLARE
    expected_version CONSTANT TEXT := '1.1';
    child UUID;
    receipt UUID;
BEGIN
    ASSERT (
        SELECT COUNT(*) = 1 AND BOOL_AND(
            version = expected_version AND BTRIM(title) <> '' AND BTRIM(body) <> ''
        )
        FROM policy_documents
        WHERE doc_type = 'data_protection_notice' AND is_current
    ), 'replay must publish exactly one complete notice matching the full notice version';

    PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', TRUE);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', TRUE);
    SET LOCAL ROLE authenticated;
    child := (create_student_with_consent('Notice fixture')).id;
    RESET ROLE;

    UPDATE policy_documents SET is_current = FALSE
    WHERE doc_type = 'data_protection_notice' AND is_current;
    INSERT INTO policy_documents (doc_type, version, title, body)
    VALUES ('data_protection_notice', 'replacement', 'Test notice', 'Test summary');

    SET LOCAL ROLE authenticated;
    receipt := record_admin_consent(child, 'photos', 'granted');
    ASSERT EXISTS (
        SELECT FROM consent_records WHERE id = receipt AND student_id = child
        AND status = 'granted' AND notice_version = 'replacement'
    ), 'new grants must record the replacement notice';
    ASSERT EXISTS (
        SELECT FROM consent_records WHERE student_id = child AND consent_type = 'data_collection'
        AND status = 'granted' AND notice_version = expected_version
    ), 'enrolment must preserve the notice in force at creation';
    RESET ROLE;

    UPDATE policy_documents SET is_current = FALSE
    WHERE doc_type = 'data_protection_notice' AND is_current;

    SET LOCAL ROLE authenticated;
    BEGIN
        PERFORM create_student_with_consent('Unpublished notice fixture');
        ASSERT FALSE, 'enrolment succeeded without a current notice';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM = 'no current data protection notice is published', SQLERRM;
    END;
    BEGIN
        PERFORM record_admin_consent(child, 'messaging', 'granted');
        ASSERT FALSE, 'new grant succeeded without a current notice';
    EXCEPTION WHEN raise_exception THEN
        ASSERT SQLERRM = 'no current data protection notice is published', SQLERRM;
    END;
    receipt := record_admin_consent(child, 'photos', 'withdrawn');
    ASSERT EXISTS (
        SELECT FROM consent_records WHERE id = receipt AND student_id = child
        AND status = 'withdrawn' AND notice_version IS NULL
    ), 'withdrawal must remain available without a published notice';
END;
$$;

ROLLBACK;
