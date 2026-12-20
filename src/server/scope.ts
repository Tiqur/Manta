import type { DatabaseSync } from 'node:sqlite'

// Membership and calendar selectors keep their original course-local key. Only
// the label changes on rename. Legacy rows without an outline remain eligible.
export function installScope(db: DatabaseSync) {
  db.exec(`CREATE TABLE IF NOT EXISTS curricula(courseId TEXT PRIMARY KEY REFERENCES courses(id), data TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS course_edits(courseId TEXT REFERENCES courses(id),key TEXT,hash TEXT,note TEXT,at INTEGER,previous TEXT,afterHash TEXT,turnId TEXT,PRIMARY KEY(courseId,key)) STRICT;
    CREATE TABLE IF NOT EXISTS course_jobs(courseId TEXT REFERENCES courses(id),key TEXT,revision TEXT,state TEXT,result TEXT,PRIMARY KEY(courseId,key)) STRICT;
    CREATE TABLE IF NOT EXISTS restricted_targets(targetId TEXT PRIMARY KEY REFERENCES targets(id)) STRICT;
    CREATE TRIGGER IF NOT EXISTS retain_restriction BEFORE DELETE ON files WHEN old.role='solutions' BEGIN
      INSERT OR IGNORE INTO restricted_targets SELECT id FROM targets WHERE sourceFileId=old.id;
    END;
    DROP VIEW IF EXISTS scoped_targets; DROP VIEW IF EXISTS scoped_sections; DROP VIEW IF EXISTS effective_nodes; DROP VIEW IF EXISTS outline_nodes;
    CREATE VIEW outline_nodes AS SELECT courseId,j.value->>'id' id,j.value->>'title' title,j.value->>'scope' scope,j.value->>'parent' parent,
      EXISTS(SELECT 1 FROM json_each(j.value,'$.dependencies') d WHERE NOT EXISTS(SELECT 1 FROM files f WHERE f.id=d.value->>'file' AND f.role!='solutions' AND f.courseId=curricula.courseId)) blocked,
      j.value->>'$.source.file' file,j.key position FROM curricula,json_each(data,'$.topics') j;
    CREATE VIEW IF NOT EXISTS effective_nodes AS SELECT n.*,CASE
      WHEN n.scope='excluded' OR p.scope='excluded' THEN 'excluded'
      WHEN n.scope='uncertain' OR p.scope='uncertain' OR n.blocked OR p.blocked OR
        (n.file IS NOT NULL AND NOT EXISTS(SELECT 1 FROM files WHERE id=n.file AND role!='solutions')) OR
        (p.file IS NOT NULL AND NOT EXISTS(SELECT 1 FROM files WHERE id=p.file AND role!='solutions')) THEN 'uncertain'
      ELSE 'included' END effective FROM outline_nodes n LEFT JOIN outline_nodes p ON p.courseId=n.courseId AND p.id=n.parent;
    CREATE VIEW IF NOT EXISTS scoped_sections AS SELECT s.targetId,s.courseId,s.section selector,n.parent,
      coalesce(n.title,s.section) section,s.subsection,coalesce(n.position,s.sortOrder) sortOrder
      FROM section_targets s LEFT JOIN effective_nodes n ON n.courseId=s.courseId AND n.id=s.section
      WHERE n.effective IS NULL OR n.effective='included';
    CREATE VIEW IF NOT EXISTS scoped_targets AS SELECT t.* FROM targets t WHERE t.excluded=0
      AND NOT EXISTS(SELECT 1 FROM restricted_targets WHERE targetId=t.id)
      AND (t.sourceFileId IS NULL OR EXISTS(SELECT 1 FROM files WHERE id=t.sourceFileId AND role!='solutions'))
      AND (NOT EXISTS(SELECT 1 FROM section_targets WHERE targetId=t.id) OR EXISTS(SELECT 1 FROM scoped_sections WHERE targetId=t.id));
    UPDATE course_jobs SET state='ready',result=json_set(result->'checkpoint','$.complete',json('false'),
      '$.dispatches',result->>'dispatches','$.gaps[#]','Interrupted during '||(result->>'label')||'. A request may have been billed. Review saved pages before continuing.')
      WHERE state='running' AND json_valid(result) AND json_type(result,'$.checkpoint')='object';
    UPDATE course_jobs SET state='interrupted',result='A request may have been billed.' WHERE state='running'; PRAGMA user_version=23`)
}
