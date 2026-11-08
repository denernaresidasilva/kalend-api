import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,symlinkSync,unlinkSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepareLayout,switchRelease} from '../ops/release-layout.mjs';
function fixture(t){const root=mkdtempSync(join(tmpdir(),'kalend-release-layout-')),app=join(root,'app'),legacy=join(root,'legacy'),next=join(root,'next');mkdirSync(app);mkdirSync(next);for(const key of ['dist','node_modules']){mkdirSync(join(app,key));writeFileSync(join(app,key,'value'),'old');mkdirSync(join(next,key));writeFileSync(join(next,key,'value'),'new');}writeFileSync(join(app,'.env'),'QA fixture, no credentials');writeFileSync(join(app,'ledger'),'preserve');t.after(()=>rmSync(root,{recursive:true,force:true}));return{root,app,legacy,next};}
test('build artifacts can be activated and rolled back without deleting the previous release or changing environment/ledger',t=>{
 const {app,legacy,next}=fixture(t),previous=prepareLayout(app,legacy,['dist','node_modules']);
 assert.equal(readFileSync(join(app,'dist/value'),'utf8'),'old');
 assert.equal(switchRelease(app,next),previous);assert.equal(readFileSync(join(app,'dist/value'),'utf8'),'new');assert.equal(readFileSync(join(app,'node_modules/value'),'utf8'),'new');
 // Simulate a failed post-activation health check: preserve forward schema and restore previous bytes.
 switchRelease(app,previous);assert.equal(readFileSync(join(app,'dist/value'),'utf8'),'old');assert.equal(readFileSync(join(next,'dist/value'),'utf8'),'new');
 assert.equal(readFileSync(join(app,'.env'),'utf8'),'QA fixture, no credentials');assert.equal(readFileSync(join(app,'ledger'),'utf8'),'preserve');
});
test('an interrupted initial conversion is resumable without overwriting the preserved artifact',t=>{
 const {root,app,legacy}=fixture(t);prepareLayout(app,legacy,['dist','node_modules']);unlinkSync(join(app,'node_modules'));
 prepareLayout(app,join(root,'unused-new-legacy'),['dist','node_modules']);assert.equal(readFileSync(join(app,'node_modules/value'),'utf8'),'old');
});
test('unexpected paths or an existing foreign symlink are refused without touching the target',t=>{
 const {app,legacy,next}=fixture(t);assert.throws(()=>prepareLayout(app,legacy,['../foreign']),/OWNED_NONROOT/);
 rmSync(join(app,'dist'),{recursive:true});symlinkSync(join(next,'dist'),join(app,'dist'),'dir');
 assert.throws(()=>prepareLayout(app,legacy,['dist','node_modules']),/UNEXPECTED_ACTIVE_SYMLINK/);assert.equal(readFileSync(join(next,'dist/value'),'utf8'),'new');
});

test('an incomplete candidate never replaces the current pointer',t=>{
 const {app,legacy,next}=fixture(t);prepareLayout(app,legacy,['dist','node_modules']);
 rmSync(join(next,'node_modules'),{recursive:true});
 assert.throws(()=>switchRelease(app,next),/COMPLETE_OWNED_ARTIFACT_REQUIRED/);
 assert.equal(readFileSync(join(app,'dist/value'),'utf8'),'old');
});
