// Explicit preload for a verified *new local QA cluster only*. Never imported by production.
const fs = require('node:fs');
const path = require('node:path');
const u = new URL(process.env.DATABASE_URL || 'invalid:');
const data = process.env.KALEND_NATIVE_PG_DATA || '', file = process.env.KALEND_QA_CLOCK_FILE || '';
if (process.env.KALEND_QA_ISOLATED !== 'true' || u.hostname !== '127.0.0.1' || u.username !== 'kalend_audit' || !/^\/kalend_audit_ephemeral_[a-z0-9]+$/.test(u.pathname) || !/^\/tmp\/kalend-native-pg-[a-zA-Z0-9]+$/.test(data) || fs.readFileSync(path.join(data,'KALEND_AUDIT_EPHEMERAL'),'utf8') !== u.pathname.slice(1) || !/^\/tmp\/kalend-qa-integrated-[a-zA-Z0-9]+\/clock\.private\.json$/.test(file) || fs.statSync(path.dirname(file)).uid !== process.getuid()) throw Error('QA_CLOCK_ISOLATION_REQUIRED');
const RealDate = Date;
function now() { const state=JSON.parse(fs.readFileSync(file,'utf8')); if(state.mode==='realtime')return RealDate.now();const n=RealDate.parse(state.now);if(!Number.isFinite(n))throw Error('QA_CLOCK_VALUE_INVALID');return n; }
globalThis.Date = new Proxy(RealDate, {
  construct(target,args,newTarget){return Reflect.construct(target,args.length?args:[now()],newTarget);},
  apply(){return new RealDate(now()).toString();},
  get(target,key,receiver){return key==='now'?now:Reflect.get(target,key,receiver);},
});
