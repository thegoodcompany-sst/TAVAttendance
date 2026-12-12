BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '30s';

SELECT json_build_object(
    'columns', (SELECT json_object_agg(table_name, names)
                FROM (SELECT table_name, json_agg(column_name) AS names
                      FROM information_schema.columns WHERE table_schema = 'public'
                      GROUP BY table_name) AS relations),
    'views', (SELECT json_agg(table_name) FROM information_schema.views WHERE table_schema = 'public'),
    'routines', (SELECT json_agg(DISTINCT routine_name)
                 FROM information_schema.routines WHERE routine_schema = 'public'),
    'outputs', (SELECT json_agg(DISTINCT a.name)
                FROM pg_proc p
                CROSS JOIN LATERAL unnest(p.proargnames, p.proargmodes) AS a(name, mode)
                WHERE p.pronamespace = 'public'::regnamespace
                  AND a.mode IN ('o', 'b', 't')),
    'foreignKeys', (
        SELECT json_agg(json_build_object(
            'from', src.relname, 'to', dst.relname, 'name', fk.conname, 'column', col.attname,
            'inPrimaryKey', EXISTS (
                SELECT FROM pg_constraint pk
                WHERE pk.conrelid = fk.conrelid AND pk.contype = 'p' AND fk.conkey <@ pk.conkey
            )
        ))
        FROM pg_constraint fk
        JOIN pg_class src ON src.oid = fk.conrelid
        JOIN pg_class dst ON dst.oid = fk.confrelid
        LEFT JOIN pg_attribute col ON col.attrelid = src.oid AND col.attnum = fk.conkey[1]
                                   AND cardinality(fk.conkey) = 1
        WHERE fk.contype = 'f' AND src.relnamespace = 'public'::regnamespace
                               AND dst.relnamespace = 'public'::regnamespace
    )
);

ROLLBACK;
