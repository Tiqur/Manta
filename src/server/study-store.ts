import { DatabaseSync } from 'node:sqlite'
import { activePlanSession, registerToday, SESSION_PLAN_SQL, TODAY_SQL } from './today.ts'
import { registerMemory, detachSources } from './memory.ts'
import { installScope } from './scope.ts'
import { studyDayKey, studyDayStartHour } from './reviews.ts'
import { SESSIONS_SQL, getSessionDigest } from './sessions.ts'
import { cardLinks } from './card-links.ts'
import { carryoverSource, priorLessonIds } from './carryover.ts'
import {difficultySQL,freezeCard} from './difficulty.ts'
import { buildAssignments, buildStudyBrief } from './assignments.ts'
import {
  EVIDENCE_SQL,
  HISTORY_BACKFILL_SQL,
  registerEvidence,
  captureWork,
  snapshotFiles,
} from './evidence.ts'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import {
  MAX_MESSAGE_ATTACHMENTS,
  lessonOpening,
  legacyOpening,
  parseArtifacts,
  parseVisuals,
  type Submission,
  type ToolArtifact,
  type Turn,
  type VisualSpec,
} from '../shared/chat.ts'

const RELAY_SQL = `CREATE TABLE IF NOT EXISTS relay_receipts(
      room TEXT NOT NULL,deliveryId TEXT NOT NULL,captureId TEXT,payloadType TEXT NOT NULL,
      fileId TEXT REFERENCES files(id),state TEXT NOT NULL CHECK(state IN ('received','staged','submitted','failed')),
      targetBlockId TEXT REFERENCES blocks(id),noteName TEXT,pageKey TEXT,pageNum INTEGER,
      queuedMs INTEGER,attempt INTEGER,createdAt INTEGER NOT NULL,updatedAt INTEGER NOT NULL,
      PRIMARY KEY(room,deliveryId)) STRICT;
      CREATE INDEX relay_state ON relay_receipts(state,createdAt)`
const LIBRARY_SQL = `CREATE TABLE IF NOT EXISTS courses(id TEXT PRIMARY KEY,title TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,courseId TEXT NOT NULL REFERENCES courses(id),
  name TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('pdf','text','image')),
  role TEXT NOT NULL DEFAULT 'material' CHECK(role IN ('material','solutions')),
  status TEXT NOT NULL CHECK(status IN ('ready','failed')),hash TEXT NOT NULL,storageKey TEXT NOT NULL,
  createdAt INTEGER NOT NULL) STRICT;
  CREATE INDEX files_course ON files(courseId,createdAt);
  CREATE TABLE IF NOT EXISTS pages(fileId TEXT NOT NULL REFERENCES files(id),number INTEGER NOT NULL,
  text TEXT NOT NULL,PRIMARY KEY(fileId,number)) STRICT`
const REVIEW_SQL = `CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS section_targets(
  targetId TEXT NOT NULL REFERENCES targets(id) ON DELETE CASCADE,section TEXT NOT NULL,
  courseId TEXT REFERENCES courses(id),createdAt INTEGER NOT NULL,
  subsection TEXT,sortOrder INTEGER,PRIMARY KEY(targetId,section)) STRICT;
CREATE INDEX IF NOT EXISTS section_targets_course ON section_targets(courseId,section);
CREATE TABLE IF NOT EXISTS target_links(
  id TEXT PRIMARY KEY,fromId TEXT NOT NULL REFERENCES targets(id),relation TEXT NOT NULL
  CHECK(relation IN ('prerequisite','related','implication','part_of')),
  toId TEXT NOT NULL REFERENCES targets(id),conditions TEXT,sourceRef TEXT,createdAt INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS target_links_from ON target_links(fromId);
CREATE INDEX IF NOT EXISTS target_links_to ON target_links(toId);
PRAGMA user_version=9;`
const TURN_EDITS_SQL = `CREATE TABLE IF NOT EXISTS turn_edits(
  id TEXT PRIMARY KEY, turnId TEXT NOT NULL, blockId TEXT NOT NULL, ordinal INTEGER NOT NULL,
  original TEXT NOT NULL, archivedAt INTEGER NOT NULL
) STRICT;`
const CHAT_UPLOADS_SQL = `CREATE TABLE IF NOT EXISTS chat_uploads(
  fileId TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  turnId TEXT REFERENCES turns(id) ON DELETE SET NULL,
  createdAt INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS chat_uploads_turn ON chat_uploads(turnId);`

const HISTORY_TRIGGERS_SQL = `
DROP TRIGGER IF EXISTS history_turn_insert;
DROP TRIGGER IF EXISTS history_turn_update;
DROP TRIGGER IF EXISTS history_obs_insert;
CREATE TRIGGER history_turn_insert AFTER INSERT ON turns WHEN NEW.status='complete' BEGIN
  INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
  VALUES(NEW.userText || ' ' || coalesce(NEW.tutorText,''),NEW.blockId,NEW.id,'turn',NULL,NEW.createdAt);
END;
CREATE TRIGGER history_turn_update AFTER UPDATE OF status ON turns WHEN OLD.status='pending' AND NEW.status='complete' BEGIN
  INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
  VALUES(NEW.userText || ' ' || coalesce(NEW.tutorText,''),NEW.blockId,NEW.id,'turn',NULL,NEW.createdAt);
END;
CREATE TRIGGER IF NOT EXISTS history_block_insert AFTER INSERT ON blocks BEGIN
  INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
  VALUES(NEW.title || ' ' || NEW.problem,NEW.id,NEW.id,'block',NULL,NEW.updatedAt);
END;
CREATE TRIGGER IF NOT EXISTS history_parked_insert AFTER INSERT ON parked BEGIN
  INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
  VALUES(NEW.question,NEW.blockId,NEW.id,'parked',NULL,NEW.createdAt);
END;
CREATE TRIGGER IF NOT EXISTS history_superseded AFTER UPDATE OF effective ON assessments WHEN NEW.effective=0 BEGIN
  DELETE FROM history_fts WHERE kind='observation' AND refId IN (SELECT id FROM observations WHERE assessmentId=NEW.id);
END;
CREATE TRIGGER history_obs_insert AFTER INSERT ON observations WHEN EXISTS (SELECT 1 FROM assessments WHERE id=NEW.assessmentId AND effective=1) BEGIN
  INSERT INTO history_fts(body,blockId,refId,kind,targetId,createdAt)
  VALUES(NEW.reason,(SELECT blockId FROM attempts WHERE id=NEW.attemptId),NEW.id,'observation',NEW.targetId,NEW.createdAt);
END;`

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}
function body(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, 'Expected object')
  return value as Record<string, unknown>
}
function text(value: unknown, max = 16000) {
  if (
    typeof value !== 'string' ||
    value.length > max ||
    value.includes('\0') ||
    !value.isWellFormed()
  )
    fail(400, 'Invalid text')
  return value
}
function id(value: unknown) {
  const key = text(value, 128)
  if (!/^[\w-]+$/.test(key)) fail(400, 'Invalid ID')
  return key
}

export function registerStudy(app: FastifyInstance, dir: string, clock: () => number = Date.now) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(dir, 'study.sqlite'))
  app.addHook('onClose', async () => db.close())
  function atomic<T>(fn: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000')
  atomic(() => {
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    if (
      version === 1 ||
      version === 2 ||
      version === 3 ||
      version === 4 ||
      version === 5 ||
      version === 6 ||
      version === 7 ||
      version === 8 ||
      version === 9 ||
      version === 10 ||
      version === 11 || version === 12 || version === 13 || version === 14 || version === 15 ||
      version === 16 || version === 17 || version === 18 || version === 19 || version === 20 ||
      version === 21 || version === 22 || version === 23 || version === 24 || version === 25 || version === 26
    ) {
      db.exec(
        "UPDATE turns SET status='interrupted' WHERE status='pending'; UPDATE blocks SET activeSince=NULL WHERE activeSince IS NOT NULL",
      )
      if (version === 1) db.exec('ALTER TABLE turns ADD COLUMN visuals TEXT; PRAGMA user_version=2')
      if (version < 3) {
        db.exec(
          `ALTER TABLE turns ADD COLUMN artifacts TEXT; ${LIBRARY_SQL}; PRAGMA user_version=3`,
        )
        makeFts(db)
      }
      if (version < 4) db.exec(`${RELAY_SQL}; PRAGMA user_version=4`)
      if (version < 5)
        db.exec(
          'ALTER TABLE turns ADD COLUMN provider TEXT; ALTER TABLE turns ADD COLUMN model TEXT; ALTER TABLE relay_receipts ADD COLUMN turnId TEXT REFERENCES turns(id); PRAGMA user_version=5',
        )
      if (version < 6)
        db.exec('ALTER TABLE relay_receipts ADD COLUMN bbox TEXT; PRAGMA user_version=6')
      if (version < 7)
        db.exec(
          'ALTER TABLE blocks ADD COLUMN assistanceUsed INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=7',
        )
      if (version < 8) db.exec(EVIDENCE_SQL)
      if (version < 9) db.exec(REVIEW_SQL)
      if (version < 10) makeHistoryFts(db)
      if (
        version < 15 &&
        !db.prepare("SELECT 1 FROM pragma_table_info('blocks') WHERE name='cardBrief'").get()
      )
        db.exec('ALTER TABLE blocks ADD COLUMN cardBrief TEXT')
      db.exec(TODAY_SQL)
      if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='dismissed'").get())
        db.exec('ALTER TABLE tasks ADD COLUMN dismissed INTEGER NOT NULL DEFAULT 0')
      if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='mode'").get())
        db.exec("ALTER TABLE tasks ADD COLUMN mode TEXT CHECK(mode IS NULL OR mode IN ('first-pass','practice','check'))")
      if (version < 16) db.exec(`${TURN_EDITS_SQL} PRAGMA user_version=16`)
      if (!db.prepare("SELECT 1 FROM pragma_table_info('blocks') WHERE name='archivedAt'").get())
        db.exec('ALTER TABLE blocks ADD COLUMN archivedAt INTEGER')
      if (version < 17) db.exec('PRAGMA user_version=17')
      if (version < 18) db.exec(`${CHAT_UPLOADS_SQL} PRAGMA user_version=18`)
      if (version < 19) {
        db.exec(SESSIONS_SQL)
        if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='groupTitle'").get())
          db.exec('ALTER TABLE tasks ADD COLUMN groupTitle TEXT')
        db.exec('PRAGMA user_version=19')
      }
      if (version < 20) {
        if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='position'").get())
          db.exec('ALTER TABLE tasks ADD COLUMN position INTEGER')
        db.exec('PRAGMA user_version=20')
      }
      if (version < 21) {
        if (
          !db
            .prepare("SELECT 1 FROM pragma_table_info('session_digests') WHERE name='contextJson'")
            .get()
        )
          db.exec('ALTER TABLE session_digests ADD COLUMN contextJson TEXT')
        db.exec('PRAGMA user_version=21')
      }
      if (version < 22) {
        if (!db.prepare("SELECT 1 FROM pragma_table_info('targets') WHERE name='excluded'").get())
          db.exec('ALTER TABLE targets ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0')
        if (
          !db.prepare("SELECT 1 FROM pragma_table_info('section_targets') WHERE name='subsection'").get()
        )
          db.exec('ALTER TABLE section_targets ADD COLUMN subsection TEXT')
        if (
          !db.prepare("SELECT 1 FROM pragma_table_info('section_targets') WHERE name='sortOrder'").get()
        )
          db.exec('ALTER TABLE section_targets ADD COLUMN sortOrder INTEGER')
        db.exec('PRAGMA user_version=22')
      }
      return
    }
    if (version !== 0) throw Error('Unsupported study.sqlite version')
    db.exec(`CREATE TABLE blocks(
      id TEXT PRIMARY KEY,title TEXT NOT NULL,mode TEXT NOT NULL,problem TEXT NOT NULL,cardBrief TEXT,
      status TEXT NOT NULL CHECK(status IN ('active','paused','finished')),draft TEXT NOT NULL,
      elapsedMs INTEGER NOT NULL DEFAULT 0,activeSince INTEGER,revision INTEGER NOT NULL DEFAULT 0,
      updatedAt INTEGER NOT NULL,creationHash TEXT NOT NULL,archivedAt INTEGER) STRICT;
      CREATE UNIQUE INDEX one_active ON blocks(status) WHERE status='active';
      CREATE TABLE turns(id TEXT PRIMARY KEY,blockId TEXT NOT NULL REFERENCES blocks(id),
      ordinal INTEGER NOT NULL,userText TEXT NOT NULL,tutorText TEXT,intent TEXT NOT NULL CHECK(intent IN ('message','hint')),
      status TEXT NOT NULL CHECK(status IN ('pending','complete','stopped','interrupted')),
      createdAt INTEGER NOT NULL,UNIQUE(blockId,ordinal)) STRICT;
      CREATE TABLE parked(id TEXT PRIMARY KEY,blockId TEXT NOT NULL REFERENCES blocks(id),question TEXT NOT NULL,
      createdAt INTEGER NOT NULL,restoredAt INTEGER,restoredBlockId TEXT REFERENCES blocks(id)) STRICT;
      PRAGMA user_version=1; ALTER TABLE turns ADD COLUMN visuals TEXT; PRAGMA user_version=2;
      ALTER TABLE turns ADD COLUMN artifacts TEXT; ${LIBRARY_SQL}; PRAGMA user_version=3;
      ${RELAY_SQL}; PRAGMA user_version=4;
      ALTER TABLE turns ADD COLUMN provider TEXT; ALTER TABLE turns ADD COLUMN model TEXT;
      ALTER TABLE relay_receipts ADD COLUMN turnId TEXT REFERENCES turns(id); PRAGMA user_version=5;
      ALTER TABLE relay_receipts ADD COLUMN bbox TEXT; PRAGMA user_version=6;
      ALTER TABLE blocks ADD COLUMN assistanceUsed INTEGER NOT NULL DEFAULT 0; PRAGMA user_version=7;`)
    db.exec(EVIDENCE_SQL)
    db.exec(REVIEW_SQL)
    makeHistoryFts(db)
    db.exec(TODAY_SQL)
    makeFts(db)
    db.exec(`${TURN_EDITS_SQL}; ${CHAT_UPLOADS_SQL} PRAGMA user_version=18`)
    db.exec(SESSIONS_SQL)
    if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='groupTitle'").get())
      db.exec('ALTER TABLE tasks ADD COLUMN groupTitle TEXT')
    if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='position'").get())
      db.exec('ALTER TABLE tasks ADD COLUMN position INTEGER')
    if (!db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name='mode'").get())
      db.exec("ALTER TABLE tasks ADD COLUMN mode TEXT CHECK(mode IS NULL OR mode IN ('first-pass','practice','check'))")
    db.exec('PRAGMA user_version=22')
  })
  db.exec(difficultySQL)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('attempts') WHERE name='conditions'").get())
    db.exec('ALTER TABLE attempts ADD COLUMN conditions TEXT CHECK(conditions IS NULL OR json_valid(conditions))')
  atomic(()=>{
    installScope(db)
    if (!db.prepare("SELECT 1 FROM pragma_table_info('study_cards') WHERE name='sourceBlockId'").get()) {
      db.exec(`ALTER TABLE study_cards ADD COLUMN sourceBlockId TEXT REFERENCES study_cards(blockId);
        ALTER TABLE study_cards ADD COLUMN carryAction TEXT CHECK(carryAction IN ('resume','adapt'))`)
    }
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='session_plan_tasks'").get()) {
      db.exec(SESSION_PLAN_SQL)
      const session = activePlanSession(db)
      if (session) db.prepare(`INSERT INTO session_plan_tasks
        SELECT ?,id,row_number() OVER (ORDER BY position IS NULL,position,deadline IS NULL,deadline,rowid)-1
        FROM tasks WHERE dismissed=0`).run(session)
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('targets') WHERE name='level'").get())
      db.exec("ALTER TABLE targets ADD COLUMN level TEXT NOT NULL DEFAULT 'standard' CHECK(level IN ('foundational','standard','exam'))")
    if (!db.prepare("SELECT 1 FROM pragma_table_info('card_links') WHERE name='sectionId'").get())
      db.exec('ALTER TABLE card_links ADD COLUMN sectionId TEXT')
    db.exec('PRAGMA user_version=26')
  })
  function makeHistoryFts(handle: typeof db) {
    try {
      handle.exec(
        'CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(body,blockId UNINDEXED,refId UNINDEXED,kind UNINDEXED,targetId UNINDEXED,createdAt UNINDEXED)',
      )
    } catch {
      handle.exec(
        'CREATE TABLE IF NOT EXISTS history_fts(body TEXT,blockId TEXT,refId TEXT,kind TEXT,targetId TEXT,createdAt INTEGER)',
      )
    }
    handle.exec(
      `${HISTORY_TRIGGERS_SQL}; DELETE FROM history_fts; ${HISTORY_BACKFILL_SQL} PRAGMA user_version=10;`,
    )
  }
  function makeFts(handle: typeof db) {
    try {
      handle.exec(
        'CREATE VIRTUAL TABLE pages_fts USING fts5(text,fileId UNINDEXED,number UNINDEXED)',
      )
    } catch {
      handle.exec('CREATE TABLE IF NOT EXISTS pages_fts(text TEXT,fileId TEXT,number INTEGER)')
    }
  }
  const fts = !!db
    .prepare("SELECT sql FROM sqlite_master WHERE name='pages_fts'")
    .get()
    ?.sql?.toString()
    .includes('fts5')
  const historyFts = !!db
    .prepare("SELECT sql FROM sqlite_master WHERE name='history_fts'")
    .get()
    ?.sql?.toString()
    .includes('fts5')
  if(historyFts && !String(db.prepare("SELECT sql FROM sqlite_master WHERE name='history_fts'").get()?.sql).includes('porter')) atomic(()=>{
    db.exec(`CREATE TEMP TABLE history_copy AS SELECT * FROM history_fts;
      DROP TABLE history_fts;
      CREATE VIRTUAL TABLE history_fts USING fts5(body,blockId UNINDEXED,refId UNINDEXED,kind UNINDEXED,targetId UNINDEXED,createdAt UNINDEXED,tokenize='porter unicode61');
      INSERT INTO history_fts SELECT * FROM history_copy; DROP TABLE history_copy;`)
  })
  registerEvidence(app, db, clock, atomic)
  registerToday(app, db, clock, atomic)
  registerMemory(app, db, clock)
  const lookup = db.prepare(
    'SELECT id,title,mode,problem,cardBrief,status,draft,elapsedMs,activeSince,revision,updatedAt,assistanceUsed FROM blocks WHERE id=?',
  )
  const turns = db.prepare('SELECT * FROM turns WHERE blockId=? ORDER BY ordinal')
  const feedbackFor = db.prepare(
    `SELECT o.id,o.attemptId,t.blockId,o.targetId,o.revision,g.title,o.outcome,o.help,o.reason,o.sourceRef,o.failureMode FROM attempt_work w JOIN turns t ON t.id=w.turnId JOIN assessments a ON a.attemptId=w.attemptId AND a.effective=1 JOIN observations o ON o.assessmentId=a.id AND o.revision=w.revision JOIN targets g ON g.id=o.targetId WHERE w.turnId=?`,
  )
  const relayAttachmentsFor = db.prepare(
    `SELECT fileId,bbox,noteName,pageNum FROM relay_receipts
     WHERE turnId=? AND fileId IS NOT NULL ORDER BY createdAt,rowid`,
  )
  const uploadAttachmentsFor = db.prepare(
    `SELECT fileId,NULL AS bbox,name AS noteName,NULL AS pageNum FROM chat_uploads
     WHERE turnId=? ORDER BY createdAt,rowid`,
  )
  function turnOut(row: Record<string, unknown>): Turn {
    const {
      visuals,
      artifacts,
      provider: _provider,
      model: _model,
      ...rest
    } = row as Turn & {
      visuals?: unknown
      artifacts?: unknown
      provider?: unknown
      model?: unknown
    }
    const parsedVisuals = parseVisuals(visuals)
    const parsedArtifacts = parseArtifacts(artifacts)
    for(const item of parsedArtifacts??[]){
      if(item.type==='skill-offer'||item.type==='course-change'){
        const edit=db.prepare('SELECT note FROM course_edits WHERE courseId=? AND key=?').get(item.courseId,item.key)
        if(item.type==='skill-offer')item.accepted=!!edit
        if(String(edit?.note).startsWith('Undone · '))item.undone=true
      }
    }
    const feedback = feedbackFor.all(rest.id) as Turn['feedback']
    const attachments = [
      ...(uploadAttachmentsFor.all(rest.id) as NonNullable<Turn['attachments']>),
      ...(relayAttachmentsFor.all(rest.id) as NonNullable<Turn['attachments']>),
    ]
    return {
      ...rest,
      ...(feedback?.length ? { feedback } : {}),
      ...(parsedVisuals ? { visuals: parsedVisuals } : {}),
      ...(parsedArtifacts ? { artifacts: parsedArtifacts } : {}),
      ...(attachments?.length ? { attachments } : {}),
    }
  }
  function block(key: string) {
    return lookup.get(key) ?? fail(404, 'Unknown block')
  }
  function sessionPhase(key: string) {
    return db.prepare('SELECT value FROM settings WHERE key=?').get('session-phase:'+key)?.value
  }
  function planningActive() {
    return !!db.prepare(`SELECT 1 FROM blocks b JOIN settings s ON s.key='session-phase:'||b.id WHERE b.status='active' AND s.value='planning'`).get()
  }
  function requireStudy() {
    if(planningActive()) fail(409,'Build the plan or start without a plan before studying.')
  }
  function setPhase(key:string, phase:'planning'|'started') {
    db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('session-phase:'+key,phase)
    db.prepare('UPDATE blocks SET activeSince=? WHERE id=?').run(phase==='planning'?null:clock(),key)
  }
  app.post<{Params:{id:string};Body:{phase:string;revision:number}}>('/api/blocks/:id/phase',async req=>atomic(()=>{
    const key=id(req.params.id), {phase,revision}=req.body
    const current=writable(key,revision)
    if(!current || current.mode!=='learn' || current.problem ||
      db.prepare('SELECT 1 FROM study_cards WHERE blockId=? OR parentId=?').get(key,key) ||
      db.prepare("SELECT 1 FROM turns WHERE blockId=? AND status='pending'").get(key)) fail(409,'Session changed')
    if(phase!=='planning' && phase!=='started') fail(400,'Invalid phase')
    if(sessionPhase(key)==='started' || (!sessionPhase(key) && db.prepare("SELECT 1 FROM turns WHERE blockId=? AND status='complete'").get(key))) fail(409,'Already started')
    setPhase(key,phase)
    db.prepare('UPDATE blocks SET revision=revision+1 WHERE id=?').run(key)
    return workspace()
  }))
  function workspace() {
    const blocks = db
      .prepare(
        'SELECT id,title,mode,status,revision,elapsedMs,updatedAt,assistanceUsed FROM blocks ORDER BY updatedAt DESC,rowid DESC',
      )
      .all()
    const activeId = blocks.find((b) => b.status === 'active')?.id as string | undefined
    const parent = activeId
      ? db.prepare('SELECT parentId, afterOrdinal FROM study_cards WHERE blockId=?').get(activeId)
      : undefined
    const session = parent?.parentId ?? activeId
    const continuedStep = activeId ? priorLessonIds(db, activeId).map(sourceId => db.prepare(`SELECT artifacts FROM turns
      WHERE blockId=? AND status='complete' AND json_valid(artifacts)
        AND EXISTS (SELECT 1 FROM json_each(artifacts) a WHERE a.value->>'type'='study-step')
      ORDER BY ordinal DESC LIMIT 1`).get(sourceId)?.artifacts).find(Boolean) : undefined
    const last = session && db.prepare(`SELECT max(createdAt) AS at FROM turns WHERE status='complete' AND
      (blockId=? OR blockId IN (SELECT blockId FROM study_cards WHERE parentId=?))`).get(session,session)?.at
    const boundary = studyDayStartHour(db)
    const lastDay = typeof last==='number' ? studyDayKey(last,boundary) : undefined
    return {
      staleDay: lastDay && lastDay<studyDayKey(clock(),boundary) ? lastDay : undefined,
      blocks,
      activeId: activeId ?? null,
      sessionPhase: activeId ? sessionPhase(activeId) : undefined,
      active: activeId ? block(activeId) : null,
      continuedStep,
      orchestratorTurns: parent
        ? db
            .prepare('SELECT * FROM turns WHERE blockId=? AND ordinal<=? ORDER BY ordinal')
            .all(parent.parentId, parent.afterOrdinal)
            .map((r) => turnOut(r as never))
        : [],
      cards: db
        .prepare(
          `SELECT c.*, b.title, b.status, ap.assignmentId AS assignmentId, ap.ordinal AS partOrdinal
           FROM study_cards c JOIN blocks b ON b.id=c.blockId
           LEFT JOIN assignment_parts ap ON ap.blockId=c.blockId
           WHERE (c.parentId=? OR c.blockId=?) AND b.archivedAt IS NULL
           ORDER BY c.afterOrdinal,c.rowid`,
        )
        .all(activeId ?? '', activeId ?? ''),
      assignments: buildAssignments(db, clock(), {
        parentId: activeId ?? null,
        blockId: activeId ?? null,
      }),
      studyQueue: db
        .prepare(
          `SELECT c.blockId, c.parentId, c.kind, b.title, b.problem, b.status,
             b.elapsedMs, b.revision, b.updatedAt
           FROM study_cards c JOIN blocks b ON b.id=c.blockId
           WHERE b.archivedAt IS NULL AND c.parentId=?
           ORDER BY CASE b.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END,
             b.updatedAt DESC, c.rowid DESC`,
        )
        .all(session ?? ''),
      turns: activeId ? turns.all(activeId).map((r) => turnOut(r as never)) : [],
      parked: db
        .prepare(
          'SELECT id,blockId,question,createdAt FROM parked WHERE restoredAt IS NULL ORDER BY createdAt,rowid',
        )
        .all(),
      sessionDigests: db
        .prepare('SELECT sessionId, state, day, title, createdAt, compiledAt FROM session_digests ORDER BY createdAt DESC, rowid DESC')
        .all(),
      sessionChildren: db
        .prepare(
          `SELECT sc.parentId, sc.blockId, sc.kind, b.title, b.status, b.elapsedMs, b.updatedAt
           FROM study_cards sc JOIN blocks b ON b.id=sc.blockId
           ORDER BY sc.afterOrdinal, sc.rowid`,
        )
        .all(),
    }
  }
  function writable(key: string, revision: unknown, resume = false) {
    if (!Number.isSafeInteger(revision)) fail(400, 'Missing revision')
    const current = block(key)
    if (current.revision !== revision || current.status !== (resume ? 'paused' : 'active'))
      return null
    return current
  }
  function pauseActive() {
    requireStudy()
    idle()
    db.prepare(
      "UPDATE blocks SET status='paused',activeSince=NULL,revision=revision+1,updatedAt=? WHERE status='active'",
    ).run(clock())
  }
  app.get('/api/workspace', async () => atomic(workspace))
  app.post<{ Params: { id: string } }>('/api/blocks/:id/archive', async (req) =>
    atomic(() => {
      const key = id(req.params.id)
      const card = db
        .prepare(
          `SELECT b.status,b.archivedAt,ap.assignmentId
           FROM blocks b JOIN study_cards c ON c.blockId=b.id
           LEFT JOIN assignment_parts ap ON ap.blockId=b.id WHERE b.id=?`,
        )
        .get(key) as { status: string; archivedAt: number | null; assignmentId: string | null } | undefined
      if (!card) fail(404, 'Unknown study card')
      if (card.status !== 'paused') fail(409, 'Only queued paused cards can be archived')
      if (card.assignmentId) fail(409, 'Cannot archive a practice-set part')
      if (!card.archivedAt) {
        const now = clock()
        db.prepare('UPDATE blocks SET archivedAt=?,revision=revision+1,updatedAt=? WHERE id=?').run(
          now,
          now,
          key,
        )
      }
      return workspace()
    }),
  )
  app.get<{ Params: { id: string } }>('/api/blocks/:id', async (req) =>
    atomic(() => {
      const key = id(req.params.id)
      return {
        ...block(key),
        turns: turns.all(key).map((r) => turnOut(r as never)),
        brief: buildStudyBrief(db, key, clock()),
        sessionDigest: getSessionDigest(db, key),
      }
    }),
  )
  app.post('/api/blocks', async (req) =>
    atomic(() => {
      const b = body(req.body),
        key = id(b.id),
        title = text(b.title, 200),
        mode = text(b.mode, 20),
        problem = text(b.problem),
        cardBrief = b.cardBrief === undefined ? null : text(b.cardBrief, 4000),
        draft = text(b.draft === undefined ? '' : b.draft)
      if (!title.trim() || !['learn', 'practice'].includes(mode)) fail(400, 'Invalid title or mode')
      if (b.parts !== undefined) fail(400, 'Use the assignment endpoint for multi-part sets')
      const kind = b.cardKind ?? (b.taskId ? 'check' : undefined)
      const carry = b.carryover === undefined ? undefined : body(b.carryover)
      const sourceId = carry ? id(carry.blockId) : undefined
      const carryAction = carry?.action
      if (carry && (!kind || typeof b.parent !== 'string' || (carryAction !== 'resume' && carryAction !== 'adapt') ||
        (carryAction === 'resume' && (kind !== 'lesson' || b.taskId !== undefined || b.targetIds !== undefined || b.courseId !== undefined || b.sectionId !== undefined))))
        fail(400, 'Invalid carryover')
      if (
        kind !== undefined &&
        (b.paused === true ||
          !problem.trim() ||
          !(
            (kind === 'lesson' && mode === 'learn') ||
            ((kind === 'problem' || kind === 'check') && mode === 'practice')
          ))
      )
        fail(400, 'Invalid study card')
      // Compare the original body even after the draft changes, without retaining a second draft.
      const hash = createHash('sha256')
        .update(
          JSON.stringify([
            title,
            mode,
            problem,
            cardBrief,
            draft,
            ...(b.paused === true ? ['paused'] : []),
            ...(kind ? [kind, b.parent, b.taskId, b.format] : []),
            ...(b.difficulty!==undefined?[b.difficulty]:[]),
            ...(b.targetIds !== undefined || b.courseId !== undefined ? [b.courseId, b.targetIds] : []),
            ...(b.sectionId !== undefined ? [b.sectionId] : []),
            ...(carry ? [sourceId, carryAction] : []),
          ]),
        )
        .digest('hex')
      const existing = db.prepare('SELECT creationHash FROM blocks WHERE id=?').get(key)
      if (existing) {
        if (existing.creationHash !== hash) fail(409, 'ID already used')
        return block(key)
      }
      const source = sourceId && (carryAction === 'resume' || carryAction === 'adapt')
        ? carryoverSource(db, String(b.parent), sourceId, carryAction) : undefined
      if (carry && !source) fail(409, 'Prior card unavailable. Replan to choose another step.')
      const resumed = carryAction === 'resume' ? source : undefined
      if (kind) {
        idle()
        const active = db.prepare("SELECT id,revision FROM blocks WHERE status='active'").get()
        if ((active?.id ?? null) !== b.parent || (active?.revision ?? null) !== b.parentRevision)
          fail(409, 'Session changed')
        if (active && db.prepare('SELECT 1 FROM study_cards WHERE blockId=?').get(active.id))
          fail(409, 'Return to the main chat first')
      }
      const links = resumed ? resumed.links : kind && (b.taskId !== undefined || b.courseId !== undefined || b.targetIds !== undefined || b.sectionId !== undefined)
        ? cardLinks(db, { type: 'study-card', kind, topic: problem, taskId: b.taskId, courseId: b.courseId, sectionId: b.sectionId, targetIds: b.targetIds }, b.format === 'written' && !!b.taskId)
        : undefined
      if (b.taskId) {
        const target = db
          .prepare('SELECT g.kind FROM tasks k JOIN targets g ON g.id=k.targetId WHERE k.id=? AND k.dismissed=0')
          .get(id(b.taskId))
        if (
          !target ||
          mode !== 'practice' ||
          !problem.trim() ||
          !(
            b.format === 'written' ||
            (kind === 'check' && b.format === 'recall' && ['definition', 'theorem'].includes(String(target.kind)))
          )
        )
          fail(400, 'Invalid task')
      }
      let parent = typeof b.parent === 'string' ? b.parent : null
      requireStudy()
      if (kind && parent === null) {
        parent = randomUUID()
        db.prepare(
          `INSERT INTO blocks(id,title,mode,problem,draft,status,updatedAt,creationHash)
          VALUES(?,'Study chat','learn','','','paused',?,'')`,
        ).run(parent, clock())
      }
      if (b.paused !== true) pauseActive()
      db.prepare(
        'INSERT INTO blocks(id,title,mode,problem,cardBrief,draft,status,updatedAt,creationHash) VALUES(?,?,?,?,?,?,?,?,?)',
      ).run(
        key,
        resumed?.title ?? title,
        mode,
        resumed?.problem ?? problem,
        resumed ? resumed.cardBrief : cardBrief && cardBrief.trim() ? cardBrief : null,
        resumed?.draft ?? draft,
        b.paused === true ? 'paused' : 'active',
        clock(),
        hash,
      )
      if (b.taskId)
        db.prepare('INSERT INTO focus VALUES(?,?,?)').run(key, id(b.taskId), String(b.format))
      if (kind)
        db.prepare(
          'INSERT INTO study_cards(blockId,parentId,afterOrdinal,kind,sourceBlockId,carryAction) SELECT ?,?,coalesce(max(ordinal),0),?,?,? FROM turns WHERE blockId=?',
        ).run(key, parent, kind, sourceId ?? null, carryAction === 'resume' || carryAction === 'adapt' ? carryAction : null, parent)
      if (resumed) db.prepare('UPDATE blocks SET assistanceUsed=1 WHERE id=?').run(key)
      const sectionId = resumed ? resumed.sectionId : b.sectionId
      if (links) db.prepare('INSERT INTO card_links VALUES(?,?,?,?)').run(key, links.courseId ?? null, JSON.stringify(links.targetIds), typeof sectionId === 'string' ? sectionId : null)
      if(kind)freezeCard(db,key,b.difficulty,problem,links?.targetIds??[],mode==='practice')
      return block(key)
    }),
  )
  app.post('/api/assignments', async (req) =>
    atomic(() => {
      const b = body(req.body),
        key = id(b.id),
        title = text(b.title, 200),
        parentId = id(b.parent)
      if (!title.trim()) fail(400, 'Invalid assignment title')
      if (!Array.isArray(b.parts) || b.parts.length < 2 || b.parts.length > 12)
        fail(400, 'Invalid assignment parts')
      const rawCourse = b.courseId === undefined ? null : id(b.courseId)
      const seen = new Set<string>()
      const parts = b.parts.map((raw, index) => {
        const p = body(raw)
        const partId = id(p.id)
        if (seen.has(partId)) fail(400, 'Duplicate part ID')
        seen.add(partId)
        const problem = text(p.problem)
        if (!problem.trim()) fail(400, 'Invalid part problem')
        const partTitle =
          p.title === undefined ? problem.slice(0, 200) : text(p.title, 200)
        if (!partTitle.trim()) fail(400, 'Invalid part title')
        if (p.targetIds !== undefined && !Array.isArray(p.targetIds))
          fail(400, 'Invalid targets')
        return {
          id: partId,
          index,
          title: partTitle,
          problem,
          targetIds: p.targetIds as string[] | undefined,
        }
      })
      const hash = createHash('sha256')
        .update(
          JSON.stringify([
            title,
            rawCourse,
            parts.map((p) => [p.id, p.title, p.problem, p.targetIds ?? null]),
          ]),
        )
        .digest('hex')
      const existing = db.prepare('SELECT hash,parentId FROM assignments WHERE id=?').get(key)
      if (existing) {
        if (existing.hash !== hash || existing.parentId!==parentId) fail(409, 'ID already used')
        return workspace()
      }
      let courseId: string | null | undefined = rawCourse ?? undefined
      const linked = parts.map((p) => {
        const links = cardLinks(db, {
          type: 'study-card',
          kind: 'problem',
          topic: 'part',
          ...(courseId !== undefined ? { courseId } : {}),
          ...(p.targetIds !== undefined ? { targetIds: p.targetIds } : {}),
        })
        if (courseId === undefined && links.courseId) courseId = links.courseId
        return { ...p, links }
      })
      for (const p of linked)
        if (db.prepare('SELECT 1 FROM blocks WHERE id=?').get(p.id))
          fail(409, 'ID already used')
      idle()
      const active = db.prepare("SELECT id,revision FROM blocks WHERE status='active'").get() as
        | { id: string; revision: number }
        | undefined
      if ((active?.id ?? null) !== parentId || (active?.revision ?? null) !== b.parentRevision)
        fail(409, 'Session changed')
      if (active && db.prepare('SELECT 1 FROM study_cards WHERE blockId=?').get(active.id))
        fail(409, 'Return to the main chat first')
      pauseActive()
      const after =
        (db
          .prepare('SELECT coalesce(max(ordinal),0) AS ordinal FROM turns WHERE blockId=?')
          .get(parentId)?.ordinal as number) ?? 0
      const now = clock()
      db.prepare('INSERT INTO assignments VALUES(?,?,?,?,?,?,?)').run(
        key,
        parentId,
        after,
        title,
        courseId ?? null,
        hash,
        now,
      )
      const insertBlock = db.prepare(
        'INSERT INTO blocks(id,title,mode,problem,draft,status,updatedAt,creationHash) VALUES(?,?,?,?,?,?,?,?)',
      )
      const insertCard = db.prepare(
        'INSERT INTO study_cards(blockId,parentId,afterOrdinal,kind) VALUES(?,?,?,?)',
      )
      const insertPart = db.prepare('INSERT INTO assignment_parts VALUES(?,?,?)')
      for (const p of linked) {
        const creationHash = createHash('sha256')
          .update(JSON.stringify([key, p.index, p.id]))
          .digest('hex')
        insertBlock.run(
          p.id,
          p.title,
          'practice',
          p.problem,
          '',
          p.index === 0 ? 'active' : 'paused',
          now,
          creationHash,
        )
        insertCard.run(p.id, parentId, after, 'problem')
        insertPart.run(key, p.id, p.index)
        if (p.links.courseId !== undefined || p.links.targetIds.length)
          db.prepare('INSERT INTO card_links(blockId,courseId,targetIds) VALUES(?,?,?)').run(
            p.id,
            p.links.courseId ?? courseId ?? null,
            JSON.stringify(p.links.targetIds),
          )
      }
      return workspace()
    }),
  )
  app.patch<{ Params: { id: string } }>('/api/blocks/:id', async (req, reply) =>
    atomic(() => {
      const key = id(req.params.id),
        b = body(req.body),
        action = b.action
      if (action !== 'edit' && action !== 'pause' && action !== 'resume' && action !== 'finish')
        fail(400, 'Invalid action')
      const current = writable(key, b.revision, action === 'resume')
      if (!current) return reply.code(409).send({ current: block(key) })
      if (action === 'resume' && db.prepare(`SELECT 1 FROM study_cards c JOIN blocks p ON p.id=c.parentId
        WHERE c.blockId=? AND p.status='finished'`).get(key)) fail(409, 'Plan from the current session to continue prior work.')
      if(action!=='edit') requireStudy()
      idle()
      const draft =
        b.draft === undefined && action !== 'edit' ? String(current.draft) : text(b.draft)
      if (action === 'resume') {
        const link = db.prepare('SELECT * FROM card_links WHERE blockId=?').get(key)
        if (link) cardLinks(db,{type:'study-card',kind:'lesson',topic:'Resume',courseId:link.courseId??undefined,sectionId:link.sectionId??undefined,targetIds:JSON.parse(String(link.targetIds))})
        pauseActive()
      }
      const status = action === 'finish' ? 'finished' : action === 'pause' ? 'paused' : 'active'
      const activeSince =
        action === 'resume' ? clock() : status === 'active' ? current.activeSince : null
      const at = clock()
      const elapsed = (action === 'finish' || action === 'pause') && typeof current.activeSince === 'number'
        ? Math.min(Math.max(at - current.activeSince, 0), 15000)
        : 0
      db.prepare(
        'UPDATE blocks SET draft=?,status=?,activeSince=?,revision=revision+1,updatedAt=?,elapsedMs=elapsedMs+? WHERE id=?',
      ).run(draft, status, activeSince, at, elapsed, key)
      if (action === 'pause' || action === 'finish') {
        const link = db.prepare('SELECT parentId FROM study_cards WHERE blockId=?').get(key)
        if (link)
          db.prepare(
            "UPDATE blocks SET status='active',activeSince=?,revision=revision+1,updatedAt=? WHERE id=? AND status='paused'",
          ).run(clock(), clock(), link.parentId)
      }
      return block(key)
    }),
  )
  app.post<{ Params: { id: string } }>('/api/blocks/:id/assistance', async (req) =>
    atomic(() => {
      const key = id(req.params.id)
      db.prepare('UPDATE blocks SET assistanceUsed=1 WHERE id=?').run(key)
      block(key)
      db.prepare(
        'INSERT INTO assistance_events SELECT ?,?,coalesce(max(ordinal),0),? FROM turns WHERE blockId=?',
      ).run(crypto.randomUUID(), key, clock(), key)
      return block(key)
    }),
  )
  app.post<{ Params: { id: string } }>('/api/blocks/:id/heartbeat', async (req) =>
    atomic(() => {
      const key = id(req.params.id)
      const current = block(key)
      if (current.status === 'active' && sessionPhase(key)!=='planning') {
        const at = clock()
        const since = current.activeSince as number | null
        const add = since === null ? 0 : Math.min(Math.max(at - since, 0), 15000)
        db.prepare(
          'UPDATE blocks SET elapsedMs=elapsedMs+?,activeSince=?,updatedAt=? WHERE id=? AND status=?',
        ).run(add, at, at, key, 'active')
      }
      return block(key)
    }),
  )
  function move(restoring: boolean, key: string, b: Record<string, unknown>) {
    const owner = id(b.blockId),
      receipt = db.prepare('SELECT * FROM parked WHERE id=?').get(key)
    if (restoring && !receipt) fail(404, 'Unknown question')
    if (receipt && (!restoring || receipt.restoredAt !== null)) {
      if (owner !== (restoring ? receipt.restoredBlockId : receipt.blockId))
        fail(409, 'Different block')
      return workspace()
    }
    const current = writable(owner, b.revision)
    if (!current) return null
    idle()
    const draft = String(current.draft)
    let next = ''
    if (restoring) {
      next = text((draft ? draft + '\n' : '') + String(receipt!.question))
      db.prepare('UPDATE parked SET restoredAt=?,restoredBlockId=? WHERE id=?').run(
        clock(),
        owner,
        key,
      )
    } else {
      if (!draft.trim()) fail(400, 'Empty draft')
      db.prepare('INSERT INTO parked(id,blockId,question,createdAt) VALUES(?,?,?,?)').run(
        key,
        owner,
        draft,
        clock(),
      )
    }
    db.prepare('UPDATE blocks SET draft=?,revision=revision+1,updatedAt=? WHERE id=?').run(
      next,
      clock(),
      owner,
    )
    return workspace()
  }
  app.post('/api/parked', async (req, reply) => {
    const b = body(req.body)
    return (
      atomic(() => move(false, id(b.id), b)) ??
      reply.code(409).send({ current: block(id(b.blockId)) })
    )
  })
  app.post<{ Params: { id: string } }>('/api/parked/:id/restore', async (req, reply) => {
    const b = body(req.body)
    return (
      atomic(() => move(true, id(req.params.id), b)) ??
      reply.code(409).send({ current: block(id(b.blockId)) })
    )
  })
  function idle() {
    if (db.prepare("SELECT 1 FROM turns WHERE status='pending' LIMIT 1").get())
      fail(409, 'Turn in progress')
  }
  function find(key: string) {
    return db.prepare('SELECT * FROM turns WHERE id=?').get(id(key)) as Turn | undefined
  }
  function get(key: string) {
    const row = find(key)
    return row ? turnOut(row as never) : fail(404, 'Unknown turn')
  }
  function replay(s: Submission) {
    const existing = find(s.turnId)
    if (!existing) return undefined
    if (s.editTurnId !== undefined) {
      if (
        s.editTurnId !== s.turnId ||
        existing.blockId !== s.blockId ||
        existing.intent !== s.intent
      )
        fail(409, 'Different submission')
      // First edit request still has the old text; once edited, matching text is a replay.
      return existing.userText === s.text ? turnOut(existing as never) : undefined
    }
    if (
      existing.blockId !== s.blockId ||
      existing.userText !== s.text ||
      existing.intent !== s.intent
    )
      fail(409, 'Different submission')
    return turnOut(existing as never)
  }
  function contextRows(blockId: string, recent: boolean, now: number, includeSource = true) {
      const history = db
        .prepare(
          "SELECT ordinal,userText,tutorText,artifacts FROM turns WHERE blockId=? AND status='complete' ORDER BY ordinal DESC LIMIT 24",
        )
        .all(blockId)
        .reverse()
        .map(({ ordinal, userText, tutorText, artifacts }) => {
          const recorded = parseArtifacts(artifacts) ?? []
          const notes: string[] = []
          const step = recorded.find(a => a.type === 'study-step')
          if (step && step.type === 'study-step') notes.push(`[${step.kind}] ${step.text}`)
          const marks = recorded.filter(a => a.type === 'marks')
          if (marks.length) {
            const count = marks.reduce((total, a) => total + (a.type === 'marks' ? a.marks.length : 0), 0)
            const pages = marks.map(a => a.type === 'marks' ? a.pageId : '').join(', ')
            notes.push(`[Manta event record: the annotate tool succeeded on this turn — ${count} mark(s) placed on page(s) ${pages} and shown to the learner in the browser. These annotations did not modify the Supernote file. They are recorded history: do not deny them or say they were not recorded because a later turn has no attached page.]`)
          }
          for (const artifact of recorded) {
            if (artifact.type === 'task-offer')
              notes.push(`[Manta event record: offer_task showed a proposal card with ${artifact.tasks.length} task(s); nothing is saved unless the learner accepts.]`)
            else if (artifact.type === 'profile-offer')
              notes.push('[Manta event record: propose_profile_update showed a learner-profile proposal card.]')
            else if (artifact.type === 'task-change')
              notes.push(`[Manta event record: offer_task_change proposed "${artifact.operation}" for task "${artifact.title}".]`)
            else if (artifact.type === 'skill-offer')
              notes.push(`[Manta event record: suggest_skill proposed a check for ${artifact.title}. Consult current course coverage for acceptance. This was not evidence.]`)
            else if(artifact.type==='skill-audit')notes.push(`[Manta event record: offered a review of ${artifact.sectionTitle}. No analysis dispatched.]`)
            else if (artifact.type === 'course-change')
              notes.push(`[Manta event record: change_course saved a change to ${artifact.courseId}. Read current scope before using it; it may have been undone.]`)
            else if (artifact.type === 'card-archive')
              notes.push(`[Manta event record: offer_card_archive proposed archiving queued study card "${artifact.title}" (${artifact.blockId}); nothing archived unless the learner confirms.]`)
            else if (artifact.type === 'study-card')
              notes.push(`[Manta event record: offer_study_card proposed a ${artifact.kind}: ${artifact.topic}.]`)
          }
          return { ordinal, userText, tutorText: `${tutorText ?? ''}${notes.length ? `\n${notes.join('\n')}` : ''}` }
        })
      const recentRows =
        recent
          ? (db
              .prepare(`
                SELECT b.id AS blockId,b.title,c.kind,b.elapsedMs,b.assistanceUsed,
                  (SELECT count(*) FROM turns t WHERE t.blockId=b.id AND t.intent='hint') AS hints,
                  (SELECT count(*) FROM turns t WHERE t.blockId=b.id AND t.status='complete') AS completed
                FROM study_cards c JOIN blocks b ON b.id=c.blockId
                WHERE c.parentId=? AND b.status='finished'
                ORDER BY b.updatedAt DESC,b.id LIMIT 10
              `)
              .all(blockId) as Record<string, unknown>[])
          : []
      if (includeSource) {
        const carried = priorLessonIds(db, blockId).reverse().flatMap(source => contextRows(source, false, now, false).history.slice(-4))
        history.unshift(...carried.slice(-4))
      }
      return { history,
        recentStudy: recentRows.map((row) => ({
          ...row,
          brief: buildStudyBrief(db, String(row.blockId), now),
        })),
      }
  }
  function begin(s: Submission) {
    return atomic(() => {
      const existing = replay(s)
      if (existing) return { existing }
      const b = writable(id(s.blockId), s.revision)
      if(s.intent!=='message' || s.evidence || s.followupCard || s.openLesson) requireStudy()
      const editTarget = s.editTurnId !== undefined ? find(s.editTurnId) : undefined
      const card = s.followupCard
        ? (db
            .prepare(
              'SELECT c.parentId FROM study_cards c JOIN blocks b ON b.id=c.blockId WHERE c.blockId=? AND b.status=?',
            )
            .get(id(s.followupCard), 'finished') as { parentId: string } | undefined)
        : undefined
      if (s.followupCard && card?.parentId !== s.blockId) fail(400, 'Not a finished study block')
      const automatic = s.followupCard || s.openLesson
      const continued = !!db.prepare("SELECT 1 FROM study_cards WHERE blockId=? AND carryAction='resume'").get(s.blockId)
      if (continued && s.evidence !== undefined) fail(400, 'Continued guided lessons are not assessed. Use a fresh check.')
      if (!b || (s.intent === 'message' && !automatic && (s.planSession
        ? !!String(b.draft).trim() && !s.text.endsWith('\n\n'+b.draft)
        : b.draft !== s.text)))
        fail(409, 'Stale submission')
      if (s.openLesson && (continued || !db.prepare(`
        SELECT 1 FROM study_cards c WHERE c.blockId=? AND c.kind='lesson'
        AND NOT EXISTS (SELECT 1 FROM turns t WHERE t.blockId=c.blockId AND t.status IN ('pending','complete'))
      `).get(s.blockId))) fail(409, 'This lesson has already started or is not active')
      if (b.mode !== 'learn' && b.mode !== 'practice') fail(400, 'Unknown mode')
      idle()
      const now = clock()
      if (s.editTurnId !== undefined) {
        if (
          !editTarget ||
          editTarget.blockId !== s.blockId ||
          editTarget.intent !== 'message' ||
          editTarget.status === 'pending'
        )
          fail(409, 'Cannot edit that message')
        const editOrdinal = Number(editTarget.ordinal)
        if(db.prepare('SELECT 1 FROM course_edits e JOIN turns t ON t.id=e.turnId WHERE t.blockId=? AND t.ordinal>=?').get(s.blockId,editOrdinal))
          fail(409,'Cannot replace a turn with a recorded course change')
        if (
          b.mode !== 'learn' ||
          db.prepare(
            'SELECT 1 FROM attempt_work w JOIN turns t ON t.id=w.turnId WHERE t.blockId=? LIMIT 1',
          ).get(s.blockId)
        )
          fail(409, 'Cannot edit assessed or practice work')
        if (
          db
            .prepare('SELECT 1 FROM study_cards WHERE parentId=? AND afterOrdinal>? LIMIT 1')
            .get(s.blockId, editOrdinal) ||
          db
            .prepare(
              `SELECT 1 FROM relay_receipts r JOIN turns t ON t.id=r.turnId
               WHERE t.blockId=? AND t.ordinal>? AND r.turnId IS NOT NULL LIMIT 1`,
            )
            .get(s.blockId, editOrdinal) ||
          db
            .prepare(
              `SELECT 1 FROM chat_uploads u JOIN turns t ON t.id=u.turnId
               WHERE t.blockId=? AND t.ordinal>? LIMIT 1`,
            )
            .get(s.blockId, editOrdinal)
        )
          fail(409, 'Cannot edit this message because later work depends on it')
        const affected = db
          .prepare('SELECT * FROM turns WHERE blockId=? AND ordinal>=? ORDER BY ordinal')
          .all(s.blockId, editOrdinal) as Record<string, unknown>[]
        const archive = db.prepare('INSERT INTO turn_edits VALUES(?,?,?,?,?,?)')
        for (const row of affected)
          archive.run(
            randomUUID(),
            String(row.id),
            String(row.blockId),
            Number(row.ordinal),
            JSON.stringify(row),
            now,
          )
        const ids = affected.map((row) => String(row.id))
        detachSources(db,new Set(ids))
        if (ids.length)
          db.prepare(
            `DELETE FROM history_fts WHERE kind='turn' AND refId IN (${ids.map(() => '?').join(',')})`,
          ).run(...ids)
        db.prepare('DELETE FROM turns WHERE blockId=? AND ordinal>?').run(
          s.blockId,
          editOrdinal,
        )
        db.prepare(
          `UPDATE turns SET userText=?,intent=?,status='pending',tutorText=NULL,visuals=NULL,
           artifacts=NULL,createdAt=?,provider=?,model=? WHERE id=?`,
        ).run(text(s.text), s.intent, now, s.provider, s.model, editTarget.id)
      } else {
        db.prepare(
          `INSERT INTO turns(id,blockId,ordinal,userText,intent,status,createdAt,provider,model)
        SELECT ?,?,COALESCE(MAX(ordinal),0)+1,?,?,'pending',?,?,? FROM turns WHERE blockId=?`,
        ).run(s.turnId, s.blockId, text(s.text), s.intent, now, s.provider, s.model, s.blockId)
      }
      if (s.uploadIds?.length) {
        if (automatic || s.intent !== 'message') fail(400, 'Uploads require a message')
        const claim = db.prepare(
          'UPDATE chat_uploads SET turnId=? WHERE fileId=? AND turnId IS NULL',
        )
        for (const fileId of s.uploadIds)
          if (claim.run(s.turnId, fileId).changes !== 1) fail(400, 'Upload unavailable')
      }
      const task = db
        .prepare('SELECT targetId FROM focus JOIN tasks ON tasks.id=taskId WHERE blockId=?')
        .get(s.blockId)
      // A follow-up recaps finished work; it is never a graded attempt.
      if (s.intent === 'message' && !automatic && s.editTurnId === undefined && !s.planSession && !planningActive())
        captureWork(db, s.turnId, s.evidence)
      else if (s.evidence !== undefined) fail(400, 'Hints are not attempts')
      db.prepare('UPDATE blocks SET draft=?,revision=revision+1,updatedAt=? WHERE id=?').run(
        s.intent === 'message' && !automatic ? '' : b.draft,
        now,
        s.blockId,
      )
      const finishedBrief = s.followupCard ? buildStudyBrief(db, s.followupCard, now) : undefined
      return {
        ...contextRows(s.blockId, s.intent === 'message' && !task && !automatic && s.evidence === undefined, now),
        topic: String(b.title),
        problem:
          typeof b.cardBrief === 'string' && b.cardBrief.trim()
            ? `${b.problem}\n\nStudy brief (objective, scope and stopping check; hidden from the learner unless opened):\n${b.cardBrief}`
            : String(b.problem),
        finishedStudy: s.followupCard ? {
          event: 'learner_clicked_finish',
          card: db.prepare(`
            SELECT b.title,c.kind,substr(b.problem,1,1200) AS problem,b.elapsedMs,b.assistanceUsed,
              (SELECT substr(t.userText,1,1800) FROM turns t
                WHERE t.blockId=c.parentId AND t.ordinal=c.afterOrdinal) AS originatingRequest
            FROM study_cards c JOIN blocks b ON b.id=c.blockId WHERE c.blockId=?
          `).get(s.followupCard),
          brief: finishedBrief,
          // Keep the sequence of tutor prompts separate from learner work and grades.
          steps: db.prepare(`SELECT ordinal, artifacts FROM turns WHERE blockId=? AND status='complete'
            AND artifacts LIKE '%"study-step"%' ORDER BY ordinal DESC LIMIT 24`)
            .all(s.followupCard).reverse().flatMap(({ ordinal, artifacts }) => {
              const step = parseArtifacts(artifacts)?.find(a => a.type === 'study-step')
              return step ? [{ ordinal, kind: step.kind, prompt: step.text.slice(0, 300) }] : []
            }),
          exchanges: db.prepare(`
            SELECT intent,status,
              CASE WHEN userText IN (?,?) THEN 'lesson_opening' ELSE 'learner_turn' END AS source,
              CASE WHEN userText NOT IN (?,?) THEN substr(userText,1,600) END AS learner,
              substr(tutorText,1,600) AS tutor
            FROM turns WHERE blockId=? ORDER BY ordinal DESC LIMIT 4
          `).all(lessonOpening, legacyOpening, lessonOpening, legacyOpening, s.followupCard).reverse(),
        } : undefined,
        revision: s.revision + 1,
      }
    })
  }
  function beginRelay(args: {
    turnId: string
    blockId: string
    text: string
    provider: string
    model: string
    room: string
    deliveryId: string
  }) {
    return atomic(() => {
      const receipt = db
        .prepare('SELECT state,turnId FROM relay_receipts WHERE room=? AND deliveryId=?')
        .get(args.room, args.deliveryId) as { state: string; turnId: string | null } | undefined
      if (!receipt || receipt.state !== 'staged' || receipt.turnId || planningActive()) return null
      const b = db
        .prepare('SELECT id,title,mode,problem,cardBrief,status,revision FROM blocks WHERE id=?')
        .get(id(args.blockId)) as
        | {
            id: string
            title: string
            mode: string
            problem: string
            cardBrief: string | null
            status: string
            revision: number
          }
        | undefined
      if (!b || b.status !== 'active') return null
      if (b.mode !== 'learn' && b.mode !== 'practice') return null
      if (db.prepare("SELECT 1 FROM turns WHERE status='pending' LIMIT 1").get()) return null
      const now = clock()
      db.prepare(
        `INSERT INTO turns(id,blockId,ordinal,userText,intent,status,createdAt,provider,model)
         SELECT ?,?,COALESCE(MAX(ordinal),0)+1,?,'message','pending',?,?,? FROM turns WHERE blockId=?`,
      ).run(id(args.turnId), b.id, text(args.text), now, args.provider, args.model, b.id)
      // Preserve blocks.draft untouched: never silently send or wipe unsent typed drafts.
      db.prepare('UPDATE blocks SET revision=revision+1,updatedAt=? WHERE id=?').run(now, b.id)
      db.prepare(
        "UPDATE relay_receipts SET state='submitted',targetBlockId=?,turnId=?,updatedAt=? WHERE room=? AND deliveryId=?",
      ).run(b.id, args.turnId, now, args.room, args.deliveryId)
      captureWork(db, args.turnId)
      const history = db
        .prepare(
          "SELECT userText,tutorText FROM turns WHERE blockId=? AND status='complete' ORDER BY ordinal DESC LIMIT 24",
        )
        .all(b.id)
        .reverse()
      return {
        history,
        topic: String(b.title),
        problem: b.cardBrief?.trim()
          ? `${b.problem}\n\nStudy brief (objective, scope and stopping check; hidden from the learner unless opened):\n${b.cardBrief}`
          : String(b.problem),
        revision: Number(b.revision) + 1,
      }
    })
  }
  function lastModelForBlock(blockId: string) {
    return db
      .prepare(
        'SELECT provider,model FROM turns WHERE blockId=? AND provider IS NOT NULL AND model IS NOT NULL ORDER BY ordinal DESC LIMIT 1',
      )
      .get(id(blockId)) as { provider: string; model: string } | undefined
  }
  function finish(
    key: string,
    status: 'complete' | 'stopped' | 'interrupted',
    answer: string | null = null,
    visuals?: VisualSpec[],
    artifacts?: ToolArtifact[],
    commitAssessment?: (turnId: string, now: number) => void,
  ) {
    return atomic(() => {
      if (get(key).status !== 'pending') return get(key)
      if (visuals?.length || artifacts?.length)
        db.prepare(
          "UPDATE turns SET status=?,tutorText=?,visuals=?,artifacts=? WHERE id=? AND status='pending'",
        ).run(
          status,
          answer,
          visuals?.length ? JSON.stringify(visuals.slice(0, 4)) : null,
          artifacts?.length ? JSON.stringify(artifacts.slice(0, 16)) : null,
          id(key),
        )
      else
        db.prepare("UPDATE turns SET status=?,tutorText=? WHERE id=? AND status='pending'").run(
          status,
          answer,
          id(key),
        )
      if (status === 'complete') {
        commitAssessment?.(key, clock())
        if(artifacts?.some(a=>a.type==='plan-trace')) {
          const owner=String(get(key).blockId)
          if(sessionPhase(owner)!=='started') setPhase(owner,'started')
        }
      }
      return get(key)
    })
  }
  function uploadedImages(turnId: string): {
    images: { type: 'image'; data: string; mimeType: string }[]
    fileIds: string[]
  } {
    const rows = db
      .prepare('SELECT fileId,name FROM chat_uploads WHERE turnId=? ORDER BY createdAt,rowid')
      .all(turnId) as { fileId: string; name: string }[]
    const images: { type: 'image'; data: string; mimeType: string }[] = []
    const fileIds: string[] = []
    for (const row of rows) {
      let buf: Buffer
      try {
        buf = readFileSync(join(dir, 'files', row.fileId))
      } catch {
        continue
      }
      const mimeType =
        buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
          ? 'image/png'
          : buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff
            ? 'image/jpeg'
            : buf.subarray(0, 4).toString('latin1') === 'RIFF' &&
                buf.subarray(8, 12).toString('latin1') === 'WEBP'
              ? 'image/webp'
              : null
      if (!mimeType || buf.length > 8_000_000) continue
      images.push({ type: 'image', data: buf.toString('base64'), mimeType })
      fileIds.push(row.fileId)
    }
    return { images, fileIds }
  }
  function armedImages(
    blockId: string,
    turnId: string,
  ): {
    images: { type: 'image'; data: string; mimeType: string }[]
    fileIds: string[]
  } {
    const rows = db
      .prepare(
        `SELECT room,deliveryId,fileId FROM relay_receipts
         WHERE state='staged' AND targetBlockId=? AND fileId IS NOT NULL
         ORDER BY createdAt,rowid LIMIT ${MAX_MESSAGE_ATTACHMENTS}`,
      )
      .all(blockId) as { room: string; deliveryId: string; fileId: string }[]
    const images: { type: 'image'; data: string; mimeType: string }[] = []
    const claimedFileIds: string[] = []
    for (const row of rows) {
      let buf: Buffer
      try {
        buf = readFileSync(join(dir, 'files', row.fileId))
      } catch {
        continue
      }
      const mimeType =
        buf[0] === 0x89 && buf[1] === 0x50
          ? 'image/png'
          : buf[0] === 0xff && buf[1] === 0xd8
            ? 'image/jpeg'
            : null
      if (!mimeType || buf.length > 8_000_000) continue
      const claimed = db
        .prepare(
          `UPDATE relay_receipts SET state='submitted',turnId=?,updatedAt=?
           WHERE room=? AND deliveryId=? AND state='staged'`,
        )
        .run(turnId, clock(), row.room, row.deliveryId)
      if (claimed.changes === 1) {
        images.push({ type: 'image', data: buf.toString('base64'), mimeType })
        claimedFileIds.push(row.fileId)
      }
    }
    if (claimedFileIds.length) snapshotFiles(db, turnId)
    return { images, fileIds: claimedFileIds }
  }
  return {
    get,
    replay,
    begin, contextRows, sessionPhase, planningActive,
    beginRelay,
    armedImages,
    uploadedImages,
    lastModelForBlock,
    finish,
    clock,
    db,
    fts,
    historyFts,
    atomic,
    workspace,
  }
}
