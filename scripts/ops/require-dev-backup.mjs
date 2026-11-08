import 'dotenv/config';
import { statSync, readFileSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { Client } from 'pg';
// Evidence is generated only after a fresh dump has actually been restored to an isolated cluster.
const path=process.argv[2],stat=statSync(path);
if(process.getuid?.()===0||stat.uid!==process.getuid?.()||(stat.mode&0o077))throw Error('PRIVATE_OWNED_BACKUP_EVIDENCE_REQUIRED');
const e=JSON.parse(readFileSync(path,'utf8'));
const age=Date.now()-Date.parse(e.verifiedAt);
if(e.database!=='kalend_dev'||e.restoreVerified!==true||!Number.isFinite(age)||age<0||age>6*3600000||!/^\/tmp\/kalend-/.test(e.restoreDirectory??'')||!e.dumpPath||!e.ledgerSha256||!e.dumpSha256)throw Error('FRESH_RESTORED_DEV_BACKUP_REQUIRED');
const hash=createHash('sha256');for await(const chunk of createReadStream(e.dumpPath))hash.update(chunk);
if(hash.digest('hex')!==e.dumpSha256)throw Error('BACKUP_CONTENT_CHANGED');
const url=new URL(process.env.DATABASE_URL??'');if(url.pathname!=='/kalend_dev'||url.username!=='kalend_dev_runtime'||!['127.0.0.1','localhost'].includes(url.hostname))throw Error('DEV_RUNTIME_TARGET_REQUIRED');
const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();
try {
 await c.query('BEGIN READ ONLY');
 const rows=(await c.query('SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name')).rows;
 const digest=createHash('sha256').update(JSON.stringify(rows)).digest('hex');
 if(digest!==e.ledgerSha256)throw Error('BACKUP_SCHEMA_NO_LONGER_CURRENT');
 await c.query('ROLLBACK');console.log('DEV_BACKUP_RESTORE_EVIDENCE_VERIFIED');
} finally {await c.end();}
